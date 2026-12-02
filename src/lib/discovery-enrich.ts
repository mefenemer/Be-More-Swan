// src/lib/discovery-enrich.ts
// Contact enrichment for discovered leads — TIER 1: site scrape only, no vendor, no spend.
//
// Discovery finds companies from SERP results, but a discovered lead has no email, so
// lead-generation.ts `send_outreach` returns { sent:false, reason:'no_recipient' } for
// essentially every one of them. This closes that gap by reading the address the company
// already publishes on its own website.
//
// HARD RULE — EXTRACTION ONLY, NEVER GENERATIVE.
// No LLM is involved and no address is ever inferred (no "firstname@domain" guessing).
// An email here is sent to a real stranger, so a fabricated one is worse than none at all.
// Every address returned was literally present on the company's own page. Do NOT wire
// crm_enricher in here — its route deliberately emits mock data (chat-orchestrator.ts).
//
// All fetches go through safeFetchText (SSRF-guarded, re-validates every redirect hop):
// these domains come from search results, i.e. attacker-influenceable input.

import * as cheerio from 'cheerio';
import { safeFetchText, USER_AGENTS } from '../utils/safe-fetch';
import { robotsAllows } from './robots';
import { roleOrPersonal, type EmailKind } from '../config/lead-email-kind';

/** Where a contact address came from, and how much trust it earns. Re-exported for existing callers. */
export type { EmailKind };

export interface EnrichmentResult {
    email: string;
    kind: EmailKind;
    // 'provider' is set by the worker's tier-2 waterfall, not by anything in this file — this
    // module only ever scrapes. Widened here because the worker reuses this shape for both.
    source: 'scrape' | 'provider';
    /** The page it was actually found on — provenance for the Review Queue. */
    foundOn: string;
}

// Paths tried in order, stopping at the first usable address. Homepage first because it
// carries a footer address on most SMB sites and costs one fetch.
const CANDIDATE_PATHS = ['', '/contact', '/contact-us', '/about'];

// ── Following the site's own links (debonaircandles.co.uk, 2026-10-27) ──────
// The fixed list above only works where a site happens to use those exact URLs. Shopify — the
// default platform for the small DTC shops this product prospects — puts every page under
// `/pages/…` and the legal pages under `/policies/…`, so on a Shopify shop all three guesses 404.
// On debonaircandles.co.uk the address (info@) is published ONLY on the five /policies/ pages,
// which the homepage footer links to; the scraper never looked there and filed "None found".
// A Copilot search found it because a search engine has already crawled those pages.
//
// So the homepage's own links are read first: whatever the site calls its contact, about and
// policy pages, it links to them. Still extraction only — a linked page is a page the company
// published, and every address still has to be literally on it and on the lead's own domain.
const CONTACT_LINK_RE = /contact|get-in-touch|enquir|policies\/(contact-information|privacy-policy|refund-policy|terms-of-service)/i;
const ABOUT_LINK_RE = /about|meet-the-|our-story|our-team|^\/team|founder|who-we-are/i;

/**
 * Same-site pages worth reading, from a page's own links, best first: contact pages, then policy
 * pages (Shopify's contact-information page carries the store's address by design), then about /
 * meet-the-maker pages. Paths only — the host is the caller's, so a link to another domain can
 * never be followed. Exported for lead-intel.ts, which wants the about half for named people.
 */
