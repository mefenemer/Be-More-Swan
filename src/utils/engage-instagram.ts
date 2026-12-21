// src/utils/engage-instagram.ts
// The Engage tab's Instagram source: the newest posts of the business and creator accounts the user
// watches, read through Instagram's Business Discovery with the workspace's OWN Instagram connection.
// https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery
//
// Permissions: instagram_basic + instagram_manage_insights + pages_read_engagement — all approved for the
// app on 2026-11-18 (docs/meta-app-review-submission.md). Meta adds one condition: when the person's role
// on the Facebook Page comes through Business Manager, the token also needs ads_read or ads_management,
// which the app does not request. That shows up as a permission error, and the tab says so in words.
//
// READ-ONLY. Only GET requests to the `business_discovery` field. Nothing here comments, likes, follows
// or publishes — tests/engage.test.ts pins that.

import { resolveSocialCredentials } from './social-publish';
import { INSTAGRAM_MEDIA_PER_ACCOUNT, accountSlug, captionTitle, normaliseInstagramPostUrl } from '../config/engage';

const GRAPH = 'https://graph.facebook.com/v21.0';
const FETCH_MS = 8000;

export interface InstagramPost {
    url: string;
    title: string;
    caption: string;
    username: string;
    timestamp: string | null;
    likes: number | null;
    comments: number | null;
}

export type InstagramReadProblem = 'not_connected' | 'not_business_account' | 'permission' | 'rate_limited' | 'token' | 'failed';

export const INSTAGRAM_PROBLEM_TEXT: Record<InstagramReadProblem, string> = {
    not_connected: 'Connect your Instagram professional account to get Instagram suggestions.',
    not_business_account: 'is not a business or creator account, so Instagram won’t share its posts.',
    permission: 'Instagram refused to share other accounts’ posts with this connection. If you manage your Facebook Page through Business Manager, Instagram needs an extra permission we don’t have yet — tell us and we’ll look into it.',
    rate_limited: 'Instagram asked us to slow down. The next scan will try again.',
    token: 'Your Instagram connection has expired. Reconnect Instagram, then look again.',
    failed: 'Instagram didn’t answer. The next scan will try again.',
};

/** Meta's error → what the user is told. Pure; exported for tests. */
export function classifyGraphError(err: { code?: number; error_subcode?: number; message?: string } | null | undefined): InstagramReadProblem {
    const code = Number(err?.code);
    const msg = String(err?.message ?? '');
    if (code === 190) return 'token';
    if (code === 4 || code === 17 || code === 32 || code === 613) return 'rate_limited';
    if (code === 10 || code === 200 || (code >= 200 && code < 300)) return 'permission';
    // Business Discovery on a personal account, or a name that doesn't exist.
    if (code === 110 || (code === 100 && /business_discovery|Invalid user id|cannot be found/i.test(msg))) return 'not_business_account';
    return 'failed';
}

/** One watched account's newest posts as cards. Pure parse of the Graph answer; exported for tests. */
export function postsFromDiscovery(username: string, body: unknown): InstagramPost[] {
    const bd = (body as { business_discovery?: { username?: string; media?: { data?: unknown[] } } } | null)?.business_discovery;
    const media = Array.isArray(bd?.media?.data) ? bd!.media!.data! : [];
    const name = (bd?.username || username).toLowerCase();
    return media.slice(0, INSTAGRAM_MEDIA_PER_ACCOUNT).flatMap((m) => {
        const r = m as { permalink?: string; caption?: string; timestamp?: string; like_count?: number; comments_count?: number };
        const url = r.permalink ? normaliseInstagramPostUrl(r.permalink) : null;
        if (!url) return [];
        const caption = typeof r.caption === 'string' ? r.caption : '';
        return [{
            url, caption, title: captionTitle(caption), username: name,
            timestamp: typeof r.timestamp === 'string' ? r.timestamp : null,
            likes: Number.isFinite(Number(r.like_count)) ? Number(r.like_count) : null,
            comments: Number.isFinite(Number(r.comments_count)) ? Number(r.comments_count) : null,
        }];
    });
}

