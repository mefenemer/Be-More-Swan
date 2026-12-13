// src/utils/top-lists.ts
//
// Top lists ("7 ways to…", "Top 5…") — feature request #34, docs/top-lists-plan.md (owner agreed all six
// decisions 2026-11-15). Lists are a FORMAT inside the existing Social and Blog assistants, not a new
// assistant: the "list" shape / article type in content-shapes.ts carries the brief, and this module
// holds the rules every list follows plus the one check the model is never trusted with.
//
// ⚠️ The number in a list's title is COMPUTED FROM THE FINISHED LIST, never taken from the model
// (plan §5.1). A model asked for "Top 7" that only has five real items should write five — and then
// it routinely leaves "7" in the headline. fixListCount() rewrites the title's number to the count of
// items actually written. tests/top-lists.test.ts holds the two together.
//
// Kept free of DB/SDK imports so the drafters, the chat orchestrator and the tests can all use it.

/** The rules every list piece follows (plan §5). Written to the model inside the list briefs. */
export const TOP_LIST_RULES = [
    'REAL ITEMS ONLY: every item comes from this business\'s own products, services, knowledge, FAQs or inspo — or is genuinely useful, specific advice in its field. If you cannot fill the number with real items, write FEWER items and put the real count in the title. Never pad.',
    'NO INVENTED STATISTICS in any item ("3. 73% of customers…" is exactly the mistake to avoid).',
    'NO SELF-CROWNING: never write "the best [category] in [town]" with this business at number one. A comparison names real alternatives, says plainly that this business is one of them, and gives honest pros and cons.',
    'SUBSTANCE IN EVERY ITEM: no one-word bullets.',
    'NO BAIT TITLES: never "you won\'t believe #4". The title states the real count and the real topic.',
].join(' ');

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

/** A list of fewer than 2 or more than 20 items is not a "top N" we would title. */
export const MIN_LIST_ITEMS = 2;
export const MAX_LIST_ITEMS = 20;

/**
 * How many numbered items a social caption holds: lines starting "1." / "1)" / "1 -" / "1️⃣".
 * Only a run that starts at 1 counts, so a stray "2024." line is not mistaken for an item.
 */
export function countCaptionItems(caption: string): number {
    const nums: number[] = [];
    for (const line of String(caption || '').split(/\r?\n/)) {
        const m = line.match(/^\s*(?:\*\*)?(\d{1,2})(?:️?⃣|[.)]|\s[-–—:])\s*\S/);
        if (m) nums.push(Number(m[1]));
    }
    return sequentialRun(nums);
}

/**
 * How many numbered items a blog body holds: level-2 headings that start with a number
 * ("## 1. Book early", "## 3) Ask for…"). Unnumbered headings (intro, close) are not items.
 */
export function countArticleItems(markdown: string): number {
    const nums: number[] = [];
    for (const line of String(markdown || '').split(/\r?\n/)) {
        const m = line.match(/^##\s+(?:\*\*)?(\d{1,2})[.):]\s*\S/);
        if (m) nums.push(Number(m[1]));
    }
    return sequentialRun(nums);
}

// ── Phase 2: a list post as a carousel (plan §6, decisions 3 and 4) ─────────────────────────────
// "Make it a carousel" turns the numbered items already in a list caption into slides: a cover card
// with the post's opening line, then one brand card per item. No AI call — the words are the ones
// the user already approved in the caption, so the slides can never say something the post doesn't.

/** Platforms whose carousel format is live (src/config/post-formats.ts), and that format's key. */
export const CAROUSEL_FORMAT_BY_PLATFORM: Readonly<Record<string, string>> = {
    instagram: 'ig_carousel',
    threads: 'th_carousel',
    // Facebook has no swipeable carousel for Pages; the same slides go out as one multi-photo post (prod #131).
    facebook: 'fb_multi_photo',
    // LinkedIn's carousel is a document: the same slides, sent as one PDF (docs/linkedin-document-carousel-plan.md).
    linkedin: 'li_document',
};

/** The carousel format for a platform, or null where carousels are not live (X, YouTube…). */
export function carouselFormatFor(platform: string | null | undefined): string | null {
    return CAROUSEL_FORMAT_BY_PLATFORM[String(platform ?? '').toLowerCase()] ?? null;
}

/** The most slides a live carousel format takes (ig_carousel / th_carousel / li_document / fb_multi_photo maxItems). */
export const CAROUSEL_MAX_SLIDES = 20;

/** The longest text a slide shows. A brand card is a headline, not a paragraph. */
export const SLIDE_TEXT_MAX = 90;

const ITEM_LINE = /^\s*(?:\*\*)?(\d{1,2})(?:️?⃣|[.)]|\s[-–—:])\s*(?:\*\*)?\s*(.+)$/;

