// social-publish.ts — the shared social-publishing layer used by BOTH the cron publishers
// (publish-social-posts.ts for LinkedIn/X, publish-facebook.ts) and the self-test harness
// (social-publish-selftest.ts): image resolution, X token refresh, and the per-platform publish
// drivers themselves. Keeping the drivers here (not inline in the crons) is what lets the harness
// prove the real publish path rather than a copy of it.
//
// The API contracts were audited 2026-07-15 (see the driver section below); the self-test harness
// is the way to confirm them against a live connected account.

import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { and, eq, inArray, desc } from 'drizzle-orm';
import { contentAssets, systemConnections } from '../../db/schema';
import { getSecret, storeSecret } from './vault';
import { WORKSPACE_BACKED_PLATFORMS } from './live-social-connections';
import { getFreshAccessToken, IntegrationError, type IntegrationProvider } from './workspace-integrations';
import { pdfLib } from '../lib/render-libs';

// One client per process. Presigning is local crypto, but building an S3Client is not free, and a
// list endpoint presigns once per row — My Content's GET built ~340 clients per call for one
// workspace. The R2 env vars cannot change within a process, so sharing it changes nothing else.
let _r2: S3Client | null = null;
function r2Client(): S3Client {
    if (!_r2) {
        _r2 = new S3Client({
            region: 'auto',
            endpoint: process.env.R2_ENDPOINT,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID!,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
            },
        });
    }
    return _r2;
}

/**
 * Presign a GET for a private R2 object, valid for at least `expiresSec`.
 *
 * `stableWindowSec` makes the URL IDENTICAL for every call inside the same window: the signature
 * is dated at the start of the window and its lifetime is stretched by the window's length, so it
 * still never has less than `expiresSec` left. Without it every call mints a new signature, every
 * URL is new to the browser, and a page that re-reads its list (My Content polls every 12 s)
 * downloads every private image again on every read.
 */
/** A short-lived address that saves the file under `filename` rather than opening it. */
export async function presignR2Attachment(key: string, filename: string, expiresSec = 600): Promise<string> {
    const safe = filename.replace(/[^\w.-]/g, '-');
    return getSignedUrl(r2Client(), new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key, ResponseContentDisposition: `attachment; filename="${safe}"` }), { expiresIn: expiresSec });
}

export async function presignR2Get(key: string, expiresSec = 600, opts: { stableWindowSec?: number } = {}): Promise<string> {
    const command = new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key });
    const w = opts.stableWindowSec;
    if (!w) return getSignedUrl(r2Client(), command, { expiresIn: expiresSec });
    const windowStart = new Date(Math.floor(Date.now() / (w * 1000)) * w * 1000);
    return getSignedUrl(r2Client(), command, { expiresIn: expiresSec + w, signingDate: windowStart });
}

/** How long a display URL from resolveAssetDisplayUrl stays byte-identical (see presignR2Get). */
const DISPLAY_URL_WINDOW_SEC = 20 * 60;

// Resolve a displayable URL for a stored asset: S3 uploads already carry a public
// storageUrl; AI-generated images live in the private R2 bucket with only a storageKey,
// so presign a short-lived GET URL; mock/dev assets (Pexels/picsum hotlinks) fall back
// to externalUrl. Used anywhere an asset needs to be shown in the UI (not just publishing).
//
// `audio` belongs on the presign path, not off it. content-upload-url returns only
// { uploadUrl, storageKey } — never a storageUrl — so every library upload reaches here with
// storageUrl null and depends on the presign below. A type left out of this list resolves to
// externalUrl, which an uploaded file doesn't have: the caller gets null and the media silently
// never plays. `link` stays out because externalUrl IS its content.
export async function resolveAssetDisplayUrl(asset: {
    assetType?: string | null;
    storageUrl?: string | null;
    storageKey?: string | null;
    externalUrl?: string | null;
}): Promise<string | null> {
    if (asset.storageUrl) return asset.storageUrl;
    const isStored = asset.assetType === 'image' || asset.assetType === 'video' || asset.assetType === 'audio' || asset.assetType === 'document';
    if (!isStored) return asset.externalUrl || null;
    if (asset.storageKey) {
        // Stable within a window so a re-read list hands the browser the same URLs it already has
        // cached; still never less than the 600 s it always guaranteed.
        try { return await presignR2Get(asset.storageKey, 600, { stableWindowSec: DISPLAY_URL_WINDOW_SEC }); } catch { /* fall through to externalUrl */ }
    }
    return asset.externalUrl || null;
}

export interface PostImage { url: string; mimeType: string; }

// First image asset attached to the post → a fetchable URL (presigned R2 or external).
// Returns null for text-only posts (caller falls back to a text post).
export async function resolvePostImage(db: any, contentAssetIds: unknown): Promise<PostImage | null> {
    const ids = Array.isArray(contentAssetIds)
        ? contentAssetIds.map(Number).filter(Number.isFinite)
        : [];
    if (!ids.length) return null;

    const rows = await db.select({
        assetType:  contentAssets.assetType,
        mimeType:   contentAssets.mimeType,
        storageKey: contentAssets.storageKey,
        externalUrl: contentAssets.externalUrl,
    }).from(contentAssets).where(inArray(contentAssets.id, ids));

    const img = rows.find((r: any) => (r.assetType ?? '').toLowerCase() === 'image' && (r.storageKey || r.externalUrl));
    if (!img) return null;
    const mimeType = img.mimeType || 'image/jpeg';
    if (img.storageKey) {
        try { return { url: await presignR2Get(img.storageKey), mimeType }; } catch { /* fall through to external */ }
    }
    if (img.externalUrl) return { url: img.externalUrl, mimeType };
    return null;
}

/**
 * Did this post have media attached that we then failed to resolve?
 *
 * The publishers all did `resolvePostImage(...).catch(() => null)` and treated null as "text-only".
 * That conflates two very different situations: a post the user wrote as text (fine) and a post
 * whose picture we could not fetch (not fine — publishing it bare silently discards their work).
 * Only the second is a failure, and this is what tells them apart.
 */
/**
 * Is this attachment a video?
 *
 * Derived from the mime type rather than carried as a separate field, so every driver can branch on
 * it without changing a single signature — and so an asset can never claim to be one kind while
 * carrying bytes of the other.
 */
export const isVideoMedia = (m: { mimeType?: string } | null | undefined): boolean =>
    !!m && String(m.mimeType || '').toLowerCase().startsWith('video/');

/**
 * The post's attachment, whichever kind it is: first image OR video.
 *
 * resolvePostImage skips anything that isn't an image, which was correct while the drivers were
 * image-only but became a silent data-loss bug the moment a post could BE a video (sound on a photo
 * renders to mp4). Publishers should resolve with this and let the driver branch on the mime type.
 */
export async function resolvePostMedia(db: any, contentAssetIds: unknown): Promise<PostImage | null> {
    const image = await resolvePostImage(db, contentAssetIds);
    if (image) return image;
    const video = await resolvePostVideo(db, contentAssetIds);
    return video ? { url: video.url, mimeType: video.mimeType } : null;
}

export interface PostMediaItem { assetId: number; url: string; mimeType: string; kind: 'image' | 'video'; }

/**
 * EVERY attachment on the post, in slide order — the carousel resolver.
 *
 * The single-item resolvers above answer "what is this post's picture", which is the wrong question
 * for a carousel: a carousel IS its ordering, and slide 3 appearing second is a different post.
 *
 * Order comes from the contentAssetIds ARRAY, not from the database. `inArray` gives no ordering
 * guarantee, so resolving by query alone would hand the publisher a set whose sequence changed
 * between runs — a bug that would look like flakiness rather than like a missing sort.
 */
export async function resolvePostMediaList(db: any, contentAssetIds: unknown): Promise<PostMediaItem[]> {
    const ids = Array.isArray(contentAssetIds)
        ? contentAssetIds.map(Number).filter(Number.isFinite)
        : [];
    if (!ids.length) return [];

    const rows = await db.select({
        id:          contentAssets.id,
        assetType:   contentAssets.assetType,
        mimeType:    contentAssets.mimeType,
        storageKey:  contentAssets.storageKey,
        externalUrl: contentAssets.externalUrl,
    }).from(contentAssets).where(inArray(contentAssets.id, ids));

    const byId = new Map<number, any>(rows.map((r: any) => [r.id, r]));
    const out: PostMediaItem[] = [];
    for (const id of ids) {
        const r = byId.get(id);
        if (!r) continue;
        const type = String(r.assetType ?? '').toLowerCase();
        if (type !== 'image' && type !== 'video') continue;      // links and audio are not slides
        let url: string | null = null;
        if (r.storageKey) {
            // The longer TTL matches resolvePostVideo: a carousel upload is several round trips and
            // a 10-minute URL can expire between the first slide and the last.
            try { url = await presignR2Get(r.storageKey, 3600); } catch { /* fall through */ }
        }
        if (!url) url = r.externalUrl ?? null;
        if (!url) continue;
        out.push({
            assetId: r.id,
            url,
            mimeType: r.mimeType || (type === 'video' ? 'video/mp4' : 'image/jpeg'),
            kind: type as 'image' | 'video',
        });
    }
    return out;
}

export function hasAttachedMedia(contentAssetIds: unknown): boolean {
    return Array.isArray(contentAssetIds) && contentAssetIds.map(Number).filter(Number.isFinite).length > 0;
}

export interface PostVideo { url: string; mimeType: string; }

// First VIDEO asset attached to the post → a fetchable URL (presigned R2 or external).
// Returns null when the post carries no video, which for YouTube is a hard publish failure
// rather than a fall-back-to-text case (see resolvePostImage for the image equivalent).
export async function resolvePostVideo(db: any, contentAssetIds: unknown): Promise<PostVideo | null> {
    const ids = Array.isArray(contentAssetIds)
        ? contentAssetIds.map(Number).filter(Number.isFinite)
        : [];
    if (!ids.length) return null;

    const rows = await db.select({
        assetType:  contentAssets.assetType,
        mimeType:   contentAssets.mimeType,
        storageKey: contentAssets.storageKey,
        externalUrl: contentAssets.externalUrl,
    }).from(contentAssets).where(inArray(contentAssets.id, ids));

    const vid = rows.find((r: any) => (r.assetType ?? '').toLowerCase() === 'video' && (r.storageKey || r.externalUrl));
    if (!vid) return null;
    const mimeType = vid.mimeType || 'video/mp4';
    if (vid.storageKey) {
        // Longer TTL than the image presign: YouTube's resumable upload streams the whole file,
        // and a large video can outlive a 10-minute URL mid-transfer.
        try { return { url: await presignR2Get(vid.storageKey, 3600), mimeType }; } catch { /* fall through */ }
    }
    if (vid.externalUrl) return { url: vid.externalUrl, mimeType };
    return null;
}

