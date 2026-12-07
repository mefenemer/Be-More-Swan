// tests/repro-issue-128.test.ts
//
// Prod issue #128 (2026-12-04, raised by the owner): "When creating a carousel using the Social Media
// assistant chat, it crudely split my request and wording across a number of pages rather than
// understand the requirement and genuinely creating the best and most appropriate slide with the right
// content."
//
// The carousels made on prod (org 40, post 5933, assets 2789–2800, 27 Nov) were the caption's numbered
// items cut to their first sentence, with no AI involved (top-lists.ts carouselSlideTexts):
//   cover "3 things working with a nurse coach gives you in the months before your retirement date."
//   "1. A set time that belongs to you."   "2. A steady thinking partner."   "3. Space to finally ask …"
// Each item's reason was dropped, and so were the caption's hook and its call to action.
//
// The fix (src/utils/carousel-copy.ts): the model writes the carousel as a carousel — a hook cover, one
// slide per item with a headline AND a supporting line from that item's own words, a closing slide with
// the call to action — checked against the caption, with the old slides as the fallback. Brand cards
// gain a supporting line (brand-card.ts `subline`), kept in render_params so a re-edit keeps it.
//
// Run:  npx tsx tests/repro-issue-128.test.ts

import assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { captionAfterList, carouselSlideTexts } from '../src/utils/top-lists';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// Post 5933's caption on prod, as the last carousel was made from it.
const caption = `3 things working with a nurse coach gives you in the months before your retirement date.

Those months are a gift. Your routine still holds. So you can choose what to keep and what to let go before everything stops.

1. A set time that belongs to you. It's protected on the calendar, so what you start thinking about in one session doesn't fade the minute work gets busy again. Week to week, it keeps you moving.

2. A steady thinking partner. Someone who listens, notices what you keep circling back to, and helps you hear the answers that have been in there all along.

3. Space to finally ask the questions you've been avoiding. Who am I without the title? What do I want my days to feel like? What moves to the top now?

No "shoulds." No "have tos." Just you, choosing again. That's where women find their power.

What's been waiting at the bottom of your list? Book a Top of the List Session to discover what matters most and choose what moves to the top - link in bio!`;

const items = ['A set time that belongs to you. It\'s protected on the calendar, so what you start thinking about in one session doesn\'t fade the minute work gets busy again. Week to week, it keeps you moving.',
    'A steady thinking partner. Someone who listens, notices what you keep circling back to, and helps you hear the answers that have been in there all along.',
    'Space to finally ask the questions you\'ve been avoiding. Who am I without the title? What do I want my days to feel like? What moves to the top now?'];

// A reply of the kind the prompt asks for.
const goodReply = JSON.stringify({
    cover: '3 things a nurse coach gives you before your retirement date',
    slides: [
        { headline: 'A set time that belongs to you', subline: 'Protected on the calendar, so what you start in one session doesn\'t fade when work gets busy.' },
        { headline: 'A steady thinking partner', subline: 'Someone who listens and helps you hear the answers that have been there all along.' },
        { headline: 'Space for the questions you\'ve avoided', subline: 'Who am I without the title? What do I want my days to feel like?' },
    ],
    close: 'Book a Top of the List Session — link in bio',
});

const COVER = carouselSlideTexts(caption)!.cover;

const modPath = new URL('../src/utils/carousel-copy.ts', import.meta.url);

