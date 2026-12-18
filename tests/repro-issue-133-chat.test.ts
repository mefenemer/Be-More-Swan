// tests/repro-issue-133-chat.test.ts
// Issue #133, the chat side (prod, 2026-12-14, org 40, FB post #6108 / IG #6095). One photo (#3033) picked in
// the picture window had replaced all 7 branded slides. The Social chat then said it couldn't see what was on
// the post, named the wrong cover (#3017; it was #3019), had no way to put the slides back, and kept sending
// the user to the picture window. Now, with the post open, the chat lists its slides (even when the format is
// down to one), lists the newest My Content pictures by # number, and its carousel_slides card can put them
// back with { "asset": N }, checked against the org's own library by the orchestrator and the endpoint.
// Run:  npx tsx tests/repro-issue-133-chat.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as cs from '../src/utils/carousel-slides';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// The post as the user reported it: one photo, on Facebook's Multi-photo format (2–20 photos).
const NOW: cs.CurrentSlide[] = [{ assetId: 3033, kind: 'image' }];
const FB_MULTI_MAX = 20;
const LIB = new Map<number, cs.LibraryPicture>([
    [3019, { assetId: 3019, kind: 'card', name: 'Brand card — 5 Things Retirement Used to Mean...' }],
    [3018, { assetId: 3018, kind: 'card', name: 'Brand card — 1. An empty calendar…' }],
    [3020, { assetId: 3020, kind: 'card', name: 'Brand card — 2. Losing your title…' }],
    [3032, { assetId: 3032, kind: 'card', name: 'Brand card — Retirement isn\'t just retiring…' }],
    [4100, { assetId: 4100, kind: 'video', name: 'A clip' }],
]);
const ASK = { type: 'carousel_slides', postId: 6108, slides: [{ asset: 3019 }, { asset: 3018 }, { asset: 3020 }, { asset: 3032 }], summary: 'Put the branded slides back' };

check('the chat\'s card can name My Content pictures by # number', () => {
    const req = cs.carouselSlidesRequestFromUiElement(ASK);
    assert.ok(req, 'the request was thrown away');
    assert.deepStrictEqual(req!.slides, [{ asset: 3019 }, { asset: 3018 }, { asset: 3020 }, { asset: 3032 }]);
});

check('a one-photo post on a multi-photo format gets its slides back, in order, the photo taken off', () => {
    const req = cs.carouselSlidesRequestFromUiElement(ASK)!;
    const card = cs.resolveCarouselSlidesCard(NOW, req, FB_MULTI_MAX, { library: LIB, picturesOnly: true });
    assert.strictEqual(card.blocked, null, String(card.blocked));
    assert.deepStrictEqual(card.slides.map((r) => r.assetId), [3019, 3018, 3020, 3032]);
    assert.deepStrictEqual(card.removed.map((r) => r.was), [1]);
    assert.deepStrictEqual(cs.slideEditEntriesFromCard(card), [{ assetId: 3019 }, { assetId: 3018 }, { assetId: 3020 }, { assetId: 3032 }]);
});

check('the endpoint\'s rulebook accepts those pictures only when they are in the org\'s library', () => {
    const entries = [{ assetId: 3019 }, { assetId: 3018 }];
    assert.strictEqual(cs.checkSlideEdit(NOW, entries, { maxSlides: FB_MULTI_MAX, library: LIB, picturesOnly: true }), null);
    assert.match(String(cs.checkSlideEdit(NOW, entries, { maxSlides: FB_MULTI_MAX })), /changed since/, 'not in the library = refused');
});

