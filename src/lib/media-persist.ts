// src/lib/media-persist.ts
// Durable media persistence for the Content Library.
//
// Exports:
//   persistRemoteMediaToR2 — download a remote URL into R2 and hand back the key (the shared
//     primitive; used wherever a provider hands us a URL that expires).
//   persistBufferToR2 — same, for bytes we produced ourselves rather than fetched.
//   generateAndPersistImage — generate ONE image with Flux 2 and persist it as a content_asset
//     (provider 'fal'). Used by the autonomous suggestions cron (US5), where there is no human
//     "pick a variation" step. Credit accounting is the CALLER's responsibility.
//   renderAndPersistBrandCard — render a typographic brand card and persist it (provider
//     'brand_card'). Costs no AI credits — nothing is generated, only drawn.

import crypto from 'crypto';
// The S3 client is loaded on the first upload, not at cold start: this module is imported by every
// function that touches briefs (via visual-briefs.ts), and most of their requests never upload.
// See src/lib/render-libs.ts for the measurement.
const s3Sdk = () => import('@aws-sdk/client-s3');
import { contentAssets } from '../../db/schema';
import { generateImages, falConfigured, type AspectRatio } from './fal-gateway';
import { renderBrandCard, type CardVariant } from './brand-card';
import type { BrandKit } from '../utils/brand-kit';
import { applyGuidelinesToImagePrompt, readBrandGuidelines } from '../utils/brand-guidelines';
import type { getDb } from '../../db/client';

type Db = ReturnType<typeof getDb>;

const R2_ENDPOINT = process.env.R2_ENDPOINT;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET = process.env.R2_BUCKET_NAME;
const r2Configured = !!(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);

export function extFromMime(mime: string): string {
    if (mime.includes('png')) return 'png';
    if (mime.includes('webp')) return 'webp';
    if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
    // Audio first: 'audio/mp4' is an m4a, and must not fall through to the video 'mp4' below.
    if (mime.includes('audio/mpeg') || mime.includes('audio/mp3')) return 'mp3';
    if (mime.includes('audio/wav') || mime.includes('audio/x-wav')) return 'wav';
    if (mime.includes('audio/mp4')) return 'm4a';
    if (mime.includes('audio/ogg')) return 'ogg';
    if (mime.includes('mp4')) return 'mp4';
    if (mime.includes('quicktime')) return 'mov';
    if (mime.includes('webm')) return 'webm';
    if (mime.includes('gif')) return 'gif';
    if (mime.includes('pdf')) return 'pdf';
    return 'png';
}

export function r2IsConfigured(): boolean {
    return r2Configured;
}

/**
 * Download a remote URL and store the bytes in R2 under the org's content/ prefix.
 * Returns the storage key and byte size.
 *
 * Use this for any provider whose URLs expire — Fal result URLs and Canva export downloads
 * (24h) both rot, so the bytes must be ours. It is deliberately NOT used for Pexels, whose
 * terms require hotlinking their CDN (see src/utils/pexels.ts).
 *
 * Callers must check r2IsConfigured() first: with no R2 there is nowhere to put the bytes and
 * the only honest fallback (keeping the expiring URL as externalUrl) is the caller's decision.
 */
export async function persistRemoteMediaToR2(params: {
    orgId: number;
    url: string;
    contentType: string;
    /** Key segment under content/org-N/ — e.g. 'generated', 'canva'. */
    folder?: string;
    label?: string;
    /**
     * Pass the download straight through to R2 instead of holding it in memory. For rendered videos: a
     * 10-minute 1080p MP4 can be several hundred MB, close to a function's memory (Phase 4). Needs the
     * response's Content-Length (S3 needs the size up front); without it, falls back to buffering.
     * Only for responses with no Content-Encoding (Remotion's S3 MP4s): fetch decodes a gzip/br body,
     * so its length would no longer match Content-Length and the upload would fail (loudly, not silently).
     */
    stream?: boolean;
}): Promise<{ storageKey: string; fileSize: number }> {
    const res = await fetch(params.url);
    if (!res.ok) throw new Error(`Could not download ${params.label || 'media'} (${res.status}).`);
    const size = streamableSize(params.stream, res.headers.get('content-length'), !!res.body);
    if (size !== null) {
        const storageKey = `content/org-${params.orgId}/${params.folder || 'generated'}/${crypto.randomUUID()}.${extFromMime(params.contentType)}`;
        const { S3Client, PutObjectCommand } = await s3Sdk();
        const { Readable } = await import('node:stream');
        const s3 = new S3Client({
            region: 'auto', endpoint: R2_ENDPOINT,
            credentials: { accessKeyId: R2_ACCESS_KEY_ID!, secretAccessKey: R2_SECRET_ACCESS_KEY! },
        });
        const body = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
        await s3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: storageKey, Body: body, ContentLength: size, ContentType: params.contentType }));
        return { storageKey, fileSize: size };
    }
    return persistBufferToR2({ ...params, bytes: Buffer.from(await res.arrayBuffer()) });
}

