// src/lib/discovery-search.ts
// The one external dependency the outbound discovery layer needs: a web search
// provider + a fetch-and-extract step. Mirrors the env-config philosophy of
// ai-gateway.ts / fal-gateway.ts — swapping the provider is an env-var change,
// never a code change. Design: docs/lead-generator-discovery-plan.md (§3.1).
//
// The worker (process-discovery-jobs.ts) calls this one typed interface so the
// provider stays swappable and the queue never hard-depends on a vendor SDK.
//
// Config:
//   DISCOVERY_SEARCH_PROVIDER   — 'serper' (default) | 'none'
//   SERPER_API_KEY              — Serper.dev key (https://serper.dev); provider is
//                                 disabled without it (isSearchConfigured() === false)
//   DISCOVERY_SEARCH_COST_GBP   — cost charged to the run budget per search call
//                                 (default 0.001 — Serper's ~$0.001/query)
//   DISCOVERY_FETCH_TIMEOUT_MS  — per-page fetch timeout for footprint checks (default 8000)

import * as cheerio from 'cheerio';
import { safeFetchText, USER_AGENTS } from '../utils/safe-fetch';
import { logServiceCost } from '../utils/ai-usage';

const PROVIDER = (process.env.DISCOVERY_SEARCH_PROVIDER ?? 'serper').toLowerCase();
const SERPER_API_KEY = process.env.SERPER_API_KEY;
const COST_GBP_PER_CALL = Number(process.env.DISCOVERY_SEARCH_COST_GBP ?? '0.001');
const FETCH_TIMEOUT_MS = Number(process.env.DISCOVERY_FETCH_TIMEOUT_MS ?? '8000');

/**
 * Hard ceiling on results requested per call.
 *
 * ⚠️ This was 20 while the worker only ever asked for 10, so the real constraint on coverage was
 * two constants of ours — NOT, as it appeared, the search interface. Serper accepts `num` well
 * above this; the ceiling is left env-tunable rather than raised on faith because it has never been
 * exercised against a live key here. Raise DISCOVERY_MAX_RESULTS_PER_CALL once you have watched a
 * real response come back at the higher number.
 */
const MAX_RESULTS_PER_CALL = Number(process.env.DISCOVERY_MAX_RESULTS_PER_CALL ?? '20');

const SERPER_ENDPOINT = 'https://google.serper.dev/search';

// ── Types ────────────────────────────────────────────────────────────────────

export interface SearchResult {
    title: string;
    url: string;
    snippet: string;
    domain: string | null;   // normalised: lowercased, no leading www., no path
    /**
     * The publication date the provider reported, verbatim and unparsed ("14 Aug 2026",
     * "3 days ago"), or null when it reported none.
     *
     * Kept as the provider's own string rather than normalised to a timestamp, because it is
     * EVIDENCE shown to a human next to the headline it belongs to — and a "3 days ago" resolved
     * into an absolute date at fetch time becomes a lie the moment it is stored. The buying-signal
     * sweep (src/lib/lead-intel.ts) is the only consumer, and recency there is enforced by the
     * query's own date restriction, not by parsing this.
     */
    date: string | null;
    /**
     * false when only the SITE is known, not the page: Google hid the real link behind an opaque
     * `google.com/goto` redirect and `url` was rebuilt as the site's home page from the address Google
     * displayed (see serperOrganicToResult). Fine for "which business is this" (discovery's domain);
     * wrong wherever the exact page matters — evidence links, forum threads — so those skip it.
     * Absent = the real page URL.
     */
    exactUrl?: false;
}

export interface SearchResponse {
    results: SearchResult[];
    costGbp: number;          // charge this to the run budget
}

/** Thrown when no search provider is configured — the worker turns this into a clear
 *  "connect a search provider" job failure instead of a stack trace. */
export class SearchNotConfiguredError extends Error {
    constructor(message = 'No web search provider configured. Set SERPER_API_KEY.') {
        super(message);
        this.name = 'SearchNotConfiguredError';
    }
}

// ── Public API ───────────────────────────────────────────────────────────────

/** True when a real provider is wired. UI / worker gate on this before enqueuing. */
export function isSearchConfigured(): boolean {
    if (PROVIDER === 'none') return false;
    if (PROVIDER === 'serper') return Boolean(SERPER_API_KEY);
    return false;
}

/** Normalise a URL (or bare host) to a dedupe-friendly domain, or null if unparseable. */
export function normaliseDomain(input: string | null | undefined): string | null {
    if (!input) return null;
    let host: string;
    try {
        host = new URL(input.includes('://') ? input : `https://${input}`).hostname;
    } catch {
        return null;
    }
    return host.toLowerCase().replace(/^www\./, '') || null;
}

/** Google's own date restriction (Serper `tbs`). */
export type SearchRecency = 'week' | 'month' | 'year';

