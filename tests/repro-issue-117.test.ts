// tests/repro-issue-117.test.ts
// Prod issue #117: approving a blog post with no feature image asks "Add a feature image?". The
// "Add" answer (confirmFeatureImage) opens and scrolls to the Feature image card — and that card
// offered only a drop box. Nothing in it could pick, upload or generate an image, so the author had
// to go back up to Images & media to find one.
//
// The fix gives the card its own controls that REUSE the Images & media code: an Upload button that
// goes through uploadContentAsset → routeFeature (the same path as a file dropped on the box), and
// a Choose button that opens the existing picker (openLibrary), whose image tiles carry Feature.
//
// Source scan of the shipped JS, as the other Blog Studio tests do.
// Run:  npx tsx tests/repro-issue-117.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'src/components/blog-studio-modal.js'), 'utf8');

// The Feature image card's markup: from its <details> to the next section's.
const start = src.indexOf('data-bs-sec="feature"');
const end = src.indexOf('data-bs-sec="columns"');
assert.ok(start > 0 && end > start, 'could not find the Feature image card markup');
const card = src.slice(start, end);

// The handler block that wires one element id, up to the next addEventListener on a different id.
function handlerFor(id: string): string {
    const i = src.indexOf(`el('${id}').addEventListener(`);
    assert.ok(i >= 0, `no click/change handler wired to #${id}`);
    return src.slice(i, i + 900);
}

check('the "Add a feature image" answer lands on the Feature image card', () => {
    const fn = src.slice(src.indexOf('function confirmFeatureImage'), src.indexOf('function flushDraft'));
    assert.ok(/\[data-bs-sec="feature"\]/.test(fn), 'confirmFeatureImage no longer opens the Feature image card');
});

check('the Feature image card has a button (not only a drop box)', () => {
    assert.ok(/<button[^>]*id="bs-hero-upload"/.test(card), 'no Upload button inside the Feature image card');
    assert.ok(/<button[^>]*id="bs-hero-choose"/.test(card), 'no Choose button inside the Feature image card');
    assert.ok(/<input type="file" id="bs-hero-upload-input"[^>]*accept="image\//.test(card),
        'no images-only file input inside the Feature image card');
});

check('Upload in the card sets the hero through the shared upload + feature path', () => {
    assert.ok(/el\('bs-hero-upload'\)\.addEventListener\('click'[^\n]*bs-hero-upload-input'\)\.click\(\)/.test(src),
        'the Upload button does not open its file input');
    const h = handlerFor('bs-hero-upload-input');
    assert.ok(h.includes('uploadContentAsset(file)'), 'upload does not reuse uploadContentAsset');
    assert.ok(/routeFeature\(\{ assetId: asset\.id \}\)/.test(h), 'upload does not attach as the feature image');
});

check('Choose in the card draws the shared library grid INSIDE the card', () => {
    // The sections are an accordion: sending the author up to Images & media closes this card.
    assert.ok(card.includes('id="bs-hero-picker"'), 'no picker grid inside the Feature image card');
    const h = handlerFor('bs-hero-choose');
    assert.ok(/openLibrary\(\{ featureOnly: true \}\)/.test(h), 'Choose does not reuse openLibrary in feature mode');
    const rt = src.slice(src.indexOf('function renderTiles('), src.indexOf('function openLibrary('));
    assert.ok(/featureOnly \? el\('bs-hero-picker'\)/.test(rt), 'renderTiles cannot draw into the card');
    assert.ok(/routeFeature\(item\.body\)/.test(rt.slice(rt.indexOf('if (featureOnly) {'))), 'a click in the card grid does not set the feature image');
});

check('feature outcomes are reported inside the Feature image card too', () => {
    assert.ok(card.includes('id="bs-feature-status"'), 'no status line in the Feature image card');
    const fa = src.slice(src.indexOf('function featureAttached'), src.indexOf('function attachFeatureCandidate'));
    assert.ok(fa.includes("'bs-feature-status'") || fa.includes('setFeatureStatus('), 'featureAttached only reports in Images & media');
});

check('the drop box and Remove report inside the Feature image card', () => {
    const drop = src.slice(src.indexOf("mediaEls.drop.addEventListener('drop'"), src.indexOf('function insertColumns('));
    assert.ok(!drop.includes("setStatus('bs-media-status'"), 'the drop box reports only in the (closed) Images & media card');
    const rm = src.slice(src.indexOf("mediaEls.remove.addEventListener('click'"), src.indexOf('function featureDragKind('));
    assert.ok(!rm.includes("setStatus('bs-media-status'"), 'Remove reports only in the (closed) Images & media card');
});

check('opening another post clears the card\'s status line and grid', () => {
    const fn = src.slice(src.indexOf('function clearWorkspaceState'), src.indexOf('function clearWorkspaceState') + 2500);
    assert.ok(fn.includes("'bs-feature-status'"), 'bs-feature-status is not cleared between posts');
    assert.ok(/el\('bs-hero-picker'\)[\s\S]{0,120}bs-hidden/.test(fn), 'bs-hero-picker is not emptied/hidden between posts');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