// Refresh an X OAuth2 access token from the stored refresh token; persists and returns
// the new token, or null if refresh isn't possible (no creds / no refresh token / error).
export async function refreshXToken(db: any, vaultRefKey: string): Promise<string | null> {
    const clientId = process.env.X_CLIENT_ID, clientSecret = process.env.X_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;
    const secret = await getSecret(db, vaultRefKey).catch(() => null) as { token?: string; refreshToken?: string } | null;
    const refreshToken = secret?.refreshToken;
    if (!refreshToken) return null;

    const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const res = await fetch('https://api.twitter.com/2/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${creds}` },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
        // X rotates the refresh token on every use, and refresh-social-tokens renews on its own
        // schedule. If it got there first, our copy is retired — but the vault already holds a
        // fresh access token, so use that instead of failing the post.
        const now = await getSecret(db, vaultRefKey).catch(() => null) as { token?: string; refreshToken?: string } | null;
        if (now?.token && now.refreshToken && now.refreshToken !== refreshToken) return now.token;
        return null;
    }
    // X rotates refresh tokens — persist the new one (fall back to the old if absent).
    await storeSecret(db, vaultRefKey, { token: data.access_token, refreshToken: data.refresh_token ?? refreshToken });
    return data.access_token as string;
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════
// Credential resolution across BOTH connection stores.
//
// Social platforms are split over two tables for historical reasons:
//   • system_connections     — Facebook/Instagram/LinkedIn/X. Per-assistant (has assistantId),
//                              token in vault under the row's own vaultRefKey.
//   • workspace_integrations — Threads/YouTube (and the non-social connectors). Org-wide, one row
//                              per (org, provider), refreshed by getFreshAccessToken().
//
// Rather than migrate the live publishers or duplicate OAuth into social-oauth-init, the publish
// path resolves through here and reads from whichever store holds the platform. Callers get one
// shape and never need to know which side answered.
//
// Per-assistant scoping for a workspace-backed platform works via a SHADOW ROW in
// system_connections: same serviceName, but vaultRefKey NULL. It carries the assistantId/isActive
// toggle and nothing else — token material is never copied between stores. A null vaultRefKey is
// therefore not an error here (it is in the legacy path), it is the signal to fall through to
// workspace_integrations.
// ═══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * Platforms whose tokens live in workspace_integrations rather than system_connections.
 * Defined in live-social-connections.ts — the read-side twin of this bridge needs the same set,
 * and that module is cheap to import (no vault/S3), so it owns the constant and this re-export
 * keeps the publish path's existing import path working.
 */
export { WORKSPACE_BACKED_PLATFORMS };

export interface SocialCredentials {
    token: string;
    /** Platform-side account id: system_connections.externalUserId, or the workspace row's tenantId. */
    externalUserId: string | null;
    /** The system_connections row id when one exists (including a shadow row), else null. */
    connectionId: number | null;
    /**
     * Retry-once refresh for drivers that surface a 401. Null when the token is fresh by
     * construction (workspace-backed platforms refresh proactively inside getFreshAccessToken).
     */
    refresh: (() => Promise<string | null>) | null;
}

/** The system_connections row shape the routing decision depends on. */
export interface ConnectionRow {
    id: number;
    vaultRefKey: string | null;
    externalUserId: string | null;
}

export type CredentialSource =
    | { store: 'system_connections'; vaultRefKey: string; connectionId: number; externalUserId: string | null }
    | { store: 'workspace_integrations'; connectionId: number | null }
    | { store: 'none' };

/**
 * Which store holds this platform's token — the pure routing decision behind
 * resolveSocialCredentials, split out so the branch logic is testable without a live DB
 * (getSecret decrypts for real, so a faked one proves nothing).
 *
 * A row WITH a vaultRefKey owns its token → system_connections. A missing row, or a shadow row
 * (vaultRefKey NULL, carrying only the per-assistant toggle), routes to workspace_integrations —
 * but only for platforms actually backed there, so a genuinely missing Facebook connection still
 * fails with its own message instead of a misleading "connect it on the Integrations page".
 */
export function chooseCredentialSource(platform: string, conn: ConnectionRow | undefined | null): CredentialSource {
    if (conn?.vaultRefKey) {
        return {
            store: 'system_connections',
            vaultRefKey: conn.vaultRefKey,
            connectionId: conn.id,
            externalUserId: conn.externalUserId ?? null,
        };
    }
    if (WORKSPACE_BACKED_PLATFORMS.has(platform)) {
        return { store: 'workspace_integrations', connectionId: conn?.id ?? null };
    }
    return { store: 'none' };
}

export async function resolveSocialCredentials(
    db: any,
    opts: { organisationId: number; platform: string; connectionId?: number | null },
): Promise<SocialCredentials> {
    const { organisationId, platform } = opts;

    const connWhere = opts.connectionId
        ? eq(systemConnections.id, opts.connectionId)
        : and(
            eq(systemConnections.organisationId, organisationId),
            eq(systemConnections.serviceName, platform),
            eq(systemConnections.isActive, true),
          );
    // Newest-first: an org can hold several accounts per platform, and an unordered limit(1)
    // returned an arbitrary one. Callers that must hit a specific account pass connectionId.
    const [conn] = await db.select({
        id: systemConnections.id,
        vaultRefKey: systemConnections.vaultRefKey,
        externalUserId: systemConnections.externalUserId,
    }).from(systemConnections).where(connWhere).orderBy(desc(systemConnections.updatedAt)).limit(1);

    const source = chooseCredentialSource(platform, conn);

    if (source.store === 'system_connections') {
        const secret = await getSecret(db, source.vaultRefKey);
        const token = secret?.token as string | undefined;
        if (!token) throw new Error('No token in vault for connection.');
        const { vaultRefKey } = source;
        return {
            token,
            externalUserId: source.externalUserId,
            connectionId: source.connectionId,
            refresh: platform === 'x' ? () => refreshXToken(db, vaultRefKey) : null,
        };
    }

    if (source.store === 'workspace_integrations') {
        try {
            const fresh = await getFreshAccessToken(db, organisationId, platform as IntegrationProvider);
            return {
                token: fresh.accessToken,
                externalUserId: fresh.tenantId,
                connectionId: source.connectionId,
                refresh: null,
            };
        } catch (err) {
            // Surface the provider-accurate message ("connect it on the Integrations page",
            // "please reconnect") rather than flattening it to a generic publish failure.
            if (err instanceof IntegrationError) throw new Error(err.message);
            throw err;
        }
    }

    throw new Error(`No active ${platform} connection for this post.`);
}

// Fetch image bytes from a (presigned/external) URL as an ArrayBuffer (a valid fetch body).
export async function fetchImageBytes(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch media (${res.status})`);
    return res.arrayBuffer();
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════
// Platform publish drivers. Extracted here so BOTH the cron publishers (publish-social-posts.ts,
// publish-facebook.ts) and the self-test harness (social-publish-selftest.ts) run the exact same
// code — a green self-test then proves the real publish path, not a parallel copy of it.
//
// AUDIT (2026-07-15): API contracts reviewed against current platform docs. Endpoints/versions were
// modernized where the change is unambiguous (Graph version, X host). Anything that couldn't be
// confirmed without a live connected account is flagged and is exactly what the harness exercises.
// ═══════════════════════════════════════════════════════════════════════════════════════════════

/**
 * What a publish driver hands back.
 *
 * `errorCode`/`errorSubcode` carry the PLATFORM's own numeric code, not the HTTP status. On the
 * Meta family (Facebook, Threads) that code is the only thing that distinguishes causes the message
 * text deliberately blurs together: Graph answers a lost permission and a genuinely missing object
 * with the same "...does not exist, cannot be loaded due to missing permissions, or does not support
 * this operation". src/utils/post-failure-diagnosis.ts branches on exactly these numbers
 * (AUTH_CODES, THROTTLE_CODES), so dropping them forces every Graph failure into the 'unknown' kind
 * and leaves the reviewer with a sentence that names no cause.
 *
 * Optional because not every platform has one — X and LinkedIn do not report a comparable code, and
 * an absent code must stay absent rather than be invented as 0.
 */
export type DriverResult =
    | { ok: true; id: string }
    | { ok: false; status: number | null; error: string; errorCode?: number | null; errorSubcode?: number | null };

/**
 * Pull the message + numeric codes out of a Meta Graph error body.
 *
 * Every Graph endpoint we touch answers a failure with `{ error: { message, code, error_subcode } }`.
 * `fallback` is used when the body is empty or unparseable (a gateway error page, a truncated
 * response), so the caller always gets a sentence.
 */
export function metaError(data: any, fallback: string): { error: string; errorCode: number | null; errorSubcode: number | null } {
    const err = data?.error;
    return {
        error: typeof err?.message === 'string' && err.message.trim() ? err.message : fallback,
        errorCode: typeof err?.code === 'number' ? err.code : null,
        errorSubcode: typeof err?.error_subcode === 'number' ? err.error_subcode : null,
    };
}

export const X_MAX = 280;
export const FB_GRAPH_VERSION = 'v21.0';   // was v19.0 — bumped to a current stable Graph version.
const isDriverRetryable = (s: number | null) => s === 429 || (s != null && s >= 500);
export { isDriverRetryable };

// ── X (Twitter) ────────────────────────────────────────────────────────────────────────────────
// Tweet creation: POST /2/tweets (unchanged contract). Media upload: the v1.1 upload.twitter.com
// endpoint is superseded by /2/media/upload on api.x.com; we use the v2 endpoint and fall back to a
// text-only tweet if media upload fails (best-effort media has always been the behaviour). Host
// canonicalised to api.x.com (api.twitter.com still resolves, but x.com is the documented host).
/**
 * A media upload that failed against the platform's API, carrying the HTTP status it failed with.
 *
 * The status is the whole point. `mediaDropped` below turns a thrown error into a DriverResult, and
 * the publisher classifies retryability purely from `DriverResult.status` (isDriverRetryable, and
 * the identical isRetryable in publish-social-posts.ts). An uploader that throws a bare Error
 * therefore reports `status: null`, which classifies as PERMANENT — so a 429 or a 503 from the
 * media endpoint burned the post on attempt 1 instead of backing off. Anything that fails an HTTP
 * request in an upload path must throw this, not Error.
 */
class MediaUploadError extends Error {
    constructor(message: string, readonly status: number | null = null) {
        super(message);
        this.name = 'MediaUploadError';
    }
}

/**
 * The result for "we had media for this post and could not send it".
 *
 * This used to be swallowed — both X and LinkedIn caught an upload failure and published the caption
 * on its own. That is the worst possible outcome: the post looks successful in the queue, goes out
 * stripped of the picture the user designed, and nothing anywhere records that it happened. Failing
 * is recoverable (the post stays in the queue and can be retried); a bare caption on a live feed is
 * not.
 *
 * Carries BOTH the platform's own message and its HTTP status: the message is what makes the Review
 * Queue actionable (a rejected codec and an expired token need different actions from the user, and
 * only the platform's text distinguishes them), and the status is what makes the retry decision
 * correct. Losing either one is what made an X image failure both undiagnosable and unretryable.
 */
function mediaDropped(platform: string, err?: unknown): DriverResult {
    const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : null;
    return {
        ok: false,
        status: err instanceof MediaUploadError ? err.status : null,
        error: `The media could not be uploaded to ${platform}, so the post was not sent`
            + (detail ? `: ${detail}` : '. Try again, or replace the media.'),
    };
}

/**
 * Normalise a driver's media argument to a LIST.
 *
 * Every driver now takes either one attachment or many, because a carousel is not a different kind
 * of post to these APIs — it is the same post with more media ids. Accepting both shapes means the
 * existing single-media callers did not have to change, which is what kept this from becoming a
 * six-publisher refactor.
 */
function mediaItems(media: PostImage | PostImage[] | null | undefined): PostImage[] {
    if (!media) return [];
    return Array.isArray(media) ? media.filter(Boolean) : [media];
}

/** X allows at most 4 images on a post, and only ONE video (never mixed with images). */
export const X_MAX_IMAGES = 4;

export async function publishX(text: string, token: string, image: PostImage | PostImage[] | null): Promise<DriverResult> {
    const items = mediaItems(image);
    const mediaIds: string[] = [];
    if (items.length) {
        // X's rule, enforced before spending uploads: one video alone, or up to four images.
        const videos = items.filter(isVideoMedia);
        if (videos.length > 1 || (videos.length === 1 && items.length > 1)) {
            return { ok: false, status: null, error: 'X accepts either one video or up to four images, not a mix.' };
        }
        const capped = videos.length ? items : items.slice(0, X_MAX_IMAGES);
        for (const item of capped) {
            let id: string | null = null;
            try { id = await uploadXMedia(item, token); }
            catch (err) { return mediaDropped('X', err); }
            if (!id) return mediaDropped('X');
            mediaIds.push(id);
        }
    }

    const body: Record<string, unknown> = { text: text.slice(0, X_MAX) };
    if (mediaIds.length) body.media = { media_ids: mediaIds };

    const res = await fetch('https://api.x.com/2/tweets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.data?.id) return { ok: true, id: String(data.data.id) };
    return { ok: false, status: res.status, error: data?.detail || data?.title || `X API error (${res.status})` };
}

// Upload media to X via the v2 endpoint (multipart form-data). Returns the media id, or throws a
// MediaUploadError carrying X's own message and HTTP status, which the caller turns into a
// media-dropped failure.
//
// This used to `return null` on any non-2xx, discarding both the response body and the status. That
// produced the one failure shape you cannot act on: failure_reason `{"httpStatus": null,
// "errorMessage": "The media could not be uploaded to X…", "isRetryable": false}` — X had said
// whether this was an expired token, a missing media.write scope, an oversized file or a rejected
// format, and none of it survived. The null status also classified every transient 429/5xx as
// PERMANENT, so a rate-limited upload killed the post on its first attempt. The video path below
// has always thrown with X's message; this is the image path catching up.
//
// Images go up in a single request. VIDEO cannot: X requires the chunked INIT → APPEND* → FINALIZE
// sequence and then a processing wait, so it takes the separate path below.
async function uploadXMedia(image: PostImage, token: string): Promise<string | null> {
    if (isVideoMedia(image)) return uploadXVideo(image, token);

    const bytes = await fetchImageBytes(image.url);
    const form = new FormData();
    form.append('media', new Blob([bytes], { type: image.mimeType || 'image/jpeg' }));
    form.append('media_category', 'tweet_image');
    const res = await fetch('https://api.x.com/2/media/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },   // let fetch set the multipart boundary
        body: form,
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new MediaUploadError(
            data?.detail || data?.title || data?.errors?.[0]?.message || `X image upload failed (${res.status})`,
            res.status,
        );
    }
    // v2 returns { data: { id } }; tolerate the legacy media_id_string shape too. A 2xx with no id
    // anywhere in it is X breaking its own contract — surface the status rather than a bare null,
    // so the queue shows "(200)" instead of nothing.
    const id = data?.data?.id ?? data?.media_id_string ?? null;
    if (!id) throw new MediaUploadError(`X accepted the image but returned no media id (${res.status})`, res.status);
    return String(id);
}

/** X's chunked video upload: 5 MB segments, which is comfortably under its per-request ceiling. */
export const X_VIDEO_CHUNK_BYTES = 5 * 1024 * 1024;
export const X_VIDEO_MAX_POLLS = 20;
export const X_VIDEO_POLL_MS = 3000;

/**
 * INIT → APPEND (per chunk) → FINALIZE → wait for transcoding.
 *
 * Throws with X's own message on failure so publishX can surface WHY the media was dropped rather
 * than a bare "could not upload" — a rejected codec and an expired token need different actions from
 * the user, and only the platform's text distinguishes them.
 */
async function uploadXVideo(video: PostImage, token: string): Promise<string | null> {
    // A view, not a copy — subarray() below then slices without duplicating the whole file per chunk.
    const bytes = new Uint8Array(await fetchImageBytes(video.url));
    const auth = { Authorization: `Bearer ${token}` };
    const fail = (stage: string, data: any, status: number): never => {
        throw new MediaUploadError(
            data?.detail || data?.title || data?.errors?.[0]?.message || `X ${stage} failed (${status})`,
            status,
        );
    };

    // INIT — declare the total size up front; X allocates the media id here.
    const initRes = await fetch('https://api.x.com/2/media/upload/initialize', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            total_bytes: bytes.length,
            media_type: video.mimeType || 'video/mp4',
            media_category: 'tweet_video',
        }),
    });
    const initData: any = await initRes.json().catch(() => ({}));
    const mediaId = initData?.data?.id ?? initData?.media_id_string ?? null;
    if (!initRes.ok || !mediaId) fail('upload initialize', initData, initRes.status);

    // APPEND — one request per chunk, in order. Never hold more than a chunk in a request body.
    for (let offset = 0, segment = 0; offset < bytes.length; offset += X_VIDEO_CHUNK_BYTES, segment++) {
        const slice = bytes.subarray(offset, Math.min(offset + X_VIDEO_CHUNK_BYTES, bytes.length));
        const form = new FormData();
        form.append('media', new Blob([slice], { type: video.mimeType || 'video/mp4' }));
        form.append('segment_index', String(segment));
        const appendRes = await fetch(`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/append`, {
            method: 'POST', headers: auth, body: form,
        });
        if (!appendRes.ok) fail(`upload append (segment ${segment})`, await appendRes.json().catch(() => ({})), appendRes.status);
    }

    // FINALIZE — X may answer with a processing_info telling us to wait before the id is usable.
    const finRes = await fetch(`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/finalize`, {
        method: 'POST', headers: auth,
    });
    const finData: any = await finRes.json().catch(() => ({}));
    if (!finRes.ok) fail('upload finalize', finData, finRes.status);

    let info = finData?.data?.processing_info ?? finData?.processing_info ?? null;
    for (let poll = 0; info && info.state && info.state !== 'succeeded' && poll < X_VIDEO_MAX_POLLS; poll++) {
        if (info.state === 'failed') {
            // X rejected the video itself (codec, duration, dimensions). Retrying the identical file
            // cannot succeed, so this stays status-less and classifies as permanent.
            throw new MediaUploadError(info?.error?.message || 'X could not process the video.');
        }
        await sleep(Math.max(X_VIDEO_POLL_MS, (info.check_after_secs ?? 0) * 1000));
        const statusRes = await fetch(
            `https://api.x.com/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
            { headers: auth },
        );
        const statusData: any = await statusRes.json().catch(() => ({}));
        info = statusData?.data?.processing_info ?? statusData?.processing_info ?? null;
    }
    if (info && info.state && info.state !== 'succeeded') {
        // Transcoding outlasted our poll budget — the upload is fine, we just stopped waiting. This
        // message has always promised a retry; as a bare Error it reported status null and got a
        // PERMANENT classification instead, so the promise was never kept. 503 is the status that
        // makes isDriverRetryable/isRetryable agree with the sentence.
        throw new MediaUploadError('X is still processing the video. It will be retried shortly.', 503);
    }
    return String(mediaId);
}

// Read the authenticated X user (read-only preflight for the harness).
export async function fetchXIdentity(token: string): Promise<DriverResult> {
    const res = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: `Bearer ${token}` } });
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.data?.id) return { ok: true, id: `@${data.data.username || data.data.id}` };
    return { ok: false, status: res.status, error: data?.detail || data?.title || `X API error (${res.status})` };
}

// ── LinkedIn ─────────────────────────────────────────────────────────────────────────────────────
// Two paths, by who the post is from:
//   • a Company Page (urn:li:organization:…, the Community Management app) → the versioned Posts API
//     (/rest/posts + /rest/images + /rest/videos), publishLinkedInPagePost below. That app is what goes
//     to LinkedIn's Standard-tier review, and reviewers expect the current API, not ugcPosts.
//   • a personal profile (urn:li:person:…, w_member_social) → still the legacy /v2/ugcPosts +
//     /v2/assets registerUpload here. It works and is live for customers; moving it is its own change.
export async function publishLinkedIn(text: string, token: string, authorId: string | null, media: PostImage | PostImage[] | null): Promise<DriverResult> {
    if (!authorId) return { ok: false, status: null, error: 'No LinkedIn author URN on connection.' };
    const author = authorId.startsWith('urn:') ? authorId : `urn:li:person:${authorId}`;
    if (author.startsWith('urn:li:organization:')) return publishLinkedInPagePost(text, token, author, media);

    const items = mediaItems(media);
    if (items.length > 1 && items.some(isVideoMedia)) {
        return { ok: false, status: null, error: 'LinkedIn multi-image posts cannot include a video.' };
    }
    // Each slide is registered and uploaded separately; ugcPosts then carries them as one media[]
    // array, which is what LinkedIn renders as a swipeable multi-image post.
    const assetUrns: string[] = [];
    for (const item of items) {
        let urn: string | null = null;
        try { urn = await uploadLinkedInImage(item, token, author); }
        catch (err) { return mediaDropped('LinkedIn', err); }
        if (!urn) return mediaDropped('LinkedIn');
        assetUrns.push(urn);
    }
    const assetUrn = assetUrns[0] ?? null;
    const image = items[0] ?? null;

    const shareContent: Record<string, unknown> = {
        shareCommentary: { text },
        // The category must match what was actually uploaded — a video registered under the video
        // recipe but declared IMAGE here is rejected by LinkedIn.
        shareMediaCategory: assetUrn ? (isVideoMedia(image) ? 'VIDEO' : 'IMAGE') : 'NONE',
    };
    // Every uploaded slide, in order — one entry per asset is what makes it swipeable rather than a
    // post that silently shows only its first picture.
    if (assetUrns.length) shareContent.media = assetUrns.map(urn => ({ status: 'READY', media: urn }));

    const res = await fetch('https://api.linkedin.com/v2/ugcPosts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Restli-Protocol-Version': '2.0.0' },
        body: JSON.stringify({
            author,
            lifecycleState: 'PUBLISHED',
            specificContent: { 'com.linkedin.ugc.ShareContent': shareContent },
            visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
        }),
    });
    if (res.status === 201 || res.ok) {
        const id = res.headers.get('x-restli-id') || (await res.json().catch(() => ({})) as any)?.id || 'posted';
        return { ok: true, id: String(id) };
    }
    const data: any = await res.json().catch(() => ({}));
    return { ok: false, status: res.status, error: data?.message || `LinkedIn API error (${res.status})` };
}

// ── LinkedIn document carousel (li_document) ─────────────────────────────────────────────────────
// docs/linkedin-document-carousel-plan.md. The row carries the slide IMAGES (like an Instagram
// carousel); here they become one PDF, one page per slide in order, sent through LinkedIn's newer
// Documents API + Posts API — ugcPosts has no document type. Phase 0 (staging, 2026-11-17) proved a
// w_member_social token may call both for a personal profile: initializeUpload → PUT 201 → document
// AVAILABLE → POST /rest/posts 201 → DELETE 204. Reading a post back (GET /rest/posts) is 403 with
// that scope, so nothing here depends on it. Every other LinkedIn post stays on ugcPosts above.

/** Pinned Posts/Documents API version (YYYYMM). Phase 0 ran on it. LinkedIn sunsets a version ~1 year on. */
export const LINKEDIN_REST_VERSION = '202608';

/** The fewest slides a document carousel carries (li_document minItems). */
export const LI_DOCUMENT_MIN_SLIDES = 2;

const LITTLE_RESERVED = /[\\|{}@[\]()<>#*_~]/g;

/**
 * Plain text → LinkedIn "little text" for the Posts API `commentary`. LinkedIn reserves
 * \ | { } @ [ ] ( ) < > # * _ ~ and says every one must be backslash-escaped "even if those characters
 * are not used in one of the supported elements" (little-text-format, li-lms-2026-04). ugcPosts took
 * plain text, so captions were never written this way. A `#word` stays a clickable hashtag via the
 * {hashtag|\#|word} template; everything else is escaped to read exactly as written. Pure.
 */
export function littleText(text: string): string {
    const esc = (t: string) => t.replace(LITTLE_RESERVED, (c) => `\\${c}`);
    // A link is escaped like everything else but never cut into a hashtag: the post's link is appended
    // to the caption, and "https://site.com/#pricing" must stay one link (#712 review).
    return String(text ?? '').split(/(https?:\/\/\S+)/i)
        .map((part, i) => (i % 2 ? esc(part) : withHashtags(part, esc)))
        .join('');
}

function withHashtags(text: string, esc: (t: string) => string): string {
    let out = '';
    let last = 0;
    // A hashtag starts at the beginning or after a non-word character, like LinkedIn's own composer, and
    // holds at least one letter: "#1 pick" in a Top list is a rank, not a hashtag.
    const re = /(^|[^\p{L}\p{N}_&])#([\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;
    for (const m of String(text ?? '').matchAll(re)) {
        const at = (m.index ?? 0) + m[1].length;
        out += esc(String(text).slice(last, at)) + `{hashtag|\\#|${esc(m[2])}}`;
        last = at + 1 + m[2].length;
    }
    return out + esc(String(text ?? '').slice(last));
}

/** PNG or JPEG from the first bytes — the only kinds pdf-lib embeds. Null for anything else. Pure. */
export function slideImageKind(bytes: Uint8Array): 'png' | 'jpg' | null {
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
    return null;
}

/**
 * The slides as one PDF: one page per image, in order, each page the image's own pixel size (a
 * 1080×1350 brand card is a 1080×1350 page). Throws a MediaUploadError naming the slide when one is
 * not PNG/JPEG (a webp the PDF cannot hold) so the post fails with a reason instead of a broken file.
 */
export async function slidesPdf(slides: readonly Uint8Array[]): Promise<Uint8Array> {
    const { PDFDocument } = await pdfLib();
    const doc = await PDFDocument.create();
    for (let i = 0; i < slides.length; i++) {
        // An own copy at offset 0: a small Node Buffer is a view into a shared pool, and pdf-lib's JPEG
        // reader looks past a view's offset ("SOI not found") — found by the test, not in theory.
        const bytes = Uint8Array.from(slides[i]);
        const kind = slideImageKind(bytes);
        if (!kind) throw new MediaUploadError(`slide ${i + 1} is not a PNG or JPEG picture, which a LinkedIn document needs. Replace it and try again.`);
        const img = kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const page = doc.addPage([img.width, img.height]);
        page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    }
    return doc.save();
}

/** PNG or JPEG by declared type — the slides a LinkedIn document can carry. Pure. */
export function isPdfSlideMime(mimeType: string | null | undefined): boolean {
    return /^image\/(png|jpe?g)$/i.test(String(mimeType ?? '').trim());
}

/**
 * The first slide type a LinkedIn document can't carry, or null. `mimeById` holds what the content
 * library says; a slide with no recorded type is let through (legacy) — the publisher still checks bytes.
 * Pure (approve-post.ts uses it).
 */
export function nonPdfSlideMime(ids: readonly number[], mimeById: ReadonlyMap<number, string | null | undefined>): string | null {
    for (const id of ids) {
        const m = mimeById.get(id);
        if (m && !isPdfSlideMime(m)) return m;
    }
    return null;
}

/**
 * True when a LinkedIn row goes out as a document carousel: ONLY when its stored format says so. A row
 * with no stored format (most posts, including ones approved before this shipped) keeps the old
 * multi-image post however many pictures it has — and the router never labels such a row "Document
 * carousel" either (li_document is autoPick: false), so what the editor shows is what goes out. Pure.
 */
export function isLinkedInDocument(formatKey: string | null | undefined): boolean {
    return formatKey === 'li_document';
}

const liRestHeaders = (token: string, extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${token}`, 'Linkedin-Version': LINKEDIN_REST_VERSION, 'X-Restli-Protocol-Version': '2.0.0', ...extra,
});

/**
 * How long to wait for LinkedIn to process an uploaded document before posting it: at most ~7.5 s.
 * The publish run is a scheduled function; a long wait risks it being killed mid-post and the row being
 * reclaimed without counting the attempt (#712 review). Phase 0's document was ready on the first check,
 * and the post call after the loop is the real test either way.
 */
export const LI_DOCUMENT_POLL_MS = 1500;
export const LI_DOCUMENT_MAX_POLLS = 5;

/**
 * Post the slides as a LinkedIn document carousel. `title` shows above the document (the cover line).
 * Upload failures come back as a media-dropped failure — never a text-only post in its place.
 */
export async function publishLinkedInDocument(
    text: string, token: string, authorId: string | null, media: PostImage | PostImage[] | null, title: string,
    opts: { pollMs?: number } = {},
): Promise<DriverResult> {
    if (!authorId) return { ok: false, status: null, error: 'No LinkedIn author URN on connection.' };
    const author = authorId.startsWith('urn:') ? authorId : `urn:li:person:${authorId}`;
    const items = mediaItems(media);
    if (items.some(isVideoMedia)) return { ok: false, status: null, error: 'A LinkedIn document carousel takes pictures only, not video.' };
    if (items.length < LI_DOCUMENT_MIN_SLIDES) {
        return { ok: false, status: null, error: `A LinkedIn document carousel needs at least ${LI_DOCUMENT_MIN_SLIDES} slides — this post has ${items.length}.` };
    }

    let documentUrn: string;
    try {
        const slides = await Promise.all(items.map(async (it) => new Uint8Array(await fetchImageBytes(it.url))));
        const pdf = await slidesPdf(slides);
        const init = await fetch('https://api.linkedin.com/rest/documents?action=initializeUpload', {
            method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
        });
        const initData: any = await init.json().catch(() => ({}));
        if (!init.ok) throw new MediaUploadError(initData?.message || `LinkedIn document upload could not start (${init.status})`, init.status);
        const uploadUrl: string | undefined = initData?.value?.uploadUrl;
        documentUrn = initData?.value?.document;
        if (!uploadUrl || !documentUrn) throw new MediaUploadError(`LinkedIn started the upload but returned no ${uploadUrl ? 'document id' : 'upload URL'} (${init.status})`, init.status);
        const put = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: Buffer.from(pdf) });
        if (!put.ok) {
            const raw = await put.text().catch(() => '');
            let message = '';
            try { message = JSON.parse(raw)?.message || ''; } catch { /* not JSON */ }
            throw new MediaUploadError(message || `LinkedIn document upload failed (${put.status})`, put.status);
        }
    } catch (err) {
        return mediaDropped('LinkedIn', err);
    }

    // LinkedIn processes the PDF before a post may use it. A read we are not allowed (403) or a status
    // that never settles is not fatal: the post call below is the real test, and its error says why.
    const pollMs = opts.pollMs ?? LI_DOCUMENT_POLL_MS;
    let stillProcessing = false;
    for (let i = 0; i < LI_DOCUMENT_MAX_POLLS; i++) {
        const st = await fetch(`https://api.linkedin.com/rest/documents/${encodeURIComponent(documentUrn)}`, { headers: liRestHeaders(token) }).catch(() => null);
        if (!st || !st.ok) { stillProcessing = false; break; }   // can't read it: let the post call decide
        const status = ((await st.json().catch(() => ({}))) as any)?.status;
        if (status === 'AVAILABLE') { stillProcessing = false; break; }
        if (status === 'PROCESSING_FAILED') return { ok: false, status: null, error: 'LinkedIn could not process the document. Check the slides and try again.' };
        stillProcessing = true;
        if (i < LI_DOCUMENT_MAX_POLLS - 1) await sleep(pollMs);
    }
    // Still processing after the wait: a retryable failure (503 → the normal back-off) rather than posting an
    // unready document, which LinkedIn may refuse with a 4xx that would fail the post for good (#712 review 3).
    if (stillProcessing) return { ok: false, status: 503, error: 'LinkedIn is still processing the document. It will be tried again shortly.' };

    const res = await fetch('https://api.linkedin.com/rest/posts', {
        method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
            author,
            commentary: littleText(text),
            visibility: 'PUBLIC',
            distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
            content: { media: { title: String(title || 'Carousel').slice(0, 200), id: documentUrn } },
            lifecycleState: 'PUBLISHED',
            isReshareDisabledByAuthor: false,
        }),
    });
    if (res.status === 201 || res.ok) {
        const id = res.headers.get('x-restli-id') || (await res.json().catch(() => ({})) as any)?.id || 'posted';
        return { ok: true, id: String(id) };
    }
    const data: any = await res.json().catch(() => ({}));
    return { ok: false, status: res.status, error: data?.message || `LinkedIn API error (${res.status})` };
}

// ── LinkedIn Company Page posts (Posts API) ──────────────────────────────────────────────────────
// learn.microsoft.com/linkedin/marketing/community-management/shares/{posts-api,images-api,videos-api,
// multiimage-post-api} (li-lms-2026-11). Text, one picture, 2–20 pictures (multiImage) or one video, as
// the Page. Document carousels already go through publishLinkedInDocument (the same Posts API).

/** LinkedIn's multi-image post holds 2–20 pictures. */
export const LI_MULTI_IMAGE_MAX = 20;
/** How long to wait for an uploaded video to finish processing before posting: ~7.5 s, as for documents. */
export const LI_VIDEO_POLL_MS = 1500;
export const LI_VIDEO_MAX_POLLS = 5;

/** The Posts API body every post shares; `content` is added for media. Pure. */
export function linkedInPostBody(author: string, text: string, content?: Record<string, unknown>): Record<string, unknown> {
    return {
        author,
        commentary: littleText(text),
        visibility: 'PUBLIC',
        distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
        ...(content ? { content } : {}),
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
    };
}

async function liMessage(res: Response): Promise<string> {
    const raw = await res.text().catch(() => '');
    try { return JSON.parse(raw)?.message || ''; } catch { return ''; }
}

/** initializeUpload → PUT the bytes → the urn:li:image. Throws a MediaUploadError with LinkedIn's reason. */
async function uploadLinkedInRestImage(image: PostImage, token: string, owner: string): Promise<string> {
    const init = await fetch('https://api.linkedin.com/rest/images?action=initializeUpload', {
        method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ initializeUploadRequest: { owner } }),
    });
    const data: any = await init.json().catch(() => ({}));
    if (!init.ok) throw new MediaUploadError(data?.message || `LinkedIn image upload could not start (${init.status})`, init.status);
    const uploadUrl: string | undefined = data?.value?.uploadUrl;
    const imageUrn: string | undefined = data?.value?.image;
    if (!uploadUrl || !imageUrn) throw new MediaUploadError(`LinkedIn started the image upload but returned no ${uploadUrl ? 'image id' : 'upload URL'} (${init.status})`, init.status);
    const put = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: await fetchImageBytes(image.url) });
    if (!put.ok) throw new MediaUploadError((await liMessage(put)) || `LinkedIn image upload failed (${put.status})`, put.status);
    return imageUrn;
}

