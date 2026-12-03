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

// ── Renaming leads already saved under a page title ──────────────────────────
// Used by scripts/backfill-lead-company-names.ts for the leads cleanCompanyName could not fix on
// its own: titles where no segment spells the domain, e.g. "Welcome to Abbeygate Sixth Form College
// | Bury St Edmunds" on abbeygatesfc.ac.uk, or "Term Dates | Felixstowe School and Sixth Form" on
// fxs.org.uk. ~672 such rows on prod after the first backfill (2026-12-03).

/**
 * Sites that list OTHER businesses. A lead on one of these is the directory's page about someone
 * else, so its home page would only ever name the directory. Never renamed.
 */
const DIRECTORY_DOMAINS = new Set([
    'locrating.com', 'yell.com', 'checkatrade.com', 'trustpilot.com', 'tripadvisor.co.uk', 'tripadvisor.com',
    'yelp.com', 'yelp.co.uk', 'bark.com', 'ratedpeople.com', 'mybuilder.com', 'trustatrader.com', 'freeindex.co.uk',
    'cylex-uk.co.uk', 'hotfrog.co.uk', 'thomsonlocal.com', 'scoot.co.uk', '192.com', 'houzz.co.uk', 'houzz.com',
    'facebook.com', 'instagram.com', 'linkedin.com', 'x.com', 'twitter.com', 'youtube.com', 'tiktok.com', 'pinterest.com',
    'wikipedia.org', 'reddit.com', 'medium.com', 'eventbrite.co.uk', 'eventbrite.com', 'meetup.com',
    'indeed.com', 'indeed.co.uk', 'glassdoor.co.uk', 'glassdoor.com', 'reed.co.uk', 'totaljobs.com',
    'rightmove.co.uk', 'zoopla.co.uk', 'onthemarket.com', 'booking.com', 'airbnb.co.uk', 'airbnb.com',
    'amazon.co.uk', 'amazon.com', 'ebay.co.uk', 'ebay.com', 'etsy.com', 'google.com', 'apple.com',
    'gov.uk', 'ofsted.gov.uk', 'endole.co.uk', 'companieshouse.gov.uk', 'opencorporates.com',
    'goodschoolsguide.co.uk', 'schoolguide.co.uk', 'snobe.co.uk', 'compare-school-performance.service.gov.uk',
    'getinformationschools.service.gov.uk', 'ucas.com', 'whatuni.com', 'findamasters.com', 'hotcourses.com',
    'treatwell.co.uk', 'fresha.com', 'opentable.co.uk', 'opentable.com', 'hitched.co.uk', 'bridebook.com',
    'nhs.uk', 'carehome.co.uk', 'cqc.org.uk', 'which.co.uk', 'feefo.com', 'reviews.io', 'clutch.co', 'g2.com',
    'crunchbase.com', 'bloomberg.com', 'zoominfo.com', 'dnb.com', 'yably.co.uk',
    'trulia.com', 'zillow.com', 'realtor.com', 'causeiq.com', 'greatschools.org', 'niche.com', 'findgreatschools.co.uk',
    'schoolowl.co.uk', 'kentprospectus.co.uk', 'jobtrain.co.uk', 'tes.com', 'libguides.com', 'patch.com',
    'nursingnetwork.com', 'lexisnexis.co.uk', 'lexisnexis.com', 'healthline.com', 'nces.ed.gov', 'isbi.com',
]);

/** The domain without "www." or a path, lowercased. */
function bareHost(domain: string | null | undefined): string {
    return String(domain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
}

/** True when `domain` is (or sits under) a directory, listing, social or marketplace site. */
export function isDirectoryDomain(domain: string | null | undefined): boolean {
    const host = bareHost(domain);
    if (!host) return false;
    const parts = host.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
        if (DIRECTORY_DOMAINS.has(parts.slice(i).join('.'))) return true;
    }
    return false;
}

/** Words a page title adds in front of the name: "Welcome to Abbeygate…". */
// Only "Welcome to": "Home - X" / "Home | X" are already split by SEPARATOR, and a bare leading "Home"
// is part of real names ("Home Counties Plumbing", "Home-Start Suffolk").
const LEADING_NOISE = /^welcome\s+to(?:\s+the)?\s+/i;

