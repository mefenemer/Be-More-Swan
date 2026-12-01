// src/config/discussion-sites.ts
// The Lead Generator's Discussions tab — which public forums it watches, how a search for each is
// written, and the rules every drafted reply obeys. Pure: no DB, no network. Tested in
// tests/discussions.test.ts.
//
// ── Listening, never posting ─────────────────────────────────────────────────────────────────────
// Threads are FOUND through Google (Serper, `site:` + last week) and LINKED TO. Nothing in the
// product posts to any of these sites, and nothing should: Reddit's Responsible Builder Policy bans
// promotional bots, most communities ban undisclosed self-promotion, and the DMCC Act 2024 makes
// hiding that a recommendation comes from the business itself an unfair practice. So the reply is
// drafted here and posted by a person, from their own account, and it says who it is from: in the
// sentence that names the business ("I work at …, and …"), or else in a disclosure line added in code.
//
// ── Why Google and not each site's API ───────────────────────────────────────────────────────────
// Reddit's Data API now needs advance approval and a negotiated licence for commercial use; Quora
// has no public API; LinkedIn has no post search. One `site:` search through the provider the Lead
// Generator already pays for covers all of them, and reads only what Google already shows.

// ── ON, Reddit and LinkedIn only (owner, 2026-11-11) ─────────────────────────────────────────────
// Paused 2026-11-10 (2246fb49), back on 2026-11-11 after a customer found it a "game changer" for
// finding a LinkedIn post to comment on each day. Owner: "limit it to linkedin and reddit only" — so
// UK Business Forums, Quora and the user's own forums are gone. A saved watch that named only those
// falls back to DEFAULT_DISCUSSION_SITES (normaliseSites), and threads already found on them are no
// longer listed (src/utils/discussions.ts listDiscussions). False hides the tab again everywhere:
// no scan, endpoint 410, no chat block or cards, Mentor not told — plus comment out the registry
// entry (src/components/assistant-dashboard-registry.js) and unpublish the help article.
export const DISCUSSIONS_ENABLED = true;

export const DISCUSSION_SITE_KEYS = ['reddit', 'linkedin'] as const;
export type DiscussionSiteKey = typeof DISCUSSION_SITE_KEYS[number];

export interface DiscussionSite {
    key: DiscussionSiteKey;
    label: string;
    /** The `site:` filter. LinkedIn is narrowed to posts — profiles and company pages are not threads. */
    siteFilter: string;
    /** Hostnames a result must belong to; anything else Google returns for the filter is dropped. */
    hosts: string[];
    /** Shown on every card from this site, beside the draft. Plain facts about the house rules. */
    promotionNote: string;
}

export const DISCUSSION_SITES: Record<DiscussionSiteKey, DiscussionSite> = {
    reddit: {
        key: 'reddit', label: 'Reddit', siteFilter: 'site:reddit.com', hosts: ['reddit.com'],
        promotionNote: 'Most subreddits ban self-promotion or limit it to a small share of what you post. Read the subreddit’s rules (sidebar or “About”) before replying, and lead with the help, not the link.',
    },
    linkedin: {
        key: 'linkedin', label: 'LinkedIn', siteFilter: 'site:linkedin.com/posts', hosts: ['linkedin.com'],
        promotionNote: 'A comment from your own profile already shows who you are. A short, useful answer works better than a pitch.',
    },
};

// ── Your own forums ──────────────────────────────────────────────────────────────────────────────
// ⏸ OFF since 2026-11-11 (MAX_OWN_FORUMS = 0, no suggestions): the owner limited Discussions to
// Reddit and LinkedIn. The parsing below stays so old `forum:` entries are recognised and dropped,
// and so raising the cap brings the feature back. When on, a watch can name up to MAX_OWN_FORUMS
// forums of its own — a trade forum, a US community, a wedding forum. They live in the SAME `sites` array as `forum:<host[/path]>`
// entries (no schema change), are searched the same way (`site:<host[/path]>`), and are judged the
// same way. The thread check is generic, so a stray listing page costs one triage slot at most.

export const MAX_OWN_FORUMS = 0;
export type OwnForum = `forum:${string}`;
/** Anything a watch can search: a built-in site key or one of the user's own forums. */
export type DiscussionSource = DiscussionSiteKey | OwnForum;

