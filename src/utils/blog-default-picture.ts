// src/utils/blog-default-picture.ts — the blog's default feature image (FR#83).
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// A customer asked (support #TK-13) for one feature image used automatically on every article, instead
// of choosing one in Blog Studio each time. Most of their articles had none, so readers saw the plain
// placeholder plate on the blog, in social previews and in The Swan Index.
//
// ── The rule ─────────────────────────────────────────────────────────────────────────────────────
//   1. an article's OWN feature image always wins — the default never overrides a choice;
//   2. otherwise the default is the article's banner, stamped into published_payload.featureImage
//      with `isDefault: true` (blog-publish.ts buildPublishedPayload), so every reader surface (widget,
//      /b/ page, hosted /blog, social preview, syndication) shows it with no change of their own;
//   3. changing or clearing the default rebuilds the live copy of every published article without a
//      picture of its own (blog-publish.ts refreshLivePostsWithoutOwnPicture), so the blog follows at once.
//
// The list thumbnail is the one place the default ranks BELOW the article body's first picture
// (blog-card-image.ts pickCardImage): a blog index of identical thumbnails reads as one article repeated.
//
// Stored in blog_settings (db/z-blog-default-feature-image.sql), not declared in db/schema.ts and read
// raw behind try/catch: before that SQL runs, everything behaves exactly as it did (no default).
//
// Set from Blog setup ▸ "Default feature image" and from the chat card (chat-blog-default-picture.ts),
// both through netlify/functions/blog-default-picture.ts.

import { sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';

type Db = ReturnType<typeof getDb>;

export interface BlogDefaultPicture {
    assetId: number;
    name: string;
    /** A freshly resolved display URL (presigned R2 / external). Null when it can't be resolved. */
    url: string | null;
}

const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] })?.rows ?? [])) as T[];

/** The default picture's asset id, or null. Never throws: no table yet = no default. */
export async function getBlogDefaultPictureId(db: Db, organisationId: number): Promise<number | null> {
    try {
        const rows = rowsOf<{ id: number | null }>(await (db as any).execute(sql`
            SELECT s.default_feature_asset_id AS id
              FROM blog_settings s
              JOIN content_assets a ON a.id = s.default_feature_asset_id
             WHERE s.organisation_id = ${organisationId}
               AND a.organisation_id = ${organisationId}
               AND a.asset_type = 'image'
               AND a.purged_at IS NULL
             LIMIT 1`));
        const id = Number(rows[0]?.id);
        return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
        return null;
    }
}

/** The default picture with its name and a display URL, for Blog setup, Blog Studio and the chat. */
export async function loadBlogDefaultPicture(db: Db, organisationId: number): Promise<BlogDefaultPicture | null> {
    const id = await getBlogDefaultPictureId(db, organisationId);
    if (!id) return null;
    try {
        const rows = rowsOf<{ id: number; name: string | null; storage_url: string | null; storage_key: string | null; external_url: string | null }>(
            await (db as any).execute(sql`
                SELECT id, name, storage_url, storage_key, external_url FROM content_assets
                 WHERE id = ${id} AND organisation_id = ${organisationId} LIMIT 1`));
        const a = rows[0];
        if (!a) return null;
        const { resolveAssetDisplayUrl } = await import('./social-publish');
        const url = await resolveAssetDisplayUrl({ assetType: 'image', storageUrl: a.storage_url, storageKey: a.storage_key, externalUrl: a.external_url })
            .catch(() => null);
        return { assetId: Number(a.id), name: a.name || 'Picture', url: url || null };
    } catch {
        return null;
    }
}

export type SetDefaultResult =
    | { ok: true; assetId: number | null }
    | { ok: false; status: number; error: string };

/** Check a proposed default. Pure given the asset row (tests call it directly). */
export function checkDefaultPictureAsset(asset: { assetType: string | null } | null | undefined): string | null {
    if (!asset) return 'That picture isn’t in your library (My Content).';
    if (asset.assetType !== 'image') return 'The default feature image must be a picture, not a video or audio.';
    return null;
}

/**
 * Save (assetId) or clear (null) the default. Only writes — the caller rebuilds the live articles
 * (blog-publish.ts refreshLivePostsWithoutOwnPicture), so this module never imports the publisher.
 */
export async function setBlogDefaultPicture(db: Db, organisationId: number, assetId: number | null, userId: number | null): Promise<SetDefaultResult> {
    if (assetId !== null) {
        if (!Number.isInteger(assetId) || assetId <= 0) return { ok: false, status: 400, error: 'Choose a picture.' };
        const rows = rowsOf<{ asset_type: string | null }>(await (db as any).execute(sql`
            SELECT asset_type FROM content_assets WHERE id = ${assetId} AND organisation_id = ${organisationId} LIMIT 1`));
        const problem = checkDefaultPictureAsset(rows[0] ? { assetType: rows[0].asset_type } : null);
        if (problem) return { ok: false, status: rows[0] ? 400 : 404, error: problem };
    }
    try {
        await (db as any).execute(sql`
            INSERT INTO blog_settings (organisation_id, default_feature_asset_id, updated_by, updated_at)
            VALUES (${organisationId}, ${assetId}, ${userId}, now())
            ON CONFLICT (organisation_id) DO UPDATE
               SET default_feature_asset_id = EXCLUDED.default_feature_asset_id,
                   updated_by = EXCLUDED.updated_by, updated_at = now()`);
    } catch (err) {
        console.error('[blog-default-picture] could not save (is db/z-blog-default-feature-image.sql applied?)', err);
        return { ok: false, status: 503, error: 'The default feature image can’t be saved just now. Please try again later.' };
    }
    // The default is in use on every article without its own picture, so it must never be cleared out of
    // My Content by retention (content-retention.ts only spares files marked Keep). Same write as Keep.
    if (assetId !== null) {
        try {
            await (db as any).execute(sql`
                UPDATE content_assets SET library_kept_at = coalesce(library_kept_at, now()), retention_delete_after = NULL, updated_at = now()
                 WHERE id = ${assetId} AND organisation_id = ${organisationId}`);
        } catch (err) {
            console.warn('[blog-default-picture] could not mark the default picture Keep (non-fatal)', err);
        }
    }
    return { ok: true, assetId };
}

/** How many articles show the default: not archived/rejected, no picture of their own. */
export async function countArticlesWithoutOwnPicture(db: Db, organisationId: number): Promise<{ articles: number; published: number }> {
    try {
        const rows = rowsOf<{ articles: number; published: number }>(await (db as any).execute(sql`
            SELECT count(*)::int AS articles, count(*) FILTER (WHERE status = 'published')::int AS published
              FROM blog_posts
             WHERE organisation_id = ${organisationId} AND feature_asset_id IS NULL
               AND status NOT IN ('archived', 'rejected')`));
        return { articles: Number(rows[0]?.articles) || 0, published: Number(rows[0]?.published) || 0 };
    } catch {
        return { articles: 0, published: 0 };
    }
}

/** One line for the Blog Writer chat's snapshot. Pure. */
export function renderBlogDefaultPictureForChat(pic: { assetId: number; name: string } | null, counts: { articles: number; published: number }): string {
    const without = `${counts.articles} article${counts.articles === 1 ? '' : 's'} (${counts.published} live) have no feature image of their own`;
    return pic
        ? `BLOG DEFAULT FEATURE IMAGE: picture #${pic.assetId} "${pic.name}" — used as the banner on every article without its own feature image; ${without}.`
        : `BLOG DEFAULT FEATURE IMAGE: none set — articles without their own feature image show a plain placeholder; ${without}.`;
}
