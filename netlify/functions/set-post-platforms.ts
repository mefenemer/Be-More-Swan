// netlify/functions/set-post-platforms.ts
// Change where a draft goes out — and what it goes out AS — from the post editor.
//
// POST { postId, destinations: [{ platform, formatKey }] }
//   → { anchorId, posts: [{ id, platform, formatKey }] }
// POST { postId, platforms: ['instagram','linkedin'] }        (older shape, still honoured)
//   Auth: aura_session (requireTenant). Every row touched must belong to the caller's org.
//
// ── Why this is not a checkbox ──────────────────────────────────────────────────────────────────
// A "post" that goes to three destinations is THREE scheduled_posts rows sharing a
// crosspost_group_id — each with its own caption, format, media and overlays, because each
// platform's rules differ. So ticking LinkedIn genuinely has to CREATE a row (seeded from the one
// you are editing), and unticking it has to DELETE one. There is no field to toggle.
//
// ── Keyed by destination, not by platform ───────────────────────────────────────────────────────
// The sibling map used to be `platform → row`, which silently made a platform's format un-choosable:
// a post could hold at most one Instagram row, so "a Reel AND a carousel" was inexpressible and the
// format was always whatever the media routed to. Siblings are now keyed by (platform, formatKey)
// via destinationKey(), so the same platform can appear twice with different formats and each is its
// own row with its own media.
//
// The legacy `platforms` shape keeps working and keeps meaning what it meant. It is mapped through
// parseDestinations with `existingFormatFor`, so naming a platform whose row already declares a
// format REUSES that format — otherwise an old-shape request would read as a different destination
// and delete a declared Reel to replace it with a format-less row.
//
// ── What it refuses to do ───────────────────────────────────────────────────────────────────────
// Only rows still being worked on ('draft', 'pending_approval', 'in_review') are ever created or
// destroyed. Unticking a platform whose post is already approved, scheduled or published does NOT
// delete it — that post is a commitment, and silently removing it from the editor's platform picker
// would be a way to lose scheduled work with no warning and no undo. Those platforms are reported
// back as `locked` so the editor can show them as unchangeable rather than pretend the change stuck.
//
// A SETTLED row (published, rejected, cancelled…) is not a destination at all any more: the editor
// does not list it, so its absence from a request means nothing, and it is neither deleted nor
// reported. Prod #116 — a LinkedIn Document published weeks earlier blocked every later change to
// the post with "already scheduled, so it stays". See src/utils/platform-change.ts.