/** Segments that name a page, never a business. */
const GENERIC_SEGMENT = /^(?:home(?:\s*page)?|welcome|index|untitled|default|main|start|landing|about(?:\s+us)?|contact(?:\s+us)?|news|blog|events?|shop|store|services?|products?|gallery|faqs?|login|log in|sign in|privacy(?:\s+policy)?|terms(?:\s+(?:and|&)\s+conditions)?|term dates|vacancies|careers|jobs|search|menu|page not found|404|not found|error|official site|website|coming soon|under construction|wix\.com|squarespace|shopify|wordpress|godaddy|webflow|weebly)$/i;

/** Small words skipped when reading a domain as a name's initials. */
const INITIALS_SKIP = new Set(['the', 'and', 'of', 'for', 'at', 'in', 'on', 'a', 'an', 'to', 'de', 'la', 'le', 'du']);

/** Abbreviations whose full stop belongs to the name: "Vanguard Construction & Co.", "Lipsey & Clifford, P.C.". */
const KEEPS_FULL_STOP = /(?:\b(?:co|inc|ltd|corp|bros|jr|sr|st)|\.[a-z])\.$/i;

/** "Welcome to Skinners' Kent Primary School." → "Skinners' Kent Primary School". */
function tidySegment(text: string): string {
    let t = String(text ?? '').replace(/\s+/g, ' ').trim().replace(LEADING_NOISE, '').replace(TRAILING_PUNCTUATION, '').trim();
    if (/[^.]\.$/.test(t) && !KEEPS_FULL_STOP.test(t)) t = t.slice(0, -1).trim();
    return t;
}

/** A segment that could be a business name: not a page name, not a sentence, not cut off. */
function plausibleName(text: string): boolean {
    const raw = String(text ?? '').trim();
    // Search engines cut long titles with "..." — "Thomas Mills High School & Sixth ..." is not a name.
    if (/(?:\.\.\.|…)$/.test(raw)) return false;
    const t = tidySegment(raw);
    if (squash(t).length < 3 || GENERIC_SEGMENT.test(t) || /\b(?:blog|podcast)$/i.test(t)) return false;
    return t.length <= 70 && t.split(' ').length <= 9;
}

/** Words of four letters or more, for "do these two texts talk about the same thing?". */
function longWords(text: string): Set<string> {
    return new Set(String(text ?? '').toLowerCase().replace(/&/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length >= 4));
}

