// tests/repro-issue-110.test.ts
// Issue #110 (prod, org 37, 2026-12-01): the Mystery Shopper's score chart joined two pages into one line (home
// page 90 → /how-it-works 55). Each check's page now rides on the score history. Review of PR #987: the page must
// be the address the owner TYPED (scores.url), not the one after redirects (pages.site.url) — a bare domain that
// redirects to /home would otherwise match nothing and the chart would say "No checks of this page".
//
// Run:  npx tsx tests/repro-issue-110.test.ts
import assert from 'node:assert';
import { keyHistoryPages, samePage } from '../src/utils/site-audit';

let passed = 0;
const check = (name: string, fn: () => void) => {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
};

console.log('\nIssue #110 — one page per score history point, as the owner typed it\n');

check('a redirecting site keys every check by the TYPED address, unchanged checks included', () => {
    const rows = keyHistoryPages([
        { status: 'done', page: 'https://example.co.uk', readPage: 'https://example.com/en/home' },
        { status: 'unchanged', page: null, readPage: 'https://example.com/en/home' },
        { status: 'done', page: 'https://example.co.uk', readPage: 'https://example.com/en/home' },
    ]);
    assert.deepStrictEqual(rows.map((r) => r.page), ['https://example.co.uk', 'https://example.co.uk', 'https://example.co.uk']);
});

check('a page change splits the history (prod: home page → /how-it-works)', () => {
    const rows = keyHistoryPages([
        { status: 'done', page: 'https://bemoreswan.com/', readPage: 'https://bemoreswan.com/' },
        { status: 'unchanged', page: null, readPage: 'https://bemoreswan.com/' },
        { status: 'done', page: 'https://bemoreswan.com/how-it-works', readPage: 'https://bemoreswan.com/how-it-works' },
    ]);
    assert.strictEqual(rows[1].page, 'https://bemoreswan.com/');
    assert.ok(!samePage(rows[1].page, rows[2].page), 'the 90 and the 55 are two pages, not a drop');
});

check('an old scored check with no typed address falls back to the page as read', () => {
    const rows = keyHistoryPages([{ status: 'done', page: null, readPage: 'https://bemoreswan.com/' }]);
    assert.strictEqual(rows[0].page, 'https://bemoreswan.com/');
});

check('samePage ignores scheme, www, a trailing slash and case', () => {
    assert.ok(samePage('https://www.BeMoreSwan.com/', 'http://bemoreswan.com'));
    assert.ok(!samePage('https://bemoreswan.com/', 'https://bemoreswan.com/how-it-works'));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}.`);
