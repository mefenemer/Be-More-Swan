// src/lib/card-photo.ts — one of the workspace's own photos, read for drawing words over it (FR#90).
//
// "Make it a carousel" with the user's own photos (owner FR#90, 2026-12-10): each numbered point's slide is
// one of their My Content photos with the point's headline and supporting line drawn over it, by the same
// renderer as the branded slides (renderBrandCard's `photo`). The photo's asset id is kept in the card's
// render_params (`photoAssetId`) so a later reword (edit-brand-card, edit-carousel-slides) draws over the
// same photo again instead of dropping it.
//
// satori/resvg draw PNG, JPEG and GIF (inlineLogo says the same); there is no image converter in the
// bundle, so other formats (WebP, HEIC) are refused with words the user can act on, never drawn blank.

import { and, eq, inArray } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { contentAssets } from '../../db/schema';
import { presignR2Get } from '../utils/social-publish';
import { safeFetchBinary, SafeFetchError } from '../utils/safe-fetch';

type Db = ReturnType<typeof getDb>;

/** What the renderer can draw. */
export const CARD_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/gif'] as const;
/** Bigger photos are refused rather than decoded: several are drawn at once inside a 26 s, 1 GB function. */
export const CARD_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
/**
 * The most numbered points a photo carousel takes (review of #1099). A photo slide decodes a full photo and
 * uploads a ~2 MB PNG; with the cover and closing slide that is 12 slides, three render waves, inside 26 s.
 */
export const MAX_PHOTO_POINTS = 10;
const FETCH_TIMEOUT_MS = 8_000;

type PhotoRow = { assetType?: string | null; mimeType?: string | null; name?: string | null; storageKey?: string | null; externalUrl?: string | null; purgedAt?: unknown; status?: string | null };
const photoColumns = {
    id: contentAssets.id, assetType: contentAssets.assetType, mimeType: contentAssets.mimeType, name: contentAssets.name,
    storageKey: contentAssets.storageKey, externalUrl: contentAssets.externalUrl, purgedAt: contentAssets.purgedAt, status: contentAssets.status,
};

/** A photo row's mime type, guessed from its name when the row has none. Pure. */
export function cardPhotoMime(row: { mimeType?: string | null; name?: string | null; storageKey?: string | null }): string | null {
    const m = String(row.mimeType ?? '').toLowerCase().split(';')[0].trim();
    if (m) return m === 'image/jpg' ? 'image/jpeg' : m;
    const name = `${row.name ?? ''} ${row.storageKey ?? ''}`.toLowerCase();
    if (/\.jpe?g\b/.test(name)) return 'image/jpeg';
    if (/\.png\b/.test(name)) return 'image/png';
    if (/\.gif\b/.test(name)) return 'image/gif';
    return null;
}

/** Why a library row can't be a photo slide, or null when it can. Pure. */
export function cardPhotoProblem(row: PhotoRow | undefined): string | null {
    if (!row) return 'One of those photos isn’t in your library any more.';
    if (String(row.assetType ?? '').toLowerCase() !== 'image') return 'Only photos can be carousel slides here, not videos.';
    if (row.purgedAt) return 'One of those photos has been deleted from your library.';
    // Refused files never become slides (review of #1099) — media-picker and media-resolver skip them too.
    if (row.status === 'rejected') return `“${String(row.name ?? 'One of those photos').slice(0, 60)}” was turned down, so it can’t be a slide.`;
    if (!row.storageKey && !row.externalUrl) return 'One of those photos has no file any more.';
    const mime = cardPhotoMime(row);
    if (!mime || !(CARD_PHOTO_MIMES as readonly string[]).includes(mime)) {
        return `“${String(row.name ?? 'One of those photos').slice(0, 60)}” is a ${mime ? mime.replace('image/', '').toUpperCase() : 'file type'} the slides can’t use. Pick JPG or PNG photos.`;
    }
    return null;
}

/**
 * The photo as a data URI for renderBrandCard, read through THIS workspace's own row. Throws with words
 * for the user when it can't be used; the callers turn that into a refusal before anything is written.
 */
export async function loadCardPhoto(db: Db, orgId: number, assetId: number): Promise<string> {
    const [row] = await db
        .select(photoColumns)
        .from(contentAssets)
        .where(and(eq(contentAssets.id, assetId), eq(contentAssets.organisationId, orgId)))
        .limit(1);
    const problem = cardPhotoProblem(row);
    if (problem) throw new CardPhotoError(problem);
    // Our own R2 file through a signed URL; anything else is a URL a member typed, so it goes through the
    // guarded fetch (no private addresses, checked redirects, a byte cap while reading) — review of #1099.
    const url = row.storageKey ? await presignR2Get(row.storageKey, 600) : String(row.externalUrl);
    let bytes: Buffer;
    try {
        const res = await safeFetchBinary(url, { maxBytes: CARD_PHOTO_MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
        bytes = Buffer.from(res.bytes);
    } catch (err) {
        if (err instanceof SafeFetchError && err.reason === 'too_large') throw new CardPhotoError(`“${String(row.name).slice(0, 60)}” is too large to use as a slide (over 8 MB).`);
        throw new CardPhotoError('One of those photos couldn’t be read just now. Please try again.');
    }
    if (bytes.length > CARD_PHOTO_MAX_BYTES) throw new CardPhotoError(`“${String(row.name).slice(0, 60)}” is too large to use as a slide (over 8 MB).`);
    return `data:${cardPhotoMime(row)};base64,${bytes.toString('base64')}`;
}

/**
 * Every picked photo checked in ONE read, before a task is asked for or the model is called (review of #1099):
 * the sentence for the first that can't be used, or null when all can.
 */
export async function cardPhotosProblem(db: Db, orgId: number, assetIds: number[]): Promise<string | null> {
    if (!assetIds.length) return null;
    const rows = await db.select(photoColumns).from(contentAssets)
        .where(and(inArray(contentAssets.id, assetIds), eq(contentAssets.organisationId, orgId)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of assetIds) {
        const problem = cardPhotoProblem(byId.get(id));
        if (problem) return problem;
    }
    return null;
}

/** A photo that can't be used, with the sentence to show. */
export class CardPhotoError extends Error {}
