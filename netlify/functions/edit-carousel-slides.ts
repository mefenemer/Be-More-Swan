// netlify/functions/edit-carousel-slides.ts
// Change a carousel's slides as ONE new list: keep, move, remove, reword text slides, add text slides
// (FR#89, FR#91 — src/utils/carousel-slides.ts says why and what the list looks like).
//
// POST { postId, slides: [{ assetId, headline?, subline? } | { headline, subline? }], basedOn?: [assetId…] }
//   basedOn: the slides the caller's list was made from; refused unless the post still has exactly these.
//   → { ok, slides: [{ assetId, url, kind }], postIds, added, reworded, removed }
//   Auth: aura_session (requireTenant). The post must be this org's and its media still editable;
//   every assetId must be one of its slides NOW (a stale list is refused, never half-applied), or a
//   picture from this org's own My Content, added as it is (issue #133: the chat could not put a
//   carousel back after one photo replaced it). A video only where the format takes video.
//
// Callers: the post editor's "+ Text slide" (workspace.html) and the chat's `carousel_slides` card
// (disruptive-ui-registry.js), on the user's click. Removing and reordering without new words is the
// editor's own set-post-slides; this one is needed as soon as words change or a text slide is added.
//
// ── Which rows ────────────────────────────────────────────────────────────────────────────────────
// make-carousel puts ONE set of slides on every carousel row of a cross-post (Instagram, Threads,
// LinkedIn, Facebook) and none on X. So the new list goes on the rows of the same cross-post (same
// status, media editable — mediaTargetPostIds) that carry the SAME slides as this one, never on a
// sibling with its own picture.
//
// ── Words ─────────────────────────────────────────────────────────────────────────────────────────
// A reworded text slide is re-rendered IN PLACE (same asset row, new image), with the style it was drawn
// with — exactly what the editor's slide card editor does (edit-brand-card.ts), and refused the same way
// when a version of the post that shares the card has already gone out. A new text slide borrows the
// style of the nearest text slide (or the workspace's brand style) and the opposite light/bold variant
// of its neighbour, as consecutive slides alternate. No AI is used, so it costs no tasks, like the
// editor's own card edits.