check('a number that is not theirs, a video on a pictures-only format, or words on a library picture are refused', () => {
    const notTheirs = cs.resolveCarouselSlidesCard(NOW, cs.carouselSlidesRequestFromUiElement({ ...ASK, slides: [{ asset: 9999 }, { asset: 3019 }] })!, FB_MULTI_MAX, { library: LIB, picturesOnly: true });
    assert.match(String(notTheirs.blocked), /can’t find picture #9999/);
    const video = cs.resolveCarouselSlidesCard(NOW, cs.carouselSlidesRequestFromUiElement({ ...ASK, slides: [{ asset: 3019 }, { asset: 4100 }] })!, FB_MULTI_MAX, { library: LIB, picturesOnly: true });
    assert.match(String(video.blocked), /pictures only/);
    assert.strictEqual(cs.carouselSlidesRequestFromUiElement({ ...ASK, slides: [{ asset: 3019, headline: 'x' }] }), null);
    assert.match(String(cs.checkSlideEdit(NOW, [{ assetId: 3019, headline: 'x' }], { library: LIB })), /goes in as it is/);
});

check('a one-picture FORMAT is still not a carousel (no change there)', () => {
    const card = cs.resolveCarouselSlidesCard(NOW, cs.carouselSlidesRequestFromUiElement(ASK)!, 1, { library: LIB });
    assert.match(String(card.blocked), /isn’t a carousel yet/);
});

check('a picture already on the post named by # is kept in place, not added twice', () => {
    const two: cs.CurrentSlide[] = [{ assetId: 3019, kind: 'card', headline: 'Cover' }, { assetId: 3018, kind: 'card', headline: '1.' }];
    const card = cs.resolveCarouselSlidesCard(two, cs.carouselSlidesRequestFromUiElement({ ...ASK, slides: [{ asset: 3019 }, { slide: 2 }, { asset: 3020 }] })!, FB_MULTI_MAX, { library: LIB, picturesOnly: true });
    assert.strictEqual(card.blocked, null, String(card.blocked));
    assert.deepStrictEqual(card.slides.map((r) => [r.assetId, r.was ?? null, !!r.fromLibrary]), [[3019, 1, false], [3018, 2, false], [3020, null, true]]);
});

check('the chat sees its slides at ONE item on a multi format, and its newest My Content pictures by #', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(o.includes('const showSlides = targetSlides.length > 1 || (targetMulti && targetSlides.length > 0);'));
    assert.ok(o.includes("slides: showSlides ? describeSlides(targetSlides) : [], library: describeLibrary(targetLibrary)"));
    assert.ok(o.includes("format takes several slides, but it has only 1 now:"));
    assert.ok(o.includes('add { "asset": <its # number> } to the list at its place'));
    assert.deepStrictEqual(cs.describeLibrary([LIB.get(3019)!]), ['#3019 text slide: “Brand card — 5 Things Retirement Used to Mean...”']);
});

check('every # the card names is read again through THIS org, never purged — model or endpoint', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    const fn = o.slice(o.indexOf('async function loadLibraryPictures('), o.indexOf('function carouselSlidesPromptLines('));
    assert.ok(fn.includes('eq(contentAssets.organisationId, orgId), isNull(contentAssets.purgedAt)'));
    assert.ok(o.includes("resolveCarouselSlidesCard(targetSlides, slidesReq, targetFormat?.maxItems, { library, picturesOnly: targetPicturesOnly })"));
    const e = read('netlify/functions/edit-carousel-slides.ts');
    assert.ok(e.includes('.where(and(inArray(contentAssets.id, libraryIds), eq(contentAssets.organisationId, orgId), isNull(contentAssets.purgedAt)))'));
    assert.ok(e.includes("checkSlideEdit(current, entries, { maxSlides: spec?.maxItems, basedOn, library, picturesOnly: spec?.media === 'image' })"));
});

check('the card shows a My Content picture by its # and name, and sends it without words', () => {
    const r = read('src/components/disruptive-ui-registry.js');
    assert.ok(r.includes('From My Content'));
    assert.ok(r.includes("...(!r.fromLibrary && typeof r.headline === 'string' ? { headline: r.headline, subline: r.subline || '' } : {})"));
});

console.log(`\n${passed} passed`);