/** "Children's Home Society of California" → "chsoc"… minus the small words → "chsc". */
function initialsOf(text: string): string {
    return String(text ?? '').toLowerCase().replace(/['’]/g, '').replace(/&/g, ' ').split(/[^a-z0-9]+/).filter((w) => w && !INITIALS_SKIP.has(w)).map((w) => w[0]).join('');
}

/**
 * Does the domain spell this name as word-starts? Each word (bar "the", "and", "of"…) gives the
 * label at least its first letter, in order, and the whole label is used up:
 *   "Abbeygate Sixth Form College" + abbeygatesfc.ac.uk → abbeygate·s·f·c ✓
 *   "Kings Langley School"         + kls.org.uk         → k·l·s ✓
 *   "Felixstowe School"            + fxs.org.uk         → ✗ (the x is mid-word: not proof enough)
 * Needs two or more words, so a single word can never "match" a short label by luck.
 */
export function namesDomainByInitials(text: string, domain: string | null | undefined): boolean {
    const label = brandLabel(domain);
    const words = tidySegment(text).toLowerCase().replace(/['’]/g, '').replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter((w) => w && !INITIALS_SKIP.has(w));
    if (label.length < 3 || words.length < 2) return false;
    const fits = (i: number, w: number): boolean => {
        if (w === words.length) return i === label.length;
        const word = words[w];
        for (let n = Math.min(word.length, label.length - i); n >= 1; n--) {
            if (label.startsWith(word.slice(0, n), i) && fits(i + n, w + 1)) return true;
        }
        return false;
    };
    return fits(0, 0);
}

/** How a backfill rename was decided — printed beside each proposal for the owner to judge. */
export type RenameReason = 'title-initials' | 'home-names-domain' | 'home-initials' | 'repeats-on-home-page' | 'site-name';

export interface HomePageNames {
    /** og:site_name. */
    siteName?: string | null;
    /** The home page's <title>. */
    pageTitle?: string | null;
    /** fetchSiteIdentity's combined title (og:site_name || og:title || <title>). */
    title?: string | null;
}

/**
 * A better name for a lead saved under a page title, or null to leave it alone.
 *
 * Tries, in order, and stops at the first that holds:
 *   1. title-initials        — a segment of the saved title that the domain spells as initials.
 *   2. home-names-domain     — the home page's name, cleaned, names the domain (cleanCompanyName confident).
 *   3. home-initials         — a home page segment the domain spells as initials.
 *   4. repeats-on-home-page  — exactly one segment appears both in the saved title and on the home
 *                              page: two different pages of one site share only the site's name.
 *   5. site-name             — og:site_name, which is the site's name for itself by definition, as
 *                              long as it is not a page or platform word.
 * A home page that could not be read only ever allows step 1.
 */
export function betterLeadName(
    savedTitle: string | null | undefined,
    domain: string | null | undefined,
    home: HomePageNames | null,
): { name: string; reason: RenameReason } | null {
    const saved = String(savedTitle ?? '').replace(/\s+/g, ' ').trim();
    if (!saved || !bareHost(domain) || isDirectoryDomain(domain)) return null;
    if (cleanCompanyName(saved, domain).confident) return null; // the first backfill's job, already done
    const pick = (name: string, reason: RenameReason) => {
        const tidy = tidySegment(name);
        return tidy && tidy !== saved && plausibleName(tidy) ? { name: tidy, reason } : null;
    };

    const savedSegments = splitTitle(saved).filter(plausibleName);
    for (const seg of savedSegments) {
        if (namesDomainByInitials(seg, domain)) return pick(seg, 'title-initials');
    }
    if (!home) return null;

    const homeTexts = [home.siteName, home.pageTitle, home.title].map((t) => String(t ?? '').trim()).filter(Boolean);
    for (const text of homeTexts) {
        const cleaned = cleanCompanyName(text, domain);
        if (cleaned.confident && plausibleName(cleaned.name)) return pick(cleaned.name, 'home-names-domain');
    }
    const homeSegments = [...new Set(homeTexts.flatMap(splitTitle))].filter(plausibleName);
    for (const seg of homeSegments) {
        if (namesDomainByInitials(seg, domain)) return pick(seg, 'home-initials');
    }

    const key = (t: string) => tidySegment(t).toLowerCase();
    const homeKeys = new Set(homeSegments.map(key));
    // Two words or more: a single shared word is usually a place or a page ("Services | Leeds" on a
    // site whose home page is "Plumbers | Leeds" must not become "Leeds").
    const shared = [...new Set(savedSegments.filter((s) => homeKeys.has(key(s))).map(tidySegment))]
        .filter((s) => s.split(' ').length >= 2);
    if (shared.length === 1) return pick(shared[0], 'repeats-on-home-page');

    // og:site_name is the site's own name, but sites get hacked ("DEWA222 Slot" on a school site)
    // and builders fill in defaults ("AACS 2022"). So it must agree with the saved title: a shared
    // word, or the title abbreviates it ("Careers - CHS" → "Children's Home Society of California").
    const siteName = String(home.siteName ?? '').trim();
    if (siteName && plausibleName(siteName) && splitTitle(siteName).length === 1) {
        const savedWords = longWords(saved);
        const sharesWord = [...longWords(siteName)].some((w) => savedWords.has(w));
        // An abbreviation may drop a place at the end: CHS = Children's Home Society (of California).
        const initials = initialsOf(siteName);
        const abbreviated = splitTitle(saved).some((seg) => /^[A-Z0-9]{3,}$/.test(seg) && initials.startsWith(seg.toLowerCase()));
        if (sharesWord || abbreviated) return pick(siteName, 'site-name');
    }
    return null;
}

/** A saved name that reads like a page title: several pieces, or "Welcome to …". */
export function looksLikePageTitle(name: string | null | undefined): boolean {
    const t = String(name ?? '').replace(/\s+/g, ' ').trim();
    return splitTitle(t).length > 1 || LEADING_NOISE.test(t);
}