/**
 * initializeUpload → PUT each part (no Authorization: the part URLs are pre-signed) collecting its ETag →
 * finalizeUpload → the urn:li:video. Throws a MediaUploadError with LinkedIn's reason.
 */
async function uploadLinkedInRestVideo(video: PostImage, token: string, owner: string): Promise<string> {
    const bytes = new Uint8Array(await fetchImageBytes(video.url));
    const init = await fetch('https://api.linkedin.com/rest/videos?action=initializeUpload', {
        method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: bytes.byteLength, uploadCaptions: false, uploadThumbnail: false } }),
    });
    const data: any = await init.json().catch(() => ({}));
    if (!init.ok) throw new MediaUploadError(data?.message || `LinkedIn video upload could not start (${init.status})`, init.status);
    const videoUrn: string | undefined = data?.value?.video;
    const parts: { uploadUrl?: string; firstByte?: number; lastByte?: number }[] = Array.isArray(data?.value?.uploadInstructions) ? data.value.uploadInstructions : [];
    if (!videoUrn || !parts.length) throw new MediaUploadError(`LinkedIn started the video upload but returned no ${videoUrn ? 'upload instructions' : 'video id'} (${init.status})`, init.status);
    const etags: string[] = [];
    for (const [i, part] of parts.entries()) {
        const first = Number(part.firstByte), last = Number(part.lastByte);
        if (!part.uploadUrl || !Number.isInteger(first) || !Number.isInteger(last) || last < first) {
            throw new MediaUploadError(`LinkedIn's video upload instructions were incomplete (part ${i + 1})`, init.status);
        }
        const put = await fetch(part.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from(bytes.subarray(first, last + 1)) });
        if (!put.ok) throw new MediaUploadError((await liMessage(put)) || `LinkedIn video upload failed on part ${i + 1} (${put.status})`, put.status);
        const etag = put.headers.get('etag');
        if (!etag) throw new MediaUploadError(`LinkedIn accepted video part ${i + 1} but returned no ETag (${put.status})`, put.status);
        etags.push(etag);
    }
    const fin = await fetch('https://api.linkedin.com/rest/videos?action=finalizeUpload', {
        method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ finalizeUploadRequest: { video: videoUrn, uploadToken: data?.value?.uploadToken ?? '', uploadedPartIds: etags } }),
    });
    if (!fin.ok) throw new MediaUploadError((await liMessage(fin)) || `LinkedIn could not finish the video upload (${fin.status})`, fin.status);
    return videoUrn;
}

