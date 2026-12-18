// src/utils/carousel-slides.ts — change a carousel's slides as one list: keep, move, remove, reword
// and add text slides (FR#89, FR#91, owner 2026-12-10).
//
// FR#89: "Make it a carousel" always ended on a slide built from the caption's call to action, and the
// chat had no way to take it off (the editor's × on each slide did, but nobody found it from the chat).
// FR#91: asked to make the slides less vague, the Social chat could write better words but not put them
// on the slides, so the user pasted each line into each slide by hand; and no surface could add a text
// slide at all.
//
// One shape covers all of it: THE WHOLE NEW LIST, in order. A slide left out is removed; a slide named
// with new words is re-rendered with them; an entry with words and no slide is a new text slide. The
// editor's "+ Text slide" and the chat's `carousel_slides` card both send it to the same server action
// (netlify/functions/edit-carousel-slides.ts) — one path for GUI and chat (memory: assistant-gui-chat-parity).
//
// Two forms of an entry:
//   the chat (model) form — { slide: <its number as listed>, headline?, subline? } | { headline, subline? }
//   the server form       — { assetId, headline?, subline? }                       | { headline, subline? }
// A third chat form, { asset: <My Content #id> } (issue #133), puts one of the workspace's own pictures in as
// a slide: the Social chat could not put a carousel back after one photo replaced its slides, and kept
// sending the user to a picture window that only replaced. In the server form it is just { assetId } of a
// picture not on the post; the endpoint lets that through only for this org's own, unpurged library items.
// The orchestrator turns the first into the second when it builds the card (resolveCarouselSlidesCard),
// against the slides the post has at that moment; the server then refuses an assetId no longer on the post,
// so a card pressed after the slides changed cannot remove or reword the wrong one.

import { MAX_HEADLINE_CHARS, MAX_SUBLINE_CHARS } from '../lib/brand-card';

export const CAROUSEL_SLIDES_TYPE = 'carousel_slides';
/** The largest any carousel format accepts (post-formats.ts); set-post-slides has the same ceiling. */
export const MAX_CAROUSEL_SLIDES = 20;

/** A slide of the post as it is now, in order. `card` = a branded text card (its words can change). */
export interface CurrentSlide {
    assetId: number;
    kind: 'card' | 'image' | 'video';
    headline?: string | null;
    subline?: string | null;
}

/** A My Content item the list may ADD as a slide (issue #133). Only ever this org's own, read by the server. */
export interface LibraryPicture {
    assetId: number;
    kind: 'card' | 'image' | 'video';
    name: string | null;
}

/** Server form. `headline`/`subline` on a kept slide = new words for that card; absent = unchanged. */
export type SlideEditEntry =
    | { assetId: number; headline?: string; subline?: string }
    | { assetId?: undefined; headline: string; subline?: string };

/** One row of the card as the chat shows it: before → after. */
export interface CarouselSlidesCardRow {
    /** Absent on a new slide. */
    assetId?: number;
    /** Its number before the change; absent on a new slide. */
    was?: number;
    kind: 'card' | 'image' | 'video';
    /** The words now (a card), for the before side. */
    before?: { headline: string; subline: string | null };
    /** Present when the words change, and on every new slide. */
    headline?: string;
    subline?: string | null;
    /** A picture from My Content going in as a slide (issue #133): its name, for the card. */
    fromLibrary?: { name: string | null };
}

export interface CarouselSlidesCard {
    type: typeof CAROUSEL_SLIDES_TYPE;
    postId: number;
    /** The new list, in order. */
    slides: CarouselSlidesCardRow[];
    /** Slides that go, by their number before the change. */
    removed: Array<{ was: number; kind: 'card' | 'image' | 'video'; headline: string | null }>;
    summary: string | null;
    /** Set when the change can't be made; the card says it and offers no button. */
    blocked: string | null;
    /**
     * The slides (asset ids, in order) the card was built against. Sent with the press; the server refuses
     * when the post's slides are no longer exactly these — so a card pressed twice (after a reload) or after
     * the slides were changed in the editor never re-adds its new slides or drops slides added since
     * (review of #1095).
     */
    basedOn: number[];
}

