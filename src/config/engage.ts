// src/config/engage.ts
// The Social Media assistant's Engage tab — which posts it looks for, how a search for each is written,
// how SMART goals steer it, and the weekly report's arithmetic. Pure: no DB, no network. Tested in
// tests/engage.test.ts. Plan: docs/engage-tab-plan.md.
//
// ── Finding, never posting ───────────────────────────────────────────────────────────────────────
// Other people's posts are FOUND and LINKED TO. The comment is drafted here and posted by a person,
// from their own account. LinkedIn's User Agreement (§8.2) and Meta's Platform Terms both ban
// automated comments and likes, and an account caught doing it loses reach or is restricted — the
// opposite of what the tab is for. So no code path here comments, likes, follows or logs in as anyone.
//
// ── Why Google for LinkedIn ──────────────────────────────────────────────────────────────────────
// LinkedIn has no post search API for third parties. One `site:linkedin.com/posts` search through the
// provider the Lead Generator already pays for (src/lib/discovery-search.ts) finds public posts and
// reads only what Google already shows. Same route as the Discussions tab (src/config/discussion-sites.ts).
//
// ── Instagram and Facebook (step 2, docs/engage-tab-plan.md) ─────────────────────────────────────
// Instagram: the recent posts of business and creator accounts the user watches, read through Business
// Discovery with the workspace's own Instagram connection (instagram_basic + instagram_manage_insights +
// pages_read_engagement, approved 2026-11-18). Read-only GETs: src/utils/engage-instagram.ts.
// Facebook has no API to find posts in groups or on other Pages, so the tab lists the groups and Pages
// the user names, to open, and drafts a comment for any post the user pastes in ("Paste a post").

import type { GoalStatus } from './goal-metrics';

/** feature_flags.key — off for everyone; the owner's workspace first (owner, 2026-12-20). */
export const ENGAGE_FLAG = 'engage_tab';

export const ENGAGE_PLATFORMS = ['linkedin', 'instagram', 'facebook'] as const;
export type EngagePlatform = typeof ENGAGE_PLATFORMS[number];
export const ENGAGE_PLATFORM_LABELS: Record<EngagePlatform, string> = { linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook' };

/** Platforms a scan can find posts on. Which of them a given scan uses depends on what the watch names. */
export const ENGAGE_SEARCHABLE_PLATFORMS: readonly EngagePlatform[] = ['linkedin', 'instagram'];

export const ENGAGE_STATUSES = ['new', 'commented', 'dismissed'] as const;
export type EngageStatus = typeof ENGAGE_STATUSES[number];

export const ENGAGE_REASONS = ['in_niche', 'watched_account', 'conversation', 'pasted'] as const;
export type EngageReason = typeof ENGAGE_REASONS[number];
export const ENGAGE_REASON_LABELS: Record<EngageReason, string> = {
    in_niche: 'In your niche',
    watched_account: 'An account you watch',
    conversation: 'Active conversation',
    pasted: 'You pasted it',
};

export const MAX_TOPICS = 5;
export const TOPIC_MAX_CHARS = 120;
/** Per platform. */
export const MAX_ACCOUNTS = 10;
/** Facebook groups and Pages to keep a link to. */
export const MAX_PLACES = 10;
/** A pasted post: enough of it for the model to answer, no more. */
export const MAX_PASTED_CHARS = 3000;
/** Instagram: the newest posts read per watched account. */
export const INSTAGRAM_MEDIA_PER_ACCOUNT = 5;
export const DEFAULT_DAILY_LIMIT = 8;
export const MIN_DAILY_LIMIT = 1;
export const MAX_DAILY_LIMIT = 20;
/** A comment on a week-old post is seen by almost nobody; LinkedIn shows recent comments first. */
export const MAX_POST_AGE_DAYS = 7;
export const RESULTS_PER_SEARCH = 10;
/** At most this many new posts are judged per scan — the model cost is per post. */
export const MAX_TRIAGE_PER_SCAN = 20;
/** Below this the post is not worth the owner's time. */
export const MIN_SCORE = 55;
/** LinkedIn allows 1,250 characters in a comment; a good one is far shorter. */
export const MAX_COMMENT_CHARS = 1250;
export const SCAN_STALE_MS = 20 * 60_000;
/** The daily tick skips a watch scanned in the last 18 hours, so a morning "Scan now" isn't repeated. */
export const DAILY_SCAN_MIN_GAP_MS = 18 * 3_600_000;

// ── Topics and accounts ──────────────────────────────────────────────────────────────────────────

/** Trimmed, de-duplicated (case-insensitive), at most MAX_TOPICS of at most TOPIC_MAX_CHARS. */
export function normaliseTopics(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const v of list) {
        if (typeof v !== 'string') continue;
        // Quotes and operators would change the search, not the subject.
        const t = v.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().slice(0, TOPIC_MAX_CHARS);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push(t);
        if (out.length >= MAX_TOPICS) break;
    }
    return out;
}

