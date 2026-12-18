// tests/carousel-slides-fr89-91.test.ts
// FR#89 — "let me remove the CTA slide from a carousel": "Make it a carousel" can end on the last numbered
// point (closingSlide: false, editor tick box and chat card), and the chat can take any slide off.
// FR#91 — "let the assistant edit carousel slide wording from chat": one card with the WHOLE new slide
// list rewords every text slide at once, removes, moves and adds text slides, on the user's click; the
// editor's "+ Text" adds a text slide through the same server action (edit-carousel-slides.ts).
//
// What could quietly regress:
//   · a card numbering slides the user can't see, or pressed after the slides changed and landing on others
//   · a photo slide "reworded" (it has no words to change)
//   · the closing slide appearing although the user asked to end on the last point
//   · the editor, the chat card or the chat's carousel action unwired from the one endpoint each
//
// Run:  npx tsx tests/carousel-slides-fr89-91.test.ts

import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '');

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { process.exitCode = 1; console.log(`  ✗ ${name}\n    ${err instanceof Error ? err.message : err}`); }
}

// The post as the chat would see it: a cover, two numbered text slides, a closing CTA slide, and a photo.
const CURRENT = [
    { assetId: 101, kind: 'card' as const, headline: '3 reasons to book a session', subline: null },
    { assetId: 102, kind: 'card' as const, headline: '1. A set time', subline: 'It is protected.' },
    { assetId: 103, kind: 'card' as const, headline: '2. A thinking partner', subline: 'Someone who listens.' },
    { assetId: 104, kind: 'card' as const, headline: 'Book now — link in bio', subline: null },
    { assetId: 105, kind: 'image' as const },
];

