// netlify/functions/make-carousel.ts
// "Make it a carousel" — Top lists Phase 2 (docs/top-lists-plan.md §6; owner decisions 3 and 4,
// 2026-11-15: on request only, one task per carousel).
//
// POST { postId, closingSlide? } → { ok, slides: [{ assetId, url, kind }], postIds, formats: { [postId]: formatKey } }
//   closingSlide: false — end on the last numbered point, with no closing call-to-action slide (FR#89).
//   Absent or true — as before: a closing slide when the caption has a call to action.
//   photoAssetIds: [id, …] — FR#90: one of the workspace's own My Content photos per numbered item, in
//   order (as many as there are items). Each item's slide is that photo with the item's words drawn over
//   it (renderBrandCard `photo`, src/lib/card-photo.ts); the cover and closing slides stay branded cards.
//   Same one task. Absent — the branded cards, as before.
//   Auth: aura_session (requireTenant). The post must be this org's, still editable, on Instagram,
//   Threads or LinkedIn, and its caption must hold a numbered list of at least 2 items.
//
// ── What it does ──────────────────────────────────────────────────────────────────────────────────
// Reads the numbered items already in the caption (top-lists.ts carouselSlideTexts), then has the
// model write the slides as a carousel (src/utils/carousel-copy.ts, prod #128): a cover that hooks,
// one slide per item with a headline and a supporting line from that item's own words, and a closing
// slide with the caption's call to action. Checked against the caption; anything off falls back to
// the items' first sentences. Renders them as brand cards, attaches them as the post's slides and
// switches the row to its platform's carousel format. The caption is left as it is.
//
// ── Which rows ────────────────────────────────────────────────────────────────────────────────────
// A cross-post is one post on several platforms. The carousel goes on every row of the group whose
// platform has a live carousel format (Instagram, Threads, LinkedIn, Facebook) and that can still
// change — never on X or YouTube. The cards are rendered once at 4:5, which all four accept, and
// shared. LinkedIn's row gets the same slide images with `li_document`; the publisher turns them into
// one PDF when it posts (publishLinkedInDocument, social-publish.ts). Facebook's row gets them with
// `fb_multi_photo`: one feed post with every slide attached (publishFacebook, prod #131).
//
// ── Cost ──────────────────────────────────────────────────────────────────────────────────────────
// One `carousel` task per press, however many slides or platform rows (decision 4). Asked before
// rendering, recorded after the slides are saved — the work-metering order (tests/work-metering).
//
// The same action backs the chat's `carousel` post action (src/utils/chat-post-action.ts), whose card
// calls this endpoint — one server action for GUI and chat.

import { and, eq, or } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { scheduledPosts, organisations } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { isMediaEditable } from '../../src/config/post-status';
import { resolveBrandKitForOrg } from '../../src/lib/brand-extract-fetch';
import { renderAndPersistBrandCard } from '../../src/lib/media-persist';
import { resolvePostMediaList } from '../../src/utils/social-publish';
import { writePostSlides } from '../../src/utils/post-slides';
import { loadCardPhoto, cardPhotosProblem, CardPhotoError, MAX_PHOTO_POINTS } from '../../src/lib/card-photo';

/**
 * FR#90: the words' (and the photo reads') deadline on a photo carousel. Worst case, measured: 1.5 s set-up +
 * 8 s + three waves of photo slides at ~3.5 s on Lambda + 1.5 s of writes ≈ 21.5 s, inside the 26 s limit.
 */