export function discoverSitePaths(html: string, host: string, kind: 'contact' | 'about'): string[] {
    const $ = cheerio.load(html);
    const bare = host.toLowerCase().replace(/^www\./, '');
    const scored: Array<{ path: string; rank: number }> = [];
    const seen = new Set<string>();
    $('a[href]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
        let url: URL;
        try { url = new URL(href, `https://${bare}`); } catch { return; }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
        if (url.hostname.toLowerCase().replace(/^www\./, '') !== bare) return;
        const path = url.pathname.replace(/\/+$/, '');
        if (!path || seen.has(path.toLowerCase())) return;
        if (ASSET_EXTENSIONS.test(path)) return;
        const label = `${path} ${$(el).text()}`.toLowerCase();
        let rank = -1;
        if (kind === 'contact') {
            if (/contact|get-in-touch|enquir/.test(label) && !/policies\//.test(path)) rank = 0;
            else if (/policies\/contact-information/i.test(path)) rank = 1;
            else if (CONTACT_LINK_RE.test(path)) rank = 2;
            else if (ABOUT_LINK_RE.test(path)) rank = 3;
        } else if (ABOUT_LINK_RE.test(path) || /\b(about|meet the|our story|team)\b/.test(label)) {
            rank = 0;
        }
        if (rank < 0) return;
        seen.add(path.toLowerCase());
        scored.push({ path, rank });
    });
    return scored.sort((a, b) => a.rank - b.rank).map((s) => s.path);
}

// Linked pages read per lead, on top of the homepage. The LEAD_BUDGET_MS wall clock still bounds
// the whole lead; this bounds how many requests one stranger's server gets from us.
const MAX_LINKED_PAGES = 4;

// The role-vs-personal vocabulary now lives in src/config/lead-email-kind.ts. It moved out of this
// file when the scraper stopped being the only writer of `emailKind`: a hand-typed address (item 9)
// has to be classified by the SAME rule, in the browser, or the two writers label the same inbox
// differently. `roleOrPersonal` below is the rule this file used to hold, unchanged.

// Never contact these, and never let them shadow a real address.
const BLOCKED_PREFIXES = [
    'noreply', 'no-reply', 'donotreply', 'do-not-reply', 'notifications', 'mailer-daemon',
    'postmaster', 'abuse', 'unsubscribe', 'privacy', 'dpo', 'legal', 'webmaster',
    'example', 'test', 'your', 'name', 'email', 'user', 'someone', 'firstname',
];

// Domains that appear in scraped markup but belong to tooling/agencies, never the lead.
const BLOCKED_DOMAIN_FRAGMENTS = [
    'sentry.io', 'wixpress.com', 'godaddy.com', 'squarespace.com', 'shopify.com',
    'wordpress.com', 'wordpress.org', 'w3.org', 'schema.org', 'googleapis.com',
    'gstatic.com', 'cloudflare.com', 'jquery.com', 'bootstrapcdn.com', 'example.com',
    'sentry-cdn.com', 'litespeedtech.com', 'domain.com',
];

// Asset extensions that turn up when a filename is mis-parsed as an address
// (e.g. "logo@2x.png" — a real hazard on retina-image sites).
const ASSET_EXTENSIONS = /\.(png|jpe?g|gif|svg|webp|css|js|woff2?|ttf|ico|mp4|pdf)$/i;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// ── Social profiles (Phase 2 item 7) ─────────────────────────────────────────
//
// Tier-1 enrichment finds an address on roughly one SMB site in three, so "None found" is the
// majority verdict and today it is a dead end. A company that publishes no email almost always
// publishes a LinkedIn or an Instagram, in the footer, as a plain <a href> on a page this module
// already fetches. Capturing it turns "None found, nothing you can do" into "no email — here is
// their LinkedIn", at zero extra network cost.
//
// ⚠️ NOT `SOCIAL_PLATFORMS` from src/config/platform-formats.ts. That list is the platforms this
// product can PUBLISH to, which is a different question from the platforms a prospect might be
// reachable on — it omits TikTok and Pinterest, both ordinary channels for a DTC brand. Borrowing
// it would silently drop them. Two vocabularies because there are genuinely two concepts.
//
// ⚠️ NOTHING HERE SENDS A DM. `send_outreach` is email-only, and lead-threads.ts declares
// `channel?: 'email' | 'dm'` with nothing anywhere setting 'dm'. A captured handle is a link for a
// HUMAN to open, and every surface that shows one must say so rather than implying an outbound
// channel that does not exist.

export type SocialPlatformKey =
    'linkedin' | 'instagram' | 'facebook' | 'x' | 'tiktok' | 'youtube' | 'pinterest' | 'threads';

export type SocialHandles = Partial<Record<SocialPlatformKey, string>>;