import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { contentAssets, scheduledPosts, scheduledPostAssets } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { collectPostAssetIds, releaseAssets } from '../../src/utils/release-post-media';
import { platformFormat } from '../../src/config/platform-formats';
import { postFormatSpec } from '../../src/config/post-formats';
import { parseDestinations, destinationKey, canonicalPlatform, legacyPostFormat } from '../../src/utils/post-destinations';
import { MUTABLE, planRemovals, countsAsExisting, lockedNote } from '../../src/utils/platform-change';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({
    statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { userId, organisationId: orgId } = ctx;

    let body: { postId?: number; platforms?: unknown; destinations?: unknown };
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON.' }); }

    const postId = Number(body.postId);
    if (!Number.isInteger(postId)) return json(400, { error: 'postId required.' });

    const [anchor] = await db.select().from(scheduledPosts)
        .where(and(eq(scheduledPosts.id, postId), eq(scheduledPosts.organisationId, orgId)))
        .limit(1);
    if (!anchor) return json(404, { error: 'Post not found.' });

    // The whole sibling set. A post that has never been cross-posted has no group id, so it is its
    // own group of one — and gains a group id the moment a second destination is added.
    const groupId = anchor.crosspostGroupId;
    const siblings = groupId
        ? await db.select().from(scheduledPosts)
            .where(and(eq(scheduledPosts.crosspostGroupId, groupId), eq(scheduledPosts.organisationId, orgId)))
        : [anchor];

    // Read AFTER the siblings are known, because the legacy `platforms` shape needs them: a platform
    // named without a format inherits the format its existing row already declares.
    const formatOnPlatform = (p: string) =>
        siblings.find(s => s.platform && canonicalPlatform(s.platform) === canonicalPlatform(p))?.formatKey ?? null;
    const parsed = parseDestinations(body as any, formatOnPlatform);
    if (parsed.error) return json(422, { error: parsed.error });
    const wanted = parsed.destinations;
    const wantedKeys = new Set(wanted.map(destinationKey));

    const byDestination = new Map(
        siblings
            .filter(s => countsAsExisting(s))
            .map(s => [destinationKey({ platform: s.platform!, formatKey: s.formatKey ?? null }), s]),
    );
    const locked: string[] = [];
    const lockedRows: { label: string; status: string }[] = [];
    /** How a destination reads in a message: "Instagram" or, once declared, "Instagram Reel". */
    const destLabel = (platform: string, formatKey: string | null) => {
        const base = platformFormat(canonicalPlatform(platform)).label;
        const spec = formatKey ? postFormatSpec(formatKey) : null;
        return spec ? `${base} ${spec.label}` : base;
    };

    // ── Remove ──────────────────────────────────────────────────────────────────────────────────
    const plan = planRemovals(siblings, wantedKeys, destinationKey);
    const lock = (s: { platform: string | null; formatKey: string | null; status: string }) => {
        const label = destLabel(s.platform!, s.formatKey ?? null);
        locked.push(label);
        lockedRows.push({ label, status: s.status });
    };
    for (const s of plan.locked) lock(s);
    let deletable = plan.deletable;
    // Media of the rows about to go. Collected BEFORE the delete because scheduled_post_assets is
    // destroyed with them (explicitly on the next line, and by cascade anyway), and afterwards there
    // is no way left to discover which assets they held. Released at the very END of this handler —
    // see the release step below for why it cannot happen here.
    const deletedPostIds = deletable.map(s => s.id);
    let orphanedAssetIds: number[] = [];
    if (deletedPostIds.length) {
        try {
            orphanedAssetIds = await collectPostAssetIds(db, deletedPostIds);
        } catch (err) {
            console.error('[set-post-platforms] could not collect media of removed siblings (their R2 objects may leak):', err);
        }
    }

    if (deletable.length) {
        const ids = deletable.map(s => s.id);
        // The status is re-checked IN the delete. A row approved in another tab between the read above
        // and this line is now a commitment (and may already be on its way out); it is kept and
        // reported, never destroyed. Its assets are only deleted for rows that actually went.
        const gone = await db.delete(scheduledPosts)
            .where(and(inArray(scheduledPosts.id, ids), inArray(scheduledPosts.status, MUTABLE)))
            .returning({ id: scheduledPosts.id });
        const goneIds = new Set(gone.map(r => r.id));
        for (const s of deletable) if (!goneIds.has(s.id)) lock({ ...s, status: 'scheduled' });
        deletable = deletable.filter(s => goneIds.has(s.id));
        if (goneIds.size) {
            await db.delete(scheduledPostAssets).where(inArray(scheduledPostAssets.scheduledPostId, [...goneIds]));
        }
    }

    // ── Add ─────────────────────────────────────────────────────────────────────────────────────
    // A new sibling is a COPY of the post being edited: same words, same media, same design. That is
    // what "also post this to LinkedIn" means — starting it blank would throw away the work the user
    // did before they decided to cross-post.
    const toAdd = wanted.filter(d => !byDestination.has(destinationKey(d)));
    const survivors = siblings.filter(s =>
        s.platform && wantedKeys.has(destinationKey({ platform: s.platform, formatKey: s.formatKey ?? null })));
    const willSpanMany = survivors.length + toAdd.length > 1;
    const sharedGroupId = groupId ?? (willSpanMany ? randomUUID() : null);

    // ── What a new sibling inherits when the anchor has TEXT ON ITS PICTURE ─────────────────────
    // The anchor's overlay design is flattened into a NEW asset the moment the reviewer finishes
    // editing it, and that flattened asset becomes the anchor's attachment. Copying it verbatim gave
    // the new platform an image with the words already burnt in AND the same design as an editable
    // layer — the text showed twice on the new tab, and it would have PUBLISHED twice, because the
    // sibling's own bake at approval had no base pin and so composited on top of the baked pixels.
    //
    // So the copy takes the CLEAN original (overlay_base_asset_id) plus the pin itself. The new row
    // is then in exactly the state the anchor was in before it baked: clean picture, editable design,
    // and a pin telling its own bake what to composite onto.
    const anchorBaseAssetId = anchor.overlayBaseAssetId ?? null;
    const anchorAssetIds = Array.isArray(anchor.contentAssetIds) ? anchor.contentAssetIds as number[] : [];
    const copyAssetIds = (anchorBaseAssetId != null && anchorAssetIds.length === 1 && anchorAssetIds[0] !== anchorBaseAssetId)
        ? [anchorBaseAssetId]
        : anchorAssetIds;

    // ── …and only the media the NEW format can carry ────────────────────────────────────────────
    // "Change platform & format" from a Reel to an image Feed post used to copy the Reel's VIDEO
    // onto the new row, which then opened straight into "A Feed post can't carry this — Reel would
    // take it". Choosing an image format is the user saying what they want; the video is dropped
    // for that row (it stays on any sibling that keeps it) and the media step asks for a picture.
    const kindById = new Map<number, string>();
    if (copyAssetIds.length) {
        const rows = await db.select({ id: contentAssets.id, assetType: contentAssets.assetType })
            .from(contentAssets).where(inArray(contentAssets.id, copyAssetIds));
        for (const r of rows) kindById.set(r.id, r.assetType);
    }
    const mediaFor = (formatKey: string | null): number[] => {
        const spec = formatKey ? postFormatSpec(formatKey) : null;
        if (!spec) return copyAssetIds; // no declared format ⇒ derived from the media, keep it
        if (spec.media === 'none') return [];
        let ids = copyAssetIds;
        if (spec.media === 'image' || spec.media === 'video') {
            // An asset whose kind we can't read is kept — dropping a user's media on a guess is worse.
            ids = ids.filter(id => { const k = kindById.get(id); return !k || k === spec.media; });
        }
        return spec.maxItems > 0 ? ids.slice(0, spec.maxItems) : ids;
    };

    for (const dest of toAdd) {
        const platform = dest.platform;
        const destAssetIds = mediaFor(dest.formatKey ?? null);
        // Text-on-picture design and the soundtrack belong to the media they were made on: if that
        // media didn't come across, neither do they.
        const keptMedia = destAssetIds.length === copyAssetIds.length;
        // The format comes from the DESTINATION, never from the anchor. Copying the anchor's key
        // would put an ig_reel on a LinkedIn row — a format that platform does not have — which is
        // why this used to be hardcoded to null. Null is still right when the caller named no
        // format: it means "derive it from the media", which is what the old shape asked for.
        const [made] = await db.insert(scheduledPosts).values({
            userId,
            organisationId: orgId,
            assistantId: anchor.assistantId,
            platform,
            postFormat: dest.formatKey
                ? legacyPostFormat(dest, destAssetIds.length > 0)
                : (anchor.postFormat ?? platformFormat(canonicalPlatform(platform)).defaultPostFormat),
            formatKey: dest.formatKey,
            publishDate: anchor.publishDate,
            caption: anchor.caption,
            hashtags: anchor.hashtags,
            contentAssetIds: destAssetIds,
            imageOverlays: keptMedia ? anchor.imageOverlays : null,
            overlayBaseAssetId: keptMedia ? anchorBaseAssetId : null,
            audioOverlays: keptMedia ? anchor.audioOverlays : null,
            status: anchor.status,
            triggerType: anchor.triggerType ?? 'manual',
            isAutonomous: false,
            ownerId: anchor.ownerId ?? userId,
            ownerLabel: anchor.ownerLabel,
            generatedAt: anchor.generatedAt ?? new Date(),
            crosspostGroupId: sharedGroupId,
        }).returning({ id: scheduledPosts.id });

        // Mirror the junction rows too — scheduled_post_assets is the source of truth for newer
        // queries, and a sibling with media in the legacy column but no junction rows renders
        // correctly in the editor and then resolves nothing at publish time.
        const assetIds = destAssetIds;
        if (assetIds.length) {
            await db.insert(scheduledPostAssets)
                .values(assetIds.map((contentAssetId, position) => ({
                    scheduledPostId: made.id, contentAssetId, position,
                })))
                .onConflictDoNothing();
        }
    }

    // Keep the surviving rows in the same group — including the anchor, which may have had no group
    // id until this call added a second platform.
    if (sharedGroupId && sharedGroupId !== groupId) {
        const ids = survivors.map(s => s.id);
        if (ids.length) {
            await db.update(scheduledPosts)
                .set({ crosspostGroupId: sharedGroupId, updatedAt: new Date() })
                .where(inArray(scheduledPosts.id, ids));
        }
    }

    // ── Release the media of the rows we removed ────────────────────────────────────────────────
    // Deliberately the LAST thing this handler does, and deliberately not releasePostMedia().
    //
    // Unticking a platform normally takes away a row whose picture the other siblings still use, and
    // releaseAssets skips anything a surviving post references — so in the common case this releases
    // nothing, which is correct. What it does catch is media only the removed row held: save-post-
    // overlays bakes its flattened image as a NEW asset attached to that ONE post, so deleting the
    // sibling used to strand those bytes in R2 forever.
    //
    // It has to run here rather than next to the delete because the additions above COPY the anchor's
    // contentAssetIds. Released before they exist, a shared asset would look unreferenced and get a
    // 7-day purge clock while a live post depended on it — deleting the user's picture out from under
    // a scheduled post, which is worse than the leak. By now the new rows are in place and count as
    // surviving references. The deleted posts are already gone, so no exclusion list is needed.
    //
    // Best-effort and logged, never swallowed: the platform change is already committed and must
    // stand, but a silent catch is exactly how this class of bug stayed invisible for so long.
    if (orphanedAssetIds.length) {
        try {
            const released = await releaseAssets(db, orphanedAssetIds);
            if (released) console.log(`[set-post-platforms] released ${released} asset(s) held only by removed sibling(s)`);
        } catch (err) {
            console.error('[set-post-platforms] media release failed (platform change still stands):', err);
        }
    }

    const cols = { id: scheduledPosts.id, platform: scheduledPosts.platform, formatKey: scheduledPosts.formatKey };
    const finalRows = sharedGroupId
        ? await db.select(cols)
            .from(scheduledPosts)
            .where(and(eq(scheduledPosts.crosspostGroupId, sharedGroupId), eq(scheduledPosts.organisationId, orgId)))
        : await db.select(cols)
            .from(scheduledPosts)
            .where(and(eq(scheduledPosts.id, postId), eq(scheduledPosts.organisationId, orgId)));

    // The anchor may itself have been deleted (the user unticked the platform they were looking at),
    // so tell the client which post to open now rather than leaving it pointing at a dead id.
    const anchorStillThere = finalRows.some(r => r.id === postId);
    return json(200, {
        ok: true,
        anchorId: anchorStillThere ? postId : (finalRows[0]?.id ?? null),
        posts: finalRows,
        ...(locked.length ? { locked, lockedNote: lockedNote(lockedRows) } : {}),
    });
});