/** The chat's request before it is checked against the post. */
export interface CarouselSlidesRequest {
    postId: number;
    slides: Array<{ slide?: number; asset?: number; headline?: string; subline?: string }>;
    summary: string | null;
}

const line = (v: unknown, max: number): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const t = v.replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, max) : '';
};

/** Shape check on the model's output. Pure. Null when it is not a usable request. */
export function carouselSlidesRequestFromUiElement(uiElement: unknown): CarouselSlidesRequest | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as Record<string, unknown>;
    if (ui.type !== CAROUSEL_SLIDES_TYPE) return null;
    const postId = Number(String(ui.postId ?? '').replace(/^#/, ''));
    if (!Number.isInteger(postId) || postId <= 0) return null;
    if (!Array.isArray(ui.slides) || !ui.slides.length || ui.slides.length > MAX_CAROUSEL_SLIDES) return null;
    const slides: CarouselSlidesRequest['slides'] = [];
    for (const raw of ui.slides) {
        if (!raw || typeof raw !== 'object') return null;
        const s = raw as Record<string, unknown>;
        const n = s.slide === undefined || s.slide === null ? undefined : Number(String(s.slide).replace(/^#/, ''));
        if (n !== undefined && !(Number.isInteger(n) && n >= 1)) return null;
        // { asset: N } — a My Content picture as it is: no words, and never with a slide number too.
        if (s.asset !== undefined && s.asset !== null) {
            const a = Number(String(s.asset).replace(/^#/, ''));
            if (!Number.isInteger(a) || a <= 0 || n !== undefined || s.headline !== undefined || s.subline !== undefined) return null;
            slides.push({ asset: a });
            continue;
        }
        const headline = line(s.headline, MAX_HEADLINE_CHARS);
        const subline = line(s.subline, MAX_SUBLINE_CHARS);
        // A new slide needs its words; a kept slide may change them, but never to nothing.
        if (n === undefined && !headline) return null;
        if (headline === '') return null;
        slides.push({ ...(n !== undefined ? { slide: n } : {}), ...(headline ? { headline } : {}), ...(subline !== undefined ? { subline } : {}) });
    }
    return { postId, slides, summary: line(ui.summary, 300) || null };
}

/**
 * Check a server-form list against the post's slides now. Pure; the endpoint's only rulebook.
 * Returns the error to show, or null when the list can be applied.
 */
export function checkSlideEdit(current: CurrentSlide[], entries: SlideEditEntry[], opts: { maxSlides?: number; basedOn?: number[] | null; library?: ReadonlyMap<number, LibraryPicture>; picturesOnly?: boolean } = {}): string | null {
    if (opts.basedOn && (opts.basedOn.length !== current.length || opts.basedOn.some((id, i) => id !== current[i].assetId))) {
        return 'The slides on this post have changed since this was made (it may already have been used), so nothing was changed. Ask again for the slides as they are now.';
    }
    if (!entries.length) return 'A carousel needs at least one slide. To take every slide off, change the post’s picture instead.';
    const max = Math.min(MAX_CAROUSEL_SLIDES, opts.maxSlides && opts.maxSlides > 0 ? opts.maxSlides : MAX_CAROUSEL_SLIDES);
    if (entries.length > max) return `This post’s format takes at most ${max} slides.`;
    const byId = new Map(current.map((s) => [s.assetId, s]));
    const seen = new Set<number>();
    for (const e of entries) {
        if (e.assetId === undefined) {
            if (!e.headline?.trim()) return 'A new text slide needs some words.';
            if (e.headline.length > MAX_HEADLINE_CHARS) return `A slide’s words can be at most ${MAX_HEADLINE_CHARS} characters.`;
            if ((e.subline ?? '').length > MAX_SUBLINE_CHARS) return `A slide’s smaller line can be at most ${MAX_SUBLINE_CHARS} characters.`;
            continue;
        }
        const slide = byId.get(e.assetId);
        if (seen.has(e.assetId)) return 'The same slide is in the list twice.';
        seen.add(e.assetId);
        if (!slide) {
            // Not on the post: only a picture from this workspace's own My Content, as it is (issue #133).
            const pic = opts.library?.get(e.assetId);
            if (!pic) return 'The slides on this post have changed since this was suggested, so nothing was changed. Ask again for the slides as they are now.';
            if (e.headline !== undefined || e.subline !== undefined) return 'A picture from My Content goes in as it is; its words can’t be changed here.';
            if (opts.picturesOnly && pic.kind === 'video') return 'This post’s format takes pictures only, so a video can’t be one of its slides.';
            continue;
        }
        const rewords = e.headline !== undefined || e.subline !== undefined;
        if (rewords && slide.kind !== 'card') return 'Only text slides can have their words changed. A photo or video slide can be moved or taken off.';
        if (e.headline !== undefined && !e.headline.trim()) return 'A slide needs some words.';
        if ((e.headline ?? '').length > MAX_HEADLINE_CHARS) return `A slide’s words can be at most ${MAX_HEADLINE_CHARS} characters.`;
        if ((e.subline ?? '').length > MAX_SUBLINE_CHARS) return `A slide’s smaller line can be at most ${MAX_SUBLINE_CHARS} characters.`;
    }
    return null;
}

/** The server form read from a request body. Pure. Null when it isn't a list of entries. */
export function slideEditEntriesFrom(raw: unknown): SlideEditEntry[] | null {
    if (!Array.isArray(raw)) return null;
    const out: SlideEditEntry[] = [];
    for (const r of raw) {
        if (!r || typeof r !== 'object') return null;
        const o = r as Record<string, unknown>;
        const headline = typeof o.headline === 'string' ? o.headline.replace(/\s+/g, ' ').trim() : undefined;
        const subline = typeof o.subline === 'string' ? o.subline.replace(/\s+/g, ' ').trim() : undefined;
        if (o.assetId === undefined || o.assetId === null) {
            out.push({ headline: headline ?? '', ...(subline !== undefined ? { subline } : {}) });
            continue;
        }
        const assetId = Number(o.assetId);
        if (!Number.isInteger(assetId) || assetId <= 0) return null;
        out.push({ assetId, ...(headline !== undefined ? { headline } : {}), ...(subline !== undefined ? { subline } : {}) });
    }
    return out;
}

const sameWords = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim();

/**
 * The chat's request (slide numbers) turned into the card (assetIds, before → after), against the post's
 * slides now. Pure. Always returns a card; one that can't be made carries `blocked`.
 */
export function resolveCarouselSlidesCard(
    current: CurrentSlide[], req: CarouselSlidesRequest, maxSlides?: number,
    opts: { library?: ReadonlyMap<number, LibraryPicture>; picturesOnly?: boolean } = {},
): CarouselSlidesCard {
    const base = { type: CAROUSEL_SLIDES_TYPE, postId: req.postId, summary: req.summary, basedOn: current.map((s) => s.assetId) } as const;
    const fail = (blocked: string): CarouselSlidesCard => ({ ...base, slides: [], removed: [], blocked });
    // A post whose FORMAT holds several items is a carousel even when it is down to one (issue #133: one
    // photo had replaced all seven slides, and this refused to put them back).
    const multiFormat = (maxSlides ?? 0) > 1;
    if (current.length < 2 && !multiFormat) return fail('This post isn’t a carousel yet. Ask me to make it a carousel first, or add slides in the post editor.');
    const rows: CarouselSlidesCardRow[] = [];
    const kept = new Set<number>();
    for (const s of req.slides) {
        if (s.asset !== undefined) {
            // Already one of its slides: the same as naming that slide's number.
            const at = current.findIndex((c) => c.assetId === s.asset);
            if (at >= 0) {
                if (kept.has(at + 1)) return fail(`Slide ${at + 1} is in the new list twice.`);
                kept.add(at + 1);
                const now = current[at];
                rows.push({ assetId: now.assetId, was: at + 1, kind: now.kind, ...(now.kind === 'card' ? { before: { headline: now.headline ?? '', subline: now.subline ?? null } } : {}) });
                continue;
            }
            const pic = opts.library?.get(s.asset);
            if (!pic) return fail(`I can’t find picture #${s.asset} in your My Content, so nothing has changed. Tell me which picture you mean.`);
            if (rows.some((r) => r.assetId === pic.assetId)) return fail(`Picture #${s.asset} is in the new list twice.`);
            rows.push({ assetId: pic.assetId, kind: pic.kind, fromLibrary: { name: pic.name } });
            continue;
        }
        if (s.slide === undefined) {
            rows.push({ kind: 'card', headline: s.headline!, subline: s.subline || null });
            continue;
        }
        const now = current[s.slide - 1];
        if (!now) return fail(`This carousel has ${current.length} slides, so there is no slide ${s.slide}.`);
        if (kept.has(s.slide)) return fail(`Slide ${s.slide} is in the new list twice.`);
        kept.add(s.slide);
        const row: CarouselSlidesCardRow = { assetId: now.assetId, was: s.slide, kind: now.kind };
        if (now.kind === 'card') row.before = { headline: now.headline ?? '', subline: now.subline ?? null };
        const wantsWords = s.headline !== undefined || s.subline !== undefined;
        if (wantsWords && now.kind !== 'card') return fail(`Slide ${s.slide} is a ${now.kind === 'video' ? 'video' : 'photo'}, so its words can’t be changed here. It can be moved or taken off.`);
        if (wantsWords) {
            const headline = s.headline ?? now.headline ?? '';
            const subline = s.subline !== undefined ? (s.subline || null) : (now.subline ?? null);
            if (!sameWords(headline, now.headline) || !sameWords(subline, now.subline)) { row.headline = headline; row.subline = subline; }
        }
        rows.push(row);
    }
    const removed = current
        .map((s, i) => ({ s, was: i + 1 }))
        .filter(({ was }) => !kept.has(was))
        .map(({ s, was }) => ({ was, kind: s.kind, headline: s.kind === 'card' ? (s.headline ?? null) : null }));
    const card: CarouselSlidesCard = { ...base, slides: rows, removed, blocked: null };
    const asEntries: SlideEditEntry[] = rows.map((r) => (r.assetId !== undefined
        ? { assetId: r.assetId, ...(r.headline !== undefined ? { headline: r.headline, subline: r.subline ?? '' } : {}) }
        : { headline: r.headline!, subline: r.subline ?? '' }));
    const err = checkSlideEdit(current, asEntries, { maxSlides, library: opts.library, picturesOnly: opts.picturesOnly });
    if (err) return { ...card, blocked: err };
    const changes = removed.length || rows.some((r, i) => r.assetId === undefined || r.fromLibrary || r.headline !== undefined || r.was !== i + 1);
    if (!changes) return { ...card, blocked: 'That list is the same as the slides the post has now, so there is nothing to change.' };
    return card;
}

/** The card back in the server form the endpoint takes. Pure. */
export function slideEditEntriesFromCard(card: Pick<CarouselSlidesCard, 'slides'>): SlideEditEntry[] {
    return card.slides.map((r) => (r.assetId !== undefined
        ? { assetId: r.assetId, ...(r.headline !== undefined ? { headline: r.headline, subline: r.subline ?? '' } : {}) }
        : { headline: r.headline ?? '', subline: r.subline ?? '' }));
}

/** The post's slides as the chat's prompt lists them, numbered from 1. Pure. */
export function describeSlides(current: CurrentSlide[]): string[] {
    return current.slice(0, MAX_CAROUSEL_SLIDES).map((s, i) => {
        if (s.kind !== 'card') return `${i + 1}. a ${s.kind === 'video' ? 'video' : 'photo'} (its words, if any, are part of it and can’t be changed)`;
        const sub = (s.subline ?? '').trim();
        return `${i + 1}. text slide: “${(s.headline ?? '').trim()}”${sub ? ` / smaller line: “${sub}”` : ''}`;
    });
}

/** Most My Content items the user can name by # in one message (the rest of their message is ignored). */
export const LIBRARY_NAMED_MAX = 20;
/** Most words from their message looked up in My Content names. */
export const LIBRARY_WORDS_MAX = 5;
const LOOKUP_STOPWORDS = new Set([
    'about', 'after', 'again', 'back', 'been', 'before', 'both', 'branded', 'carousel', 'could', 'from', 'have',
    'image', 'images', 'into', 'just', 'like', 'make', 'mine', 'more', 'need', 'only', 'other', 'photo', 'photos',
    'picture', 'pictures', 'please', 'post', 'should', 'slide', 'slides', 'some', 'than', 'that', 'their', 'them',
    'then', 'there', 'these', 'they', 'this', 'those', 'want', 'were', 'what', 'when', 'which', 'with', 'would',
    'your', 'content', 'library', 'video', 'videos', 'instead', 'replace', 'swap', 'change', 'put', 'use', 'using',
    // Slide-editing words: "move the second one to first" names no picture.
    'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'last', 'next',
    'cover', 'start', 'beginning', 'move', 'here', 'keep', 'remove', 'delete', 'take', 'order', 'reorder', 'place',
    'add', 'shorter', 'longer', 'punchier', 'less', 'vague', 'headline', 'headlines', 'text', 'words', 'thanks',
    'thank', 'okay', 'great', 'good', 'yes', 'sure', 'also', 'still', 'does', 'doesn', "don't", 'didn', 'show',
]);

/**
 * Issue #133 follow-up: the chat lists only the newest pictures, so an older one the user means ("put my
 * shop front photo back", "use #812") was invisible. What in their message to look up in the WHOLE library:
 * every "#N" they name, and a few name words. Pure; the caller still reads each through the org's own
 * library, so nothing named here is trusted.
 */
export function libraryLookupFromMessage(message: string): { ids: number[]; words: string[] } {
    const text = String(message ?? '');
    const ids = [...new Set([...text.matchAll(/#\s?(\d{1,9})\b/g)].map((m) => Number(m[1])).filter((n) => Number.isSafeInteger(n) && n > 0))]
        .slice(0, LIBRARY_NAMED_MAX);
    // Hyphens split: "shop-front" finds a picture named "Shop front".
    const words = [...new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}']{3,}/gu) ?? [])
        .map((w) => w.replace(/^'+|'+$/g, ''))
        .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !LOOKUP_STOPWORDS.has(w)))]
        .slice(0, LIBRARY_WORDS_MAX);
    return { ids, words };
}

/** The pictures the user named first, then the newest, each once. Pure. */
export function mergeLibraryPictures(named: LibraryPicture[], newest: LibraryPicture[]): LibraryPicture[] {
    const seen = new Set<number>();
    return [...named, ...newest].filter((p) => (seen.has(p.assetId) ? false : (seen.add(p.assetId), true)));
}

/** The My Content pictures the chat may add, as its prompt lists them. Pure. */
export function describeLibrary(pictures: LibraryPicture[]): string[] {
    return pictures.map((p) => `#${p.assetId} ${p.kind === 'card' ? 'text slide' : p.kind === 'video' ? 'video' : 'photo'}${p.name ? `: “${p.name.replace(/\s+/g, ' ').trim().slice(0, 90)}”` : ''}`);
}

/** What a stored content_assets row is as a slide. Pure. */
export function currentSlideFrom(row: { id: number; assetType: string | null; provider: string | null; prompt?: string | null; renderParams: unknown }): CurrentSlide {
    if (row.provider === 'brand_card') {
        const rp = (row.renderParams && typeof row.renderParams === 'object' ? row.renderParams : {}) as { headline?: unknown; subline?: unknown };
        return {
            assetId: row.id, kind: 'card',
            headline: typeof rp.headline === 'string' ? rp.headline : (row.prompt ?? ''),
            subline: typeof rp.subline === 'string' ? rp.subline : null,
        };
    }
    return { assetId: row.id, kind: (row.assetType ?? '').toLowerCase() === 'video' ? 'video' : 'image' };
}