/** Starter suggestions, one click each. Each was probed (2026-10-30) and returned threads from the last week. */
/** One-click suggestions, shown only while own forums are on. Empty while MAX_OWN_FORUMS is 0. */
export const SUGGESTED_FORUMS: Array<{ address: string; label: string; about: string }> = [];

const OWN_FORUM_NOTE = 'Check this forum’s rules before replying — many only allow a business to be named in a signature or a promotions section. Lead with the help.';

/**
 * A forum address as the user typed it ("https://www.contractortalk.com/forums/", "biggerpockets.com/forums")
 * → `host[/path]`, lowercased, no scheme, `www.`, query or trailing slash. Null when it isn't a public
 * web address, or it is one of the built-in sites (tick that instead).
 */
export function normaliseForumAddress(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    let t = raw.trim().toLowerCase().replace(/^forum:/, '');
    if (!t) return null;
    if (!/^https?:\/\//.test(t)) t = `https://${t}`;
    let u: URL;
    try { u = new URL(t); } catch { return null; }
    const host = u.hostname.replace(/^www\./, '');
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^\d+(\.\d+)+$/.test(host) || host.endsWith('.local') || host === 'localhost') return null;
    if (DISCUSSION_SITE_KEYS.some((k) => DISCUSSION_SITES[k].hosts.some((h) => host === h || host.endsWith(`.${h}`)))) return null;
    const path = u.pathname.replace(/\/+$/, '').replace(/[^a-z0-9/_.-]/g, '').slice(0, 60);
    return `${host}${path}`;
}

export function isOwnForum(v: unknown): v is OwnForum {
    return typeof v === 'string' && v.startsWith('forum:') && normaliseForumAddress(v) === v.slice(6);
}

export function isDiscussionSource(v: unknown): v is DiscussionSource {
    return isDiscussionSite(v) || isOwnForum(v);
}

/** Label, search filter, hosts and rules note for any source. */
export function sourceInfo(source: DiscussionSource): { label: string; siteFilter: string; hosts: string[]; pathPrefix: string; promotionNote: string; own: boolean } {
    if (isDiscussionSite(source)) {
        const s = DISCUSSION_SITES[source];
        return { label: s.label, siteFilter: s.siteFilter, hosts: s.hosts, pathPrefix: '', promotionNote: s.promotionNote, own: false };
    }
    const address = source.slice(6);
    const slash = address.indexOf('/');
    const host = slash === -1 ? address : address.slice(0, slash);
    const suggested = SUGGESTED_FORUMS.find((f) => f.address === address);
    return {
        label: suggested?.label ?? address, siteFilter: `site:${address}`, hosts: [host],
        pathPrefix: slash === -1 ? '' : address.slice(slash), promotionNote: OWN_FORUM_NOTE, own: true,
    };
}

/** What a new watch starts with — both sites (LinkedIn is where the 2026-11-11 customer found it useful). */
export const DEFAULT_DISCUSSION_SITES: DiscussionSiteKey[] = ['reddit', 'linkedin'];

/** Bounds on one scan: MAX_TOPICS × sites searches, so at most 5 × 2 = 10 Serper calls. */
export const MAX_TOPICS = 5;
export const TOPIC_MAX_CHARS = 120;
/** Results asked for per search. */
export const RESULTS_PER_SEARCH = 10;
/** New threads sent to the model in one scan; the rest wait for tomorrow's (they are still new). */
export const MAX_TRIAGE_PER_SCAN = 20;
/** Below this the thread is not kept at all — no card for something that only mentions a keyword. */
export const MIN_RELEVANCE = 50;
/** A thread Google dates further back than this is past the point where a reply is welcome. */
export const MAX_THREAD_AGE_DAYS = 7;

export function isDiscussionSite(v: unknown): v is DiscussionSiteKey {
    return typeof v === 'string' && (DISCUSSION_SITE_KEYS as readonly string[]).includes(v);
}

/** Clean, dedupe and bound the user's topics. Pure. */
export function normaliseTopics(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\n|;/) : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const v of list) {
        if (typeof v !== 'string') continue;
        // Quotes and `site:` are the user's to keep out — a stray one would rewrite the whole search.
        const t = v.replace(/\bsite:\S+/gi, '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim().slice(0, TOPIC_MAX_CHARS);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push(t);
        if (out.length >= MAX_TOPICS) break;
    }
    return out;
}