/**
 * The text of each numbered item in a list caption, in order — the same run countCaptionItems
 * counts (starting at 1, stopping at a gap or repeat), with the "1." and any bold markers removed.
 */
export function captionListItems(caption: string): string[] {
    const items: string[] = [];
    for (const line of String(caption || '').split(/\r?\n/)) {
        const m = line.match(ITEM_LINE);
        if (!m) continue;
        const n = Number(m[1]);
        if (n === items.length + 1) items.push(m[2].replace(/\*\*/g, '').trim());
        else if (items.length) break;
    }
    return items.length >= MIN_LIST_ITEMS ? items : [];
}

/**
 * What the caption says AFTER its numbered list (where its call to action lives), or '' when it has no
 * list or nothing follows it. The list is the same run captionListItems reads. Pure.
 */
export function captionAfterList(caption: string): string {
    const lines = String(caption || '').split(/\r?\n/);
    let found = 0;
    let lastItemLine = -1;
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(ITEM_LINE);
        if (!m) continue;
        if (Number(m[1]) === found + 1) { found++; lastItemLine = i; }
        else if (found) break;
    }
    if (found < MIN_LIST_ITEMS) return '';
    return lines.slice(lastItemLine + 1).join('\n').trim();
}

/** Cut text to `max` characters at a word boundary, adding an ellipsis when anything was cut. */
function clip(text: string, max: number): string {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const cut = t.slice(0, max - 1);
    const at = cut.lastIndexOf(' ');
    return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
}

/** An item's slide words: "3. " plus its first sentence, clipped to fit a card. */
export function slideTextForItem(n: number, item: string): string {
    const first = item.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? item;
    return clip(`${n}. ${first}`, SLIDE_TEXT_MAX);
}

export interface CarouselSlideTexts {
    /** The cover card: the caption's opening line, with its count made to match the items. */
    cover: string;
    /** One per item, in order. */
    items: string[];
}

/**
 * The words for every slide of a list caption's carousel, or null when the caption holds no list
 * of at least MIN_LIST_ITEMS numbered items. The cover is the first line before the list; a caption
 * that starts straight at item 1 gets `fallbackTitle` (the card headline) as its cover instead.
 * Pure.
 */
export function carouselSlideTexts(caption: string, fallbackTitle?: string | null): CarouselSlideTexts | null {
    const fixed = fixCaptionListCount(String(caption ?? ''));
    const items = captionListItems(fixed);
    if (!items.length) return null;
    const firstLine = fixed.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    const coverSource = ITEM_LINE.test(firstLine) ? String(fallbackTitle ?? '').trim() : firstLine;
    const cover = clip(fixListCount(coverSource || `${items.length} things worth knowing`, items.length), SLIDE_TEXT_MAX);
    // Every carousel format takes at most 20 slides: the cover plus the first 19 items.
    return { cover, items: items.slice(0, CAROUSEL_MAX_SLIDES - 1).map((item, i) => slideTextForItem(i + 1, item)) };
}

