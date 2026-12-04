/**
 * src/utils/site-audit-suggest.ts — "Suggest pages" and "Suggest competitors" on the Mystery Shopper's Settings
 * (owner 2026-12-04). Each button fills only the EMPTY boxes on the form; nothing is saved until "Save settings".
 *
 * Pages: picked from the links on the main page itself (as the shopper last read it) — pages of the owner's own
 * site, the ones a buyer looks at before buying first. No AI, nothing charged.
 *
 * Competitors: one grounded web search (ai-gateway.ts gatewayGenerateGrounded). The model's own words are never
 * trusted for an address: a suggestion is kept only when its site came back from the search tool itself
 * (`searchedUrls`), so an invented business can't reach the form. Directories, marketplaces and social sites are
 * dropped (they are not one competitor), so are the owner's own site and competitors already listed.
 *
 * Pure apart from the types: site-audits.ts reads the rows and calls the model; the rules are tested by running them
 * (tests/site-audit-suggest.test.ts).
 */
import type { SiteLink } from './site-extract';

const hostOf = (u: string): string | null => {
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return null; }
};
const pathKey = (u: string): string => {
    try { const x = new URL(u); return `${x.hostname.replace(/^www\./i, '').toLowerCase()}${x.pathname.replace(/\/+$/, '').toLowerCase()}`; } catch { return u.trim().toLowerCase(); }
};

/** Pages a buyer reads before buying, most useful first. A link matches on its words or its address. */
const PAGE_KINDS: readonly RegExp[] = [
    /\b(pricing|prices?|plans?|packages?|rates|fees|costs?)\b/i,
    /\b(how[- ]it[- ]works|how we work|process|what we do)\b/i,
    /\b(services?|solutions?|products?|treatments?|menu|offers?)\b/i,
    /\b(about|about us|our story|who we are|team)\b/i,
    /\b(reviews?|testimonials?|case[- ]stud(y|ies)|results|clients|portfolio|our work)\b/i,
    /\b(faqs?|questions)\b/i,
    /\b(contact|contact us|get in touch|enquire|enquiries)\b/i,
    /\b(book|booking|appointments?|get started|start|quote|free trial|sign[- ]?up)\b/i,
];
/** Never worth a weekly score: legal pages, accounts, carts, feeds, files, single posts in a list. */
const SKIP = /\b(privacy|cookies?|terms|legal|gdpr|accessibility|sitemap|login|log[- ]in|sign[- ]in|account|cart|basket|checkout|wishlist|feed|rss|careers?|jobs?|press|wp-admin|wp-login|tag|category|author)\b/i;
const FILE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mp3)$/i;

/**
 * Up to `limit` pages of the main page's own site, from its links, best first: the kinds above in order, then
 * nothing else (a page that is none of them is rarely one a buyer decides on). Never the main page, a page
 * already listed (`listed`), another site, a fragment, a file or a legal/account page. Pure.
 */
export function suggestPagesFrom(links: readonly SiteLink[], mainUrl: string, listed: readonly string[], limit: number): string[] {
    const site = hostOf(mainUrl);
    if (!site || limit <= 0) return [];
    const taken = new Set([mainUrl, ...listed].map(pathKey));
    const candidates: Array<{ href: string; rank: number; i: number }> = [];
    links.forEach((l, i) => {
        let u: URL;
        try { u = new URL(l.href); } catch { return; }
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
        if (hostOf(u.href) !== site) return;
        const path = u.pathname.replace(/\/+$/, '');
        if (!path || path === '/' || FILE.test(path)) return;
        // A lone "%" ("/sale-50%-off") makes decodeURIComponent throw: read the raw path then (review of #1061).
        let readable = path;
        try { readable = decodeURIComponent(path); } catch { /* keep the raw path */ }
        const words = `${l.text || ''} ${readable.replace(/[-_/]+/g, ' ')}`;
        if (SKIP.test(words)) return;
        // A deep path (a blog post, one product of many) is rarely the page to score: at most two segments.
        if (path.split('/').filter(Boolean).length > 2) return;
        const rank = PAGE_KINDS.findIndex((re) => re.test(words));
        if (rank < 0) return;
        const clean = `${u.origin}${path}`;
        if (taken.has(pathKey(clean))) return;
        candidates.push({ href: clean, rank, i });
    });
    candidates.sort((a, b) => a.rank - b.rank || a.i - b.i);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const c of candidates) {
        const k = pathKey(c.href);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(c.href);
        if (out.length >= limit) break;
    }
    return out;
}