/**
 * How a topic is worded so the scan finds threads — read by "Ask … to improve" beside the Topics box
 * (src/lib/discussion-triage.ts improveTopicWording) AND by the chat's prompt, so both give the same
 * advice. Each topic becomes `site:<forum> <topic>` on Google (discussionQuery): every word must
 * appear in a post, so a long, careful sentence finds nothing.
 */
export const TOPIC_WORDING_RULES = `HOW A DISCUSSIONS TOPIC IS WORDED — each topic is searched on Google as "site:<forum> <topic>", over the last week, and Google only returns threads that contain (close to) all of its words:
- 2 to 6 words, the way people actually write in a forum post title or question: "recommend a bookkeeper", "best booking app for salon", "how to get more google reviews".
- Plain everyday words a customer uses, not the trade's own jargon, product names or the business's own name. Prefer the common word over the precise one ("accountant" over "chartered management accountant").
- One idea per topic. Drop filler ("small", "UK-based", "for my business", "please help") unless it is what makes the topic this business's — a place name only when the business is local.
- Keep the owner's subject: reword it, never swap it for a different product or service. The owner typed it because they sell it — if nothing you were told about the business mentions it, still reword that same subject, and say in "why" that it isn't in Products & Services yet.
- Never widen a topic beyond its subject ("website" must not become "marketing"), and never invent a service.
- No quotes, no "site:", no OR/AND, no hashtags.`;

/** A site a watch may have saved before 2026-11-11 that is no longer searched. */
const RETIRED_SITE_KEYS = ['ukbf', 'quora'];

/**
 * Built-in sites in their fixed order, then up to MAX_OWN_FORUMS own forums (`forum:<address>`,
 * cleaned and deduped). A list that named only retired sites (UK Business Forums, Quora, own forums
 * while they are off) becomes DEFAULT_DISCUSSION_SITES, so a daily scan set up before 2026-11-11
 * keeps running instead of stopping silently. An empty list stays empty — the user unticked both.
 */
export function normaliseSites(raw: unknown): DiscussionSource[] {
    const list = Array.isArray(raw) ? raw : [];
    const own: OwnForum[] = [];
    for (const v of list) {
        if (own.length >= MAX_OWN_FORUMS) break;
        if (typeof v !== 'string' || !v.startsWith('forum:')) continue;
        const a = normaliseForumAddress(v);
        if (a && !own.includes(`forum:${a}`)) own.push(`forum:${a}`);
    }
    const out: DiscussionSource[] = [...DISCUSSION_SITE_KEYS.filter((k) => list.includes(k)), ...own];
    const hadRetired = list.some((v) => typeof v === 'string' && (RETIRED_SITE_KEYS.includes(v) || v.startsWith('forum:')));
    return !out.length && hadRetired ? [...DEFAULT_DISCUSSION_SITES] : out;
}

/**
 * Sites as the chat model wrote them → sources. It may name a built-in by key, label or address
 * ("Reddit", "reddit.com") and an own forum with or without the `forum:` prefix, or by a suggestion's
 * label ("Indie Hackers"). Nothing is dropped silently: `rejected` is what isn't a forum address, and
 * `tooMany` says more than MAX_OWN_FORUMS own forums were asked for — the card says both.
 */
export function sitesFromChat(raw: readonly unknown[]): { sites: DiscussionSource[]; rejected: string[]; tooMany: boolean } {
    const picked: string[] = [];
    const rejected: string[] = [];
    for (const v of raw) {
        if (typeof v !== 'string' || !v.trim()) continue;
        const bare = v.trim().replace(/^forum:/i, '').trim();
        const low = bare.toLowerCase();
        const host = low.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
        const builtIn = DISCUSSION_SITE_KEYS.find((k) => k === low || DISCUSSION_SITES[k].label.toLowerCase() === low
            || DISCUSSION_SITES[k].hosts.some((h) => host === h || host.endsWith(`.${h}`)));
        if (builtIn) { picked.push(builtIn); continue; }
        const address = SUGGESTED_FORUMS.find((f) => f.label.toLowerCase() === low)?.address ?? normaliseForumAddress(bare);
        if (address && MAX_OWN_FORUMS > 0) picked.push(`forum:${address}`);
        else rejected.push(bare.slice(0, 80));
    }
    const own = new Set(picked.filter((s) => s.startsWith('forum:')));
    // normaliseSites' retired-site fallback is for SAVED watches; here a request for only retired
    // sites is reported, not swapped for the defaults.
    const sites = picked.length ? normaliseSites(picked) : [];
    return { sites, rejected, tooMany: MAX_OWN_FORUMS > 0 && own.size > MAX_OWN_FORUMS };
}