const PHOTO_COPY_DEADLINE_MS = 8_000;
import { carouselFormatFor, carouselSlideTexts } from '../../src/utils/top-lists';
import { hasTaskCapacity, recordCompletedWork, TASK_LIMIT_MESSAGE } from '../../src/utils/work-metering';
import {
    writeCarouselCopy, carouselCopyDeadlineMs, mapWithConcurrency, settlesWithin,
    CARD_RENDER_CONCURRENCY, CAROUSEL_RETURN_BY_MS,
} from '../../src/utils/carousel-copy';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({
    statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/** Every live carousel format accepts 4:5 (post-formats.ts), and it is the taller, better-read one. */
const CAROUSEL_ASPECT = '4:5' as const;

/**
 * A model call the timer gave up on keeps running and is still billed; the gateway records its cost when
 * it finishes, but a function frozen at its return never gets there (memory: usage-log-writes-lost). So
 * wait for it — normally it has long finished during the renders — but never past CAROUSEL_RETURN_BY_MS.
 */
async function waitForLateModelCost(settled: Promise<void>, startedAt: number): Promise<void> {
    if (!await settlesWithin(settled, CAROUSEL_RETURN_BY_MS - (Date.now() - startedAt))) {
        console.warn('[make-carousel] the slide writer is still running at the time limit; its cost may go unrecorded');
    }
}

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });
    const startedAt = Date.now();

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    let body: { postId?: unknown; closingSlide?: unknown; photoAssetIds?: unknown };
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON.' }); }
    const postId = Number(body.postId);
    if (!Number.isInteger(postId) || postId <= 0) return json(400, { error: 'postId required.' });
    const closing = body.closingSlide !== false;
    const photoIds = body.photoAssetIds === undefined || body.photoAssetIds === null ? null
        : Array.isArray(body.photoAssetIds) ? body.photoAssetIds.map(Number) : [NaN];
    if (photoIds && (!photoIds.every((n) => Number.isInteger(n) && n > 0) || new Set(photoIds).size !== photoIds.length)) {
        return json(400, { error: 'photoAssetIds must be different photos from your library.' });
    }

    const [post] = await db
        .select({
            id: scheduledPosts.id, status: scheduledPosts.status, platform: scheduledPosts.platform,
            caption: scheduledPosts.caption, crosspostGroupId: scheduledPosts.crosspostGroupId,
            assistantId: scheduledPosts.assistantId,
        })
        .from(scheduledPosts)
        .where(and(eq(scheduledPosts.id, postId), eq(scheduledPosts.organisationId, orgId)))
        .limit(1);
    if (!post) return json(404, { error: 'Post not found.' });

    // Every row of the cross-post that can carry a carousel and can still change.
    const group = post.crosspostGroupId
        ? await db.select({ id: scheduledPosts.id, status: scheduledPosts.status, platform: scheduledPosts.platform })
            .from(scheduledPosts)
            .where(and(
                eq(scheduledPosts.organisationId, orgId),
                or(eq(scheduledPosts.crosspostGroupId, post.crosspostGroupId), eq(scheduledPosts.id, post.id)),
            ))
        : [{ id: post.id, status: post.status, platform: post.platform }];
    const targets = group.filter((r) => carouselFormatFor(r.platform) && isMediaEditable(r.status));
    if (!targets.length) {
        const onCarouselPlatform = group.some((r) => carouselFormatFor(r.platform));
        return json(422, {
            error: onCarouselPlatform
                ? 'This post has already gone out, so it can’t become a carousel now.'
                : 'Carousels are made for Instagram, Threads, LinkedIn and Facebook. Add one of those to this post first.',
        });
    }

    const texts = carouselSlideTexts(String(post.caption ?? ''));
    if (!texts) {
        return json(422, { error: 'This post has no numbered list to turn into slides. A carousel needs at least 2 numbered items in the caption ("1. …", "2. …").' });
    }

    // One photo per numbered item. Read WHILE the words are written (both take seconds, and the 26 s limit
    // is shared); a photo that can't be used refuses the whole carousel before anything is drawn or charged.
    if (photoIds && texts.items.length > MAX_PHOTO_POINTS) {
        return json(422, { error: `A carousel with your photos takes up to ${MAX_PHOTO_POINTS} numbered points; this list has ${texts.items.length}. Shorten the list, or make it with branded slides.` });
    }
    if (photoIds && photoIds.length !== texts.items.length) {
        return json(422, { error: `This list has ${texts.items.length} numbered points, so pick ${texts.items.length} photos — one for each, in order (you picked ${photoIds.length}).` });
    }
    if (photoIds) {
        const problem = await cardPhotosProblem(db, orgId, photoIds);
        if (problem) return json(422, { error: problem });
    }

    if (!await hasTaskCapacity(db, orgId)) return json(402, { error: TASK_LIMIT_MESSAGE });

    // With photos the words get a shorter deadline and the photo reads the same one, whatever one slow file
    // does: photo slides take longer to draw and upload, and it all has to fit in 26 s (review of #1099).
    const copyDeadlineMs = photoIds
        ? Math.min(PHOTO_COPY_DEADLINE_MS, carouselCopyDeadlineMs(texts.items.length + 2))
        : carouselCopyDeadlineMs(texts.items.length + 2);
    const photosBy = Date.now() + copyDeadlineMs;
    const photosRead: Promise<{ ok: Array<{ src: string; assetId: number }> } | { error: unknown }> | null = photoIds
        ? Promise.race([
            mapWithConcurrency(photoIds, 5, async (id) => {
                // Past the deadline no queued read starts (the race below has already answered).
                if (Date.now() > photosBy) throw new Error('photo reads took too long');
                return { src: await loadCardPhoto(db, orgId, id), assetId: id };
            }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('photo reads took too long')), copyDeadlineMs).unref?.()),
        ]).then((ok) => ({ ok }), (error) => ({ error }))
        : null;

    const [kit, [org], copy, photoResult] = await Promise.all([
        resolveBrandKitForOrg(db, orgId, new Date()),
        db.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, orgId)).limit(1),
        // The model's deadline shrinks with the list (cover + items + close), so a slow answer plus every
        // render stays well inside the 26 s synchronous limit (review of #1070).
        writeCarouselCopy(String(post.caption ?? ''), texts, { workspaceId: orgId, userId, assistantId: post.assistantId ?? null },
            copyDeadlineMs, undefined, { closing }),
        photosRead,
    ]);
    let photos: Array<{ src: string; assetId: number }> | null = null;
    if (photoResult && 'error' in photoResult) {
        await waitForLateModelCost(copy.settled, startedAt);
        const err = photoResult.error;
        if (!(err instanceof CardPhotoError)) console.error('[make-carousel] photo read failed', { postId, message: err instanceof Error ? err.message : String(err) });
        return json(err instanceof CardPhotoError ? 422 : 502, {
            error: err instanceof CardPhotoError ? err.message : 'Your photos couldn’t be read just now, so nothing was changed. Please try again.',
        });
    }
    if (photoResult) photos = photoResult.ok;

    // A few at a time, not all at once and not one by one (review of #1070): each render holds a canvas
    // in memory, so a 20-slide list all in parallel is the one way this could run out — but one by one,
    // after a slow model answer, 15+ slides could pass 26 s. Seeded by the post id plus the slide's
    // place, so the cover and items alternate light/bold like consecutive posts do.
    const slidesToDraw = copy.slides;
    let assetIds: number[];
    try {
        // Slide 0 is the cover and slides 1…n the items (carousel-copy.ts); with photos, item i gets photo i-1.
        assetIds = await mapWithConcurrency(slidesToDraw, CARD_RENDER_CONCURRENCY, (_slide, i) => renderAndPersistBrandCard(db, {
            orgId, userId, headline: slidesToDraw[i].headline, subline: slidesToDraw[i].subline ?? null, kit, aspectRatio: CAROUSEL_ASPECT,
            seed: post.id + i, orgName: org?.name ?? null,
            photo: photos && i >= 1 && i <= photos.length ? photos[i - 1] : null,
        }));
    } catch (err) {
        console.error('[make-carousel] slide render failed', { postId, message: err instanceof Error ? err.message : String(err) });
        await waitForLateModelCost(copy.settled, startedAt);
        return json(502, { error: 'The slides couldn’t be made just now, so nothing was changed. Please try again.' });
    }

    // Slides and format in the same row update, per platform, so a row is never a carousel format
    // with one picture or a feed post with ten.
    const formats: Record<number, string> = {};
    for (const t of targets) {
        const formatKey = carouselFormatFor(t.platform)!;
        await writePostSlides(db, [t.id], assetIds, { formatKey });
        formats[t.id] = formatKey;
    }

    await recordCompletedWork(db, orgId, 'carousel', { ref: post.id, assistantId: post.assistantId ?? null });

    const slides = await resolvePostMediaList(db, assetIds);
    await waitForLateModelCost(copy.settled, startedAt);
    return json(200, {
        ok: true,
        slides: slides.map(s => ({ assetId: s.assetId, url: s.url, kind: s.kind })),
        postIds: targets.map((t) => t.id),
        formats,
        slideCount: assetIds.length,
        written: copy.written,
    });
});