/**
 * Sites that list or host many businesses — never one competitor. Matched on the host and its parents, so
 * "uk.trustpilot.com" is caught by "trustpilot.com".
 */
const NOT_A_COMPETITOR = [
    'google.com', 'google.co.uk', 'bing.com', 'yahoo.com', 'duckduckgo.com', 'wikipedia.org', 'youtube.com',
    'facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'pinterest.com', 'reddit.com', 'quora.com', 'medium.com',
    'yelp.com', 'yelp.co.uk', 'trustpilot.com', 'tripadvisor.com', 'tripadvisor.co.uk', 'yell.com', 'checkatrade.com', 'bark.com', 'thomsonlocal.com',
    'mybuilder.com', 'ratedpeople.com', 'houzz.com', 'houzz.co.uk', 'treatwell.co.uk', 'fresha.com', 'booking.com', 'airbnb.com', 'airbnb.co.uk',
    'amazon.com', 'amazon.co.uk', 'ebay.com', 'ebay.co.uk', 'etsy.com', 'g2.com', 'capterra.com', 'capterra.co.uk', 'getapp.com', 'clutch.co',
    'producthunt.com', 'crunchbase.com', 'glassdoor.com', 'glassdoor.co.uk', 'indeed.com', 'indeed.co.uk', 'companieshouse.gov.uk', 'gov.uk',
    'forbes.com', 'bbc.co.uk', 'theguardian.com', 'nytimes.com', 'techradar.com', 'zapier.com', 'apple.com', 'play.google.com',
];
const isDirectory = (host: string) => NOT_A_COMPETITOR.some((d) => host === d || host.endsWith(`.${d}`));

export interface CompetitorSuggestion { url: string; name: string; why: string }

/**
 * The model's suggestions, kept only when grounded: each site must be one the search tool returned. Returns each
 * as its homepage (https://host), at most `limit`, never the owner's site, one already listed, or a directory.
 * Pure.
 */
export function groundCompetitors(raw: unknown, searchedUrls: readonly string[], ownUrl: string, existing: readonly string[], limit: number): CompetitorSuggestion[] {
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { competitors?: unknown }).competitors) ? (raw as { competitors: unknown[] }).competitors : []);
    const found = new Set(searchedUrls.map(hostOf).filter((h): h is string => !!h));
    const own = hostOf(ownUrl);
    const taken = new Set(existing.map(hostOf).filter((h): h is string => !!h));
    const out: CompetitorSuggestion[] = [];
    for (const item of list) {
        if (out.length >= limit) break;
        const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const host = typeof o.url === 'string' ? hostOf(o.url.trim()) : null;
        if (!host || host === own || taken.has(host) || isDirectory(host) || !found.has(host)) continue;
        taken.add(host);
        const text = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
        out.push({ url: `https://${host}`, name: text(o.name, 80) || host, why: text(o.why, 200) });
    }
    return out;
}

/** What the competitor search is told about the business: its site, who it is for, and what the page says. */
export function competitorSearchPrompt(input: { url: string; icp?: string | null; title?: string | null; h1?: string | null; description?: string | null; existing: readonly string[]; want: number }): { system: string; user: string } {
    const facts = [
        `Website: ${input.url}`,
        input.title ? `Page title: ${input.title}` : '',
        input.h1 ? `Headline: ${input.h1}` : '',
        input.description ? `Search description: ${input.description}` : '',
        input.icp ? `Who it is for (the owner's words): ${input.icp}` : '',
        input.existing.length ? `Competitors already listed (do not repeat): ${input.existing.join(', ')}` : '',
    ].filter(Boolean).join('\n');
    return {
        system: 'You find a small business\'s direct competitors: other businesses a buyer would compare it with, selling the same kind of thing to the same kind of customer, in the same place when the business is local. Search the web to find them. Never a directory, marketplace, review site, social network, news site or the business itself. Only businesses you found in your search results, with their own website. Answer with JSON only.',
        user: `${facts}\n\nFind up to ${input.want} direct competitors. Answer with JSON only, in this shape:\n{"competitors":[{"name":"Business name","url":"https://their-own-site.example","why":"One short line: why a buyer would compare them"}]}`,
    };
}