/** The Google query for one topic on one source. */
export function discussionQuery(topic: string, site: DiscussionSource): string {
    return `${sourceInfo(site).siteFilter} ${topic}`;
}

/** Which watched source a result URL belongs to, or null when Google strayed off it. */
export function siteForUrl(url: string, sites: readonly DiscussionSource[]): DiscussionSource | null {
    let host: string; let path: string;
    try { const u = new URL(url); host = u.hostname.toLowerCase().replace(/^www\./, ''); path = u.pathname.toLowerCase(); } catch { return null; }
    for (const k of sites) {
        const info = sourceInfo(k);
        if (!info.hosts.some((h) => host === h || host.endsWith(`.${h}`))) continue;
        if (info.pathPrefix && !path.startsWith(info.pathPrefix)) continue;
        return k;
    }
    return null;
}

/**
 * One thread, one row. Drops the query string (except a script page's thread id) and fragment (tracking, comment anchors), the
 * trailing slash, and `www.`/`old.`/`m.` hosts, so the same thread reached two ways dedupes.
 * Null for anything that is not an http(s) URL.
 */
export function normaliseThreadUrl(raw: string): string | null {
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase().replace(/^(www|old|m|new)\./, '');
    const path = u.pathname.replace(/\/+$/, '') || '/';
    // Older forum software (vBulletin showthread.php?t=, phpBB viewtopic.php?t=) puts the thread in
    // the query, so a script page keeps its thread-ish params — or every thread would be one row.
    if (/\.(php|aspx?|cgi|pl)$/i.test(path)) {
        const keep = [...u.searchParams.entries()]
            .filter(([k]) => /^(t|p|f|topic|threadid|thread|tid|pid|id|postid|board|forum)$/i.test(k))
            .sort(([a], [b]) => a.localeCompare(b));
        if (keep.length) return `https://${host}${path}?${keep.map(([k, v]) => `${k.toLowerCase()}=${encodeURIComponent(v)}`).join('&')}`;
    }
    return `https://${host}${path}`;
}

/**
 * Is this result a THREAD, or a page about the site? Listing pages, profiles and search pages are
 * not something a person can reply to. Conservative — a false keep costs one triage slot.
 */
export function looksLikeThread(url: string, site: DiscussionSource): boolean {
    let path: string;
    try { path = new URL(url).pathname; } catch { return false; }
    if (isOwnForum(site)) {
        // Any forum software: not the home page, not a file, not a member/search/login/tag page.
        if (path.replace(/\/+$/, '').split('/').filter(Boolean).length < 1) return false;
        if (/\.(pdf|jpe?g|png|gif|webp|zip|docx?|xlsx?)$/i.test(path)) return false;
        return !/\/(attachments?|members?|users?|profile|profiles|u|tags?|search|login|register|signup|account|help|about|learning-center|directory)(\/|$)/i.test(path);
    }
    if (site === 'reddit') return /\/r\/[^/]+\/comments\/[a-z0-9]+/i.test(path);
    if (site === 'linkedin') return /^\/posts\//i.test(path);
    return true;
}

/**
 * How old Google says a result is, in days, from its own label ("3 days ago", "2 weeks ago",
 * "12 Oct 2026"). Null when there is no label or it cannot be read — the `tbs` week filter on the
 * search is the real bound; this only catches what Google lets through.
 */
export function postedAgeDays(label: string | null | undefined, now: Date = new Date()): number | null {
    if (!label) return null;
    const s = label.trim().toLowerCase();
    const rel = /^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/.exec(s);
    if (rel) {
        const n = Number(rel[1]);
        const per: Record<string, number> = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 };
        return n * per[rel[2]];
    }
    const t = Date.parse(label);
    if (!Number.isFinite(t)) return null;
    return Math.max(0, (now.getTime() - t) / 86_400_000);
}