/**
 * Run one search query against the configured provider.
 * @param query the literal query string (an entry from an LLM-generated query array)
 * @param opts.limit max results to return (default 10)
 * @param opts.page 1-based result page. Page 2+ is how a run reads PAST the first screen of
 *                  results — the single biggest lever on coverage, and previously unused: nothing
 *                  in discovery paginated, so a market of 4,500 was only ever seen ten at a time.
 * @param opts.country ISO 3166-1 alpha-2 country to search FROM (Serper's `gl`), e.g. 'gb'. Without
 *                  it Serper answers as US Google, so a UK search came back full of US businesses
 *                  — the word "UK" in a query is a keyword, not a location. See
 *                  src/lib/discovery-search-area.ts.
 * @throws SearchNotConfiguredError when no provider is wired
 */
export async function search(
    query: string,
    opts: { limit?: number; recency?: SearchRecency; page?: number; country?: string | null; usage?: { workspaceId?: number | null; assistantId?: number | null; userId?: number | null } } = {},
): Promise<SearchResponse> {
    if (!isSearchConfigured()) throw new SearchNotConfiguredError();
    const limit = Math.max(1, Math.min(opts.limit ?? 10, MAX_RESULTS_PER_CALL));
    const page = Math.max(1, Math.floor(opts.page ?? 1));

    if (PROVIDER === 'serper') {
        const res = await searchSerper(query, limit, opts.recency, page, opts.country);
        // One billed query per call (each page is its own query). Recorded only once it answered.
        await logServiceCost('serper-search', 1, { ...opts.usage, sessionId: 'serper' });
        return res;
    }
    throw new SearchNotConfiguredError(`Unknown DISCOVERY_SEARCH_PROVIDER "${PROVIDER}".`);
}

/** How a company describes itself on its own home page. */
export interface SiteIdentity {
    title: string;
    description: string;
    /** og:site_name alone, when the page has one — the site's own name for itself. */
    siteName?: string;
    /** The page's <title> alone. `title` above prefers og:site_name / og:title over it. */
    pageTitle?: string;
}

/**
 * Read a domain's home page for the company's OWN name and description.
 *
 * ⚠️ Exists because of `companyName: c.title || c.domain` in the worker: when a candidate is
 * rewritten to its root domain (see resolveCandidateDomain), the SERP title still describes the
 * ARTICLE that surfaced it. Keeping it would file a lead called "How To Host A Corporate Retreat"
 * and hand the scorer a snippet about an article — which is precisely why the rewrite was deferred
 * the first time it was considered. One cheap fetch buys an honest name instead.
 *
 * Uses safeFetchText, not the bare fetch above: this URL is derived from search results, so every
 * redirect hop must stay re-validated against the SSRF guard.
 *
 * Best-effort by design — returns null on any failure, and the caller keeps the domain as the
 * lead's name. A missing title must never cost us the lead.
 */
export async function fetchSiteIdentity(
    domain: string,
    opts: { timeoutMs?: number } = {},
): Promise<SiteIdentity | null> {
    try {
        const { body } = await safeFetchText(`https://${domain}/`, {
            timeoutMs: opts.timeoutMs ?? FETCH_TIMEOUT_MS,
            maxBytes: 1024 * 1024,
        });
        const $ = cheerio.load(body);
        // og:site_name first — it is the company's name by definition, where <title> is often the
        // name plus a tagline plus the page. Fall back through og:title to <title>.
        const title = (
            $('meta[property="og:site_name"]').attr('content')
            || $('meta[property="og:title"]').attr('content')
            || $('title').first().text()
            || ''
        ).replace(/\s+/g, ' ').trim().slice(0, 200);
        const description = (
            $('meta[name="description"]').attr('content')
            || $('meta[property="og:description"]').attr('content')
            || ''
        ).replace(/\s+/g, ' ').trim().slice(0, 500);
        if (!title && !description) return null;
        const tidy = (v: string | undefined) => (v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        return {
            title, description,
            siteName: tidy($('meta[property="og:site_name"]').attr('content')),
            pageTitle: tidy($('title').first().text()),
        };
    } catch {
        return null;
    }
}

/**
 * Fetch a page's visible text for footprint checks (e.g. detecting the ABSENCE of a
 * booking widget). Best-effort: returns '' on any error/timeout so a single bad page
 * never fails the run. Uses cheerio (already a dependency).
 */
export async function fetchPageText(url: string): Promise<string> {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        const res = await fetch(url, {
            signal: controller.signal,
            // The shared constant, not a second copy of the string: a site owner who blocks or
            // allows this agent in robots.txt must see one name from us, and robots.ts matches on it.
            headers: { 'User-Agent': USER_AGENTS.leadDiscovery },
        }).finally(() => clearTimeout(timer));
        if (!res.ok) return '';
        const html = await res.text();
        const $ = cheerio.load(html);
        $('script, style, noscript, svg').remove();
        return $('body').text().replace(/\s+/g, ' ').trim().slice(0, 20000);
    } catch {
        return '';
    }
}

// ── Serper.dev provider ──────────────────────────────────────────────────────