/**
 * A stored account: `linkedin:<vanity name>` (the part of a LinkedIn URL that names a person or Page) or
 * `instagram:<username>`.
 */
export type EngageAccount = `linkedin:${string}` | `instagram:${string}`;
export type AccountPlatform = 'linkedin' | 'instagram';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,99}$/;
const IG_USERNAME_RE = /^[a-z0-9._]{1,30}$/;

/** "@acme.studio", "instagram.com/acme.studio/", "instagram:acme.studio" → `instagram:acme.studio`. Null otherwise. */
export function normaliseInstagramAccount(raw: unknown): EngageAccount | null {
    if (typeof raw !== 'string') return null;
    let t = raw.trim().toLowerCase().replace(/^instagram:/, '').replace(/^@/, '');
    if (!t) return null;
    if (/instagram\.com/.test(t)) {
        t = t.replace(/^https?:\/\//, '').replace(/^(www|m)\./, '').replace(/[?#].*$/, '');
        const m = t.match(/^instagram\.com\/([^/]+)/);
        if (!m || ['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv'].includes(m[1])) return null;
        t = m[1];
    }
    t = t.replace(/\/+$/, '');
    return IG_USERNAME_RE.test(t) && !/^\.|\.$|\.\./.test(t) ? `instagram:${t}` : null;
}

/**
 * What the user typed ("https://www.linkedin.com/in/jane-doe/", "linkedin.com/company/acme",
 * "@jane-doe", "jane-doe") → `linkedin:jane-doe`. Null when it isn't a LinkedIn name we can search for.
 */
export function normaliseAccount(raw: unknown, platform: AccountPlatform = 'linkedin'): EngageAccount | null {
    if (typeof raw !== 'string') return null;
    // A stored value names its own platform.
    if (/^\s*instagram:/i.test(raw)) return normaliseInstagramAccount(raw);
    if (platform === 'instagram') return normaliseInstagramAccount(raw);
    let t = raw.trim().toLowerCase().replace(/^linkedin:/, '').replace(/^@/, '');
    if (!t) return null;
    if (/linkedin\.com/.test(t)) {
        t = t.replace(/^https?:\/\//, '').replace(/^([a-z]{2,3}|www|m)\./, '').replace(/[?#].*$/, '');
        const m = t.match(/^linkedin\.com\/(?:in|company|school|showcase)\/([^/]+)/) || t.match(/^linkedin\.com\/posts\/([^_/]+)_/);
        if (!m) return null;
        t = m[1];
    }
    try { t = decodeURIComponent(t); } catch { /* keep as typed */ }
    t = t.replace(/\/+$/, '');
    return SLUG_RE.test(t) ? `linkedin:${t}` : null;
}

/**
 * Cleaned, de-duplicated, at most MAX_ACCOUNTS per platform. Anything unreadable is dropped (saveWatch
 * reports it). Bare entries are read as `platform`; stored ones (`instagram:…`) keep theirs.
 */
export function normaliseAccounts(raw: unknown, platform: AccountPlatform = 'linkedin'): EngageAccount[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,]/) : [];
    const out: EngageAccount[] = [];
    const per: Record<string, number> = {};
    for (const v of list) {
        const a = normaliseAccount(v, platform);
        if (!a || out.includes(a)) continue;
        const p = accountPlatform(a);
        if ((per[p] ?? 0) >= MAX_ACCOUNTS) continue;
        per[p] = (per[p] ?? 0) + 1;
        out.push(a);
    }
    return out;
}