/**
 * The line every drafted reply ends with. Added in CODE after the model has written the reply, so
 * no prompt drift can drop it. Without a business name it still says the writer has an interest.
 */
export function discussionDisclosure(businessName: string | null | undefined): string {
    const name = (businessName || '').trim();
    return name
        ? `(Full disclosure: I work at ${name}, so I’m biased.)`
        : '(Full disclosure: I sell something in this space, so I’m biased.)';
}

/** Matches any disclosure line we would have added, so a redraft never stacks two. */
const DISCLOSURE_RE = /\n*\(Full disclosure:[^)]*\)\s*$/i;

/**
 * The writer saying, in their own words, that THIS business is theirs: "I work at <name>", "<name>,
 * where I work", "I'm the founder of <name>", "I run <name>". The phrase must be followed by the
 * business name itself — review of #986 found "I run into this a lot. Petal & Stem fixes it." and
 * "I work with a lot of shops… Petal & Stem…" passing a looser check and losing their disclosure.
 * 2026-12-01 owner: the "(Full disclosure: …, so I'm biased.)" tagline read oddly — the reply now
 * says it where it names the business, and the tagline is only the fallback. Null without a name.
 * The card gets this pattern's source from the list endpoint, so browser and server never differ.
 */
export function inlineDisclosurePattern(businessName: string | null | undefined): RegExp | null {
    const name = (businessName || '').trim();
    if (!name) return null;
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const im = "I(?:'|’|\\s+a)?m";
    return new RegExp(
        `\\b(?:I\\s+work\\s+(?:at|for)\\s+${n}`
        + `|I\\s+(?:run|own|founded|co-founded)\\s+${n}`
        + `|${im}\\s+(?:the\\s+|a\\s+)?(?:founder|co-founder|owner)\\s+(?:of|at)\\s+${n}`
        + `|${im}\\s+(?:part\\s+of|on|one\\s+of)\\s+the\\s+team\\s+at\\s+${n}`
        + `)(?![\\w])|(?<![\\w])${n},?\\s+where\\s+I\\s+work\\b`,
        'i',
    );
}

/** True when the reply says, in its own words, that the writer works at this business. */
export function disclosesInline(reply: string | null | undefined, businessName: string | null | undefined): boolean {
    const re = inlineDisclosurePattern(businessName);
    return !!reply && !!re && re.test(reply);
}

/**
 * The reply as it is stored and shown. Disclosed in its own words → as written. Otherwise → the
 * model's words, then exactly one disclosure line (never two, even after a redraft).
 */
export function withDisclosure(reply: string, businessName: string | null | undefined): string {
    const body = reply.replace(DISCLOSURE_RE, '').trim();
    if (disclosesInline(body, businessName)) return body;
    return `${body}\n\n${discussionDisclosure(businessName)}`;
}

/**
 * Reddit renders markdown. LinkedIn (and most own forums) don't — `*this*` pastes as literal
 * asterisks — so off Reddit the emphasis markers come out (the words stay).
 */
export function plainForSite(reply: string, site: DiscussionSource): string {
    if (site === 'reddit') return reply;
    return reply
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1$2')
        .replace(/`([^`\n]+)`/g, '$1');
}

/**
 * True when the reply still says who it is from (the user may edit the draft): the disclosure line,
 * or the writer's own words naming this business. Without a business name, only the line counts.
 */
export function hasDisclosure(reply: string | null | undefined, businessName?: string | null): boolean {
    if (!reply) return false;
    return DISCLOSURE_RE.test(reply) || disclosesInline(reply, businessName);
}

export const DISCUSSION_STATUSES = ['new', 'replied', 'dismissed'] as const;
export type DiscussionStatus = typeof DISCUSSION_STATUSES[number];
export const DISCUSSION_FITS = ['asking_for', 'can_help'] as const;
export type DiscussionFit = typeof DISCUSSION_FITS[number];
export const DISCUSSION_FIT_LABELS: Record<DiscussionFit, string> = {
    asking_for: 'Asking for what you sell',
    can_help: 'You could help',
};

/** A scan left `running` longer than this is treated as dead and may be started again. */
export const SCAN_STALE_MS = 20 * 60_000;
/** The daily scan skips a watch scanned more recently than this (a "Scan now" earlier today). */
export const DAILY_SCAN_MIN_GAP_MS = 18 * 3_600_000;
