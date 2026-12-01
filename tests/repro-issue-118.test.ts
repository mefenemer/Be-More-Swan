// tests/repro-issue-118.test.ts
// Prod #118 — "Blog Suite is cramped on a phone and hard to scroll" (customer feedback, 2026-12-01).
//
// Measured at 375px in a browser (Blog Studio, workspace page mode):
//  - Stacked under 860px, the eight settings sections came FIRST (Images & media open), so the
//    article's title started at y≈1080 — a screen and a half of scrolling before the post itself.
//  - The media tiles sat in their own 320px scroll box inside the scrolling page: a scroll area that
//    catches the finger and stops the page moving.
//  - Panel padding 24px + editor padding 20px on each side left ~285px of the 375px for the draft.
// After the fix: title at y≈204, no inner scroll box, editor 351px wide, 40px close button.
//
// Source scan of the shipped STYLES string (the modal injects its own CSS). No DOM, no network.
// Run:  npx tsx tests/repro-issue-118.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
const check = (name: string, fn: () => void) => {
    try { fn(); console.log(`  ✓ ${name}`); passed++; }
    catch (err) { console.error(`  ✗ ${name}\n    ${err instanceof Error ? err.message : err}`); process.exitCode = 1; }
};
const src = readFileSync(new URL('../src/components/blog-studio-modal.js', import.meta.url), 'utf8');

// The STYLES string, joined: every `+ '...'` piece between `var STYLES = ''` and the closing `;`.
const stylesStart = src.indexOf("var STYLES = ''");
assert.ok(stylesStart >= 0, 'STYLES not found');
const stylesEnd = src.indexOf("var MARKUP = ''", stylesStart);
assert.ok(stylesEnd > stylesStart, 'MARKUP not found after STYLES');
const css = Array.from(src.slice(stylesStart, stylesEnd).matchAll(/\+\s*'((?:[^'\\]|\\.)*)'/g)).map((m) => m[1]).join('');

/** The bodies of every @media block whose query is `(max-width:<px>px)` alone. */
function mediaBodies(px: number): string {
    const out: string[] = [];
    const q = `@media (max-width:${px}px){`;
    let i = css.indexOf(q);
    while (i >= 0) {
        let depth = 1, j = i + q.length;
        for (; j < css.length && depth > 0; j++) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; }
        out.push(css.slice(i + q.length, j - 1));
        i = css.indexOf(q, j);
    }
    return out.join('\n');
}

const narrow = mediaBodies(860);
const phone = mediaBodies(640);

console.log('#118 Blog Studio on a phone');

check('stacked (≤860px), the article column comes before the settings sections', () => {
    assert.match(narrow, /#bs-workspace\s*>\s*div:nth-child\(2\)\s*\{[^}]*order:\s*-1/,
        'no rule moves the article column (#bs-workspace > div:nth-child(2)) above the sections');
});

check('stacked, the media tiles are not a scroll box inside the scrolling page', () => {
    // The base rule caps it at 320px with overflow:auto and comes LATER in the sheet, so the phone
    // override must out-rank it: it targets the element by its id (#bs-media-picker).
    assert.match(css, /\.bs-media-picker\{[^}]*max-height:320px;overflow:auto/, 'base rule changed: re-check this test');
    assert.match(narrow, /#bs-media-picker\{[^}]*max-height:none;[^}]*overflow:visible/,
        'no ≤860px rule (with enough specificity) lifts the 320px inner scroll');
});

check('phone (≤640px): panel and editor padding are trimmed', () => {
    assert.match(phone, /\.bms-blog-panel\{padding:16px 12px;?\}/, 'panel padding not trimmed on a phone');
    assert.match(phone, /#bms-blog-backdrop \.bs-editor\{padding:12px 12px 20px;?\}/, 'editor padding not trimmed on a phone');
});

check('phone: the close button is a real tap target (≥40px)', () => {
    assert.match(phone, /\.bms-blog-close\{[^}]*width:40px;height:40px/, 'close button still 32px on a phone');
});

check('the standalone page loses its pop-up margin on a phone', () => {
    assert.match(phone, /#bms-blog-backdrop:not\(\.bs-page\) \.bms-blog-panel\{margin:0;/, 'standalone panel still floats with a 24px margin');
});

check('wide screens unchanged: the two-column grid, and the column order is only flipped when stacked', () => {
    assert.match(css, /\.bs-grid\{display:grid;grid-template-columns:320px minmax\(0,1fr\)/);
    assert.strictEqual(css.split('order:-1').length - 1, narrow.split('order:-1').length - 1,
        'an order:-1 rule exists outside the ≤860px media query');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
