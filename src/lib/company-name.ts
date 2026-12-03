// src/lib/company-name.ts
// Turn a page title into the company's name.
//
// ── Why this exists ──────────────────────────────────────────────────────────
// Discovery files a lead under the title of the search result that found it
// (`companyName: c.title || c.domain` in process-discovery-jobs.ts). When the hit is a page on the
// company's own site that title describes the PAGE, not the company: smythson.com was filed as
// "All Stationery | Smythson United Kingdom" (prod, 2026-10-27).
//
// The bad name did not stay cosmetic. Lead research (src/lib/lead-intel.ts) quotes the lead's name
// in every news search, and nothing on the web contains that exact phrase — so Google loosened the
// query and the "evidence" was a PR Newswire index, a Walt Disney World calendar, Britannica and
// NerdWallet. The re-scorer then reasoned over that.
//
// Pure and dependency-free so the discovery worker, lead research and the backfill script
// (scripts/backfill-lead-company-names.ts) all apply the same rule.

/**
 * Separators sites put between the page name, the brand and the tagline. Spaced, so
 * "Marks-and-Spencer" stays whole. A colon splits when a space FOLLOWS it ("Sevenoaks School: Home"
 * — 40 prod leads were titled like that), but not inside a word or a time ("10:30").
 */
const SEPARATOR = /\s+[|–—·•»:~-]\s+|\s*\|\s*|\s+::\s+|:\s+/;

/** Punctuation a name must never end on, e.g. the colon left behind by "Sevenoaks School: Home". */
const TRAILING_PUNCTUATION = /[\s:;,|·•»~–—-]+$/;

/**
 * Words sites tack onto their brand in a title. Only ever stripped from the END of a segment that
 * already matched the domain, so a business genuinely called "Shop UK" whose domain is shopuk.com
 * keeps its name (the stripped form must still match the domain — see cleanCompanyName).
 */
const TRAILING_NOISE = /\s+(?:united kingdom|great britain|uk|gb|usa|us|ireland|australia|canada|europe|eu|international|global|official(?:\s+(?:site|website|store|shop|online store))?|online(?:\s+(?:shop|store))?|home(?:page)?|shop|store)$/i;

/** A title's pieces: "All Stationery | Smythson United Kingdom" → ["All Stationery", "Smythson United Kingdom"]. */
export function splitTitle(title: string): string[] {
    return String(title ?? '').split(SEPARATOR).map((s) => s.trim()).filter(Boolean);
}

export interface CleanedName {
    name: string;
    /**
     * True when the name is known to be the company's: a title segment matched the domain, or the
     * title had nothing to split. False means "this is still the raw title" — callers should look
     * the name up (fetchSiteIdentity) or avoid quoting it in a search.
     */
    confident: boolean;
}

/** The first label of a domain, squashed: "www.bramble-and-co.co.uk" → "brambleandco". */
export function domainLabel(domain: string | null | undefined): string {
    const host = String(domain ?? '').trim().toLowerCase()
        .replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
    return squash(host.split('.')[0] ?? '');
}

/** Lowercase letters and digits only, with "&" read as "and" — how a brand is written into a domain. */
export function squash(text: string): string {
    return text.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

/** Second-level labels that sit under a country code: brambleandco.CO.UK, school.SCH.UK. */
const SECOND_LEVEL = new Set(['co', 'org', 'ac', 'gov', 'net', 'sch', 'ltd', 'plc', 'me', 'nhs', 'com', 'edu', 'nom', 'mod', 'police', 'gob', 'govt']);

/**
 * Website builders and hosts that give each customer a sub-address. On these the brand label is
 * the PLATFORM ("myshopify"), and the business is the first label ("bramble.myshopify.com").
 */
const HOSTING_PLATFORMS = new Set([
    'myshopify', 'wixsite', 'squarespace', 'github', 'gitlab', 'blogspot', 'wordpress', 'sharpschool',
    'webflow', 'netlify', 'vercel', 'herokuapp', 'weebly', 'godaddysites', 'carrd', 'square', 'business',
    'mailchimpsites', 'ueniweb', 'jimdosite', 'jimdofree', 'strikingly', 'tumblr', 'substack', 'notion',
    'framer', 'pages', 'site123', 'yolasite', 'webnode', 'bigcartel', 'etsy', 'ecwid', 'mystrikingly',
]);

/**
 * The BRAND label of a domain — the part before its public suffix, squashed. Differs from
 * domainLabel only on a sub-address: podcasts.apple.com → "apple", where domainLabel gives
 * "podcasts". UK schools sit under a county (school.kent.sch.uk), so .sch.uk takes one more label.
 */
export function brandLabel(domain: string | null | undefined): string {
    const host = String(domain ?? '').trim().toLowerCase()
        .replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length <= 2) return squash(parts[0] ?? '');
    let suffix = 1;
    if (parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2])) {
        suffix = parts[parts.length - 2] === 'sch' && parts.length >= 4 ? 3 : 2;
    }
    const brand = squash(parts[parts.length - suffix - 1] ?? parts[0]);
    // bramble.myshopify.com: the business is the first label, not the platform.
    return HOSTING_PLATFORMS.has(brand) ? squash(parts[0]) : brand;
}