/**
 * The title LinkedIn shows above a document carousel: the cover slide's words (the same line the cover
 * card shows — make-carousel keeps that cover even when the model writes the other slides, prod #128), else the caption's first line, else "Carousel". At most 200 characters. Pure.
 */
export function linkedInDocumentTitle(caption: string | null | undefined): string {
    const texts = carouselSlideTexts(String(caption ?? ''));
    const first = String(caption ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    return (texts?.cover || first || 'Carousel').slice(0, 200);
}

// ── Phase 3: Email "Top 5", Video countdown, Mentor suggestion (plan §3, §6) ──────────────────────

/**
 * How many numbered items an email body holds: headings at level 2 or 3 that start with a number
 * ("### 1. The first pick"). An email's items are level-3 headings in the "Top 5" layout and may be
 * level-2 in a plain Markdown draft, so both count. Same run rule as everywhere else.
 */
export function countHeadingItems(markdown: string): number {
    const nums: number[] = [];
    for (const line of String(markdown || '').split(/\r?\n/)) {
        const m = line.match(/^#{2,3}\s+(?:\*\*)?(\d{1,2})[.):]\s*\S/);
        if (m) nums.push(Number(m[1]));
    }
    return sequentialRun(nums);
}

/** The newsletter template key for the "Top 5" layout (src/config/newsletter-templates.ts). */
export const TOP_LIST_TEMPLATE = 'top_list';

/** The only email purpose a "Top 5" belongs in (plan §3): never an incident, a notice or an offer. */
export const TOP_LIST_EMAIL_PURPOSES: readonly string[] = ['newsletter'];

/** The brief a "Top 5" newsletter is drafted to. Placed beside the purpose block in the prompt. */
export const TOP_LIST_EMAIL_BRIEF = [
    'THIS EMAIL IS A TOP LIST ("Top 5" layout). Set it out as: a one-line greeting; ONE short intro line that names the real count and the topic;',
    'then the items, each a level-3 heading numbered "1.", "2.", "3." (a short label that leads with the answer) followed by one or two sentences on why it is worth their time —',
    'and, where the brief gives a real page for it, a link to that page; then a one-line close. 3 to 5 items.',
    'The subject line names the real count and topic too ("5 ways to…").',
    TOP_LIST_RULES,
].join(' ');

/** A countdown video counts down at most this many items: hook + 5 + call to action = 7 of the 8 scenes. */
export const COUNTDOWN_MIN_ITEMS = 3;
export const COUNTDOWN_MAX_ITEMS = 5;

/** The brief a countdown video is planned to (src/lib/storyboard.ts storyboardUserPrompt). */
export const COUNTDOWN_VIDEO_BRIEF = [
    `COUNTDOWN VIDEO: the hook scene says how many things are coming and what they are ("3 mistakes people make with…").`,
    `Then ONE scene per item, counting DOWN to number 1 (the best or most important last), each with onScreenText starting with its number ("#3 Book early").`,
    `Then the call to action as the last scene. ${COUNTDOWN_MIN_ITEMS} to ${COUNTDOWN_MAX_ITEMS} items. Every item scene gets a full voiceover line, never a single word.`,
    TOP_LIST_RULES,
].join(' ');

/** The number a countdown scene's on-screen text starts with ("#3 Book early", "3. Book early", "No. 3"), or null. */
export function countdownNumber(text: string | null | undefined): number | null {
    const m = String(text ?? '').match(/^\s*(?:#|no\.?\s*|number\s+)?(\d{1,2})\b/i);
    return m ? Number(m[1]) : null;
}

/** Days without a list piece before the Mentor suggests one (plan §3). */
export const LIST_GAP_DAYS = 30;

/** A product range this size or bigger is worth a "Top N" (plan §3). */
export const LIST_PRODUCT_RANGE = 5;

/** A search term people look up as a list ("best…", "ideas", "tips"…). */
export function isListSearchTerm(term: string): boolean {
    return /\b(best|top|ideas|tips|ways|things to|reasons|mistakes|vs|versus|alternatives)\b/i.test(String(term || ''));
}

/** Whether a piece of writing is a list piece: a blog body with numbered headings, or a numbered caption. */
export function isListPiece(text: string): boolean {
    return countArticleItems(text) >= 3 || countHeadingItems(text) >= 3 || countCaptionItems(text) >= 3;
}

/** The length of the run 1, 2, 3… at the start of `nums` (duplicates and gaps end it). */
function sequentialRun(nums: number[]): number {
    let n = 0;
    for (const x of nums) {
        if (x === n + 1) n = x;
        else if (n > 0) break;
    }
    return n;
}

/**
 * Rewrite the count in a list's title to `count`. Only the FIRST number in the text is touched, and
 * only when it reads as a list count (2–20, as digits or a word); a title with no such number is
 * returned unchanged — this fixes a wrong count, it does not invent one. Keeps the form the writer
 * used: "7 ways" → "5 ways", "Seven ways" → "Five ways", "Top 10" → "Top 6".
 */
export function fixListCount(title: string, count: number): string {
    const text = String(title ?? '');
    if (!Number.isInteger(count) || count < MIN_LIST_ITEMS || count > MAX_LIST_ITEMS) return text;
    const re = new RegExp(`\\b(\\d{1,4}|${NUMBER_WORDS.join('|')})\\b`, 'i');
    const m = text.match(re);
    if (!m || m.index == null) return text;
    const raw = m[1];
    const isDigits = /^\d+$/.test(raw);
    const value = isDigits ? Number(raw) : NUMBER_WORDS.indexOf(raw.toLowerCase());
    // A year, a price, "24/7" — anything outside list range is not the count. Leave it.
    if (value < MIN_LIST_ITEMS || value > MAX_LIST_ITEMS || value === count) return text;
    // "24/7", "3.5", "£5": a number touching a slash, a decimal point or a currency sign is not a count.
    const before = text.slice(Math.max(0, m.index - 1), m.index);
    const after = text.slice(m.index + raw.length, m.index + raw.length + 2);
    if (/[/£$€.,]/.test(before) || /^[/.,]\d|^%|^\//.test(after)) return text;
    let replacement: string;
    if (isDigits) replacement = String(count);
    else {
        const word = NUMBER_WORDS[count];
        replacement = raw === raw.toUpperCase() ? word.toUpperCase()
            : raw[0] === raw[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1)
                : word;
    }
    return text.slice(0, m.index) + replacement + text.slice(m.index + raw.length);
}

/**
 * A social list caption with its opening line's count made to match the items written. Only the
 * FIRST line is the "title" of a social post; the items themselves are never renumbered.
 */
export function fixCaptionListCount(caption: string): string {
    const text = String(caption ?? '');
    const n = countCaptionItems(text);
    if (n < MIN_LIST_ITEMS) return text;
    const nl = text.indexOf('\n');
    const first = nl < 0 ? text : text.slice(0, nl);
    // The first line IS item 1 (no intro line): nothing to fix.
    if (/^\s*(?:\*\*)?1(?:️?⃣|[.)])/.test(first)) return text;
    const fixed = fixListCount(first, n);
    return fixed === first ? text : fixed + (nl < 0 ? '' : text.slice(nl));
}

/**
 * A blog list article's title and body with their counts made to match the numbered items. The body's
 * level-1 heading is fixed too, so the page and the post record never disagree.
 */
export function fixArticleListCount(title: string, bodyMarkdown: string): { title: string; bodyMarkdown: string; count: number } {
    const n = countArticleItems(bodyMarkdown);
    if (n < MIN_LIST_ITEMS) return { title, bodyMarkdown, count: n };
    const body = String(bodyMarkdown ?? '').replace(/^(#\s+)(.+)$/m, (_all, hash: string, h1: string) => hash + fixListCount(h1, n));
    return { title: fixListCount(title, n), bodyMarkdown: body, count: n };
}
