// src/utils/post-slides.ts
// Write a post's slides — the ordered media list — in the one way every caller must: the junction
// table (scheduled_post_assets, read by newer queries) AND the legacy contentAssetIds array (read by
// every publisher), together. Writing one without the other publishes something different from what
// the editor shows.
//
// Used by set-post-slides.ts (the editor's add / remove / reorder) and make-carousel.ts (a list post
// turned into brand-card slides). Callers check ownership, status and asset validity first.

import { inArray } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { scheduledPosts, scheduledPostAssets } from '../../db/schema';
import { MEDIA_PENDING_STATUSES } from '../config/post-status';

type Db = ReturnType<typeof getDb>;

/**
 * Make `assetIds`, in this order, the slides of every post in `postIds`. `extra` is merged into the
 * same scheduled_posts update (make-carousel sets the carousel format here, so slides and format
 * never disagree even for a moment).
 */
export async function writePostSlides(
    db: Db,
    postIds: readonly number[],
    assetIds: readonly number[],
    extra: Partial<typeof scheduledPosts.$inferInsert> = {},
): Promise<void> {
    if (!postIds.length) return;
    const ids = [...postIds];
    await db.delete(scheduledPostAssets).where(inArray(scheduledPostAssets.scheduledPostId, ids));
    if (assetIds.length) {
        await db.insert(scheduledPostAssets)
            .values(ids.flatMap(id => assetIds.map((contentAssetId, position) => ({ scheduledPostId: id, contentAssetId, position }))))
            .onConflictDoNothing();
    }
    await db.update(scheduledPosts)
        .set({
            ...extra,
            contentAssetIds: [...assetIds],
            // Re-attaching media clears the "this post's media was deleted" flag, same as
            // attach-draft-media does.
            ...(assetIds.length ? { mediaMissing: false, mediaMissingNote: null } : {}),
            updatedAt: new Date(),
        })
        .where(inArray(scheduledPosts.id, ids));
}

// ── Borrowing a sibling's slides (prod #131) ─────────────────────────────────────────────────────
// A cross-post whose Instagram / LinkedIn rows became a carousel left its Facebook row with one
// picture, because Facebook had no format that takes several. Switching that row to a multi-item
// format (Facebook's Multi-photo post) with one picture on it would just open on "needs 2 photos".
// The user's intent is plain — the same slides, here too — so the switch takes the slides of a
// sibling that already carries a full set. Pure: the caller loads the rows and writes the result.

/**
 * A sibling whose slides may be copied: one that has NOT gone out yet but still might
 * (MEDIA_PENDING_STATUSES). A published sibling's slides are on the 30-day retention clock
 * (markPostMediaPosted) and may already be purged, so they are never lent (review of #1123):
 * "Make it a carousel" on the row itself is the way there.
 */
export const canLendSlides = (status: string) => (MEDIA_PENDING_STATUSES as readonly string[]).includes(status);

export interface SlideSibling {
    id: number;
    status: string;
    assetIds: number[];
}

/**
 * The slides a row switching to a multi-item format should take, or null to leave its media alone.
 * Only when the row has fewer items than the format needs; only from a sibling of the same cross-post
 * that has not gone out yet (canLendSlides) whose slides fit the format (count, and kind where the
 * format is images only).
 */
export function slidesToBorrow(
    row: { id: number; assetIds: number[] },
    spec: { minItems: number; maxItems: number; media: string },
    siblings: readonly SlideSibling[],
    kindOf: (assetId: number) => string | undefined,
    usable: (status: string) => boolean,
): number[] | null {
    if (spec.maxItems < 2 || spec.minItems < 2) return null;
    if (row.assetIds.length >= spec.minItems) return null;
    const fits = (ids: number[]) => ids.length >= spec.minItems && ids.length <= spec.maxItems
        && (spec.media !== 'image' || ids.every((id) => { const k = kindOf(id)?.toLowerCase(); return !k || k === 'image'; }));
    const donor = siblings
        .filter((s) => s.id !== row.id && usable(s.status) && fits(s.assetIds))
        .sort((a, b) => b.assetIds.length - a.assetIds.length || a.id - b.id)[0];
    return donor ? [...donor.assetIds] : null;
}