(async () => {
    // Loaded inside so a missing module is a FAILED check (the proof's "before"), not a crash.
    const mod = await import('../src/utils/carousel-slides').catch(() => null);
    const copy = await import('../src/utils/carousel-copy');
    const { postActionFromUiElement } = await import('../src/utils/chat-post-action');
    const need = () => { if (!mod) throw new Error('src/utils/carousel-slides.ts does not exist'); return mod; };

    console.log('\nFR#89 — end on the last numbered point');
    await check('the slide writer leaves the closing slide off when asked, and keeps it otherwise', () => {
        const items = ['A set time that belongs to you.', 'A steady thinking partner who listens.'];
        const reply = JSON.stringify({ slides: [{ headline: 'A set time that belongs to you', subline: '' }, { headline: 'A steady thinking partner', subline: 'Someone who listens.' }], close: 'Book a session — link in bio' });
        const after = 'Book a session - link in bio!';
        const kept = copy.readCarouselCopy(reply, items, '2 things you get', after);
        const without = (copy.readCarouselCopy as (...a: unknown[]) => ReturnType<typeof copy.readCarouselCopy>)(reply, items, '2 things you get', after, false);
        assert.strictEqual(kept?.length, 4, 'the usual carousel has its closing slide');
        assert.strictEqual(without?.length, 3, 'closing false: cover + items only');
        assert.match(without![2].headline, /^2\. /, 'it ends on the last numbered point');
    });
    await check('make-carousel takes closingSlide: false and passes it to the slide writer', () => {
        const src = read('netlify/functions/make-carousel.ts');
        assert.ok(src.includes('const closing = body.closingSlide !== false;'), 'the request never reads closingSlide');
        assert.ok(src.includes('{ closing })'), 'the writer is never told');
    });
    await check('the chat\'s carousel action carries closingSlide: false onto its card and to the endpoint', () => {
        const req = postActionFromUiElement({ type: 'post_action_proposal', action: 'carousel', postId: 6042, closingSlide: false }) as { closingSlide?: boolean } | null;
        assert.strictEqual(req?.closingSlide, false);
        const usual = postActionFromUiElement({ type: 'post_action_proposal', action: 'carousel', postId: 6042 }) as { closingSlide?: boolean } | null;
        assert.strictEqual(usual?.closingSlide, undefined, 'absent stays the usual carousel');
        const other = postActionFromUiElement({ type: 'post_action_proposal', action: 'approve', postId: 6042, closingSlide: false }) as { closingSlide?: boolean } | null;
        assert.strictEqual(other?.closingSlide, undefined, 'only a carousel has a closing slide');
        assert.ok(read('src/utils/chat-post-action.ts').includes("...(req.action === 'carousel' && req.closingSlide === false ? { closingSlide: false } : {})"), 'the card never shows it');
        assert.ok(read('src/components/disruptive-ui-registry.js').includes("closingSlide: ui.closingSlide === false ? false : undefined"), 'the card press drops it');
        assert.ok(read('src/components/chat-session.js').includes("postActionCall('make-carousel', { postId: d.postId, ...(d.closingSlide === false ? { closingSlide: false } : {}) })"), 'the endpoint never gets it');
        assert.ok(read('netlify/functions/chat-orchestrator.ts').includes('"closingSlide": false'), 'the chat is never told it can ask');
    });
    await check('the editor offers "End on the last point" beside Make it a carousel and sends it', () => {
        const ws = read('workspace.html');
        assert.ok(ws.includes('id="pce-carousel-no-closing"'), 'no tick box');
        assert.ok(ws.includes("_pceEl('pce-carousel-no-closing')?.checked) ? { closingSlide: false } : {}"), 'the tick box is never sent');
    });

    console.log('\nFR#91 — the whole slide list from the chat');
    await check('the chat\'s card shape: slide numbers, new words, new slides; a broken one is no card', () => {
        const m = need();
        const req = m.carouselSlidesRequestFromUiElement({ type: 'carousel_slides', postId: '#6042', slides: [{ slide: 1 }, { slide: 2, headline: ' 1. A set time,  every week ' }, { headline: 'New slide' }], summary: 'Sharper words.' });
        assert.deepStrictEqual(req, { postId: 6042, slides: [{ slide: 1 }, { slide: 2, headline: '1. A set time, every week' }, { headline: 'New slide' }], summary: 'Sharper words.' });
        assert.strictEqual(m.carouselSlidesRequestFromUiElement({ type: 'carousel_slides', postId: 1, slides: [{ subline: 'no words' }] }), null, 'a new slide needs words');
        assert.strictEqual(m.carouselSlidesRequestFromUiElement({ type: 'carousel_slides', postId: 1, slides: [] }), null);
        assert.strictEqual(m.carouselSlidesRequestFromUiElement({ type: 'carousel_slides', postId: 1, slides: [{ slide: 0 }] }), null);
        assert.strictEqual(m.carouselSlidesRequestFromUiElement({ type: 'carousel_slides', postId: 1, slides: [{ slide: 1, headline: '  ' }] }), null, 'never reworded to nothing');
    });
    await check('FR#89 from the chat: leaving the CTA slide out takes it off', () => {
        const m = need();
        const card = m.resolveCarouselSlidesCard(CURRENT, { postId: 6042, slides: [{ slide: 1 }, { slide: 2 }, { slide: 3 }, { slide: 5 }], summary: null });
        assert.strictEqual(card.blocked, null);
        assert.deepStrictEqual(card.removed, [{ was: 4, kind: 'card', headline: 'Book now — link in bio' }]);
        assert.deepStrictEqual(m.slideEditEntriesFromCard(card), [{ assetId: 101 }, { assetId: 102 }, { assetId: 103 }, { assetId: 105 }]);
    });
    await check('reword every text slide at once, add one, move the photo: by asset id, before → after', () => {
        const m = need();
        const card = m.resolveCarouselSlidesCard(CURRENT, { postId: 6042, slides: [
            { slide: 1, headline: 'Why a protected hour changes your week' },
            { slide: 5 },
            { slide: 2, headline: '1. One hour a week that is yours', subline: 'On the calendar, so it never fades.' },
            { slide: 3, subline: 'Someone who helps you hear your own answers.' },
            { headline: 'Ready when you are', subline: 'Book a session — link in bio' },
        ], summary: 'Less vague.' });
        assert.strictEqual(card.blocked, null);
        assert.deepStrictEqual(card.slides.map((r) => r.assetId ?? 'new'), [101, 105, 102, 103, 'new']);
        assert.deepStrictEqual(card.slides[0].before, { headline: '3 reasons to book a session', subline: null });
        assert.strictEqual(card.slides[3].headline, '2. A thinking partner', 'a subline-only change keeps the headline');
        assert.deepStrictEqual(card.removed.map((r) => r.was), [4]);
        assert.deepStrictEqual(m.slideEditEntriesFromCard(card)[4], { headline: 'Ready when you are', subline: 'Book a session — link in bio' });
    });
    await check('refused, with the reason on the card: a photo reworded, a slide that isn\'t there, no change, not a carousel', () => {
        const m = need();
        assert.match(m.resolveCarouselSlidesCard(CURRENT, { postId: 1, slides: [{ slide: 5, headline: 'Words' }], summary: null }).blocked || '', /photo/);
        assert.match(m.resolveCarouselSlidesCard(CURRENT, { postId: 1, slides: [{ slide: 9 }], summary: null }).blocked || '', /no slide 9/);
        assert.match(m.resolveCarouselSlidesCard(CURRENT, { postId: 1, slides: [1, 2, 3, 4, 5].map((slide) => ({ slide })), summary: null }).blocked || '', /nothing to change/);
        assert.match(m.resolveCarouselSlidesCard(CURRENT.slice(0, 1), { postId: 1, slides: [{ slide: 1 }], summary: null }).blocked || '', /isn’t a carousel/);
    });
    await check('the server refuses a list made for slides the post no longer has (never half-applied)', () => {
        const m = need();
        assert.match(m.checkSlideEdit(CURRENT, [{ assetId: 999 }]) || '', /changed since/);
        assert.match(m.checkSlideEdit(CURRENT, [{ assetId: 105, headline: 'x' }]) || '', /Only text slides/);
        assert.match(m.checkSlideEdit(CURRENT, [{ assetId: 101 }, { assetId: 101 }]) || '', /twice/);
        assert.match(m.checkSlideEdit(CURRENT, []) || '', /at least one slide/);
        assert.strictEqual(m.checkSlideEdit(CURRENT, [{ assetId: 102 }, { headline: 'New' }]), null);
    });
    await check('review of #1095: a card used once, or made before the slides changed, can\'t be applied again', () => {
        const m = need();
        const card = m.resolveCarouselSlidesCard(CURRENT, { postId: 6042, slides: [{ slide: 1 }, { slide: 2 }, { headline: 'New' }], summary: null });
        assert.deepStrictEqual(card.basedOn, [101, 102, 103, 104, 105], 'the card never records what it was made from');
        // After the first press the post has [101, 102, NEW]; the same card pressed again is refused.
        const after = [CURRENT[0], CURRENT[1], { assetId: 200, kind: 'card' as const, headline: 'New', subline: null }];
        assert.match(m.checkSlideEdit(after, m.slideEditEntriesFromCard(card).filter((e) => e.assetId === undefined || after.some((s) => s.assetId === e.assetId)), { basedOn: card.basedOn }) || '', /changed since/);
        assert.strictEqual(m.checkSlideEdit(CURRENT, m.slideEditEntriesFromCard(card), { basedOn: card.basedOn }), null);
        const fn = read('netlify/functions/edit-carousel-slides.ts');
        assert.ok(fn.includes('basedOn, library,'), 'the endpoint ignores basedOn');
        assert.ok(read('src/components/disruptive-ui-registry.js').includes('{ basedOn: ui.basedOn }'), 'the card never sends it');
        assert.ok(read('workspace.html').includes('body: JSON.stringify({ postId, slides, basedOn: ids })'), 'the editor never sends it');
    });
    await check('review of #1095: the format\'s own slide limit, not only 20 (an X post takes 4)', () => {
        const m = need();
        const four = CURRENT.slice(0, 4);
        const card = m.resolveCarouselSlidesCard(four, { postId: 1, slides: [{ slide: 1 }, { slide: 2 }, { slide: 3 }, { slide: 4 }, { headline: 'Fifth' }], summary: null }, 4);
        assert.match(card.blocked || '', /at most 4 slides/);
        assert.ok(read('netlify/functions/edit-carousel-slides.ts').includes('const spec = postFormatSpec(post.formatKey);') && read('netlify/functions/edit-carousel-slides.ts').includes('maxSlides: spec?.maxItems'));
        assert.ok(read('netlify/functions/chat-orchestrator.ts').includes('const targetFormat = postFormatSpec(targetRow?.formatKey);') && read('netlify/functions/chat-orchestrator.ts').includes('targetFormat?.maxItems, { library'));
    });
    await check('review of #1095: a bad list beside an open post isn\'t answered with "open the post"', () => {
        assert.ok(read('netlify/functions/chat-orchestrator.ts').includes("I couldn\\'t set that up as a change to the slides"));
    });
    await check('the chat is shown the slides, numbered, with their words', () => {
        const m = need();
        const lines = m.describeSlides(CURRENT);
        assert.strictEqual(lines[1], '2. text slide: “1. A set time” / smaller line: “It is protected.”');
        assert.match(lines[4], /^5\. a photo/);
        const chat = read('netlify/functions/chat-orchestrator.ts');
        assert.ok(chat.includes('slides: showSlides ? describeSlides(targetSlides) : []'), 'the open post\'s slides never reach the prompt');
        assert.ok(chat.includes('carouselSlidesPromptLines(target),'), 'the slides block is not part of the open-post block');
        assert.ok(chat.includes('"type": "carousel_slides"'), 'the card is never described');
    });
    await check('the orchestrator rebuilds the card against the open post, and only beside an open post', () => {
        const chat = read('netlify/functions/chat-orchestrator.ts');
        assert.ok(chat.includes('? resolveCarouselSlidesCard(targetSlides, slidesReq,'), 'the card is stored as the model wrote it');
        assert.ok(chat.includes("route === ROUTES.social_media_manager && draftTarget ? carouselSlidesRequestFromUiElement(uiElement) : null"));
        assert.ok(chat.includes('(!!slidesCard && uiElement === slidesCard)'), 'the reply beside the card can claim the change');
        assert.ok(chat.includes('!postPartCard && !slidesCard && !profileCard'), 'the unsaved-draft guard replaces the reply beside the card');
    });
    await check('one server action: the chat card and the editor\'s "+ Text" both call edit-carousel-slides', () => {
        const fn = read('netlify/functions/edit-carousel-slides.ts');
        assert.ok(fn, 'netlify/functions/edit-carousel-slides.ts does not exist');
        assert.ok(fn.includes('const problem = checkSlideEdit(current, entries,'), 'the endpoint does not check the list');
        assert.ok(fn.includes('await writePostSlides(db, targetIds, newIds);'), 'slides not written through the one slide writer');
        assert.ok(fn.includes('isMediaEditable(post.status)'), 'a post that has gone out could be changed');
        assert.ok(fn.indexOf('mapWithConcurrency(rewords') < fn.indexOf('await writePostSlides('), 'renders must finish before anything is written');
        assert.match(read('netlify.toml'), /\[functions\.edit-carousel-slides\]\s+timeout = 26/);
        const reg = read('src/components/disruptive-ui-registry.js');
        assert.ok(reg.includes("register('carousel_slides', renderCarouselSlidesCard);"), 'the card is never drawn');
        assert.ok(reg.includes("fetch('/.netlify/functions/edit-carousel-slides'"), 'the card press goes nowhere');
        const ws = read('workspace.html');
        assert.ok(ws.includes('onclick="_pceOpenTextSlide()"') && ws.includes("fetch('/.netlify/functions/edit-carousel-slides'"), 'the editor has no "+ Text" on the same action');
        assert.ok(ws.includes("'carousel', 'carousel_slides'].includes(d.action)"), 'the open editor keeps showing the old slides after the card');
    });
    await check('the capabilities page lists the card', () => {
        assert.ok(read('src/utils/assistant-chat-capabilities.ts').includes('carousel_slides:'));
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
