// tests/repro-issue-123.test.ts
//
// Prod issue #123 (2026-12-01): "Text box on photo doesn't fit and can't be resized or wrapped."
//
// A text box on a post's picture only ever broke at the line breaks you typed (`white-space: pre`
// in the editor and the video render, one canvas line per typed line in the photo bake). The default
// font is 7% of the picture's HEIGHT, so an ordinary sentence ran off both sides of a square photo,
// and the only control was the font-size slider. Nothing set a width, so there was nothing to resize.
//
// The fix: every box wraps its words to a width — `boxWidthPct`, a share of the picture's WIDTH,
// 90% by default — in all three places a box is drawn (editor preview, photo bake, video render),
// and a "Box width" slider under Aa Style changes it.
//
// Run:  npx tsx tests/repro-issue-123.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { overlayBoxStyle, OVERLAY_DEFAULTS } from '../src/lib/overlay-geometry';
import { overlaysFingerprint } from '../src/lib/post-render';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// The editor is a browser IIFE: give it a window and let it attach.
const g = globalThis as unknown as { window?: Record<string, any> };
g.window = g.window || {};
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../src/components/image-overlay-editor.js');
const IOE = g.window.ImageOverlayEditor;

// A monospace stand-in for measureText: every character is half the font size wide.
const measure = (text: string, fontPx: number) => text.length * fontPx * 0.5;

const SENTENCE = 'Fresh sourdough every morning from 7am, come and see us on the high street';

console.log('\nthe photo bake wraps to the box width');

check('the editor exposes the layout the bake draws', () => {
    assert.equal(typeof IOE?.layout, 'function', 'ImageOverlayEditor.layout is missing');
});

check('a default box on a square photo stays inside the picture', () => {
    const W = 1080, H = 1080;
    const ov = IOE.newOverlay({ text: SENTENCE });
    const l = IOE.layout(ov, W, H, measure);
    // Unwrapped this sentence is 74 chars × 37.8px ≈ 2800px — two and a half photos wide.
    assert.ok(l.lines.length > 1, `expected the words to wrap, got ${l.lines.length} line(s)`);
    assert.ok(l.boxW <= W * 0.9 + 0.5, `box is ${Math.round(l.boxW)}px wide on a ${W}px photo`);
    for (const line of l.lines) {
        assert.ok(measure(line, l.fontSize) <= l.contentW + 0.5, `"${line}" is wider than the box`);
    }
    assert.equal(l.lines.join(' '), SENTENCE, 'wrapping lost or changed words');
});

check('a narrower box wraps into more lines', () => {
    const W = 1080, H = 1080;
    const wide = IOE.layout(IOE.newOverlay({ text: SENTENCE }), W, H, measure);
    const narrow = IOE.layout(Object.assign(IOE.newOverlay({ text: SENTENCE }), { boxWidthPct: 0.4 }), W, H, measure);
    assert.ok(narrow.lines.length > wide.lines.length, `${narrow.lines.length} vs ${wide.lines.length}`);
    assert.ok(narrow.boxW <= W * 0.4 + 0.5);
});

check('typed line breaks are kept, and short text is not padded out to the full width', () => {
    const l = IOE.layout(IOE.newOverlay({ text: 'Open\ntill 3' }), 1080, 1080, measure);
    assert.deepEqual(l.lines, ['Open', 'till 3']);
    assert.ok(l.boxW < 1080 * 0.5, 'a short box should hug its words');
});

check('one word longer than the box is broken rather than left hanging off the picture', () => {
    const l = IOE.layout(Object.assign(IOE.newOverlay({ text: 'Supercalifragilisticexpialidocious' }), { boxWidthPct: 0.2 }), 1080, 1080, measure);
    assert.ok(l.lines.length > 1);
    for (const line of l.lines) assert.ok(measure(line, l.fontSize) <= l.contentW + 0.5, `"${line}" overflows`);
});

check('a run of emojis is split between emojis, never through one', () => {
    const l = IOE.layout(Object.assign(IOE.newOverlay({ text: '🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥' }), { boxWidthPct: 0.2 }), 1080, 1080, measure);
    assert.ok(l.lines.length > 1);
    for (const line of l.lines) assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(line), `half an emoji in "${line}"`);
    assert.equal(l.lines.join(''), '🔥'.repeat(20));
});

console.log('\nthe editor preview and the video render wrap too');

check('the preview CSS wraps (pre-wrap), centres and is capped by max-width', () => {
    const src = readFileSync(new URL('../src/components/image-overlay-editor.js', import.meta.url), 'utf8');
    // To the rule's last declaration: `${LINE_HEIGHT}` inside it holds a '}' of its own.
    const rule = /\.ioe-ov\{position:absolute.*?overflow:visible\}/.exec(src)?.[0] || '';
    assert.match(rule, /text-align:center/);
    assert.match(rule, /white-space:pre-wrap/, `.ioe-ov still does not wrap: ${rule}`);
    assert.match(rule, /width:max-content/);
    assert.match(src, /node\.style\.maxWidth\s*=/, 'styleOverlayNode never sets a max width');
});

check('the video render box wraps at the same share of the frame', () => {
    const s = overlayBoxStyle({ text: SENTENCE, fontSizePct: 0.07 }, 1920);
    assert.equal(s.whiteSpace, 'pre-wrap');
    assert.equal(s.width, 'max-content');
    assert.equal(s.maxWidth, '90%');
    assert.equal(OVERLAY_DEFAULTS.boxWidthPct, 0.9);
    assert.equal(overlayBoxStyle({ fontSizePct: 0.07, boxWidthPct: 0.5 }, 1920).maxWidth, '50%');
});

console.log('\nthe width is saved and you can change it');

check('Aa Style has a Box width slider', () => {
    const src = readFileSync(new URL('../src/components/image-overlay-editor.js', import.meta.url), 'utf8');
    assert.match(src, /data-f="boxWidthPct"/);
});

check('save-post-overlays keeps boxWidthPct', () => {
    const src = readFileSync(new URL('../netlify/functions/save-post-overlays.ts', import.meta.url), 'utf8');
    assert.match(src, /boxWidthPct/);
});

check('a width change re-bakes the photo; an older box keeps its existing fingerprint', () => {
    const base = { id: 'a', text: 'Hi', x: 0.5, y: 0.5, fontFamily: 'Arial', fontSizePct: 0.07, color: '#fff', boxStroke: null, boxFill: null, boxOpacity: 1 };
    const before = overlaysFingerprint([base]);
    assert.notEqual(overlaysFingerprint([{ ...base, boxWidthPct: 0.5 }]), before, 'width is not part of the design fingerprint');
    // Unchanged for a box saved before the field existed, so no already-baked post is re-baked for it.
    // '1:1115doa' is what this box hashed to before boxWidthPct existed (staging, 2026-12-02).
    assert.equal(before, '1:1115doa');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
