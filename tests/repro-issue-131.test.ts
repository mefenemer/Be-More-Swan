// tests/repro-issue-131.test.ts
// Prod #131 (2026-12-11): "Can't post a carousel to Facebook."
//
// A Top list post went out on Instagram (ig_carousel, 6 slides), LinkedIn (li_document, 6 slides) and
// Facebook. The Facebook row (post 6094) had ONE picture and showed "no format": Facebook's catalogue
// had no format taking more than one item, so the router had nothing for several photos, and
// "Make it a carousel" skipped Facebook rows (carouselFormatFor('facebook') was null) — though the
// Facebook publisher has sent multi-photo posts all along (publishFacebook: unpublished photos +
// attached_media, published on prod as post 315).
//
// Fixed: a live `fb_multi_photo` format, Facebook included in carousels, and switching a row to a
// multi-item format takes the slides its carousel sibling already carries.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { routeAsset } from '../src/utils/format-router';
import { postFormatSpec } from '../src/config/post-formats';
import { carouselFormatFor, CAROUSEL_MAX_SLIDES } from '../src/utils/top-lists';
import { slidesToBorrow, canLendSlides } from '../src/utils/post-slides';

let passed = 0, total = 0;
function check(name: string, fn: () => void) {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const ROOT = path.resolve(import.meta.dirname, '..');
const slide = { kind: 'image' as const, width: 1080, height: 1350 };   // brand cards render at 4:5
const six = Array.from({ length: 6 }, () => slide);

console.log('\nrepro #131 — a carousel on Facebook\n');

check('six 4:5 slides route to a live Facebook format (was "none": no format took more than one photo)', () => {
    const r = routeAsset('facebook', six);
    assert.strictEqual(r.state, 'ok', `state ${r.state}: ${r.reason ?? ''}`);
    assert.strictEqual(r.format?.key, 'fb_multi_photo');
});

check('declaring Multi-photo post on six slides is accepted', () => {
    const r = routeAsset('facebook', six, 'fb_multi_photo');
    assert.strictEqual(r.state, 'ok', `state ${r.state}: ${r.reason ?? ''}`);
});

check('one picture still routes to the ordinary Feed post', () => {
    assert.strictEqual(routeAsset('facebook', [slide]).format?.key, 'fb_feed');
});

check('Multi-photo post is live, images only, and takes every slide a carousel can have', () => {
    const spec = postFormatSpec('fb_multi_photo')!;
    assert.ok(spec, 'fb_multi_photo exists');
    assert.strictEqual(spec.availability, 'live');
    assert.strictEqual(spec.media, 'image', 'Facebook multi-photo posts cannot carry a video (publishFacebook refuses one)');
    assert.ok(spec.minItems === 2 && spec.maxItems >= CAROUSEL_MAX_SLIDES);
    assert.ok(spec.aspectRatios.includes('4:5'));
});

check('"Make it a carousel" covers Facebook rows', () => {
    assert.strictEqual(carouselFormatFor('facebook'), 'fb_multi_photo');
});

check('the browser gets the format (generated constants regenerated)', () => {
    const js = readFileSync(path.join(ROOT, 'src/generated/platform-constants.js'), 'utf8');
    assert.ok(js.includes('"k":"fb_multi_photo"'));
});

check('the editor offers the carousel button on a Facebook post', () => {
    const ws = readFileSync(path.join(ROOT, 'workspace.html'), 'utf8');
    assert.ok(ws.includes("p === 'linkedin' || p === 'facebook');"));
});

// The reporter's own rows: 6087 Instagram carousel and 6089 LinkedIn document, 6094 Facebook with the cover.
const rowsOf6094 = [
    { id: 6087, status: 'scheduled', assetIds: [3011, 3009, 3010, 3012, 3015, 3013] },
    { id: 6089, status: 'scheduled', assetIds: [3011, 3009, 3010, 3012, 3015, 3013] },
    { id: 6094, status: 'scheduled', assetIds: [3011] },
];
const images = () => 'image';

check('switching #6094 to Multi-photo post takes the carousel slides of its siblings', () => {
    const got = slidesToBorrow({ id: 6094, assetIds: [3011] }, postFormatSpec('fb_multi_photo')!, rowsOf6094, images, canLendSlides);
    assert.deepStrictEqual(got, [3011, 3009, 3010, 3012, 3015, 3013]);
});

check('no borrowing when the row already has enough photos, from a video set, from a removed or published sibling', () => {
    const spec = postFormatSpec('fb_multi_photo')!;
    assert.strictEqual(slidesToBorrow({ id: 1, assetIds: [5, 6] }, spec, [{ id: 2, status: 'scheduled', assetIds: [7, 8, 9] }], images, canLendSlides), null);
    assert.strictEqual(slidesToBorrow({ id: 1, assetIds: [] }, spec, [{ id: 2, status: 'scheduled', assetIds: [7, 8] }], (id) => (id === 8 ? 'Video' : 'image'), canLendSlides), null);
    assert.strictEqual(slidesToBorrow({ id: 1, assetIds: [] }, spec, [{ id: 2, status: 'cancelled', assetIds: [7, 8] }], images, canLendSlides), null);
    assert.strictEqual(slidesToBorrow({ id: 1, assetIds: [] }, spec, [{ id: 2, status: 'published', assetIds: [7, 8] }], images, canLendSlides), null, 'a published carousel\'s slides are on the retention clock: never lent');
    assert.deepStrictEqual(slidesToBorrow({ id: 1, assetIds: [] }, spec, [{ id: 2, status: 'failed', assetIds: [7, 8] }], images, canLendSlides), [7, 8], 'a failed sibling still needs its media, so it can lend');
    assert.strictEqual(slidesToBorrow({ id: 1, assetIds: [] }, postFormatSpec('fb_feed')!, [{ id: 2, status: 'scheduled', assetIds: [7, 8] }], images, canLendSlides), null);
});

console.log(`\n${passed}/${total} passed\n`);