(async () => {
    await check('the slides carry each item\'s reason, a hook cover and the call to action', async () => {
        assert.ok(existsSync(modPath), 'no carousel-copy.ts: the slides are still each item\'s first sentence, nothing else');
        const { readCarouselCopy } = await import('../src/utils/carousel-copy');
        const slides = readCarouselCopy(goodReply, items, COVER, captionAfterList(caption));
        assert.ok(slides, 'a good reply was refused');
        assert.strictEqual(slides!.length, 5, 'cover + 3 items + close');
        assert.strictEqual(slides![1].headline, '1. A set time that belongs to you');
        // The cover stays the caption's opening line, so it matches LinkedIn's document title (review of #1070).
        assert.strictEqual(slides![0].headline, COVER);
        assert.match(slides![1].subline ?? '', /calendar/);
        assert.match(slides![4].headline, /Top of the List Session/);
    });

    await check('a reply that can\'t be trusted falls back (wrong count, off-topic slide, not JSON)', async () => {
        assert.ok(existsSync(modPath), 'carousel-copy.ts missing');
        const { readCarouselCopy } = await import('../src/utils/carousel-copy');
        const two = JSON.parse(goodReply); two.slides = two.slides.slice(0, 2);
        assert.strictEqual(readCarouselCopy(JSON.stringify(two), items, COVER), null);
        const off = JSON.parse(goodReply); off.slides[1] = { headline: 'Buy our premium bundle', subline: 'Half price today only.' };
        assert.strictEqual(readCarouselCopy(JSON.stringify(off), items, COVER), null);
        assert.strictEqual(readCarouselCopy('Sorry, I cannot help.', items, COVER), null);
    });

    await check('a supporting line a little over the limit is trimmed, not a reason to fall back (real reply, 5 Dec)', async () => {
        assert.ok(existsSync(modPath), 'carousel-copy.ts missing');
        const { readCarouselCopy } = await import('../src/utils/carousel-copy');
        const long = JSON.parse(goodReply);
        long.slides[1].subline = 'Someone who listens, notices what you keep circling back to, and helps you hear the answers that have been in there all along, week after week.';
        assert.ok(long.slides[1].subline.length > 140);
        const slides = readCarouselCopy(JSON.stringify(long), items, COVER);
        assert.ok(slides, 'a slightly long line threw away the whole written carousel');
        assert.ok((slides![2].subline ?? '').length <= 160);
    });

    await check('a model that never answers falls back within the deadline (review of #1070)', async () => {
        assert.ok(existsSync(modPath), 'carousel-copy.ts missing');
        const { writeCarouselCopy } = await import('../src/utils/carousel-copy');
        const texts = carouselSlideTexts(caption)!;
        const t0 = Date.now();
        const copy = await writeCarouselCopy(caption, texts, { workspaceId: 1, userId: 1, assistantId: null }, 200, () => new Promise(() => undefined));
        assert.strictEqual(copy.written, false);
        assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
        const ok = await writeCarouselCopy(caption, texts, { workspaceId: 1, userId: 1, assistantId: null }, 200, async () => ({ text: goodReply }));
        assert.strictEqual(ok.written, true);
    });

    await check('the fallback is the old slides exactly, so the button never fails because of the model', async () => {
        assert.ok(existsSync(modPath), 'carousel-copy.ts missing');
        const { verbatimSlides } = await import('../src/utils/carousel-copy');
        const texts = carouselSlideTexts(caption)!;
        assert.deepStrictEqual(verbatimSlides(texts).map((s) => s.headline), [texts.cover, ...texts.items]);
    });

    await check('make-carousel writes the slides with the model and draws each supporting line', () => {
        const src = readFileSync(new URL('../netlify/functions/make-carousel.ts', import.meta.url), 'utf8');
        assert.ok(src.includes('writeCarouselCopy('), 'make-carousel still draws the caption\'s first sentences');
        assert.ok(/subline: slidesToDraw\[i\]\.subline/.test(src), 'the supporting line is not drawn');
    });

    await check('a brand card draws a supporting line and keeps it for re-edits', async () => {
        const { renderBrandCard } = await import('../src/lib/brand-card');
        const { DEFAULT_BRAND_KIT } = await import('../src/utils/brand-kit');
        const kit = DEFAULT_BRAND_KIT;
        const card = await renderBrandCard({ headline: '1. A set time that belongs to you', subline: 'Protected on the calendar, so it doesn\'t fade.', kit, aspectRatio: '4:5' } as never) as { subline?: string; png: Buffer };
        assert.strictEqual(card.subline, 'Protected on the calendar, so it doesn\'t fade.', 'renderBrandCard has no supporting line');
        assert.ok(card.png.length > 1000);
        const edit = readFileSync(new URL('../netlify/functions/edit-brand-card.ts', import.meta.url), 'utf8');
        assert.ok(edit.includes('String(stored.subline ?? \'\')'), 'editing a slide would drop its supporting line');
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