async function searchSerper(query: string, limit: number, recency?: SearchRecency, page = 1, country?: string | null): Promise<SearchResponse> {
    // `tbs` is Google's own date restriction, passed through by Serper. Used by the buying-signal
    // sweep, where a funding round from 2019 is not a buying signal — it is history, and feeding it
    // to the re-scorer as though it were news is how a lead gets promoted for nothing.
    // 'week' is the Discussions scan (src/utils/discussions.ts): a forum thread older than that is
    // past the point where a reply is welcome.
    const tbs = recency === 'week' ? 'qdr:w' : recency === 'month' ? 'qdr:m' : recency === 'year' ? 'qdr:y' : undefined;
    const res = await fetch(SERPER_ENDPOINT, {
        method: 'POST',
        headers: { 'X-API-KEY': SERPER_API_KEY as string, 'Content-Type': 'application/json' },
        // ⚠️ `page` is sent ONLY when past the first — an explicit page:1 is equivalent to omitting
        // it, and not sending it keeps every existing call byte-identical to what has been running
        // in production, so pagination cannot regress the un-paginated path.
        // `gl` follows the same rule: sent only when the search named a country, so a search that
        // names none is answered exactly as it always was.
        body: JSON.stringify(serperBody(query, limit, page, tbs, country)),
    });
    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`Serper search failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    const data = (await res.json().catch(() => ({}))) as { organic?: Array<Record<string, unknown>> };
    const organic = Array.isArray(data.organic) ? data.organic : [];
    const mapped = organic.slice(0, limit).map(serperOrganicToResult);
    const results = mapped.filter((r): r is SearchResult => r !== null);
    const hidden = organic.slice(0, limit).filter((r) => isGoogleRedirect(r.link)).length;
    if (hidden) console.log(`[discovery-search] ${hidden}/${mapped.length} results behind google.com/goto — ${hidden - (mapped.length - results.length)} rebuilt as a site, ${mapped.length - results.length} dropped`);
    return { results, costGbp: COST_GBP_PER_CALL };
}

// ── Google's /goto redirects ─────────────────────────────────────────────────
// Since late summer 2026 Google wraps many organic links in `https://www.google.com/goto?url=CAES…`.
// The token is opaque (it does not decode to the address) and Serper passes it through as `link`:
// on 2026-10-30, 5–7 of every 10 results. Taken at face value each one became the domain
// `google.com` — a junk "lead" per campaign, and evidence linking to nowhere.
//
// We do NOT resolve them by requesting Google: most answers are a bot-check interstitial, and
// working past that is circumvention. What Google still DISPLAYS beside the result usually starts
// with the real site ("https://www.xero.com › accounting-software"), so that gives the domain —
// all lead discovery needs — and the result is marked exactUrl:false. With no site shown (Reddit
// rows say "570+ comments") the result is dropped.

/** True for Google's own redirect wrappers (`/goto`, `/url`), not for real Google pages. */
export function isGoogleRedirect(link: unknown): boolean {
    if (typeof link !== 'string') return false;
    try {
        const u = new URL(link);
        return /(^|\.)google\.[a-z.]+$/i.test(u.hostname) && /^\/(goto|url)$/i.test(u.pathname);
    } catch { return false; }
}

/** The site from Google's displayed address ("https://bhp.co.uk › office › leeds" → "bhp.co.uk"), or null. */
export function hostFromDisplayedLink(displayed: unknown): string | null {
    if (typeof displayed !== 'string') return null;
    const m = /^\s*https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?=$|[\s/›:])/i.exec(displayed);
    if (!m) return null;
    const host = m[1].toLowerCase();
    return /(^|\.)google\.[a-z.]+$/.test(host) ? null : host;
}

/** One Serper organic row → a SearchResult; null when the real site can't be known. Pure. */
export function serperOrganicToResult(r: Record<string, unknown>): SearchResult | null {
    const title = typeof r.title === 'string' ? r.title : '';
    const snippet = typeof r.snippet === 'string' ? r.snippet : '';
    const date = typeof r.date === 'string' && r.date.trim() ? r.date.trim() : null;
    const link = typeof r.link === 'string' ? r.link : '';
    if (!isGoogleRedirect(link)) return { title, url: link, snippet, domain: normaliseDomain(link), date };
    const host = hostFromDisplayedLink(r.displayedLink);
    if (!host) return null;
    return { title, url: `https://${host}/`, snippet, domain: normaliseDomain(host), date, exactUrl: false };
}

/** A two-letter country code Serper will accept as `gl`, or undefined. Anything else is dropped. */
function serperCountry(country: string | null | undefined): string | undefined {
    const c = (country ?? '').trim().toLowerCase();
    return /^[a-z]{2}$/.test(c) ? c : undefined;
}

/** The Serper request body. Exported for tests: what is SENT is the contract, not what we meant. */
export function serperBody(query: string, limit: number, page = 1, tbs?: string, gl?: string | null): Record<string, unknown> {
    const country = serperCountry(gl);
    return { q: query, num: limit, ...(page > 1 ? { page } : {}), ...(tbs ? { tbs } : {}), ...(country ? { gl: country } : {}) };
}
