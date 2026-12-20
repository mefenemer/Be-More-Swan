// src/utils/meta-comments.ts
// Comments on the business's OWN Facebook Page and Instagram posts, for the Comments tab
// (docs/engage-tab-plan.md step 4, docs/meta-app-review-comments.md). page-comments.ts calls in here;
// this file holds the Graph calls and the pure parsing, so the parsing is unit-tested.
//
//   fetchFacebookComments / fetchInstagramComments — GET a post's comments, with the replies under each
//   parseFacebookComments / parseInstagramComments — Meta's answer → comments to keep + ones already answered (pure)
//   postMetaReply — the ONLY write: one reply under one comment, from a person's click (page-comments.ts postReply)
//
// Permissions: pages_read_user_content + pages_manage_engagement (Facebook), instagram_manage_comments
// (Instagram). NOT approved yet, so META_COMMENTS_ENABLED (env, 'true' to switch on) gates them on the
// Facebook Login dialog and every path here — off, nothing reads or posts. The same pattern as
// META_MESSAGING_ENABLED (meta-messaging.ts).
//
// Never: comments on anyone else's posts, likes, hiding or deleting comments.

import { FB_GRAPH_VERSION } from './social-publish';

export type MetaCommentPlatform = 'facebook' | 'instagram';

/** The permissions comment replies need on top of the posting ones (meta-oauth.ts SCOPES). */
export const COMMENT_SCOPES = ['pages_read_user_content', 'pages_manage_engagement', 'instagram_manage_comments'] as const;

export function metaCommentsEnabled(env: Record<string, string | undefined> = process.env): boolean {
    return env.META_COMMENTS_ENABLED === 'true';
}

/** `base` plus the comment permissions when switched on. Never duplicates one already in `base`. */
export function withCommentScopes(base: string, enabled: boolean): string {
    if (!enabled) return base;
    const have = new Set(base.split(',').map((s) => s.trim()).filter(Boolean));
    const extra = COMMENT_SCOPES.filter((s) => !have.has(s));
    return extra.length ? `${base},${extra.join(',')}` : base;
}

const GRAPH = `https://graph.facebook.com/${FB_GRAPH_VERSION}`;
/** Top-level comments read per post per fetch, newest first. */
export const META_COMMENTS_PER_POST = 50;
/** Replies read under each comment — enough to see whether the account already answered. */
const REPLIES_PER_COMMENT = 25;
const FETCH_MS = 6000;

export interface MetaComment {
    /** Meta's comment id. Stored as page_comments.comment_urn. */
    id: string;
    text: string;
    createdAt: Date | null;
    /** Page-scoped / Instagram-scoped id of who wrote it. Never a name. */
    fromId: string | null;
    /** Instagram only, and only to recognise the account's OWN comments; never stored. */
    fromUsername?: string | null;
}

export interface ParsedComments {
    /** Comments by other people, waiting for an answer. */
    toKeep: MetaComment[];
    /** comment id → the account's own reply already under it (answered on Facebook / Instagram itself). */
    answered: Map<string, MetaComment>;
}

type RawComment = { id?: unknown; message?: unknown; text?: unknown; created_time?: unknown; timestamp?: unknown; username?: unknown; from?: { id?: unknown; username?: unknown } | null };

function toComment(r: RawComment): MetaComment | null {
    const id = typeof r.id === 'string' ? r.id : null;
    const text = typeof r.message === 'string' ? r.message : typeof r.text === 'string' ? r.text : '';
    if (!id || !text.trim()) return null;
    const when = typeof r.created_time === 'string' ? r.created_time : typeof r.timestamp === 'string' ? r.timestamp : null;
    const d = when ? new Date(when.replace(/\+0000$/, 'Z')) : null;
    const uname = typeof r.from?.username === 'string' ? r.from.username : typeof r.username === 'string' ? r.username : null;
    return {
        id, text: text.slice(0, 4000), createdAt: d && !Number.isNaN(d.getTime()) ? d : null,
        fromId: r.from && typeof r.from.id === 'string' ? r.from.id : null, fromUsername: uname ? uname.toLowerCase() : null,
    };
}

/**
 * One post's comments → what to keep and what the account already answered. `selfId` is the Page id
 * (Facebook) or IG user id (Instagram): the account's own comments are never kept, and its reply
 * under a comment marks that comment answered. `repliesKey` is where Meta puts the replies:
 * `comments` on Facebook, `replies` on Instagram. Pure.
 */