import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { contentAssets, organisations, scheduledPosts, scheduledPostAssets } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { isMediaEditable } from '../../src/config/post-status';
import { mediaTargetPostIds } from '../../src/utils/crosspost-media';
import { writePostSlides } from '../../src/utils/post-slides';
import { resolvePostMediaList } from '../../src/utils/social-publish';
import { renderBrandCard, normalizeCardLayout, type CardVariant } from '../../src/lib/brand-card';
import { persistBufferToR2, r2IsConfigured, renderAndPersistBrandCard } from '../../src/lib/media-persist';
import { resolveBrandKitForOrg } from '../../src/lib/brand-extract-fetch';
import { resolveCardEditorKit, type BrandKit } from '../../src/utils/brand-kit';
import type { AspectRatio } from '../../src/lib/fal-gateway';
import { mapWithConcurrency, CARD_RENDER_CONCURRENCY } from '../../src/utils/carousel-copy';
import { loadCardPhoto, CardPhotoError } from '../../src/lib/card-photo';
import { postFormatSpec } from '../../src/config/post-formats';
import { checkSlideEdit, currentSlideFrom, slideEditEntriesFrom, type CurrentSlide, type LibraryPicture } from '../../src/utils/carousel-slides';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({
    statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

interface StoredCard { kind?: string; headline?: string; subline?: string; variant?: CardVariant; kit?: unknown; layout?: unknown; photoAssetId?: number }

const sameList = (a: unknown, b: readonly number[]) =>
    Array.isArray(a) && a.length === b.length && a.every((v, i) => Number(v) === b[i]);

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    let body: { postId?: unknown; slides?: unknown; basedOn?: unknown };
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON.' }); }
    const postId = Number(body.postId);
    if (!Number.isInteger(postId) || postId <= 0) return json(400, { error: 'postId required.' });
    const entries = slideEditEntriesFrom(body.slides);
    if (!entries) return json(400, { error: 'slides must be a list of slides.' });
    const basedOn = Array.isArray(body.basedOn) ? body.basedOn.map(Number).filter(Number.isInteger) : null;

    const [post] = await db
        .select({ id: scheduledPosts.id, status: scheduledPosts.status, contentAssetIds: scheduledPosts.contentAssetIds, formatKey: scheduledPosts.formatKey })
        .from(scheduledPosts)
        .where(and(eq(scheduledPosts.id, postId), eq(scheduledPosts.organisationId, orgId)))
        .limit(1);
    if (!post) return json(404, { error: 'Post not found.' });
    if (!isMediaEditable(post.status)) return json(409, { error: 'This post has already gone out, so its slides can’t be changed.' });

    // The slides in the order the publishers read them (the legacy array), each looked up through this
    // post's own junction rows — so an assetId can only ever name this post's media.
    const currentIds = (Array.isArray(post.contentAssetIds) ? post.contentAssetIds : []).map(Number).filter(Number.isInteger);
    const rows = currentIds.length
        ? await db
            .select({ id: contentAssets.id, assetType: contentAssets.assetType, provider: contentAssets.provider, prompt: contentAssets.prompt, renderParams: contentAssets.renderParams, aspectRatio: contentAssets.aspectRatio, libraryKeptAt: contentAssets.libraryKeptAt })
            .from(contentAssets)
            .innerJoin(scheduledPostAssets, eq(scheduledPostAssets.contentAssetId, contentAssets.id))
            .where(and(eq(scheduledPostAssets.scheduledPostId, postId), inArray(contentAssets.id, currentIds), eq(contentAssets.organisationId, orgId)))
        : [];
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const current: CurrentSlide[] = currentIds.filter((id) => rowById.has(id)).map((id) => currentSlideFrom(rowById.get(id)!));

    // Pictures the list adds from My Content (issue #133): read through THIS org only, never purged.
    const libraryIds = [...new Set(entries.map((e) => e.assetId).filter((id): id is number => id !== undefined && !rowById.has(id)))];
    const libraryRows = libraryIds.length
        ? await db
            .select({ id: contentAssets.id, assetType: contentAssets.assetType, provider: contentAssets.provider, name: contentAssets.name })
            .from(contentAssets)
            .where(and(inArray(contentAssets.id, libraryIds), eq(contentAssets.organisationId, orgId), isNull(contentAssets.purgedAt)))
        : [];
    const library = new Map<number, LibraryPicture>(libraryRows
        .filter((r) => ['image', 'video'].includes((r.assetType ?? '').toLowerCase()))
        .map((r) => [r.id, { assetId: r.id, kind: r.provider === 'brand_card' ? 'card' : ((r.assetType ?? '').toLowerCase() === 'video' ? 'video' : 'image'), name: r.name }]));

    // The format's own ceiling (an X post takes 4), not only the 20 every carousel shares (review of #1095).
    const spec = postFormatSpec(post.formatKey);
    const problem = checkSlideEdit(current, entries, { maxSlides: spec?.maxItems, basedOn, library, picturesOnly: spec?.media === 'image' });
    if (problem) return json(422, { error: problem });

    const currentById = new Map(current.map((s) => [s.assetId, s]));
    const rewords = entries.flatMap((e) => {
        if (e.assetId === undefined || (e.headline === undefined && e.subline === undefined)) return [];
        const now = currentById.get(e.assetId)!;
        const headline = e.headline ?? now.headline ?? '';
        const subline = e.subline !== undefined ? e.subline : (now.subline ?? '');
        return headline.trim() === (now.headline ?? '').trim() && subline.trim() === (now.subline ?? '').trim()
            ? [] : [{ assetId: e.assetId, headline, subline }];
    });
    const additions = entries.filter((e) => e.assetId === undefined).length;

    // A shared card re-rendered while another version of the post has gone out would change a live post's
    // image that nobody re-uploads (edit-brand-card.ts refuses it for the same reason).
    if (rewords.length) {
        const live = await db
            .select({ id: scheduledPosts.id })
            .from(scheduledPostAssets)
            .innerJoin(scheduledPosts, eq(scheduledPosts.id, scheduledPostAssets.scheduledPostId))
            .where(and(
                inArray(scheduledPostAssets.contentAssetId, rewords.map((r) => r.assetId)),
                eq(scheduledPosts.organisationId, orgId),
                ne(scheduledPosts.id, postId),
                inArray(scheduledPosts.status, ['publishing', 'published']),
            ))
            .limit(1);
        if (live.length) return json(409, { error: 'One of those slides is also on a version of the post that has already gone out, so its words can no longer be changed.' });
    }
    if ((rewords.length || additions) && !r2IsConfigured()) return json(503, { error: 'Media storage is not configured, so the slides cannot be saved.' });

    const [org] = rewords.length || additions
        ? await db.select({ name: organisations.name, brandKit: organisations.brandKit }).from(organisations).where(eq(organisations.id, orgId)).limit(1)
        : [];

    // Every image is rendered BEFORE anything is written, so a failed render leaves the post as it was.
    // Reworded cards: new image now, row updated after the renders all succeed.
    let rendered: Array<{ assetId: number; update: Partial<typeof contentAssets.$inferInsert> }> = [];
    try {
        // A few at a time (make-carousel's CARD_RENDER_CONCURRENCY): one by one, 20 slides could pass 26 s;
        // all at once, 20 canvases in memory.
        rendered = await mapWithConcurrency(rewords, CARD_RENDER_CONCURRENCY, async (r) => {
            const row = rowById.get(r.assetId)!;
            const stored = (row.renderParams ?? {}) as StoredCard;
            const { kit, orgName } = resolveCardEditorKit(stored.kit, org?.brandKit, org?.name);
            // FR#90: a photo slide is redrawn over its own photo (card-photo.ts), never turned into a plain card.
            const photoAssetId = Number.isInteger(stored.photoAssetId) && (stored.photoAssetId as number) > 0 ? stored.photoAssetId as number : null;
            const photo = photoAssetId ? await loadCardPhoto(db, orgId, photoAssetId) : null;
            const card = await renderBrandCard({
                headline: r.headline, subline: r.subline || null, kit,
                aspectRatio: (row.aspectRatio || '4:5') as AspectRatio,
                variant: stored.variant === 'bold' ? 'bold' : 'light',
                layout: normalizeCardLayout(stored.layout), orgName, photo,
            });
            const saved = await persistBufferToR2({ orgId, bytes: card.png, contentType: 'image/png', folder: 'brand-cards' });
            return {
                assetId: r.assetId,
                update: {
                    storageKey: saved.storageKey, fileSize: saved.fileSize, width: card.width, height: card.height,
                    name: `Brand card — ${card.headline.slice(0, 60)}`, prompt: card.headline,
                    renderParams: { kind: 'brand_card', headline: card.headline, ...(card.subline ? { subline: card.subline } : {}), variant: card.variant, kit, layout: card.layout, ...(photoAssetId ? { photoAssetId } : {}) },
                    // A human chose these words: the card stops being machine output the unused-card sweep may remove.
                    libraryKeptAt: row.libraryKeptAt ?? new Date(), retentionDeleteAfter: null, updatedAt: new Date(),
                } as Partial<typeof contentAssets.$inferInsert>,
            };
        });
    } catch (err) {
        if (err instanceof CardPhotoError) return json(422, { error: `A slide’s photo can’t be used any more: ${err.message}` });
        console.error('[edit-carousel-slides] reword render failed', { postId, message: err instanceof Error ? err.message : String(err) });
        return json(502, { error: 'The slides couldn’t be redrawn just now, so nothing was changed. Please try again.' });
    }

    // New text slides, styled like the nearest text slide around them.
    let fallbackKit: BrandKit | null = null;
    const newIds: number[] = [];
    try {
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (e.assetId !== undefined) { newIds.push(e.assetId); continue; }
            const near = nearestCard(entries, i, rowById);
            const stored = (near?.renderParams ?? {}) as StoredCard;
            // Its neighbour's stored kit when there is one (resolveCardEditorKit), else the brand style.
            const kit: BrandKit = stored.kit
                ? resolveCardEditorKit(stored.kit, org?.brandKit, org?.name).kit
                : (fallbackKit ??= await resolveBrandKitForOrg(db, orgId, new Date()));
            const orgName = org?.name ?? null;
            const prevVariant = i > 0 ? variantOf(entries[i - 1], rowById) : null;
            const id = await renderAndPersistBrandCard(db, {
                orgId, userId, headline: e.headline, subline: e.subline || null, kit,
                aspectRatio: ((near?.aspectRatio) || '4:5') as AspectRatio,
                variant: prevVariant === 'bold' ? 'light' : prevVariant === 'light' ? 'bold' : (stored.variant === 'bold' ? 'bold' : 'light'),
                layout: stored.layout, orgName, seed: postId + i,
            });
            newIds.push(id);
        }
    } catch (err) {
        console.error('[edit-carousel-slides] new slide render failed', { postId, message: err instanceof Error ? err.message : String(err) });
        return json(502, { error: 'The new slide couldn’t be made just now, so nothing was changed. Please try again.' });
    }

    for (const r of rendered) {
        await db.update(contentAssets).set(r.update).where(and(eq(contentAssets.id, r.assetId), eq(contentAssets.organisationId, orgId)));
    }
    if (newIds.length) {
        // Typed into the editor or approved on a chat card: the user's own, kept like an edited card.
        const added = newIds.filter((id) => !currentById.has(id));
        if (added.length) await db.update(contentAssets).set({ libraryKeptAt: new Date() }).where(and(inArray(contentAssets.id, added), eq(contentAssets.organisationId, orgId)));
    }

    // The rows of this cross-post that carry this same carousel (see the header).
    const group = await mediaTargetPostIds(db, { postId, orgId });
    const siblings = group.length > 1
        ? await db.select({ id: scheduledPosts.id, contentAssetIds: scheduledPosts.contentAssetIds })
            .from(scheduledPosts).where(and(inArray(scheduledPosts.id, group), eq(scheduledPosts.organisationId, orgId)))
        : [];
    const targetIds = [postId, ...siblings.filter((s) => s.id !== postId && sameList(s.contentAssetIds, currentIds)).map((s) => s.id)];
    await writePostSlides(db, targetIds, newIds);

    const slides = await resolvePostMediaList(db, newIds);
    return json(200, {
        ok: true,
        slides: slides.map((s) => ({ assetId: s.assetId, url: s.url, kind: s.kind })),
        postIds: targetIds,
        added: newIds.filter((id) => !currentById.has(id)).length,
        reworded: rendered.length,
        removed: current.filter((s) => !newIds.includes(s.assetId)).length,
    });
});

type Row = { renderParams: unknown; aspectRatio: string | null; provider: string | null };

/** The closest existing text slide to entry `i` in the new list (looking back first), for its style. */
function nearestCard(entries: ReturnType<typeof slideEditEntriesFrom> & object, i: number, rowById: Map<number, Row>): Row | null {
    for (let d = 1; d < entries.length; d++) {
        for (const j of [i - d, i + d]) {
            const id = entries[j]?.assetId;
            const row = id !== undefined ? rowById.get(id) : undefined;
            if (row && row.provider === 'brand_card') return row;
        }
    }
    return null;
}

function variantOf(entry: { assetId?: number }, rowById: Map<number, Row>): CardVariant | null {
    const row = entry.assetId !== undefined ? rowById.get(entry.assetId) : undefined;
    const v = (row?.renderParams as StoredCard | null)?.variant;
    return v === 'bold' || v === 'light' ? v : null;
}
