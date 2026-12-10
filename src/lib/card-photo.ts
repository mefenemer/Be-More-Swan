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

import { and, eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { contentAssets } from '../../db/schema';
import { presignR2Get } from '../utils/social-publish';

type Db = ReturnType<typeof getDb>;

/** What the renderer can draw. */
export const CARD_PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/gif'] as const;
/** Bigger photos are refused rather than decoded: several are drawn at once inside a 26 s, 1 GB function. */
export const CARD_PHOTO_MAX_BYTES = 12 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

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
export function cardPhotoProblem(row: { assetType?: string | null; mimeType?: string | null; name?: string | null; storageKey?: string | null; externalUrl?: string | null; purgedAt?: unknown } | undefined): string | null {
    if (!row) return 'One of those photos isn’t in your library any more.';
    if (String(row.assetType ?? '').toLowerCase() !== 'image') return 'Only photos can be carousel slides here, not videos.';
    if (row.purgedAt) return 'One of those photos has been deleted from your library.';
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
        .select({
            id: contentAssets.id, assetType: contentAssets.assetType, mimeType: contentAssets.mimeType, name: contentAssets.name,
            storageKey: contentAssets.storageKey, externalUrl: contentAssets.externalUrl, purgedAt: contentAssets.purgedAt,
        })
        .from(contentAssets)
        .where(and(eq(contentAssets.id, assetId), eq(contentAssets.organisationId, orgId)))
        .limit(1);
    const problem = cardPhotoProblem(row);
    if (problem) throw new CardPhotoError(problem);
    const url = row.storageKey ? await presignR2Get(row.storageKey, 600) : String(row.externalUrl);
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new CardPhotoError('One of those photos couldn’t be read just now. Please try again.');
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > CARD_PHOTO_MAX_BYTES) throw new CardPhotoError(`“${String(row.name).slice(0, 60)}” is too large to use as a slide (over 12 MB).`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > CARD_PHOTO_MAX_BYTES) throw new CardPhotoError(`“${String(row.name).slice(0, 60)}” is too large to use as a slide (over 12 MB).`);
    return `data:${cardPhotoMime(row)};base64,${bytes.toString('base64')}`;
}

/** A photo that can't be used, with the sentence to show. */
export class CardPhotoError extends Error {}