/**
 * How to recognise a company's own profile URL, per platform.
 *
 * `profile` must match the PATH of a real profile; `reject` catches the paths that share the same
 * host but are not one — share widgets, tracking pixels, policy pages, individual posts. Share
 * links are the important half: nearly every site with a blog carries
 * `twitter.com/intent/tweet?url=…` and `facebook.com/sharer/sharer.php?u=…` on every article, and
 * treating those as the company's profile would give every lead the same three fake handles.
 */
const SOCIAL_MATCHERS: Array<{ key: SocialPlatformKey; hosts: RegExp; profile: RegExp; reject: RegExp }> = [
    { key: 'linkedin',  hosts: /(^|\.)linkedin\.com$/i,
      profile: /^\/(company|in|school|showcase)\/[^/]+/i,
      reject: /^\/(shareArticle|sharing|share|login|signup|pub\/dir|feed|posts)/i },
    { key: 'instagram', hosts: /(^|\.)instagram\.com$/i,
      profile: /^\/[^/]+\/?$/,
      reject: /^\/(p|reel|reels|tv|explore|accounts|stories|direct)(\/|$)/i },
    { key: 'facebook',  hosts: /(^|\.)facebook\.com$/i,
      profile: /^\/(pages\/[^/]+\/[^/]+|profile\.php|[^/]+)\/?$/,
      reject: /^\/(sharer|share|share\.php|dialog|plugins|tr|policies|help|login|privacy|terms|business|events)(\/|\.|$)/i },
    { key: 'x',         hosts: /(^|\.)(twitter\.com|x\.com)$/i,
      profile: /^\/[^/]+\/?$/,
      reject: /^\/(intent|share|home|i|search|hashtag|privacy|tos|login)(\/|$)/i },
    { key: 'tiktok',    hosts: /(^|\.)tiktok\.com$/i,
      profile: /^\/@[^/]+/i,
      reject: /^\/(share|embed|discover|tag|legal|login)(\/|$)/i },
    { key: 'youtube',   hosts: /(^|\.)(youtube\.com|youtu\.be)$/i,
      profile: /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i,
      reject: /^\/(watch|embed|results|playlist|shorts|feed|redirect|t)(\/|$)/i },
    { key: 'pinterest', hosts: /(^|\.)pinterest\.[a-z.]+$/i,
      profile: /^\/[^/]+\/?$/,
      reject: /^\/(pin|_created|search|categories|login|about|policy)(\/|$)/i },
    { key: 'threads',   hosts: /(^|\.)threads\.(net|com)$/i,
      profile: /^\/@[^/]+/i,
      reject: /^\/(intent|search|login|privacy|terms)(\/|$)/i },
];

/** Handles that are obviously the PLATFORM's own, not a company's. */
const RESERVED_HANDLES = new Set([
    'home', 'about', 'help', 'privacy', 'terms', 'legal', 'login', 'signup', 'explore',
    'settings', 'business', 'developers', 'careers', 'press', 'blog', 'support', 'security',
]);

/**
 * Extract the company's own social profile links from a page.
 *
 * EXTRACTION ONLY, on the same hard rule as the addresses above — a handle is never guessed from
 * the company name. Every URL returned was literally an `<a href>` on the page.
 *
 * ⚠️ Footer links are preferred over the rest of the document. A footer social row is the company's
 * own; a link in body copy is as likely to be someone ELSE's profile that an article mentions, and
 * this module's whole contract is that a returned contact belongs to the lead. When a page has a
 * footer, only the footer is read; the fallback to the whole document is for the many SMB sites
 * whose markup has no <footer> element at all.
 */