/**
 * Post as a LinkedIn Company Page through the Posts API. Media is uploaded first; any upload failure comes
 * back as a media-dropped failure — never a text-only post in its place. Returns the new post's URN.
 */
export async function publishLinkedInPagePost(
    text: string, token: string, author: string, media: PostImage | PostImage[] | null,
    opts: { pollMs?: number } = {},
): Promise<DriverResult> {
    const items = mediaItems(media);
    if (items.length > 1 && items.some(isVideoMedia)) return { ok: false, status: null, error: 'LinkedIn multi-image posts cannot include a video.' };
    if (items.length > LI_MULTI_IMAGE_MAX) return { ok: false, status: null, error: `A LinkedIn post holds at most ${LI_MULTI_IMAGE_MAX} pictures — this one has ${items.length}.` };

    let content: Record<string, unknown> | undefined;
    let videoUrn: string | null = null;
    try {
        if (items.length === 1 && isVideoMedia(items[0])) {
            videoUrn = await uploadLinkedInRestVideo(items[0], token, author);
            content = { media: { id: videoUrn } };
        } else if (items.length === 1) {
            content = { media: { id: await uploadLinkedInRestImage(items[0], token, author) } };
        } else if (items.length > 1) {
            const ids: string[] = [];
            for (const it of items) ids.push(await uploadLinkedInRestImage(it, token, author));
            content = { multiImage: { images: ids.map((id) => ({ id })) } };
        }
    } catch (err) {
        return mediaDropped('LinkedIn', err);
    }

    // A video is processed after upload. The docs don't say whether a post may use it before it is
    // AVAILABLE, so wait briefly; past that, try the post anyway — and if LinkedIn then refuses it, that is
    // a retry (503), not a permanent failure, since processing simply hadn't finished.
    let stillProcessing = false;
    if (videoUrn) {
        const pollMs = opts.pollMs ?? LI_VIDEO_POLL_MS;
        for (let i = 0; i < LI_VIDEO_MAX_POLLS; i++) {
            const st = await fetch(`https://api.linkedin.com/rest/videos/${encodeURIComponent(videoUrn)}`, { headers: liRestHeaders(token) }).catch(() => null);
            if (!st || !st.ok) { stillProcessing = false; break; }   // can't read it: let the post call decide
            const v: any = await st.json().catch(() => ({}));
            if (v?.status === 'AVAILABLE') { stillProcessing = false; break; }
            if (v?.status === 'PROCESSING_FAILED') {
                return { ok: false, status: null, error: `LinkedIn could not process the video${v?.processingFailureReason ? ` (${v.processingFailureReason})` : ''}. Check the file and try again.` };
            }
            stillProcessing = true;
            if (i < LI_VIDEO_MAX_POLLS - 1) await sleep(pollMs);
        }
    }

    const res = await fetch('https://api.linkedin.com/rest/posts', {
        method: 'POST', headers: liRestHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(linkedInPostBody(author, text, content)),
    });
    if (res.status === 201 || res.ok) {
        const id = res.headers.get('x-restli-id') || (await res.json().catch(() => ({})) as any)?.id || 'posted';
        return { ok: true, id: String(id) };
    }
    const message = await liMessage(res);
    // Only the refusals a not-yet-ready video plausibly causes become a retry; a permission (401/403), size
    // or rate limit keeps LinkedIn's own status. Either way LinkedIn's message is kept for the queue.
    if (stillProcessing && [400, 409, 422].includes(res.status)) {
        return { ok: false, status: 503, error: `LinkedIn is still processing the video, so the post will be tried again shortly.${message ? ` LinkedIn said: ${message}` : ''}` };
    }
    return { ok: false, status: res.status, error: message || `LinkedIn API error (${res.status})` };
}