/**
 * Which label of the domain this text names, or null.
 *
 * The text may CONTAIN either the first label or the brand label ("Enfield High School" on
 * enfieldhigh.sharpschool.com). The other way round — the text is a fragment of the label, as in
 * "Mountain Warehouse" on mountainwarehouseuk.com — counts only against the BRAND label, and only
 * when it is most of it: otherwise "Podcast" would name podcasts.apple.com and "Son" smythson.com.
 */
export function matchedLabel(text: string, domain: string | null | undefined): string | null {
    const s = squash(text);
    if (s.length < 3) return null;
    const first = domainLabel(domain);
    const brand = brandLabel(domain);
    for (const label of [brand, first]) {
        if (label.length >= 3 && s.includes(label)) return label;
    }
    if (brand.length >= 3 && brand.includes(s) && s.length >= Math.max(4, Math.ceil(brand.length * 0.6))) return brand;
    return null;
}

/** Does this piece of text name the business behind `domain`? */
export function matchesDomain(text: string, domain: string | null | undefined): boolean {
    return matchedLabel(text, domain) !== null;
}

/**
 * The company's name from a page title.
 *
 * "All Stationery | Smythson United Kingdom" + smythson.com → { name: "Smythson", confident: true }
 * "Bramble & Co"                             + brambleandco.co.uk → { name: "Bramble & Co", confident: true }
 * "Best Diaries 2027 | Top Picks"            + smythson.com → { name: <title as given>, confident: false }
 */
export function cleanCompanyName(title: string | null | undefined, domain: string | null | undefined): CleanedName {
    const raw = String(title ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) return { name: domainLabel(domain) ? String(domain) : '', confident: false };

    const segments = splitTitle(raw);

    // Prefer a segment that names the domain, stripped of "United Kingdom" / "Official Site" tails
    // as long as what remains still names the domain. When several pieces name it — a product page
    // titled "Smythson Panama Diary 2027 | Smythson" — the one closest in length to the domain is
    // the company; the longer one is the product.
    let best: string | null = null;
    let bestLabel = '';
    const distance = (n: string, label: string) => Math.abs(squash(n).length - label.length);
    for (const seg of segments) {
        const label = matchedLabel(seg, domain);
        if (!label) continue;
        // Strip only while the WHOLE domain label survives: "The Paper Shop" on thepapershop.com
        // must not lose "Shop" just because "thepaper" is still inside "thepapershop".
        let name = seg;
        for (let i = 0; i < 3; i++) {
            const shorter = name.replace(TRAILING_NOISE, '').trim();
            if (shorter === name || !squash(shorter).includes(label)) break;
            name = shorter;
        }
        if (best === null || distance(name, label) < distance(best, bestLabel)) { best = name; bestLabel = label; }
    }
    if (best !== null) {
        // Trusted only when it is about as long as the domain word. "Smythson Panama Diary 2027"
        // names smythson.com but is a product; marked unsure, it is looked up rather than quoted.
        const label = bestLabel;
        const confident = squash(best).length <= Math.max(Math.ceil(label.length * 1.6), label.length + 6);
        return { name: best.replace(TRAILING_PUNCTUATION, '') || best, confident };
    }

    // Nothing names the domain. Keep the title as the name — never worse than before — but say we
    // are unsure: a single segment may still be a page name ("All Stationery"), and with several
    // we cannot tell which one is the company. Plenty of real names do not match their domain
    // either, which is why this only asks for a second look and never discards the title.
    return { name: raw, confident: false };
}