/** The byte count to stream with, or null to buffer instead (not asked, no body, or no usable Content-Length). Pure. */
export function streamableSize(stream: boolean | undefined, contentLength: string | null, hasBody: boolean): number | null {
    if (!stream || !hasBody || contentLength == null || !/^\d+$/.test(contentLength.trim())) return null;
    const n = Number(contentLength.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Store bytes we already hold in R2 under the org's content/ prefix.
 *
 * Same destination and key shape as persistRemoteMediaToR2, minus the download — for media the
 * platform RENDERS rather than fetches (brand cards today). Callers must check r2IsConfigured():
 * without R2 there is nowhere to put bytes that have no URL of their own, and unlike a provider
 * URL there is no fallback to fall back to.
 */
/**
 * Store bytes at an EXACT key. For objects that belong to no organisation — the shared music library —
 * where persistBufferToR2's `content/org-N/…` path would put a shared file inside one workspace's
 * folder, to be deleted with that workspace.
 */
export async function putR2Object(params: { key: string; bytes: Buffer; contentType: string }): Promise<void> {
    const { S3Client, PutObjectCommand } = await s3Sdk();
    const s3 = new S3Client({
        region: 'auto', endpoint: R2_ENDPOINT,
        credentials: { accessKeyId: R2_ACCESS_KEY_ID!, secretAccessKey: R2_SECRET_ACCESS_KEY! },
    });
    await s3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: params.key, Body: params.bytes, ContentType: params.contentType }));
}

/**
 * Delete one object. Best-effort by contract: it never throws, because every caller is tidying up
 * after a decision that has already been saved (a rejected brief option), and a failed delete must
 * not undo or block that decision. Returns whether the delete was sent successfully.
 */
export async function deleteR2Object(key: string): Promise<boolean> {
    if (!r2Configured || !key) return false;
    try {
        const { S3Client, DeleteObjectCommand } = await s3Sdk();
        const s3 = new S3Client({
            region: 'auto', endpoint: R2_ENDPOINT,
            credentials: { accessKeyId: R2_ACCESS_KEY_ID!, secretAccessKey: R2_SECRET_ACCESS_KEY! },
        });
        await s3.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        return true;
    } catch (err) {
        console.error('[media-persist] R2 delete failed (left in place):', key, err instanceof Error ? err.message : err);
        return false;
    }
}

export async function persistBufferToR2(params: {
    orgId: number;
    bytes: Buffer;
    contentType: string;
    folder?: string;
}): Promise<{ storageKey: string; fileSize: number }> {
    const storageKey = `content/org-${params.orgId}/${params.folder || 'generated'}/${crypto.randomUUID()}.${extFromMime(params.contentType)}`;
    const { S3Client, PutObjectCommand } = await s3Sdk();
    const s3 = new S3Client({
        region: 'auto', endpoint: R2_ENDPOINT,
        credentials: { accessKeyId: R2_ACCESS_KEY_ID!, secretAccessKey: R2_SECRET_ACCESS_KEY! },
    });
    await s3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: storageKey, Body: params.bytes, ContentType: params.contentType }));
    return { storageKey, fileSize: params.bytes.byteLength };
}

/**
 * Generate a single image and store it as a content_asset. Returns the new asset id.
 * Throws FalContentPolicyError / FalError on generation failure (caller refunds the credit hold).
 *
 * The workspace's picture guidelines (src/utils/brand-guidelines.ts) are applied HERE, because this
 * is the one function every automatic AI image goes through — the post editor's regenerate,
 * autopilot drafting and the media suggestions. A failed read is logged and the prompt used as
 * written: a missing style note must never cost the user their picture.
 */
