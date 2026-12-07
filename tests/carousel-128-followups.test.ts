// tests/carousel-128-followups.test.ts
//
// The four notes left by the review of PR #1070 (prod #128, "Make it a carousel"):
//   1. the closing slide must be the caption's own call to action — else it is left off, the rest kept;
//   2. a model call the 12 s timer gave up on still costs money: its usage row must still be written;
//   3. a 15–20 item list after a slow model answer must stay well inside the 26 s synchronous limit;
//   4. a slide's smaller line can be changed in the card editor, and from the chat (GUI + chat parity).
//
// Run:  npx tsx tests/carousel-128-followups.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { captionAfterList, carouselSlideTexts } from '../src/utils/top-lists';
import {
    readCarouselCopy, writeCarouselCopy, carouselCopyDeadlineMs, mapWithConcurrency, settlesWithin,
    CARD_RENDER_CONCURRENCY, CARD_WAVE_BUDGET_MS, CAROUSEL_RETURN_BY_MS,
} from '../src/utils/carousel-copy';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

const caption = `3 things a nurse coach gives you before your retirement date.

1. A set time that belongs to you. It's protected on the calendar, so it doesn't fade.
2. A steady thinking partner. Someone who listens and helps you hear your own answers.
3. Space to ask the questions you've avoided. Who am I without the title?

What's been waiting at the bottom of your list? Book a Top of the List Session - link in bio!`;
const items = [
    'A set time that belongs to you. It\'s protected on the calendar, so it doesn\'t fade.',
    'A steady thinking partner. Someone who listens and helps you hear your own answers.',
    'Space to ask the questions you\'ve avoided. Who am I without the title?',
];
const COVER = carouselSlideTexts(caption)!.cover;
const AFTER = captionAfterList(caption);
const reply = (close: string) => JSON.stringify({
    slides: [
        { headline: 'A set time that belongs to you', subline: 'Protected on the calendar, so it doesn\'t fade.' },
        { headline: 'A steady thinking partner', subline: 'Someone who listens and helps you hear your own answers.' },
        { headline: 'Space for the questions you\'ve avoided', subline: 'Who am I without the title?' },
    ],
    close,
});
const usage = { workspaceId: 1, userId: 1, assistantId: null };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
    console.log('\n1. the closing slide is the caption\'s call to action');
    await check('captionAfterList is what follows the numbered list', () => {
        assert.match(AFTER, /^What's been waiting/);
        assert.match(AFTER, /link in bio!$/);
        assert.strictEqual(captionAfterList('1. one\n2. two'), '');
        assert.strictEqual(captionAfterList('No list here.'), '');
    });
    await check('a close that carries the caption\'s call to action is kept', () => {
        const s = readCarouselCopy(reply('Book a Top of the List Session — link in bio'), items, COVER, AFTER);
        assert.strictEqual(s?.length, 5);
        assert.match(s![4].headline, /Top of the List Session/);
    });
    await check('a close the caption never asked for is left off, and the written slides are kept', () => {
        const s = readCarouselCopy(reply('Follow us for daily wellness tips and offers'), items, COVER, AFTER);
        assert.ok(s, 'an invented close threw away the whole written carousel');
        assert.strictEqual(s!.length, 4, 'cover + 3 items, no close');
        assert.match(s![3].headline, /^3\. /);
    });
    await check('common words alone ("your", "with") do not make a close the caption\'s own', () => {
        const s = readCarouselCopy(reply('Share this with your friends'), items, COVER, AFTER);
        assert.strictEqual(s?.length, 4);
    });
    await check('a caption with nothing after its list gets no close slide', () => {
        const s = readCarouselCopy(reply('Book a Top of the List Session'), items, COVER, '');
        assert.strictEqual(s?.length, 4);
    });
    await check('a far-too-long close is dropped, not a reason to fall back', () => {
        const s = readCarouselCopy(reply('Book a session '.repeat(20)), items, COVER, AFTER);
        assert.strictEqual(s?.length, 4);
    });
    await check('writeCarouselCopy checks the close against the caption\'s own call to action', async () => {
        const texts = carouselSlideTexts(caption)!;
        const kept = await writeCarouselCopy(caption, texts, usage, 500, async () => ({ text: reply('Book a Top of the List Session — link in bio') }));
        assert.strictEqual(kept.slides.length, 5);
        const dropped = await writeCarouselCopy(caption, texts, usage, 500, async () => ({ text: reply('Subscribe for weekly newsletters') }));
        assert.strictEqual(dropped.written, true);
        assert.strictEqual(dropped.slides.length, 4);
    });

    console.log('\n2. a timed-out call\'s cost is still recorded');
    await check('the timer wins, but `settled` waits for the late call — whose usage row is written before it resolves', async () => {
        const texts = carouselSlideTexts(caption)!;
        let recorded = false;
        // As gatewayGenerate does: the call resolves only AFTER recordUsage has been awaited.
        const lateGateway = async () => { await sleep(150); recorded = true; return { text: reply('') }; };
        const t0 = Date.now();
        const copy = await writeCarouselCopy(caption, texts, usage, 40, lateGateway);
        assert.strictEqual(copy.written, false, 'the timer should have won');
        assert.ok(Date.now() - t0 < 120, 'the fallback should not wait for the late call');
        assert.strictEqual(recorded, false);
        assert.strictEqual(await settlesWithin(copy.settled, 2000), true);
        assert.strictEqual(recorded, true, 'settled resolved before the late call recorded its usage');
    });
    await check('a late call that fails still settles, and never rejects', async () => {
        const texts = carouselSlideTexts(caption)!;
        const copy = await writeCarouselCopy(caption, texts, usage, 20, async () => { await sleep(60); throw new Error('boom'); });
        assert.strictEqual(await settlesWithin(copy.settled, 1000), true);
    });
    await check('settlesWithin gives up at its bound', async () => {
        assert.strictEqual(await settlesWithin(new Promise(() => undefined), 30), false);
        assert.strictEqual(await settlesWithin(Promise.resolve(), 0), false);
    });
    await check('gatewayGenerate awaits recordUsage before it resolves (so `settled` = cost written)', () => {
        const gw = read('../src/lib/ai-gateway.ts');
        const fn = gw.slice(gw.indexOf('export async function gatewayGenerate('), gw.indexOf('async function recordUsage('));
        const rec = fn.indexOf('await recordUsage(');
        assert.ok(rec > 0, 'gatewayGenerate no longer awaits recordUsage');
        assert.ok(rec < fn.indexOf('return {'), 'the usage row is written after the call resolves');
    });
    await check('make-carousel waits (bounded) for the late call before EVERY return after the model call', () => {
        const src = read('../netlify/functions/make-carousel.ts');
        const after = src.slice(src.indexOf('writeCarouselCopy(String('));
        const returns = after.split('return json(').length - 1;
        const waits = after.split('await waitForLateModelCost(copy.settled, startedAt);').length - 1;
        assert.ok(returns >= 2);
        assert.strictEqual(waits, returns, 'a return after the model call skips the wait for its cost');
        assert.ok(src.includes('settlesWithin(settled, CAROUSEL_RETURN_BY_MS - (Date.now() - startedAt))'));
    });

    console.log('\n3. long lists stay well inside 26 s');
    await check('the model deadline shrinks with the slide count, between 5 and 12 s', () => {
        assert.strictEqual(carouselCopyDeadlineMs(5), 12_000);
        assert.ok(carouselCopyDeadlineMs(17) < 12_000, '15 items (17 slides) still get the full 12 s');
        assert.strictEqual(carouselCopyDeadlineMs(20), 8_000);
        for (let n = 1; n <= 40; n++) {
            const d = carouselCopyDeadlineMs(n);
            assert.ok(d >= 5_000 && d <= 12_000, `${n} slides → ${d} ms`);
        }
    });
    await check('worst case — the slowest model answer, then every card wave at its budget — is under 22 s', () => {
        const PRE_MS = 1_500;      // auth, the post and group reads, the task check
        const WRITES_MS = 1_500;   // the slide writes, the task record, the signed URLs
        for (let slides = 4; slides <= 20; slides++) {
            const waves = Math.ceil(slides / CARD_RENDER_CONCURRENCY);
            const total = PRE_MS + carouselCopyDeadlineMs(slides) + waves * CARD_WAVE_BUDGET_MS + WRITES_MS;
            assert.ok(total <= CAROUSEL_RETURN_BY_MS, `${slides} slides: ${total} ms`);
            assert.ok(total < 26_000 - 4_000, `${slides} slides leave under 4 s of headroom (${total} ms)`);
        }
    });
    await check('mapWithConcurrency keeps order, never runs more than the limit, and is parallel', async () => {
        let running = 0, peak = 0;
        const t0 = Date.now();
        const out = await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 4, async (n) => {
            running++; peak = Math.max(peak, running);
            await sleep(30);
            running--;
            return n * 2;
        });
        assert.deepStrictEqual(out, Array.from({ length: 20 }, (_, i) => i * 2));
        assert.strictEqual(peak, 4);
        const took = Date.now() - t0;
        assert.ok(took < 20 * 30 * 0.6, `20 renders of 30 ms took ${took} ms — still one by one`);
    });
    await check('mapWithConcurrency rejects on a failure and starts no more work', async () => {
        let started = 0;
        await assert.rejects(mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 2, async (n) => {
            started++;
            await sleep(5);
            if (n === 1) throw new Error('render failed');
            return n;
        }), /render failed/);
        assert.ok(started < 20, `kept starting renders after a failure (${started})`);
    });
    await check('after a failure, the renders already running finish before the error comes back', async () => {
        let finished = 0;
        await assert.rejects(mapWithConcurrency([0, 1, 2, 3], 4, async (n) => {
            if (n === 0) throw new Error('render failed');
            await sleep(40);
            finished++;
            return n;
        }), /render failed/);
        assert.strictEqual(finished, 3, 'the error came back while renders were still uploading');
    });
    await check('make-carousel renders with the limit and passes the shrinking deadline', () => {
        const src = read('../netlify/functions/make-carousel.ts');
        assert.ok(src.includes('mapWithConcurrency(slidesToDraw, CARD_RENDER_CONCURRENCY,'), 'cards are not rendered a few at a time');
        assert.ok(src.includes('carouselCopyDeadlineMs(texts.items.length + 2)'), 'the model gets a fixed deadline whatever the list length');
        assert.ok(!/for \(let i = 0; i < slidesToDraw\.length; i\+\+\)/.test(src), 'still rendering in series');
    });

    await check('a carousel fetches its logo once, not once per card (review of #1073)', async () => {
        const { inlineLogo } = await import('../src/lib/brand-card');
        const realFetch = globalThis.fetch;
        let calls = 0;
        globalThis.fetch = (async () => { calls++; await sleep(40); return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }); }) as typeof fetch;
        try {
            const url = `https://logo.example/${Date.now()}.png`;
            const t0 = Date.now();
            const got = await mapWithConcurrency(Array.from({ length: 20 }, () => url), CARD_RENDER_CONCURRENCY, () => inlineLogo(url));
            assert.strictEqual(calls, 1, `the logo was fetched ${calls} times for 20 cards`);
            assert.ok(got.every((g) => g?.startsWith('data:image/png;base64,')));
            assert.ok(Date.now() - t0 < 400, 'cards waited on separate logo fetches');
        } finally { globalThis.fetch = realFetch; }
    });
    await check('a logo fetch that fails is not remembered: the next card tries again', async () => {
        const { inlineLogo } = await import('../src/lib/brand-card');
        const realFetch = globalThis.fetch;
        let calls = 0;
        globalThis.fetch = (async () => { calls++; return new Response('nope', { status: 503 }); }) as typeof fetch;
        try {
            const url = `https://logo.example/fail-${Date.now()}.png`;
            assert.strictEqual(await inlineLogo(url), null);
            await sleep(0);
            assert.strictEqual(await inlineLogo(url), null);
            assert.strictEqual(calls, 2, 'a failed logo fetch was cached');
        } finally { globalThis.fetch = realFetch; }
    });

    console.log('\n4. a slide\'s smaller line in the card editor, and from the chat');
    const ws = read('../workspace.html');
    const edit = read('../netlify/functions/edit-brand-card.ts');
    await check('the editor has a smaller-line box, filled from the card and sent with every preview and save', () => {
        assert.ok(/<textarea id="pce-subline"[^>]*maxlength="160"/.test(ws), 'no smaller-line box in the card editor');
        assert.ok(ws.includes('<label for="pce-subline"'), 'the box has no label');
        assert.ok(ws.includes("subline: _pceEl('pce-subline')?.value ?? ''"), '_pceValues does not send it');
        assert.ok(ws.includes("_pceEl('pce-subline').value = v.subline ?? ''"), '_pceFill does not fill it');
        assert.ok(ws.includes("subline: rp.subline || ''"), 'the editor does not seed it from the card');
        assert.ok(ws.includes("for (const id of ['pce-headline', 'pce-subline',"), 'typing in it neither previews nor saves');
    });
    await check('edit-brand-card takes `subline`, re-renders with it and stores it in render_params', () => {
        assert.ok(edit.includes("typeof body.subline === 'string' ? body.subline : String(stored.subline ?? '')"), 'the request\'s subline is ignored');
        assert.ok(edit.includes('.slice(0, MAX_SUBLINE_CHARS)'));
        assert.ok(edit.includes('renderBrandCard({ headline, subline: subline || null,'), 'the new subline is not drawn');
        assert.ok(edit.includes('...(card.subline ? { subline: card.subline } : {})'), 'the subline is not stored in render_params');
    });
    await check('the chat can change the smaller line through the same editor field (GUI + chat parity)', () => {
        const h = ws.slice(ws.indexOf("document.addEventListener('post:textEdit'"));
        const handler = h.slice(0, h.indexOf("document.addEventListener('post:pictureAsk'"));
        assert.ok(handler.includes("const sub = _pceEl('pce-subline');"), 'the chat\'s text edit cannot reach the smaller line');
        assert.ok(handler.includes('post.brandCard.renderParams?.subline'));
        assert.ok(ws.includes('Its smaller line under them is'), 'the chat is not told the smaller line\'s words');
        const chat = read('../netlify/functions/chat-orchestrator.ts');
        assert.ok(chat.includes('or its smaller line under them) EXACTLY as listed'), 'the chat prompt does not know about the smaller line');
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