export function extractSocialHandles(html: string, leadDomain: string | null): SocialHandles {
    const $ = cheerio.load(html);
    $('script, style, noscript').remove();

    const footer = $('footer');
    const scope = footer.length ? footer : $('body');
    const out: SocialHandles = {};

    scope.find('a[href]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        if (!href || href.startsWith('#')) return;
        let url: URL;
        try { url = new URL(href, `https://${leadDomain ?? 'example.com'}`); } catch { return; }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return;

        const host = url.hostname.toLowerCase().replace(/^www\./, '');
        const path = url.pathname.replace(/\/+$/, '') || '/';

        for (const m of SOCIAL_MATCHERS) {
            if (!m.hosts.test(host)) continue;
            if (m.reject.test(path)) return;          // a share widget or a policy page
            if (!m.profile.test(path)) return;
            const slug = path.split('/').filter(Boolean).pop() ?? '';
            if (RESERVED_HANDLES.has(slug.toLowerCase().replace(/^@/, ''))) return;
            // First match per platform wins: footers list one profile each, and a later match is
            // more likely to be a second company's than a better link to the same one.
            if (!out[m.key]) out[m.key] = `${url.origin}${path}`;
            return;
        }
    });

    return out;
}

// Per-lead wall clock. The worker tick is ~10s total (see QUERIES_PER_SLICE in
// process-discovery-jobs.ts — 3 searches/tick already caused 504s), so a lead that
// stalls must give up fast rather than take the whole batch down with it.
const FETCH_TIMEOUT_MS = 2500;
// Total budget for ONE lead across all its candidate paths. The per-fetch timeout alone
// is not enough: 4 slow-but-not-timing-out paths compound (a live smoke test hit 11.4s on
// one domain), which would blow the whole tick. Measured cost of a hit is ~1-2.5s.
const LEAD_BUDGET_MS = 6000;
const MAX_BYTES = 400_000;

/**
 * Extract every plausible contact address from a page, best first.
 * Reads `mailto:` hrefs (highest signal — an explicit contact link) before falling back
 * to addresses written in body text.
 *
 * ── The fusion bug this guards against (prod, indielee.com, 2026-08-12) ──────
 * cheerio's `.text()` concatenates adjacent text nodes with NOTHING between them, so
 * `<span>Support</span><a>hello@indielee.com</a>` reads as "Supporthello@indielee.com" —
 * and EMAIL_RE happily matches the whole thing, because the label ran straight into the
 * local part. `supporthello@indielee.com` then passed every check in classify(): the
 * domain is genuinely the lead's, and the prefix is on no blocklist.
 *
 * It cost more than one bad address. `supporthello` is not in ROLE_PREFIXES, so it was
 * graded 'personal' — and by swallowing the real `hello@indielee.com` it left the page
 * with no role address to find, so the correct, higher-quality inbox was never returned.
 * The lead reached the Review Queue with an undeliverable recipient and an Approve button.
 *
 * Two defences below: a boundary between text nodes so the fusion cannot form, and a
 * suffix check so a fused address can never outlive the real one it swallowed.
 */
export function extractEmails(html: string, leadDomain: string | null): Array<{ email: string; kind: EmailKind }> {
    const $ = cheerio.load(html);
    const found: Array<{ addr: string; from: 'mailto' | 'text' }> = [];

    // mailto: links first — an explicit "contact us" affordance beats a text match.
    $('a[href^="mailto:"]').each((_, el) => {
        const href = $(el).attr('href') || '';
        const addr = href.slice('mailto:'.length).split('?')[0].trim();
        if (addr) found.push({ addr, from: 'mailto' });
    });

    $('script, style, noscript, svg').remove();

    // ⚠️ Insert an explicit boundary after every element BEFORE reading text, or adjacent
    // nodes fuse (see above). Done through the DOM rather than by stripping tags out of the
    // raw HTML with a regex, because `.text()` also decodes entities — and an address
    // written `&#104;ello@acme.com` must still be found.
    //
    // The trade-off is deliberate: an address split ACROSS elements (`hello@<b>acme.com</b>`)
    // now fails to match instead of fusing. That direction is the safe one. This module's
    // hard rule is extraction, never inference — a missed address leaves a lead visibly
    // un-emailable, while a fabricated one gets sent to a real stranger.
    $('body').find('*').each((_, el) => { $(el).after('\n'); });

    const text = $('body').text();
    for (const m of text.matchAll(EMAIL_RE)) found.push({ addr: m[0], from: 'text' });

    const seen = new Set<string>();
    const candidates: Array<{ email: string; kind: EmailKind; from: 'mailto' | 'text' }> = [];
    for (const { addr, from } of found) {
        const email = addr.toLowerCase().trim().replace(/^mailto:/, '').replace(/[.,;:)]+$/, '');
        if (seen.has(email)) continue;   // mailto pushed first, so it wins the dedupe
        seen.add(email);
        const kind = classify(email, leadDomain);
        if (kind) candidates.push({ email, kind, from });
    }

    // Second defence. Fusion can only ever PREPEND junk to a real address, so a text match
    // that ends with an address the page also published as a mailto: link is that same
    // address with a label stuck to its front. Scoped to text-vs-mailto on purpose: dropping
    // any suffix match would discard `presales@acme.com` merely because `sales@acme.com`
    // exists, and two mailto links are two deliberate addresses, not an accident.
    const explicit = candidates.filter((c) => c.from === 'mailto').map((c) => c.email);
    const out = candidates
        .filter((c) => !(c.from === 'text' && explicit.some((m) => m !== c.email && c.email.endsWith(m))))
        .map(({ email, kind }) => ({ email, kind }));

    // Role addresses outrank personal ones: they're both more durable and the safer
    // target for cold outreach. Otherwise preserve discovery order (mailto: before text).
    return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'role' ? -1 : 1));
}