function parseComments(body: unknown, selfId: string, repliesKey: 'comments' | 'replies', selfUsername: string | null = null): ParsedComments {
    const out: ParsedComments = { toKeep: [], answered: new Map() };
    const me = selfUsername ? selfUsername.toLowerCase().replace(/^@/, '') : null;
    // By id first; on Instagram also by @username, in case Graph scopes the id differently there.
    const isSelf = (c: MetaComment) => c.fromId === selfId || (!!me && c.fromUsername === me);
    const data = (body as { data?: unknown[] } | null)?.data;
    if (!Array.isArray(data)) return out;
    for (const raw of data) {
        const r = raw as RawComment & Record<string, { data?: unknown[] } | undefined>;
        const c = toComment(r);
        if (!c || isSelf(c)) continue;
        out.toKeep.push(c);
        const replies = Array.isArray(r[repliesKey]?.data) ? r[repliesKey]!.data! : [];
        for (const rr of replies) {
            const reply = toComment(rr as RawComment);
            if (reply && isSelf(reply)) { out.answered.set(c.id, reply); break; }
        }
    }
    return out;
}

export function parseFacebookComments(body: unknown, pageId: string): ParsedComments { return parseComments(body, pageId, 'comments'); }
export function parseInstagramComments(body: unknown, igUserId: string, igUsername: string | null = null): ParsedComments { return parseComments(body, igUserId, 'replies', igUsername); }

export interface MetaReadFailure { status: number; code: number | null; message: string }

async function getJson(url: string, deadline?: number): Promise<{ ok: true; body: unknown } | { ok: false; failure: MetaReadFailure }> {
    const ms = deadline ? Math.max(500, Math.min(FETCH_MS, deadline - Date.now())) : FETCH_MS;
    try {
        const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(ms) });
        const body = await res.json().catch(() => null) as { error?: { code?: number; message?: string } } | null;
        if (!res.ok || body?.error) return { ok: false, failure: { status: res.status, code: body?.error?.code ?? null, message: String(body?.error?.message ?? res.statusText).slice(0, 300) } };
        return { ok: true, body };
    } catch (err) {
        return { ok: false, failure: { status: 0, code: null, message: err instanceof Error ? err.message : String(err) } };
    }
}

/** A Facebook Page post's top-level comments with the replies under each. GET only. */
export async function fetchFacebookComments(pageToken: string, postId: string, deadline?: number) {
    const fields = `id,message,created_time,from{id},comments.limit(${REPLIES_PER_COMMENT}){id,message,created_time,from{id}}`;
    return getJson(`${GRAPH}/${encodeURIComponent(postId)}/comments?filter=toplevel&order=reverse_chronological&limit=${META_COMMENTS_PER_POST}&fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(pageToken)}`, deadline);
}

/** An Instagram post's comments with the replies under each. GET only. */
export async function fetchInstagramComments(pageToken: string, mediaId: string, deadline?: number) {
    const fields = 'id,text,timestamp,username,from{id,username},replies{id,text,timestamp,username,from{id,username}}';
    return getJson(`${GRAPH}/${encodeURIComponent(mediaId)}/comments?limit=${META_COMMENTS_PER_POST}&fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(pageToken)}`, deadline);
}

export type MetaReplyResult =
    | { ok: true; id: string | null }
    /** unconfirmed: Meta didn't answer or answered 5xx — the reply MAY be live. */
    | { ok: false; unconfirmed: boolean; status: number; error: string };

/**
 * Post ONE reply under ONE comment on the account's own post, as the Page / IG account. Called only
 * from page-comments.ts postReply, which only runs on a person's click.
 *   Facebook:  POST /{comment-id}/comments   (pages_manage_engagement)
 *   Instagram: POST /{comment-id}/replies    (instagram_manage_comments)
 */
export async function postMetaReply(platform: MetaCommentPlatform, pageToken: string, commentId: string, text: string): Promise<MetaReplyResult> {
    const edge = platform === 'instagram' ? 'replies' : 'comments';
    const name = platform === 'instagram' ? 'Instagram' : 'Facebook';
    let res: Response;
    try {
        res = await fetch(`${GRAPH}/${encodeURIComponent(commentId)}/${edge}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ message: text, access_token: pageToken }).toString(),
            signal: AbortSignal.timeout(10_000),
        });
    } catch {
        return { ok: false, unconfirmed: true, status: 0, error: `${name} didn’t answer.` };
    }
    const body = await res.json().catch(() => null) as { id?: string; error?: { code?: number; message?: string } } | null;
    if (res.ok && !body?.error) return { ok: true, id: typeof body?.id === 'string' ? body.id : null };
    if (res.status >= 500) return { ok: false, unconfirmed: true, status: res.status, error: `${name} didn’t confirm the reply.` };
    const code = Number(body?.error?.code);
    const error = code === 190
        ? `Your ${name} connection has expired. Reconnect it in Connections, then post the reply.`
        : code === 10 || (code >= 200 && code < 300)
            ? `${name} refused: this connection can’t reply to comments yet. Reconnect ${name} in Connections and allow comment access.`
            : `${name} refused the reply: ${String(body?.error?.message ?? res.statusText).slice(0, 200)}`;
    return { ok: false, unconfirmed: false, status: res.status, error };
}
