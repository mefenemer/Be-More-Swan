// src/utils/carousel-copy.ts
//
// The words on each slide of "Make it a carousel" (netlify/functions/make-carousel.ts).
//
// Prod #128 (2026-12-04): the slides were the caption's numbered items cut to their first sentence
// (top-lists.ts carouselSlideTexts) — "1. A set time that belongs to you." on its own, the reason why
// lost, the caption's hook and call to action nowhere. The owner: it "crudely split my request and
// wording across a number of pages rather than … genuinely creating the best and most appropriate
// slide with the right content".
//
// Now one model call writes the carousel as a carousel: a cover that hooks, one slide per item with a
// short headline AND a supporting line taken from that item's own words, and a closing slide carrying
// the caption's call to action. Everything is checked (readCarouselCopy): the same number of slides as
// items, lengths that fit a card, each slide sharing words with its own item. Anything off — or no
// answer in time — and the old verbatim slides are used, so the button never fails because of this.

import { gatewayGenerate } from '../lib/ai-gateway';
import { MAX_HEADLINE_CHARS, MAX_SUBLINE_CHARS } from '../lib/brand-card';
import { captionListItems, fixCaptionListCount, type CarouselSlideTexts } from './top-lists';

export interface CarouselSlide { headline: string; subline?: string }
export interface CarouselCopy { slides: CarouselSlide[]; written: boolean }

/** Every carousel format takes at most 20 slides. */
const MAX_SLIDES = 20;
const ITEM_HEADLINE_MAX = 60;
/** What the model is asked for; a little over is trimmed (fitLine), only far over is refused. */
const SUBLINE_MAX = 140;
const CLOSE_MAX = 90;

/** The model's instructions. Pure. */
export function carouselCopyPrompt(caption: string, itemCount: number): { system: string; user: string } {
    return {
        system: [
            'You turn a social media caption that holds a numbered list into the words for a swipeable carousel (Instagram, LinkedIn). The cover slide is the caption\'s opening line and is already done; you write the rest.',
            'Write it as a designer would lay out a carousel, not by cutting the caption into pieces:',
            `- "slides": EXACTLY ${itemCount} entries, one per numbered item, in order. Each has "headline" (at most ${ITEM_HEADLINE_MAX} characters: the point itself, punchy, no number — numbers are added for you) and "subline" (at most ${SUBLINE_MAX} characters: why it matters, in plain words, from what that item says).`,
            `- "close": a last slide in at most ${CLOSE_MAX} characters with the caption's call to action (what to do next), or "" if the caption has none.`,
            'Use ONLY what the caption says: the same facts, offer and promises, in the writer\'s voice (British English, same person — "I", "we" or "you" as they wrote it). Never add a fact, number, price, claim, emoji or hashtag that is not in the caption. Each slide must read on its own.',
            'Reply with JSON only: {"slides": [{"headline": "...", "subline": "..."}], "close": "..."}',
        ].join('\n'),
        user: `The caption (${itemCount} numbered items):\n\n${caption.slice(0, 4000)}`,
    };
}

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/**
 * A line cut to fit `max`: whole sentences when they fit, else at a word with an ellipsis. Null when it is
 * so far over (more than half again) that the model ignored the brief. Pure.
 */