// registerUpload → PUT bytes → return the asset URN, or throw a MediaUploadError carrying
// LinkedIn's own message and HTTP status, which the caller turns into a media-dropped failure
// rather than a bare text post.
//
// This used to `return null` on every failure — a rejected registerUpload and a rejected byte
// upload were indistinguishable, and both discarded the status and the body. That is the same
// defect the X image path had, with the same two consequences: LinkedIn's reason (expired token,
// missing w_member_social scope, oversized file, unsupported recipe) never reached the Review
// Queue, and the null status classified every transient 429/5xx as PERMANENT, so a rate-limited
// upload burned the post on attempt 1 instead of backing off.
//
// Video uses the identical mechanism with a different RECIPE — feedshare-video instead of
// feedshare-image — which is why one function serves both rather than two near-copies.
async function uploadLinkedInImage(image: PostImage, token: string, owner: string): Promise<string | null> {
    const recipe = isVideoMedia(image)
        ? 'urn:li:digitalmediaRecipe:feedshare-video'
        : 'urn:li:digitalmediaRecipe:feedshare-image';
    const reg = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Restli-Protocol-Version': '2.0.0' },
        body: JSON.stringify({
            registerUploadRequest: {
                recipes: [recipe],
                owner,
                serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
            },
        }),
    });
    const regData: any = await reg.json().catch(() => ({}));
    if (!reg.ok) {
        throw new MediaUploadError(
            regData?.message || regData?.errorDetails?.message || `LinkedIn upload registration failed (${reg.status})`,
            reg.status,
        );
    }
    const asset: string | undefined = regData?.value?.asset;
    const uploadUrl: string | undefined =
        regData?.value?.uploadMechanism?.['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest']?.uploadUrl;
    // A 2xx registration missing either half is LinkedIn breaking its own contract. Surface the
    // status rather than a bare null so the queue shows "(200)" instead of nothing.
    if (!asset || !uploadUrl) {
        throw new MediaUploadError(
            `LinkedIn registered the upload but returned no ${asset ? 'upload URL' : 'asset URN'} (${reg.status})`,
            reg.status,
        );
    }

    const put = await fetch(uploadUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': image.mimeType },
        body: await fetchImageBytes(image.url),
    });
    if (!put.ok) {
        // The media host answers with JSON on some rejections and plain text/HTML on others (it is
        // not the same service as api.linkedin.com), so read it as text and only then try JSON.
        const raw = await put.text().catch(() => '');
        let message = '';
        try { message = JSON.parse(raw)?.message || ''; } catch { /* not JSON — fall through */ }
        throw new MediaUploadError(message || `LinkedIn media upload failed (${put.status})`, put.status);
    }
    return asset;
}