/** The one network call in this file: a GET of the business_discovery field. Throws on a network error or timeout. */
async function discoveryGet(igUserId: string, token: string, fields: string): Promise<{ ok: boolean; body: any }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_MS);
    try {
        const res = await fetch(`${GRAPH}/${encodeURIComponent(igUserId)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`, { method: 'GET', signal: controller.signal });
        return { ok: res.ok, body: await res.json().catch(() => null) };
    } finally {
        clearTimeout(timer);
    }
}

export interface InstagramReadResult {
    posts: InstagramPost[];
    /** Per watched account that could not be read, and why. A whole-connection problem is under '*'. */
    problems: Record<string, InstagramReadProblem>;
}

/**
 * The newest posts of each watched account. Never throws: a problem with one account is reported for
 * that account and the others still come back; a problem with the connection is reported under '*'.
 */
export async function readWatchedInstagram(db: unknown, organisationId: number, accounts: readonly string[]): Promise<InstagramReadResult> {
    const out: InstagramReadResult = { posts: [], problems: {} };
    if (!accounts.length) return out;
    let token: string; let igUserId: string | null;
    try {
        const cred = await resolveSocialCredentials(db, { organisationId, platform: 'instagram' });
        token = cred.token;
        igUserId = cred.externalUserId ?? null;
    } catch {
        out.problems['*'] = 'not_connected';
        return out;
    }
    if (!igUserId) { out.problems['*'] = 'not_connected'; return out; }

    for (const a of accounts) {
        const username = accountSlug(a);
        const fields = `business_discovery.username(${username}){username,media.limit(${INSTAGRAM_MEDIA_PER_ACCOUNT}){permalink,caption,timestamp,like_count,comments_count}}`;
        try {
            const r = await discoveryGet(igUserId, token, fields);
            const body = r.body as { error?: { code?: number; error_subcode?: number; message?: string } } | null;
            if (!r.ok || body?.error) {
                const problem = classifyGraphError(body?.error);
                // A token or permission problem is the connection's, not this account's: stop asking.
                if (problem === 'token' || problem === 'permission' || problem === 'rate_limited') { out.problems['*'] = problem; break; }
                out.problems[a] = problem;
                continue;
            }
            out.posts.push(...postsFromDiscovery(username, body));
        } catch {
            out.problems[a] = 'failed';
        }
    }
    return out;
}

/**
 * "Suggest for me": which of these usernames Instagram confirms as business or creator accounts it will
 * share posts from. Only usernames — no posts are read. Never throws; a connection problem returns
 * `connection` and no names, so nothing unchecked is ever offered.
 */
export async function confirmInstagramAccounts(db: unknown, organisationId: number, usernames: readonly string[]): Promise<{ confirmed: string[]; connection: InstagramReadProblem | null }> {
    const out = { confirmed: [] as string[], connection: null as InstagramReadProblem | null };
    if (!usernames.length) return out;
    let token: string; let igUserId: string | null;
    try {
        const cred = await resolveSocialCredentials(db, { organisationId, platform: 'instagram' });
        token = cred.token;
        igUserId = cred.externalUserId ?? null;
    } catch {
        out.connection = 'not_connected';
        return out;
    }
    if (!igUserId) { out.connection = 'not_connected'; return out; }
    const checks = await Promise.all(usernames.map(async (username) => {
        const fields = `business_discovery.username(${username}){username,media_count}`;
        try {
            const r = await discoveryGet(igUserId as string, token, fields);
            const body = r.body as { error?: { code?: number; error_subcode?: number; message?: string }; business_discovery?: { username?: string; media_count?: number } } | null;
            if (!r.ok || body?.error) return { username, problem: classifyGraphError(body?.error) };
            const found = body?.business_discovery;
            // An account with no posts gives nothing to comment on.
            return { username, ok: !!found?.username && (found.media_count ?? 0) > 0 };
        } catch {
            return { username, problem: 'failed' as InstagramReadProblem };
        }
    }));
    for (const c of checks) {
        if ('ok' in c && c.ok) out.confirmed.push(c.username);
        if ('problem' in c && c.problem && ['token', 'permission', 'rate_limited'].includes(c.problem)) out.connection = c.problem;
    }
    if (out.connection) out.confirmed = [];
    return out;
}