/** The entries of `raw` normaliseAccount can't read — said out loud rather than silently dropped. */
export function unreadableAccounts(raw: unknown, platform: AccountPlatform = 'linkedin'): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,]/) : [];
    return list.filter((v): v is string => typeof v === 'string' && v.trim() !== '' && !normaliseAccount(v, platform)).map((v) => v.trim());
}

export function accountPlatform(a: string): AccountPlatform { return a.startsWith('instagram:') ? 'instagram' : 'linkedin'; }
export function accountSlug(a: string): string { return a.replace(/^(linkedin|instagram):/, ''); }
export function accountsFor(accounts: readonly string[], platform: AccountPlatform): string[] {
    return accounts.filter((a) => accountPlatform(a) === platform);
}

/**
 * A Facebook group or Page the user wants to keep an eye on, as a clean https URL:
 * facebook.com/groups/<id or name> or facebook.com/<page>. Null for anything else.
 */
export function normaliseFacebookPlace(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    let t = raw.trim();
    if (!t) return null;
    if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
    let u: URL;
    try { u = new URL(t); } catch { return null; }
    const host = u.hostname.toLowerCase().replace(/^(www|m|web|business)\./, '');
    if (host !== 'facebook.com' && host !== 'fb.com') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length) return null;
    if (parts[0].toLowerCase() === 'groups') return parts[1] ? `https://facebook.com/groups/${parts[1]}` : null;
    if (['profile.php', 'pages', 'events', 'watch', 'marketplace', 'login', 'share', 'search', 'hashtag', 'help', 'stories', 'reel'].includes(parts[0].toLowerCase())) return null;
    return /^[A-Za-z0-9.-]{3,80}$/.test(parts[0]) ? `https://facebook.com/${parts[0]}` : null;
}

export function normaliseFacebookPlaces(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,]/) : [];
    const out: string[] = [];
    for (const v of list) {
        const p = normaliseFacebookPlace(v);
        if (p && !out.includes(p)) out.push(p);
        if (out.length >= MAX_PLACES) break;
    }
    return out;
}

export function unreadableFacebookPlaces(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,]/) : [];
    return list.filter((v): v is string => typeof v === 'string' && v.trim() !== '' && !normaliseFacebookPlace(v)).map((v) => v.trim());
}