// Resolve the member's author URN via OpenID userinfo (preferred; needs the 'openid'/'profile'
// scope) then the legacy /v2/me. Returns a urn:li:person:… string, or an error for the harness.
export async function resolveLinkedInAuthor(token: string): Promise<{ ok: true; urn: string } | { ok: false; status: number | null; error: string }> {
    const info = await fetch('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${token}` } });
    if (info.ok) {
        const d: any = await info.json().catch(() => ({}));
        if (d?.sub) return { ok: true, urn: `urn:li:person:${d.sub}` };
    }
    const me = await fetch('https://api.linkedin.com/v2/me', { headers: { Authorization: `Bearer ${token}`, 'X-Restli-Protocol-Version': '2.0.0' } });
    const md: any = await me.json().catch(() => ({}));
    if (me.ok && md?.id) return { ok: true, urn: `urn:li:person:${md.id}` };
    return { ok: false, status: me.status, error: md?.message || `LinkedIn identity error (${me.status})` };
}

// ── Threads ───────────────────────────────────────────────────────────────────────────────────────
// Two-step publish, same shape as Instagram: create a media container, then publish it by id.
// Text-first — media_type TEXT unless the draft carries an image, in which case Threads fetches
// image_url ITSELF (so the URL must be publicly reachable; a presigned R2 GET qualifies).
//
// Shared with sync-action.ts's threads_create_post handler so the chat-driven path and the
// scheduled-publish path cannot drift apart.

export const THREADS_TEXT_MAX = 500;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** How long to wait for a Threads video container to transcode, and how often to ask. */
export const THREADS_VIDEO_POLL_MS = 3000;
export const THREADS_VIDEO_MAX_POLLS = 20;   // ~60s — past that the tick gives the post back

/**
 * Poll a Threads media container until it is publishable.
 *
 * Threads reports `status` as IN_PROGRESS → FINISHED (or ERROR/EXPIRED). Publishing before FINISHED
 * is rejected, so this is not optional for video. Returns a DriverResult so the caller can hand the
 * failure straight back with the platform's own error text.
 */
async function awaitThreadsContainer(containerId: string, token: string): Promise<DriverResult> {
    for (let attempt = 0; attempt < THREADS_VIDEO_MAX_POLLS; attempt++) {
        const res = await fetch(
            `https://graph.threads.net/v1.0/${encodeURIComponent(containerId)}?fields=status,error_message`,
            { headers: { Authorization: `Bearer ${token}` } },
        );
        const data: any = await res.json().catch(() => ({}));
        const status = String(data?.status || '').toUpperCase();
        if (status === 'FINISHED') return { ok: true, id: containerId };
        if (status === 'ERROR' || status === 'EXPIRED') {
            return { ok: false, status: null, error: data?.error_message || `Threads could not process the video (${status}).` };
        }
        await sleep(THREADS_VIDEO_POLL_MS);
    }
    // Retryable by nature: the container may still finish, and the post is safer left in the queue.
    return { ok: false, status: 503, error: 'Threads is still processing the video. It will be retried shortly.' };
}

export async function publishThreads(
    text: string,
    token: string,
    threadsUserId: string | null,
    media: PostImage | PostImage[] | null,
): Promise<DriverResult> {
    const items = mediaItems(media);

    // ── Carousel ────────────────────────────────────────────────────────────────────────────────
    // Threads builds a carousel from CHILD containers: one per slide (is_carousel_item=true, no
    // text), then a CAROUSEL parent that carries the text and lists the children. Video children
    // still have to finish transcoding, so each one is awaited before the parent is created —
    // publishing a parent whose children are not FINISHED fails on Threads' side.
    if (items.length > 1) {
        const uid = encodeURIComponent(threadsUserId || 'me');
        const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' };
        const childIds: string[] = [];
        for (const item of items) {
            const isVid = isVideoMedia(item);
            const params = new URLSearchParams({ media_type: isVid ? 'VIDEO' : 'IMAGE', is_carousel_item: 'true' });
            params.set(isVid ? 'video_url' : 'image_url', item.url);
            const res = await fetch(`https://graph.threads.net/v1.0/${uid}/threads`, { method: 'POST', headers: authHeaders, body: params });
            const data: any = await res.json().catch(() => ({}));
            if (!res.ok || !data?.id) {
                return { ok: false, status: res.status, ...metaError(data, `Threads carousel item failed (${res.status})`) };
            }
            if (isVid) {
                const ready = await awaitThreadsContainer(String(data.id), token);
                if (!ready.ok) return ready;
            }
            childIds.push(String(data.id));
        }

        const parentParams = new URLSearchParams({
            media_type: 'CAROUSEL',
            children: childIds.join(','),
            text: text.slice(0, THREADS_TEXT_MAX),
        });
        const parentRes = await fetch(`https://graph.threads.net/v1.0/${uid}/threads`, { method: 'POST', headers: authHeaders, body: parentParams });
        const parentData: any = await parentRes.json().catch(() => ({}));
        if (!parentRes.ok || !parentData?.id) {
            return { ok: false, status: parentRes.status, ...metaError(parentData, `Threads carousel container failed (${parentRes.status})`) };
        }
        const pubRes = await fetch(`https://graph.threads.net/v1.0/${uid}/threads_publish`, {
            method: 'POST', headers: authHeaders, body: new URLSearchParams({ creation_id: String(parentData.id) }),
        });
        const pubData: any = await pubRes.json().catch(() => ({}));
        if (!pubRes.ok || !pubData?.id) {
            return { ok: false, status: pubRes.status, ...metaError(pubData, `Threads publish error (${pubRes.status})`) };
        }
        return { ok: true, id: String(pubData.id) };
    }

    const image = items[0] ?? null;
    // tenantId carries the Threads user id captured at connect time; 'me' is the documented
    // fallback and resolves to the token's owner.
    const uid = encodeURIComponent(threadsUserId || 'me');
    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' };
    const body = text.slice(0, THREADS_TEXT_MAX);

    // 1. Create the container.
    const video = isVideoMedia(image);
    const containerParams = new URLSearchParams({
        media_type: video ? 'VIDEO' : image ? 'IMAGE' : 'TEXT',
        text: body,
    });
    if (image) containerParams.set(video ? 'video_url' : 'image_url', image.url);
    const containerRes = await fetch(`https://graph.threads.net/v1.0/${uid}/threads`, {
        method: 'POST', headers: authHeaders, body: containerParams,
    });
    const containerData: any = await containerRes.json().catch(() => ({}));
    if (!containerRes.ok || !containerData?.id) {
        return { ok: false, status: containerRes.status, ...metaError(containerData, `Threads container error (${containerRes.status})`) };
    }

    // 1a. A VIDEO container is not ready the instant it is created — Threads transcodes first, and
    // publishing an IN_PROGRESS container fails. Images are ready immediately, so only video pays
    // this cost. Bounded: if it hasn't finished by the end, report that rather than hanging the tick.
    if (video) {
        const ready = await awaitThreadsContainer(String(containerData.id), token);
        if (!ready.ok) return ready;
    }

    // 2. Publish it.
    const publishRes = await fetch(`https://graph.threads.net/v1.0/${uid}/threads_publish`, {
        method: 'POST', headers: authHeaders, body: new URLSearchParams({ creation_id: String(containerData.id) }),
    });
    const publishData: any = await publishRes.json().catch(() => ({}));
    if (!publishRes.ok || !publishData?.id) {
        return { ok: false, status: publishRes.status, ...metaError(publishData, `Threads publish error (${publishRes.status})`) };
    }
    return { ok: true, id: String(publishData.id) };
}

// ── YouTube ───────────────────────────────────────────────────────────────────────────────────────
// Resumable upload: POST the snippet/status metadata to open a session, then PUT the bytes to the
// session URL returned in the Location header.
//
// Shared with sync-action.ts's youtube_upload_video handler.
//
// The bytes go up in fixed-size chunks with Content-Range, each pulled from the source with its own
// ranged GET, so peak memory is one chunk rather than the whole file. YouTube answers every
// non-final chunk with 308 + a `Range` header naming the last byte it actually stored; we resume
// from THAT offset rather than assuming our own, which is what makes a retried chunk safe.
//
// (This replaced a single buffered PUT — Buffer.from(await res.arrayBuffer()) — whose ceiling was
// whatever the function's memory allowed. Fine for short marketing clips, fatal for long-form.)
//
// Wall clock is handled separately: pass `deadlineMs` and the loop stops at a chunk boundary,
// returning `incomplete` state that a later invocation feeds back as `resume`. See
// publish-youtube-background.ts. Without a deadline the call runs to completion as before.

// Scheduled YouTube posts publish public. This was temporarily 'private' from 2026-07-19 while the
// publish path was being verified live for the first time; flipped back on the prod promote
// (2026-07-20) as that comment instructed.
//
// Note this is only the ceiling we ask for. A Google Cloud project that has not passed YouTube's
// upload audit forces private regardless of what we send, so if uploads still land private after
// this change, the audit is the thing to check — not this constant.
//
// This is the DEFAULT, not a hard override: callers may still pass an explicit privacyStatus, which
// is how the self-test pins itself to 'private' independently of this value.
export const YOUTUBE_DEFAULT_PRIVACY: 'public' | 'private' | 'unlisted' = 'public';

export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_DESCRIPTION_MAX = 5000;

export interface YouTubeMeta {
    title: string;
    description: string;
    tags: string[];
    /** 'shorts' appends the #Shorts marker YouTube uses to classify the upload. */
    format?: string;
}

/**
 * Split a composer caption into a YouTube title + description. The composer has one caption
 * field, so the first non-empty line becomes the title (capped at 100) and the whole caption
 * becomes the description — the same convention creators use when cross-posting.
 *
 * `linkLine` is the post's link as the other publishers append it (src/utils/post-link.ts →
 * postLinkLine). It joins the DESCRIPTION only: a URL in a YouTube title is not a link, just
 * characters spent against the 100 the title has.
 */
export function youtubeMetaFromCaption(caption: string, hashtags: string, format?: string, linkLine?: string | null): YouTubeMeta {
    const text = (caption || '').trim();
    const firstLine = text.split('\n').map(l => l.trim()).find(Boolean) || 'New video';
    let title = firstLine.slice(0, YOUTUBE_TITLE_MAX);
    if (String(format ?? '').toLowerCase() === 'shorts' && !/#shorts/i.test(title)) {
        title = `${title.slice(0, YOUTUBE_TITLE_MAX - 8)} #Shorts`.trim();
    }
    const description = [text, hashtags, linkLine].filter(Boolean).join('\n\n').slice(0, YOUTUBE_DESCRIPTION_MAX);
    const tags = (hashtags || '').split(/[\s,]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 30);
    return { title, description, tags, format };
}

/**
 * A YouTube draft handed over from the Video Producer starts with the VIDEO'S title on its own first
 * line, because youtubeMetaFromCaption takes the title from that line. Without it the suggested words
 * (often one long sentence) became the title, cut mid-word at ~92 characters plus " #Shorts"
 * (staging test 2026-11-30, post 223). Unchanged when there is no title or the first line already is
 * it. YouTube refuses "<" and ">" in titles, so they are dropped.
 */
export function captionWithYoutubeTitle(caption: string, title?: string | null): string {
    const text = (caption || '').trim();
    const t = String(title ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, YOUTUBE_TITLE_MAX);
    if (!t) return text;
    const first = text.split('\n').map(l => l.trim()).find(Boolean) || '';
    if (first.toLowerCase() === t.toLowerCase()) return text;
    return text ? `${t}\n\n${text}` : t;
}

// Read the authenticated channel (read-only preflight for the harness). Proves the OAuth token and
// upload scope resolve to a real channel WITHOUT uploading anything.
/**
 * Read-only Threads credential check for the publisher self-test: proves the token resolves to a
 * real profile without publishing anything. Threads posts cannot be created privately, so a
 * preflight that publishes nothing is the only non-destructive check available here.
 */
export async function fetchThreadsIdentity(token: string): Promise<DriverResult> {
    const res = await fetch('https://graph.threads.net/v1.0/me?fields=id,username', {
        headers: { Authorization: `Bearer ${token}` },
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.id) return { ok: true, id: `${data.username ? `@${data.username} ` : ''}(${data.id})` };
    return { ok: false, status: res.status, ...metaError(data, `Threads API error (${res.status})`) };
}

export async function fetchYouTubeIdentity(token: string): Promise<DriverResult> {
    const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
        headers: { Authorization: `Bearer ${token}` },
    });
    const data: any = await res.json().catch(() => ({}));
    const channel = data?.items?.[0];
    if (res.ok && channel?.id) return { ok: true, id: `${channel.snippet?.title ?? 'channel'} (${channel.id})` };
    return { ok: false, status: res.status, error: data?.error?.message || `YouTube API error (${res.status})` };
}

// Google requires every non-final chunk to be a multiple of 256 KiB.
const YT_CHUNK_MULTIPLE = 256 * 1024;
export const YT_CHUNK_SIZE = 8 * 1024 * 1024;   // 8 MiB — peak memory per chunk.
const YT_CHUNK_ATTEMPTS = 4;                    // per-chunk retries before giving up.
// Leave room for one more source GET + PUT round trip before the runtime kills us. Stopping a chunk
// short of the deadline costs one extra invocation; overrunning loses the whole tick's work.
const YT_DEADLINE_MARGIN_MS = 20_000;