function fitLine(t: string, max: number): string | null {
    if (t.length <= max) return t;
    if (t.length > max * 1.5) return null;
    const sentences = t.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [];
    let out = '';
    for (const x of sentences) { if ((out + x).trim().length > max) break; out += x; }
    if (out.trim().length >= max * 0.5) return out.trim();
    const cut = t.slice(0, max - 1);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[\s,;:–—-]+$/, '')}…`;
}

const words = (t: string) => new Set((t.toLowerCase().match(/[a-zÀ-ɏ']{4,}/g) ?? []).map((w) => w.replace(/'s$/, '')));

/**
 * The model's reply as slides, or null when it can't be trusted: not JSON, the wrong number of item
 * slides, a line too long for a card, or an item slide sharing no word with its own item (a sign it
 * wrote about something else). Numbers each item slide "1. …". Pure.
 */
export function readCarouselCopy(text: string, items: string[], cover: string): CarouselSlide[] | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let raw: { slides?: unknown; close?: unknown };
    try { raw = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
    // The cover stays the caption's own opening line with its count corrected (carouselSlideTexts), so it
    // matches the LinkedIn document title (linkedInDocumentTitle) and the real number of items (review of #1070).
    if (!cover) return null;
    if (!Array.isArray(raw.slides) || raw.slides.length !== items.length) return null;
    const out: CarouselSlide[] = [{ headline: cover }];
    for (let i = 0; i < items.length; i++) {
        const s = raw.slides[i] as { headline?: unknown; subline?: unknown } | null;
        const headline = fitLine(clean(s?.headline).replace(/^\s*(?:#|no\.?\s*)?\d{1,2}[.):]?\s+/i, ''), ITEM_HEADLINE_MAX);
        const subline = fitLine(clean(s?.subline), Math.min(MAX_SUBLINE_CHARS, SUBLINE_MAX + 20));
        if (!headline || subline === null) return null;
        const own = words(items[i]);
        if (![...words(`${headline} ${subline}`)].some((w) => own.has(w))) return null;
        out.push({ headline: `${i + 1}. ${headline}`, ...(subline ? { subline } : {}) });
    }
    const close = fitLine(clean(raw.close), CLOSE_MAX);
    if (close === null) return null;
    if (close && out.length < MAX_SLIDES) out.push({ headline: close });
    return out.every((s) => s.headline.length <= MAX_HEADLINE_CHARS) ? out : null;
}

/** The old slides: the cover and each item's first sentence (carouselSlideTexts). Pure. */
export function verbatimSlides(texts: CarouselSlideTexts): CarouselSlide[] {
    return [texts.cover, ...texts.items].map((headline) => ({ headline }));
}

/** The model call, replaceable in tests. */
type Generate = (req: Parameters<typeof gatewayGenerate>[0]) => Promise<{ text: string }>;

/**
 * The carousel's slides, written by the model from the caption, else the verbatim ones. Never throws.
 * `deadlineMs` is a HARD cap (review of #1070): the gateway's deadline is per attempt and the SDK retries,
 * so a slow model could pass the 26 s synchronous limit; the call is raced against a timer instead.
 */
export async function writeCarouselCopy(
    caption: string,
    texts: CarouselSlideTexts,
    usage: { workspaceId: number; userId: number; assistantId: number | null },
    deadlineMs = 12_000,
    generate: Generate = gatewayGenerate,
): Promise<CarouselCopy> {
    const fallback = { slides: verbatimSlides(texts), written: false };
    const fixed = fixCaptionListCount(caption);
    const items = captionListItems(fixed).slice(0, MAX_SLIDES - 2);
    if (items.length !== texts.items.length) return fallback;
    try {
        const p = carouselCopyPrompt(fixed, items.length);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), deadlineMs); });
        const call = generate({
            system: p.system, messages: [{ role: 'user', content: p.user }], maxTokens: 1500, deadlineMs,
            usage: { workspaceId: usage.workspaceId, userId: usage.userId, assistantId: usage.assistantId },
        });
        call.catch(() => undefined);   // a late failure after the timer won must not surface as unhandled
        const gw = await Promise.race([call, timeout]).finally(() => clearTimeout(timer));
        if (!gw) { console.warn(`[carousel-copy] no answer within ${deadlineMs} ms; using the caption's own lines`); return fallback; }
        const slides = readCarouselCopy(gw.text || '', items, texts.cover);
        if (!slides) console.warn('[carousel-copy] reply failed the checks; using the caption\'s own lines');
        return slides ? { slides, written: true } : fallback;
    } catch (err) {
        console.warn('[carousel-copy] model call failed; using the caption\'s own lines', err instanceof Error ? err.message : err);
        return fallback;
    }
}