/** "facebook.com/groups/smallbizuk" → "smallbizuk (group)". */
export function facebookPlaceLabel(url: string): string {
    const m = url.match(/facebook\.com\/groups\/([^/]+)/);
    if (m) return `${m[1]} (group)`;
    return url.replace(/^https:\/\/facebook\.com\//, '');
}

export function clampDailyLimit(raw: unknown, fallback = DEFAULT_DAILY_LIMIT): number {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(MIN_DAILY_LIMIT, Math.min(MAX_DAILY_LIMIT, n));
}

// ── Searches ─────────────────────────────────────────────────────────────────────────────────────

export interface EngageQuery { query: string; matched: string; reason: EngageReason }

/**
 * One Google search per topic and per watched account, LinkedIn posts only, last week (the caller
 * passes recency 'week'). An account's posts live at /posts/<vanity>_<slug>-activity-<id>.
 */
export function engageQueries(topics: readonly string[], accounts: readonly string[]): EngageQuery[] {
    return [
        ...topics.map((t) => ({ query: `site:linkedin.com/posts ${t}`, matched: t, reason: 'in_niche' as const })),
        ...accountsFor(accounts, 'linkedin').map((a) => ({ query: `site:linkedin.com/posts inurl:${accountSlug(a)}`, matched: a, reason: 'watched_account' as const })),
    ];
}

/** A LinkedIn post URL, normalised: https://linkedin.com/posts/<vanity>_<slug>. Null for anything else. */
export function normalisePostUrl(raw: string): string | null {
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase().replace(/^([a-z]{2,3}|www|m)\./, '');
    if (host !== 'linkedin.com') return null;
    const path = u.pathname.replace(/\/+$/, '');
    if (!/^\/posts\/[^/]+_[^/]+$/i.test(path)) return null;
    return `https://linkedin.com${path}`;
}

/** An Instagram post or reel URL, normalised: https://instagram.com/p/<code>. Null for anything else. */
export function normaliseInstagramPostUrl(raw: string): string | null {
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
    if (host !== 'instagram.com') return null;
    const m = u.pathname.match(/^\/(?:[^/]+\/)?(p|reel|tv)\/([A-Za-z0-9_-]+)/);
    return m ? `https://instagram.com/${m[1]}/${m[2]}` : null;
}

/**
 * A Facebook address that names ONE post, cleaned to the parts that say which post; null for a
 * Page, group, feed or login page. A post id lives in the path (/groups/x/posts/1, /page/videos/1,
 * /reel/1, /share/p/1) or in the query (story_fbid + id, fbid, v, multi_permalinks).
 */
export function facebookPostUrl(u: URL): string | null {
    const path = u.pathname.replace(/\/+$/, '');
    const q = (k: string) => { const v = u.searchParams.get(k); return v && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : null; };
    if (/^\/(groups\/[^/]+\/(posts|permalink)|[^/]+\/(posts|videos|photos)(\/[^/]+)?|reel|share\/(p|r|v))\/[A-Za-z0-9_.-]+$/i.test(path)) return `https://facebook.com${path}`;
    if (/^\/(permalink|story)\.php$/i.test(path) && q('story_fbid')) return `https://facebook.com${path}?story_fbid=${q('story_fbid')}${q('id') ? `&id=${q('id')}` : ''}`;
    if (/^\/photo(\.php)?$/i.test(path) && q('fbid')) return `https://facebook.com${path}?fbid=${q('fbid')}`;
    if (/^\/watch$/i.test(path) && q('v')) return `https://facebook.com/watch?v=${q('v')}`;
    if (/^\/groups\/[^/]+$/i.test(path) && q('multi_permalinks')) return `https://facebook.com${path}?multi_permalinks=${q('multi_permalinks')}`;
    return null;
}

/** A pasted post's address, on any of the three platforms, cleaned. Null when it isn't one of theirs. */
export function normalisePastedUrl(raw: unknown): { url: string; platform: EngagePlatform } | null {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const t = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    const li = normalisePostUrl(t);
    if (li) return { url: li, platform: 'linkedin' };
    const ig = normaliseInstagramPostUrl(t);
    if (ig) return { url: ig, platform: 'instagram' };
    try {
        const u = new URL(t);
        const host = u.hostname.toLowerCase().replace(/^(www|m|web)\./, '');
        if (host === 'facebook.com' || host === 'fb.com') {
            const fb = facebookPostUrl(u);
            return fb ? { url: fb, platform: 'facebook' } : null;
        }
        if ((host === 'linkedin.com' || host.endsWith('.linkedin.com')) && /^\/(feed\/update|posts)\//.test(u.pathname)) return { url: `https://linkedin.com${u.pathname.replace(/\/+$/, '')}`, platform: 'linkedin' };
    } catch { /* not a URL */ }
    return null;
}

/** An Instagram caption → a card title: its first line, at most 120 characters. */
export function captionTitle(caption: string | null | undefined): string {
    const first = String(caption ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
    if (!first) return 'Instagram post';
    return first.length > 120 ? `${first.slice(0, 117).trimEnd()}…` : first;
}

/** The vanity name before the first underscore of /posts/<vanity>_… — who posted it. */
export function postAuthorSlug(url: string): string | null {
    const m = url.match(/linkedin\.com\/posts\/([^_/]+)_/i);
    return m ? m[1].toLowerCase() : null;
}

/** "jane-doe-4b2a1" → "Jane Doe". LinkedIn appends a short id to taken names; it is dropped. */
export function displayNameFromSlug(slug: string | null): string | null {
    if (!slug) return null;
    const words = slug.split('-').filter((w) => w && !/\d/.test(w));
    if (!words.length) return null;
    return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Google's "3 days ago" / "2 weeks ago" / "14 Dec 2026" → age in days. Null when it gave none or it
 * can't be read — the search itself is restricted to the last week, so null is kept.
 */
export function postedAgeDays(label: string | null | undefined, now: Date = new Date()): number | null {
    if (!label) return null;
    const t = label.trim().toLowerCase();
    const rel = t.match(/^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/);
    if (rel) {
        const n = Number(rel[1]);
        const perUnit: Record<string, number> = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 };
        return n * perUnit[rel[2]];
    }
    const d = Date.parse(label);
    return Number.isNaN(d) ? null : Math.max(0, (now.getTime() - d) / 86_400_000);
}

// ── SMART goals ──────────────────────────────────────────────────────────────────────────────────

/** What kind of outcome a goal measures, for the Engage tab. */
export type EngageGoalKind = 'followers' | 'reach' | 'engagement';

/** The SMART goal metrics (src/config/goal-metrics.ts) that commenting on others' posts can move. */
export const ENGAGE_GOAL_METRICS: Record<string, { platform: EngagePlatform; kind: EngageGoalKind }> = {
    linkedin_followers: { platform: 'linkedin', kind: 'followers' },
    instagram_followers: { platform: 'instagram', kind: 'followers' },
    instagram_reach: { platform: 'instagram', kind: 'reach' },
    instagram_engagement_rate: { platform: 'instagram', kind: 'engagement' },
    facebook_followers: { platform: 'facebook', kind: 'followers' },
    facebook_reach: { platform: 'facebook', kind: 'reach' },
    facebook_engagement_rate: { platform: 'facebook', kind: 'engagement' },
};

export interface EngageGoal {
    id?: number;
    metricKey: string;
    label: string;
    title?: string | null;
    status: GoalStatus;
    isPrimary: boolean;
    latestValue: number | null;
    targetValue: number;
    unit?: string | null;
    targetDate?: string | null;
}

/** How far behind a goal is. Higher = lean harder toward it. */
export function goalUrgency(status: GoalStatus): number {
    if (status === 'off_track') return 3;
    if (status === 'at_risk') return 2;
    if (status === 'pending' || status === 'data_disconnected' || status === 'awaiting_update') return 1;
    return 0;   // on_track
}

export interface EngageGoalFocus {
    /** The goal this scan leans toward: the most urgent one Engage can move, primary breaking ties. Null = none. */
    goal: (EngageGoal & { platform: EngagePlatform; kind: EngageGoalKind }) | null;
    /** How many of today's suggestions each searchable platform gets. Sums to the daily limit. */
    allocation: Partial<Record<EngagePlatform, number>>;
}

/**
 * Which goal steers today's suggestions, and how the daily limit is split across the platforms a scan
 * can search. A platform whose goal is behind gets a bigger share (weight 1 + its most urgent goal's
 * urgency); every searchable platform keeps at least one, so no platform goes dark. Pure.
 */
export function engageGoalFocus(
    goals: readonly EngageGoal[],
    dailyLimit: number,
    searchable: readonly EngagePlatform[] = ENGAGE_SEARCHABLE_PLATFORMS,
): EngageGoalFocus {
    const movable = goals
        .filter((g) => ENGAGE_GOAL_METRICS[g.metricKey])
        .map((g) => ({ ...g, ...ENGAGE_GOAL_METRICS[g.metricKey] }));
    const ranked = [...movable].sort((a, b) =>
        goalUrgency(b.status) - goalUrgency(a.status)
        || Number(b.isPrimary) - Number(a.isPrimary)
        || Number(searchable.includes(b.platform)) - Number(searchable.includes(a.platform)));
    const limit = clampDailyLimit(dailyLimit);
    const platforms = searchable.length ? [...searchable] : [];
    const allocation: Partial<Record<EngagePlatform, number>> = {};
    if (platforms.length) {
        const weight = (p: EngagePlatform) => 1 + Math.max(0, ...movable.filter((g) => g.platform === p).map((g) => goalUrgency(g.status)));
        const total = platforms.reduce((n, p) => n + weight(p), 0);
        // Largest remainder, with a floor of one each when the limit allows it.
        const raw = platforms.map((p) => ({ p, exact: (limit * weight(p)) / total }));
        for (const r of raw) allocation[r.p] = Math.max(limit >= platforms.length ? 1 : 0, Math.floor(r.exact));
        let left = limit - platforms.reduce((n, p) => n + (allocation[p] ?? 0), 0);
        const byRemainder = [...raw].sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || weight(b.p) - weight(a.p));
        for (let i = 0; left > 0; i = (i + 1) % byRemainder.length, left--) allocation[byRemainder[i].p] = (allocation[byRemainder[i].p] ?? 0) + 1;
        // A floor of one can overshoot a tiny limit; take it back from the least-weighted.
        for (const r of [...raw].sort((a, b) => weight(a.p) - weight(b.p))) {
            while (left < 0 && (allocation[r.p] ?? 0) > 0) { allocation[r.p] = (allocation[r.p] ?? 0) - 1; left++; }
        }
    }
    return { goal: ranked[0] ?? null, allocation };
}

const KIND_STEERING: Record<EngageGoalKind, string> = {
    followers: 'The business is trying to grow its followers. A follow comes from a reader thinking "who wrote that?": give one specific, useful insight the post did not already make, in a voice worth hearing again. Never ask anyone to follow, visit a profile or connect.',
    reach: 'The business is trying to reach more people. Be early and substantial: a comment that adds a real point, a short example or a respectful counterpoint gets read by the poster\'s audience. Never write a comment just to be seen.',
    engagement: 'The business is trying to start more conversations. Where it is natural, end with one genuine, specific question for the poster or readers — never a generic "What do you think?", and never on every comment.',
};

/** The goal's lines for the drafting prompt. '' when no goal applies. Never mentions numbers or status. */
export function goalSteeringBlock(focus: EngageGoalFocus): string {
    const g = focus.goal;
    if (!g) return '';
    const name = g.title?.trim() ? ` ("${g.title.trim().slice(0, 80)}")` : '';
    return `GOAL THESE COMMENTS SERVE — ${g.label}${name}. ${KIND_STEERING[g.kind]} The goal steers the angle only: it never overrides the comment rules below, and the comment never mentions the goal.`;
}

// ── How a comment is written ─────────────────────────────────────────────────────────────────────

export function commentRules(businessName: string | null | undefined): string {
    const name = (businessName || '').trim() || 'the business';
    return `HOW THE COMMENT IS WRITTEN — it is posted under someone else's public post (LinkedIn, Instagram or Facebook, as given) by a real person from ${name}, from their own account, so readers already see who wrote it:
- React to what THIS post actually says: pick up one specific point and add to it — an insight, a short example, a practical tip, or a respectful counterpoint. Useful to every reader of the post.
- Never sell. Do not name ${name}, its products, prices or offers, and never add a link, a hashtag, an @mention or a call to action. The comment earns attention by being worth reading.
- No empty praise ("Great post!", "So true!", "Thanks for sharing"), no flattery, no summarising the post back to the author.
- Only claim experience the business knowledge above supports. Never invent clients, results, numbers or stories.
- Plain, warm, conversational. One to three sentences, under 60 words. No emojis, no headings, no sign-off.
- Never mention AI, an assistant or that the comment was drafted.`;
}

/** Plain text for a LinkedIn comment: markdown emphasis and code marks removed, length capped. */
export function plainComment(text: string): string {
    return text
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1$2')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/^["“]|["”]$/g, '')
        .trim()
        .slice(0, MAX_COMMENT_CHARS);
}

// ── The weekly report ────────────────────────────────────────────────────────────────────────────

export interface FollowerSnapshot { takenOn: string; followers: Record<string, number> }
export interface InsightTotals { reach: number | null; interactions: number | null; posts: number }

export interface WeeklyReportInput {
    now: Date;
    /** Any order. Days with no snapshot are simply missing. */
    snapshots: readonly FollowerSnapshot[];
    /** Per platform: this week's posts and the week before. */
    insights: Partial<Record<string, { thisWeek: InsightTotals; lastWeek: InsightTotals }>>;
    /** Comments the user marked as posted in the last 7 days. */
    commentsThisWeek: readonly { platform: string }[];
    commentsLastWeek: number;
    goals: readonly EngageGoal[];
}

export interface WeeklyReport {
    periodStart: string;
    periodEnd: string;
    followers: Array<{ platform: string; label: string; now: number; weekAgo: number | null; change: number | null }>;
    posts: Array<{ platform: string; label: string; posts: number; reach: number | null; reachChange: number | null; interactions: number | null; interactionsChange: number | null }>;
    comments: { total: number; lastWeek: number; byPlatform: Record<string, number> };
    goals: Array<{ metricKey: string; label: string; title: string | null; status: GoalStatus; latestValue: number | null; targetValue: number; unit: string | null; targetDate: string | null; progressPct: number | null }>;
    /** One line of plain advice, from the numbers above only. */
    suggestion: string;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const labelFor = (p: string) => (ENGAGE_PLATFORM_LABELS as Record<string, string>)[p] ?? (p ? p[0].toUpperCase() + p.slice(1) : p);
const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);

/**
 * The tab's weekly report, from what the app already stores. Pure. Follower change is today's snapshot
 * against the one nearest to 7 days ago (5–9 days back) — null when there is none yet, which the tab
 * says plainly ("baseline") rather than showing a zero. The platforms can't say which comment brought
 * which follower, so the report puts the numbers side by side and claims no cause.
 */
export function buildWeeklyReport(input: WeeklyReportInput): WeeklyReport {
    const end = input.now;
    const start = new Date(end.getTime() - 7 * 86_400_000);
    const snaps = [...input.snapshots].sort((a, b) => b.takenOn.localeCompare(a.takenOn));
    const latest = snaps[0] ?? null;
    const target = start.getTime();
    const weekAgo = snaps
        .filter((s) => { const age = (end.getTime() - Date.parse(`${s.takenOn}T12:00:00Z`)) / 86_400_000; return age >= 5 && age <= 9; })
        .sort((a, b) => Math.abs(Date.parse(`${a.takenOn}T12:00:00Z`) - target) - Math.abs(Date.parse(`${b.takenOn}T12:00:00Z`) - target))[0] ?? null;

    const followers = latest ? Object.entries(latest.followers)
        .filter(([, n]) => Number.isFinite(n))
        .map(([platform, n]) => {
            const before = weekAgo && Number.isFinite(weekAgo.followers[platform]) ? weekAgo.followers[platform] : null;
            return { platform, label: labelFor(platform), now: n, weekAgo: before, change: diff(n, before) };
        })
        .sort((a, b) => a.label.localeCompare(b.label)) : [];

    const posts = Object.entries(input.insights)
        .filter((e): e is [string, { thisWeek: InsightTotals; lastWeek: InsightTotals }] => !!e[1])
        .map(([platform, v]) => ({
            platform, label: labelFor(platform), posts: v.thisWeek.posts,
            reach: v.thisWeek.reach, reachChange: diff(v.thisWeek.reach, v.lastWeek.posts ? v.lastWeek.reach : null),
            interactions: v.thisWeek.interactions, interactionsChange: diff(v.thisWeek.interactions, v.lastWeek.posts ? v.lastWeek.interactions : null),
        }))
        .filter((p) => p.posts > 0 || p.reach != null)
        .sort((a, b) => a.label.localeCompare(b.label));

    const byPlatform: Record<string, number> = {};
    for (const c of input.commentsThisWeek) byPlatform[c.platform] = (byPlatform[c.platform] ?? 0) + 1;
    const total = input.commentsThisWeek.length;

    const goals = input.goals.map((g) => ({
        metricKey: g.metricKey, label: g.label, title: g.title?.trim() || null, status: g.status,
        latestValue: g.latestValue, targetValue: g.targetValue, unit: g.unit ?? null, targetDate: g.targetDate ?? null,
        progressPct: g.latestValue != null && g.targetValue > 0 ? Math.max(0, Math.min(100, Math.round((g.latestValue / g.targetValue) * 100))) : null,
    }));

    return {
        periodStart: day(start), periodEnd: day(end),
        followers, posts,
        comments: { total, lastWeek: input.commentsLastWeek, byPlatform },
        goals,
        suggestion: weeklySuggestion(total, input.commentsLastWeek, goals, followers),
    };
}

function weeklySuggestion(
    total: number, lastWeek: number,
    goals: WeeklyReport['goals'], followers: WeeklyReport['followers'],
): string {
    const behind = goals.filter((g) => ENGAGE_GOAL_METRICS[g.metricKey] && (g.status === 'off_track' || g.status === 'at_risk'));
    if (total === 0) return 'No comments marked as posted this week. Five thoughtful comments a week is a good start — the list above has today\'s.';
    if (behind.length) {
        const p = ENGAGE_GOAL_METRICS[behind[0].metricKey].platform;
        return `${behind[0].label} is ${behind[0].status === 'off_track' ? 'off track' : 'at risk'}, so suggestions lean toward ${labelFor(p)}. Keep commenting early on posts in your niche, and reply to every comment on your own posts.`;
    }
    const grew = followers.some((f) => (f.change ?? 0) > 0);
    if (total < lastWeek) return `${total} comments this week, down from ${lastWeek}. Steady beats bursts: a few every working day works best.`;
    if (grew) return `${total} comments this week, and followers grew. Keep the same accounts and topics, and drop any that never give you a post worth commenting on.`;
    return `${total} comments this week. If followers aren't moving after two or three weeks, try different accounts to watch — people your ideal followers already follow.`;
}

// ── "Suggest for me" (What to look for) ─────────────────────────────────────────────────────────
// The owner asks for the watch list to be filled from what the assistant knows about the business.
// Topics come from the model. Accounts and groups do NOT: a model asked for "good accounts to follow"
// names accounts that don't exist or went quiet years ago. So LinkedIn people and Facebook groups are
// taken from real search results for the suggested topics, and Instagram names the model offers are
// kept only when Instagram itself says the account exists (src/utils/engage-instagram.ts).

/** Topics searched for accounts and groups, and searches per topic per platform. */
export const SUGGEST_TOPICS_SEARCHED = 3;
/** Most new entries one "Suggest for me" adds per box. */
export const SUGGEST_MAX_PER_BOX = 5;

export interface FoundSource { key: string; label: string; evidence: string }

/** LinkedIn search results → the people and Pages who wrote them, once each, with what they wrote. Pure. */
export function linkedinAuthorsFromResults(results: ReadonlyArray<{ url: string; title?: string; snippet?: string }>): FoundSource[] {
    const out = new Map<string, FoundSource>();
    for (const r of results) {
        const slug = postAuthorSlug(r.url);
        if (!slug || out.has(slug) || !normaliseAccount(slug)) continue;
        out.set(slug, { key: slug, label: displayNameFromSlug(slug) || slug, evidence: `${r.title ?? ''} — ${r.snippet ?? ''}`.slice(0, 300) });
    }
    return [...out.values()];
}

/** Facebook search results → the groups they came from, once each. Pages are left out: a search hit on a Page is usually one post, not a place people talk. Pure. */
export function facebookGroupsFromResults(results: ReadonlyArray<{ url: string; title?: string; snippet?: string }>): FoundSource[] {
    const out = new Map<string, FoundSource>();
    for (const r of results) {
        const place = normaliseFacebookPlace(r.url);
        if (!place || !place.includes('/groups/') || out.has(place)) continue;
        const name = (r.title ?? '').replace(/\s*\|\s*Facebook\s*$/i, '').trim();
        out.set(place, { key: place, label: name || facebookPlaceLabel(place), evidence: `${r.title ?? ''} — ${r.snippet ?? ''}`.slice(0, 300) });
    }
    return [...out.values()];
}