/**
 * Enough to continue an upload in a LATER function invocation. YouTube keeps a resumable session
 * alive for about a week, so this survives comfortably between cron ticks.
 *
 * `offset` is advisory — a resume always re-queries the session for the authoritative offset before
 * sending anything, because the previous invocation may have been killed after YouTube stored a
 * chunk but before we recorded it.
 */
export interface YouTubeResumeState {
    uploadUrl: string;
    total: number;
    offset: number;
}

export type YouTubeOutcome =
    | { kind: 'done'; id: string }
    | { kind: 'incomplete'; state: YouTubeResumeState }
    | { kind: 'failed'; status: number | null; error: string };

export interface YouTubePublishOpts {
    chunkSize?: number;
    /**
     * Defaults to YOUTUBE_DEFAULT_PRIVACY (currently 'public'). The self-test passes 'private'
     * explicitly so a verification upload stays private regardless of what the default is.
     *
     * NB: a Google Cloud project that has not passed YouTube's upload audit forces private no
     * matter what we send here — a video landing private is not evidence this value is wrong.
     */
    privacyStatus?: 'public' | 'private' | 'unlisted';
    /** Absolute epoch-ms wall-clock budget; the loop stops cleanly at a chunk boundary before it. */
    deadlineMs?: number;
    /** Continue a session opened by an earlier invocation (from a previous `incomplete`). */
    resume?: YouTubeResumeState;
    /**
     * The video contains AI-made footage (src/utils/ai-disclosure.ts): YouTube's "altered or synthetic
     * content" disclosure, status.containsSyntheticMedia. Plan §6 / Phase 7, 2026-11-11.
     */
    containsSyntheticMedia?: boolean;
}

// What the source URL can support. A presigned R2 GET honours Range and reports a length, which is
// the path that gets true chunking + resume; anything else gets a single streamed PUT, which still
// avoids buffering but cannot resume.
async function probeVideoSource(url: string): Promise<{ size: number | null; rangeSupported: boolean; contentType: string; reachable: boolean }> {
    // A ranged GET is the honest probe: HEAD is often unsupported on object stores, and a 206 proves
    // Range works rather than trusting an Accept-Ranges advertisement.
    try {
        const res = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0' } });
        const contentType = res.headers.get('content-type') || 'video/mp4';
        if (res.status === 206) {
            // Content-Range: bytes 0-0/12345 — the total is the only trustworthy size here.
            const total = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1];
            await res.body?.cancel().catch(() => { /* already drained */ });
            if (total) return { size: Number(total), rangeSupported: true, contentType, reachable: true };
        }
        await res.body?.cancel().catch(() => { /* already drained */ });
        // 200 means Range was ignored and we were handed the whole file — don't chunk against it.
        const len = res.headers.get('content-length');
        return {
            size: res.status === 200 && len ? Number(len) : null,
            rangeSupported: false,
            contentType,
            reachable: res.ok || res.status === 206,
        };
    } catch {
        return { size: null, rangeSupported: false, contentType: 'video/mp4', reachable: false };
    }
}

// Ask the session where it actually is. Used on resume, and after a failed chunk, so we continue
// from YouTube's offset rather than replaying bytes it already holds.
async function queryYouTubeOffset(uploadUrl: string, total: number): Promise<number | null> {
    const res = await fetch(uploadUrl, {
        method: 'PUT',
        // No hand-set Content-Length: fetch sends 0 for an empty PUT itself (see the chunk PUT below).
        headers: { 'Content-Range': `bytes */${total}` },
    });
    // null means "the session is gone" — reserved for an HTTP failure. A live session that has
    // stored NOTHING yet answers 308 with no Range header at all, which is offset 0, not death.
    // Conflating the two aborts every upload interrupted before its first chunk landed.
    if (res.status !== 308 && res.status !== 200 && res.status !== 201) return null;
    return parseYouTubeOffset(res.headers.get('range')) ?? 0;
}

// `Range: bytes=0-262143` → the next byte to send (262144). Absent header means nothing stored yet.
function parseYouTubeOffset(header: string | null): number | null {
    const end = /bytes=0-(\d+)/.exec(header ?? '')?.[1];
    return end == null ? null : Number(end) + 1;
}

/**
 * Node's fetch reports every network-level failure (DNS, refused or reset connection, TLS, a body
 * that doesn't match its Content-Length) as the bare message "fetch failed", with the real reason
 * on `err.cause`. Recording only the message left a stuck YouTube post saying "fetch failed" and
 * nothing else (post 185 on staging, 2026-11-04). This keeps the cause's code and message.
 */
export function describeNetworkError(err: unknown): string {
    if (!(err instanceof Error)) return String(err);
    const cause = (err as Error & { cause?: unknown }).cause as { code?: string; message?: string } | undefined;
    if (!cause || typeof cause !== 'object') return err.message;
    const detail = [cause.code, cause.message].filter(Boolean).join(': ');
    return detail && !err.message.includes(detail) ? `${err.message} (${detail})` : err.message;
}

/** Re-throw a network failure with the step it happened in, so the post's failure reason says where. */
async function atStep<T>(step: string, run: () => Promise<T>): Promise<T> {
    try { return await run(); }
    catch (err) { throw new Error(`${step}: ${describeNetworkError(err)}`, { cause: err }); }
}

/**
 * Upload a video over YouTube's resumable protocol, chunked so peak memory is one chunk.
 *
 * Returns `incomplete` when a `deadlineMs` is set and the wall clock runs out mid-upload; feed that
 * state back as `opts.resume` later to carry on. Without a deadline it runs to completion.
 */
export async function publishYouTubeResumable(
    meta: YouTubeMeta,
    token: string,
    video: PostVideo | null,
    opts: YouTubePublishOpts = {},
): Promise<YouTubeOutcome> {
    if (!video) return { kind: 'failed', status: null, error: 'YouTube posts require a video — attach one before publishing.' };

    // Resuming: the session already exists, so skip the probe + init and go straight back to the
    // bytes. Re-query for the true offset first — the invocation that produced this state may have
    // been killed after YouTube stored a chunk but before the write landed.
    if (opts.resume) {
        const { uploadUrl, total } = opts.resume;
        const confirmed = await atStep('Checking the YouTube upload session', () => queryYouTubeOffset(uploadUrl, total));
        if (confirmed == null) {
            return { kind: 'failed', status: null, error: 'The YouTube upload session expired before the video finished. It will start over.' };
        }
        if (confirmed >= total) {
            return { kind: 'failed', status: null, error: 'YouTube has the whole video but did not confirm it. Check the channel before retrying.' };
        }
        return atStep('Sending the video to YouTube', () =>
            uploadYouTubeChunked(uploadUrl, video.url, total, opts.chunkSize ?? YT_CHUNK_SIZE, opts.deadlineMs, confirmed));
    }

    // 1. Probe the source FIRST — its size and media type belong on the session-open request, and a
    // dead source should fail before we book a session against the channel's daily upload quota.
    const probe = await probeVideoSource(video.url);
    if (!probe.reachable) {
        return { kind: 'failed', status: null, error: 'Could not fetch the video from storage — re-attach it and try again.' };
    }

    // 2. Open the resumable session with the SEO metadata. X-Upload-Content-* describe the MEDIA;
    // this request's own Content-Type describes the metadata JSON in the body.
    const initRes = await atStep('Starting the YouTube upload', () => fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': video.mimeType || probe.contentType,
            ...(probe.size ? { 'X-Upload-Content-Length': String(probe.size) } : {}),
        },
        body: JSON.stringify({
            snippet: {
                title: meta.title.slice(0, YOUTUBE_TITLE_MAX),
                description: meta.description.slice(0, YOUTUBE_DESCRIPTION_MAX),
                tags: meta.tags.slice(0, 30),
                categoryId: '22', // People & Blogs (safe default)
            },
            status: { privacyStatus: opts.privacyStatus ?? YOUTUBE_DEFAULT_PRIVACY, selfDeclaredMadeForKids: false, ...(opts.containsSyntheticMedia ? { containsSyntheticMedia: true } : {}) },
        }),
    }));
    const uploadUrl = initRes.headers.get('location');
    if (!initRes.ok || !uploadUrl) {
        const err: any = await initRes.json().catch(() => ({}));
        return { kind: 'failed', status: initRes.status, error: err?.error?.message || `YouTube upload session error (${initRes.status})` };
    }

    // 3. Send the bytes.
    const size = probe.size;
    return atStep('Sending the video to YouTube', () => probe.rangeSupported && size && size > 0
        ? uploadYouTubeChunked(uploadUrl, video.url, size, opts.chunkSize ?? YT_CHUNK_SIZE, opts.deadlineMs, 0)
        : uploadYouTubeStreamed(uploadUrl, video.url, size, video.mimeType || probe.contentType));
}

// Chunked + resumable. Peak memory is one chunk.
async function uploadYouTubeChunked(
    uploadUrl: string,
    videoUrl: string,
    total: number,
    rawChunkSize: number,
    deadlineMs: number | undefined,
    startOffset: number,
): Promise<YouTubeOutcome> {
    // Round down to a 256 KiB boundary; never below one multiple.
    const chunkSize = Math.max(YT_CHUNK_MULTIPLE, Math.floor(rawChunkSize / YT_CHUNK_MULTIPLE) * YT_CHUNK_MULTIPLE);
    let offset = startOffset;
    let attempts = 0;

    while (offset < total) {
        // Stop at a chunk boundary while there's still time to hand back clean state. Being killed
        // mid-chunk instead would lose the session URL and restart the whole video from zero.
        if (deadlineMs != null && Date.now() + YT_DEADLINE_MARGIN_MS >= deadlineMs) {
            return { kind: 'incomplete', state: { uploadUrl, total, offset } };
        }

        const end = Math.min(offset + chunkSize, total) - 1;

        // Pull just this window from the source.
        const want = end - offset + 1;
        const srcRes = await fetch(videoUrl, { headers: { Range: `bytes=${offset}-${end}` } });
        if (srcRes.status !== 206 && srcRes.status !== 200) {
            return { kind: 'failed', status: srcRes.status, error: 'Could not fetch the video from storage — re-attach it and try again.' };
        }
        // 200 means the source ignored Range. That is legitimate when the window covers the whole
        // object (many servers answer 200 rather than 206 for a range spanning everything), but on
        // a large file it means the body is the ENTIRE video — reading it would reintroduce exactly
        // the whole-file buffering this function exists to avoid. Check the advertised length and
        // bail BEFORE touching the body, since arrayBuffer() is the point of no return.
        if (srcRes.status === 200) {
            const advertised = Number(srcRes.headers.get('content-length') ?? NaN);
            if (Number.isFinite(advertised) && advertised > want) {
                await srcRes.body?.cancel().catch(() => { /* already gone */ });
                return {
                    kind: 'failed',
                    status: null,
                    error: 'The video source stopped honouring range requests part-way through the upload.',
                };
            }
        }
        const chunk = Buffer.from(await srcRes.arrayBuffer());
        if (chunk.byteLength === 0) {
            return { kind: 'failed', status: null, error: 'The video source returned no bytes for the requested range.' };
        }
        // Trim anything past the window so Content-Range stays honest (a source with no
        // content-length header can still overshoot without the guard above catching it).
        const body = chunk.byteLength > want ? chunk.subarray(0, want) : chunk;
        const last = offset + body.byteLength - 1;

        const putRes = await fetch(uploadUrl, {
            method: 'PUT',
            // ⚠️ No hand-set Content-Length. fetch derives it from a Buffer body and adds its own, and
            // on the deployed runtime the two merged into "N, N", which undici refuses before sending:
            // "fetch failed (UND_ERR_INVALID_ARG: invalid content-length header)". Every YouTube upload
            // failed that way (post 185 on staging, 2026-11-04). The streamed PUT keeps its header,
            // because fetch cannot know a stream's length and so never adds one there.
            headers: { 'Content-Range': `bytes ${offset}-${last}/${total}` },
            body,
        });

        // Terminal success — the final chunk carries the video resource.
        if (putRes.status === 200 || putRes.status === 201) {
            const data: any = await putRes.json().catch(() => ({}));
            if (data?.id) return { kind: 'done', id: String(data.id) };
            return { kind: 'failed', status: putRes.status, error: data?.error?.message || 'YouTube accepted the upload but returned no video id.' };
        }

        // Incomplete — advance to the offset YouTube reports it actually stored.
        if (putRes.status === 308) {
            const confirmed = parseYouTubeOffset(putRes.headers.get('range'));
            const next = confirmed ?? last + 1;
            // A 308 that doesn't move the offset would spin this loop forever (and a serverless
            // function has no one to notice). Treat stalled progress like a transient failure.
            if (next <= offset) {
                if (++attempts >= YT_CHUNK_ATTEMPTS) {
                    return { kind: 'failed', status: 308, error: 'YouTube stopped accepting the upload part-way through. Try again.' };
                }
                // Back off like the transient path: re-sending the same window immediately just
                // burns the retry budget against whatever is wedged on YouTube's side.
                await new Promise((r) => setTimeout(r, 500 * 2 ** (attempts - 1)));
                continue;
            }
            attempts = 0;
            offset = next;
            continue;
        }

        // Transient — re-sync against the session and retry the same window.
        if (isDriverRetryable(putRes.status) && ++attempts < YT_CHUNK_ATTEMPTS) {
            await new Promise((r) => setTimeout(r, 500 * 2 ** (attempts - 1)));
            const confirmed = await queryYouTubeOffset(uploadUrl, total);
            if (confirmed != null) offset = confirmed;
            continue;
        }

        const data: any = await putRes.json().catch(() => ({}));
        return { kind: 'failed', status: putRes.status, error: data?.error?.message || `YouTube upload error (${putRes.status})` };
    }

    // Loop drained without a terminal 200/201: YouTube has every byte but never returned the resource.
    return { kind: 'failed', status: null, error: 'YouTube received the whole video but did not confirm it. Check the channel before retrying.' };
}