export async function generateAndPersistImage(db: Db, params: {
    orgId: number;
    userId: number;
    prompt: string;
    aspectRatio: AspectRatio;
    generationJobId?: number | null;
    /** The image call's own deadline, for callers that spend part of their budget first. */
    timeoutMs?: number;
}): Promise<number> {
    let prompt = params.prompt;
    try {
        prompt = applyGuidelinesToImagePrompt(params.prompt, await readBrandGuidelines(db, params.orgId));
    } catch (err) {
        console.error('[media-persist] picture guidelines unreadable — prompt used as written:', err instanceof Error ? err.message : err);
    }
    const image = falConfigured()
        ? (await generateImages({ prompt, aspectRatio: params.aspectRatio, numImages: 1, usage: { workspaceId: params.orgId, userId: params.userId }, ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}) }))[0]
        : { url: `https://picsum.photos/seed/aura-auto-${Date.now()}/1024/1024`, width: 1024, height: 1024, contentType: 'image/jpeg' };

    const mimeType = image.contentType || 'image/png';
    let storageKey: string | null = null;
    let externalUrl: string | null = null;
    let fileSize: number | null = null;

    if (r2Configured) {
        const stored = await persistRemoteMediaToR2({
            orgId: params.orgId, url: image.url, contentType: mimeType, label: 'generated image',
        });
        storageKey = stored.storageKey;
        fileSize = stored.fileSize;
    } else {
        externalUrl = image.url;
    }

    const [asset] = await db.insert(contentAssets).values({
        userId: params.userId, organisationId: params.orgId,
        name: `AI image — ${params.prompt.slice(0, 60)}`,
        assetType: 'image', mimeType,
        fileSize, storageKey, externalUrl,
        // The prompt actually sent, guidelines included — so the library shows what made the picture.
        provider: 'fal', prompt, aspectRatio: params.aspectRatio,
        // fal already returns the real dimensions; they were being discarded. Storing them lets the
        // platform preview verify the generated image actually matches the slot's ratio rather than
        // assuming it does because we asked for it.
        width: image.width || null,
        height: image.height || null,
        generationJobId: params.generationJobId ?? null,
        status: 'pending',
    }).returning({ id: contentAssets.id });

    return asset.id;
}

/**
 * Render a brand card for a post and store it as a content_asset (provider 'brand_card').
 * Returns the new asset id.
 *
 * Throws when R2 is unconfigured: a card exists only as bytes we just made, so with nowhere to put
 * them there is no asset to point a post at. The resolver treats the throw as "source produced
 * nothing" and moves to the next one, which is the right outcome — never a post with a dead image.
 */
export async function renderAndPersistBrandCard(db: Db, params: {
    orgId: number;
    userId: number;
    headline: string;
    /** Optional supporting line under the headline (a carousel slide, prod #128). Kept in render_params so a re-edit keeps it. */
    subline?: string | null;
    kit: BrandKit;
    aspectRatio: AspectRatio;
    /** Post id — alternates the card's polarity and keeps a re-render identical. */
    seed?: number;
    variant?: CardVariant;
    orgName?: string | null;
    /** Where the headline, wordmark and website sit (normalizeCardLayout); the default when absent. */
    layout?: unknown;
    /** FR#90: a photo slide — the photo (data URI, card-photo.ts) and its asset id, kept so a reword redraws over it. */
    photo?: { src: string; assetId: number } | null;
}): Promise<number> {
    if (!r2Configured) throw new Error('brand_card_requires_r2');

    const card = await renderBrandCard({
        headline: params.headline,
        subline: params.subline ?? null,
        kit: params.kit,
        aspectRatio: params.aspectRatio,
        variant: params.variant,
        seed: params.seed,
        orgName: params.orgName,
        layout: params.layout,
        photo: params.photo?.src ?? null,
    });

    const { storageKey, fileSize } = await persistBufferToR2({
        orgId: params.orgId, bytes: card.png, contentType: 'image/png', folder: 'brand-cards',
    });

    const [asset] = await db.insert(contentAssets).values({
        userId: params.userId, organisationId: params.orgId,
        name: `Brand card — ${card.headline.slice(0, 60)}`,
        assetType: 'image', mimeType: 'image/png',
        fileSize, storageKey, externalUrl: null,
        provider: 'brand_card',
        // The headline IS the prompt here: it is the whole input the image was derived from, so
        // storing it makes the card reproducible from the row alone.
        prompt: card.headline,
        aspectRatio: params.aspectRatio,
        width: card.width, height: card.height,
        // Everything the review-time editor needs to reopen and re-render this exact card. The kit
        // is stored WHOLE rather than as a reference to the org's: the org kit can change later,
        // and re-rendering a card the user already approved must not silently restyle it.
        // `layout` rides along so the review-time editor seeds its toggles and drag handles from
        // what this card was actually drawn with, not from the defaults.
        renderParams: { kind: 'brand_card', headline: card.headline, ...(card.subline ? { subline: card.subline } : {}), variant: card.variant, kit: params.kit, layout: card.layout, ...(params.photo ? { photoAssetId: params.photo.assetId } : {}) },
        status: 'pending',
    }).returning({ id: contentAssets.id });

    return asset.id;
}