/**
 * Decide whether an address is contactable, and which kind it is.
 * Returns null to reject. The lead-domain check is the important one: a scraped page is
 * full of third-party addresses (the web designer, a CDN, a partner), and emailing those
 * would be both useless and a complaint risk.
 */
function classify(email: string, leadDomain: string | null): EmailKind | null {
    if (email.length > 200 || (email.match(/@/g) || []).length !== 1) return null;
    if (ASSET_EXTENSIONS.test(email)) return null;

    const [prefix, domain] = email.split('@');
    if (!prefix || !domain || !domain.includes('.')) return null;
    if (BLOCKED_PREFIXES.some((p) => prefix === p || prefix.startsWith(`${p}.`) || prefix.startsWith(`${p}-`))) return null;
    if (BLOCKED_DOMAIN_FRAGMENTS.some((d) => domain === d || domain.endsWith(`.${d}`))) return null;

    // Must belong to the lead's own domain (or a subdomain of it). Without this the
    // scraper happily returns the site builder's support address on every lead.
    if (leadDomain) {
        const normalised = leadDomain.toLowerCase().replace(/^www\./, '');
        if (domain !== normalised && !domain.endsWith(`.${normalised}`)) return null;
    }

    return roleOrPersonal(prefix);
}

// ── Phone numbers ────────────────────────────────────────────────────────────
// The company's main number, read from the same pages already fetched for an address. Extraction
// only, like every address here: a number is returned only when the page itself states it — as a
// `tel:` link (the site's own "call us" button), as schema.org `telephone` data, or as text with
// a label in front of it ("Tel: 01603 123456"). A bare run of digits is NEVER taken: order numbers,
// company numbers and dates look exactly like phone numbers, and a wrong number is worse than none.
// ⚠️ The number may contain spaces and tabs but NEVER a newline: the text below has a newline after
// every element, and a newline in the pattern let "Tel: 01603 123456" run on into a following
// "2024 Acme Ltd" and record "01603 123456 2024".