// Fallback for sources that won't serve ranges: stream the body straight through in one PUT. Still
// no full-file buffer, but a failure restarts from zero — nothing to resume against.
//
// NOTE: this path cannot honour a deadline. There is no chunk boundary to stop at, so a video too
// slow for the invocation's budget is simply killed mid-PUT and returns nothing at all. The caller
// must therefore count attempts on its own (publish-social-posts' stale sweep does), or such a
// video would be retried from zero forever.
async function uploadYouTubeStreamed(
    uploadUrl: string,
    videoUrl: string,
    size: number | null,
    contentType: string,
): Promise<YouTubeOutcome> {
    const srcRes = await fetch(videoUrl);
    if (!srcRes.ok || !srcRes.body) {
        return { kind: 'failed', status: srcRes.status, error: 'Could not fetch the video from storage — re-attach it and try again.' };
    }

    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (size) headers['Content-Length'] = String(size);

    const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers,
        body: srcRes.body,
        // Node streams a request body only in half-duplex mode; without this fetch rejects a stream body.
        duplex: 'half',
    } as RequestInit & { duplex: 'half' });

    const data: any = await putRes.json().catch(() => ({}));
    if (putRes.ok && data?.id) return { kind: 'done', id: String(data.id) };
    return { kind: 'failed', status: putRes.status, error: data?.error?.message || `YouTube upload error (${putRes.status})` };
}

/**
 * Run-to-completion wrapper for callers with no wall-clock budget (the cron's inline path and
 * sync-action's chat handler). Flattens to the DriverResult every other driver returns; an
 * `incomplete` here would mean a deadline was passed, which this signature can't express.
 */
export async function publishYouTube(
    meta: YouTubeMeta,
    token: string,
    video: PostVideo | null,
    opts: Omit<YouTubePublishOpts, 'deadlineMs' | 'resume'> = {},
): Promise<DriverResult> {
    const outcome = await publishYouTubeResumable(meta, token, video, opts);
    if (outcome.kind === 'done') return { ok: true, id: outcome.id };
    if (outcome.kind === 'failed') return { ok: false, status: outcome.status, error: outcome.error };
    return { ok: false, status: null, error: 'The upload ran out of time before finishing.' };
}

// ── Facebook (Graph API) ──────────────────────────────────────────────────────────────────────────
// Image → /{pageId}/photos (caption becomes the post text); text/link → /{pageId}/feed.
export async function publishFacebook(pageId: string, pageToken: string, text: string, media: PostImage | PostImage[] | null): Promise<DriverResult> {
    const items = mediaItems(media);

    // ── Multi-photo post ────────────────────────────────────────────────────────────────────────
    // Facebook has no "carousel" endpoint. The equivalent is: upload each photo UNPUBLISHED (so it
    // never appears on the page as its own post), then create one feed post that attaches them all.
    // Skipping `published: false` is the classic mistake — it produces N separate photo posts on the
    // page plus the real one, which no amount of retrying undoes.
    if (items.length > 1) {
        const attached: Array<{ media_fbid: string }> = [];
        for (const item of items) {
            if (isVideoMedia(item)) return { ok: false, status: null, error: 'Facebook multi-image posts cannot include a video.' };
            const res = await fetch(`https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}/photos`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: item.url, published: false, access_token: pageToken }),
            });
            const data: any = await res.json().catch(() => ({}));
            if (!res.ok || !data?.id) {
                return { ok: false, status: res.status, ...metaError(data, `Facebook photo upload failed (${res.status})`) };
            }
            attached.push({ media_fbid: String(data.id) });
        }
        const feedRes = await fetch(`https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}/feed`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: text, attached_media: attached, access_token: pageToken }),
        });
        const feedData: any = await feedRes.json().catch(() => ({}));
        const feedId = feedData?.post_id || feedData?.id;
        if (feedRes.ok && feedId) return { ok: true, id: String(feedId) };
        return { ok: false, status: feedRes.status, ...metaError(feedData, `Facebook API error (${feedRes.status})`) };
    }

    const image = items[0] ?? null;
    // Three endpoints, one per kind of post. /videos takes a remote file_url exactly as /photos takes
    // `url`, so a video costs no extra round trip — Facebook fetches the presigned R2 object itself.
    const video = isVideoMedia(image);
    const endpoint = video
        ? `https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}/videos`
        : image
            ? `https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}/photos`
            : `https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}/feed`;
    const body: Record<string, string> = video
        ? { file_url: image!.url, description: text, access_token: pageToken }
        : image
            ? { url: image.url, caption: text, access_token: pageToken }
            : { message: text, access_token: pageToken };

    const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    const id = data?.post_id || data?.id;
    if (res.ok && id) return { ok: true, id: String(id) };
    return { ok: false, status: res.status, ...metaError(data, `Facebook API error (${res.status})`) };
}

// GET /{pageId}?fields=access_token → the Page access token (requires pages_manage_posts).
export async function derivePageToken(userToken: string, pageId: string): Promise<string | null> {
    const res = await fetch(`https://graph.facebook.com/${FB_GRAPH_VERSION}/${pageId}?fields=access_token&access_token=${encodeURIComponent(userToken)}`);
    const data: any = await res.json().catch(() => ({}));
    return res.ok ? (data?.access_token ?? null) : null;
}

// Resolve a Page id + Page access token for an org. Prefers a dedicated 'facebook' connection and
// otherwise falls back to the org's Meta (Instagram) connection, whose metadata carries the linked
// Page id and a user token with pages_manage_posts. Shared by the FB publisher and the harness.
export async function resolveFacebookPageCredentials(
    db: any,
    args: { organisationId: number; connectionId?: number | null },
): Promise<{ pageId: string; pageToken: string }> {
    // 1) Dedicated facebook connection, if one exists (by id, else org-active).
    const fbWhere = args.connectionId
        ? eq(systemConnections.id, args.connectionId)
        : and(
            eq(systemConnections.organisationId, args.organisationId),
            eq(systemConnections.serviceName, 'facebook'),
            eq(systemConnections.isActive, true),
          );
    // Newest-first — see resolveSocialCredentials above.
    const [fbConn] = await db.select({
        vaultRefKey: systemConnections.vaultRefKey,
        externalUserId: systemConnections.externalUserId,
        metadata: systemConnections.metadata,
    }).from(systemConnections).where(fbWhere).orderBy(desc(systemConnections.updatedAt)).limit(1);

    if (fbConn?.vaultRefKey) {
        const secret = await getSecret(db, fbConn.vaultRefKey);
        const token = secret?.token as string | undefined;
        const pageId = fbConn.externalUserId || ((fbConn.metadata as any)?.fbPageId ?? null);
        if (token && pageId) {
            // ⚠️ NO `?? token` fallback here. It used to fall back to the raw USER token when the
            // Page token could not be derived — and a user token POSTed to /{pageId}/feed makes
            // Meta reply "(#200) The permission(s) publish_actions are not available. It has been
            // deprecated." We have never requested publish_actions; the message describes Meta's
            // guess at what we wanted, not our request. It reads as an App Review problem and costs
            // hours in the dashboard, when the real cause is local and specific: this token has no
            // granted relationship to this Page. The fallback branch below already threw in exactly
            // this situation — the two disagreed, and this one was wrong.
            const pageToken = await derivePageToken(token, pageId);
            if (!pageToken) {
                throw new Error(
                    `Could not obtain a Page access token for Facebook Page ${pageId}. The stored Meta ` +
                    `token does not administer this Page — reconnect the Page and make sure it is ticked ` +
                    `on Meta's consent screen.`,
                );
            }
            return { pageId, pageToken };
        }
    }

    // 2) Fall back to the org's Meta/Instagram connection (the only place a linked Page lives).
    // Newest-first — see resolveSocialCredentials above.
    const [meta] = await db.select({
        vaultRefKey: systemConnections.vaultRefKey,
        metadata: systemConnections.metadata,
    }).from(systemConnections).where(and(
        eq(systemConnections.organisationId, args.organisationId),
        eq(systemConnections.serviceName, 'instagram'),
        eq(systemConnections.isActive, true),
    )).orderBy(desc(systemConnections.updatedAt)).limit(1);

    const pageId = (meta?.metadata as any)?.fbPageId as string | undefined;
    if (!meta?.vaultRefKey || !pageId) {
        throw new Error('No connected Facebook Page for this post. Connect a Facebook Page (via the Meta integration) to publish.');
    }
    const secret = await getSecret(db, meta.vaultRefKey);
    const userToken = secret?.token as string | undefined;
    if (!userToken) throw new Error('No Meta token in vault for connection.');

    const pageToken = await derivePageToken(userToken, pageId);
    if (!pageToken) throw new Error('Could not obtain a Page access token from the Meta connection.');
    return { pageId, pageToken };
}