// Labels in English and the common European forms: Tél / Téléphone, Telefon, Teléfono, Telefono.
const PHONE_LABEL_RE = /(?:^|[^a-zà-ÿ])(?:t[eé]l(?:[eé]phone|[eé]fono|efon)?|phone|call(?:\s+us)?(?:\s+on)?|mob(?:ile)?)\s*(?:no\.?|number)?\s*[:.]?\s*(\+?\(?\d[\d \t().-]{5,20}\d)/gi;

/** A plausible phone number as printed, tidied; null if it is not one. Exported for the tests. */
export function cleanPhone(raw: string): string | null {
    let s = raw;
    try { s = decodeURIComponent(s); } catch { /* keep as is */ }
    s = s.replace(/^tel:/i, '').split(/[?;,]/)[0].replace(/\s+/g, ' ').trim();
    // Opening hours printed after the number ("01603 123456 (9am-5pm)", "01603 123456 - 9am to 5pm")
    // leave a tail of a bracket or dash and one or two digits. Cut an unclosed bracket and what
    // follows it, then a dash or slash followed by a short digit group, so the link dials the number.
    const open = s.lastIndexOf('(');
    if (open > 0 && s.indexOf(')', open) < 0) s = s.slice(0, open);
    // ⚠️ The dash must have a SPACE before it ("123456 - 9"): a dash written inside the number is
    // part of it — "+49 30 12345-0" is a switchboard ending, not opening hours.
    s = s.replace(/\s+[-/]\s*\d{1,2}$/, '').replace(/[\s(.-]+$/, '').trim();
    if (!/^\+?[\d\s().-]+$/.test(s)) return null;
    const digits = s.replace(/\D/g, '');
    // E.164 caps a number at 15 digits; anything under 7 is an extension or a fragment.
    if (digits.length < 7 || digits.length > 15) return null;
    // 0000000, 123456789 — placeholder numbers left in a theme. Only the exact counting runs:
    // a prefix test refused real Bedford numbers (area code 01234, "01234 567xxx").
    if (/^(\d)\1+$/.test(digits) || ['1234567', '12345678', '123456789', '1234567890', '0123456789'].includes(digits)) return null;
    return s;
}

/**
 * Text after a "Call" / "Tel" label is not always a number: "Call us 09.00 - 17.30", "Call
 * 01.01.2024", "Call 2024-2025". Opening hours and dates are refused, and a labelled number must
 * start the way a dialled number does — `+`, `0`, or a US-style `(` area code. `tel:` links and
 * schema.org data are not held to this: the site marked those as phone numbers itself.
 */
function looksLikeLabelledPhone(p: string): boolean {
    if (!/^(\+|0|\(\d)/.test(p)) return false;
    // A French-style number in dotted pairs — "01.42.68.53.00", "+33 1.42.68.53.00" — matched EXACTLY:
    // a leading 0 or country code, one digit, then four ".NN" pairs and nothing else. Anything looser let
    // split opening hours ("09.00-12.00 14.00-18.00") and date ranges through (review on #1004); those
    // are not this shape, so they still fall to the time and date checks below.
    if (/^(?:0|\+\d{2,3}[ .]?)\d(?:\.\d{2}){4}$/.test(p)) return true;
    if (/(^|[^\d])\d{1,2}[.:]\d{2}($|[^\d])/.test(p)) return false;                    // 09.00, 9:30
    if (/(^|[^\d])\d{1,2}[./-]\d{1,2}[./-]\d{2,4}($|[^\d])/.test(p)) return false;    // 01.01.2024
    return true;
}

/**
 * Phone numbers a page states, best first: `tel:` links, then schema.org `telephone`, then
 * labelled text. Deduped on the digits, so `tel:+441603123456` and "01603 123456" are not both
 * returned when the page prints the same number twice in two forms.
 */
export function extractPhones(html: string): string[] {
    const $ = cheerio.load(html);
    const found: string[] = [];
    $('a[href^="tel:" i]').each((_, el) => {
        const p = cleanPhone($(el).attr('href') || '');
        if (p) found.push(p);
    });
    $('script[type="application/ld+json"]').each((_, el) => {
        const raw = $(el).contents().text();
        for (const m of raw.matchAll(/"telephone"\s*:\s*"([^"]{5,40})"/gi)) {
            const p = cleanPhone(m[1]);
            if (p) found.push(p);
        }
    });
    $('[itemprop="telephone"]').each((_, el) => {
        const p = cleanPhone($(el).attr('content') || $(el).text());
        if (p) found.push(p);
    });
    $('script, style, noscript, svg').remove();
    $('body').find('*').each((_, el) => { $(el).after('\n'); });
    const text = $('body').text();
    for (const m of text.matchAll(PHONE_LABEL_RE)) {
        let num = m[1];
        // "Tel: 01603 123456 9am" — the match stops at the "a", so its last digit group belongs to
        // the word after it, not the number.
        if (/^[a-z]/i.test(text.slice((m.index ?? 0) + m[0].length))) num = num.replace(/[\s(.\/-]+\d+$/, '');
        const p = cleanPhone(num);
        if (p && looksLikeLabelledPhone(p)) found.push(p);
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of found) {
        // Compare on the national digits so +44 1603… and 01603… are one number.
        const key = p.replace(/\D/g, '').replace(/^44/, '0').replace(/^00/, '').replace(/^0+/, '');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(p);
    }
    return out;
}

/** One address seen on the company's own site, with the page it was printed on. */
export interface FoundEmail {
    email: string;
    kind: EmailKind;
    foundOn: string;
}

/** Everything one lead's scrape yielded. `contact` is null far more often than not — that is normal. */
export interface EnrichmentOutcome {
    contact: EnrichmentResult | null;
    handles: SocialHandles;
    /**
     * EVERY address the pages we read printed, not only the one chosen as `contact`
     * (docs/lead-search-one-pass-plan.md §2 step 1). The person-to-address match reads this: a
     * named owner's own address (`debbie@`) is often printed beside the shop's `info@`, and
     * stopping at the first address threw it away. Optional so older callers' literals still type.
     */
    emails?: FoundEmail[];
    /**
     * UK postcodes printed on the pages read, normalised (`NR1 3QX`). Companies House matching uses
     * them as the location check: a register entry whose registered office postcode the company's
     * own site prints is the same company (src/lib/companies-house.ts).
     */
    postcodes?: string[];
    /**
     * The company's main phone number, as printed, and the page it was on. The first number found
     * wins — the homepage is read first, and its header or footer is where a business puts the
     * number it wants called. Optional so older callers' literals still type.
     */
    phone?: { number: string; foundOn: string } | null;
}

const NOTHING: EnrichmentOutcome = { contact: null, handles: {}, emails: [], postcodes: [] };

const UK_POSTCODE_RE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/g;

/** UK postcodes in a page's text, normalised to `OUTWARD INWARD`. Exported for the tests. */
export function extractPostcodes(html: string): string[] {
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').toUpperCase();
    const out = new Set<string>();
    for (const m of text.matchAll(UK_POSTCODE_RE)) out.add(`${m[1]} ${m[2]}`);
    return [...out];
}

// After a role inbox is found, how many about / team pages are still read for a named person's own
// address. Two, as lead-intel.ts reads for people: a third rarely adds anyone.
const MAX_PEOPLE_PAGES_AFTER_HIT = 2;

/**
 * Find a contact address — and any social profiles — for one lead by reading its own website.
 * Best-effort by design: yields nothing on anything unexpected (dead domain, JS-only site,
 * no published address, SSRF rejection). A lead with no email is a normal outcome, not a
 * failure — it just stays un-emailable, exactly as it is today.
 *
 * ⚠️ Once a role address is found, only the about / team pages are read after it — at most
 * MAX_PEOPLE_PAGES_AFTER_HIT — for a named person's own address (one-pass plan §2 step 1). Every
 * address seen is returned in `emails`; `contact` stays the role inbox.
 *
 * ⚠️ Handles are harvested from EVERY page fetched, and merged. A site that publishes its email
 * on the homepage may still carry its Instagram only in a /contact footer. Collecting per page
 * costs nothing — the HTML is already in memory — and a handle found on a page we were fetching
 * anyway is free, which is the entire economic argument for this feature.
 */
export async function enrichLeadContact(domain: string | null): Promise<EnrichmentOutcome> {
    if (!domain) return NOTHING;
    const host = domain.toLowerCase().replace(/^www\./, '').replace(/\/+$/, '');
    if (!host || !host.includes('.')) return NOTHING;

    let best: { email: string; kind: EmailKind; foundOn: string } | null = null;
    let role: { email: string; foundOn: string } | null = null;
    const emails = new Map<string, FoundEmail>();
    const postcodes = new Set<string>();
    let aboutPaths: string[] = [];
    const handles: SocialHandles = {};
    let phone: { number: string; foundOn: string } | null = null;
    const deadline = Date.now() + LEAD_BUDGET_MS;

    // The queue grows after the homepage is read: its own links go to the FRONT (they exist), and
    // the fixed guesses stay behind them as the fallback for a homepage we could not read.
    const queue = [...CANDIDATE_PATHS];
    const tried = new Set<string>();

    while (queue.length) {
        const path = queue.shift()!;
        if (tried.has(path.toLowerCase())) continue;
        tried.add(path.toLowerCase());
        // Give up on a slow site rather than starve the rest of the batch. Anything
        // already found (a personal address) is still returned below.
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;

        const url = `https://${host}${path}`;

        // ── The robots.txt courtesy check ────────────────────────────────────
        // We are reading a stranger's site on our own schedule; robots.txt is the one channel they
        // have for saying "not this", and nothing here read it. Cached per host for the process, so
        // this costs ONE extra request per prospect rather than one per path — and it fails OPEN, so a
        // site with no robots.txt (the common case) or an unreachable one is unaffected. See
        // src/lib/robots.ts for the subset of the standard implemented and why it biases to fetching.
        if (!(await robotsAllows(host, path || '/'))) {
            continue;
        }

        let body: string;
        try {
            ({ body } = await safeFetchText(url, {
                timeoutMs: Math.min(FETCH_TIMEOUT_MS, remaining),
                maxBytes: MAX_BYTES,
                // Identify as the LEAD crawler, not as the Inspo Bot. This fetch is a different act
                // from reading a link a user pasted in, and a site owner reading their logs deserves
                // to be told which one we are doing.
                userAgent: USER_AGENTS.leadDiscovery,
            }));
        } catch {
            // Dead path, blocked host, timeout — try the next candidate.
            continue;
        }

        // Merge before the email checks below, so an early return still banks this page's handles.
        // Earlier pages win: CANDIDATE_PATHS starts at the homepage, whose footer is the most
        // canonical place a company lists its own profiles.
        for (const [k, v] of Object.entries(extractSocialHandles(body, host))) {
            if (!handles[k as SocialPlatformKey]) handles[k as SocialPlatformKey] = v;
        }

        if (path === '') {
            const linked = discoverSitePaths(body, host, 'contact')
                .filter((p) => !tried.has(p.toLowerCase()))
                .slice(0, MAX_LINKED_PAGES);
            queue.unshift(...linked);
            aboutPaths = discoverSitePaths(body, host, 'about');
        }

        if (!phone) {
            const [first] = extractPhones(body);
            if (first) phone = { number: first, foundOn: url };
        }
        for (const pc of extractPostcodes(body)) postcodes.add(pc);
        const hits = extractEmails(body, host);
        for (const h of hits) if (!emails.has(h.email)) emails.set(h.email, { email: h.email, kind: h.kind, foundOn: url });
        if (hits.length === 0) continue;

        // A role address is still the CONTACT — the safe, durable lane for cold outreach. But the
        // search no longer stops there (one-pass plan §2 step 1): the owner's own address is
        // usually on the about / team page, so those are read next, and nothing else.
        if (hits[0].kind === 'role' && !role) {
            role = { email: hits[0].email, foundOn: url };
            const people = aboutPaths.filter((p) => !tried.has(p.toLowerCase())).slice(0, MAX_PEOPLE_PAGES_AFTER_HIT);
            queue.length = 0;
            queue.push(...people);
            continue;
        }

        // Hold the personal address but keep looking: /contact may yet yield a role inbox.
        if (!best) best = { email: hits[0].email, kind: hits[0].kind, foundOn: url };
    }

    const all = [...emails.values()];
    const pcs = [...postcodes];
    if (role) return { contact: { email: role.email, kind: 'role', source: 'scrape', foundOn: role.foundOn }, handles, emails: all, postcodes: pcs, phone };
    return { contact: best ? { ...best, source: 'scrape' } : null, handles, emails: all, postcodes: pcs, phone };
}
