// tests/site-audit-pages.test.ts — Slice 1 of docs/mystery-shopper-pages-first-plan.md: the Mystery Shopper's
// `get` sends each page's latest check (src/utils/site-audit-pages.ts pageViews), and "Check this page now".
//
// Run:  npx tsx tests/site-audit-pages.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listedPage, pageViews, type PageHistoryRow } from '../src/utils/site-audit-pages';
import type { CheckOutcome } from '../src/utils/site-score';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const HOME = 'https://mine.example/';
const PRICING = 'https://mine.example/pricing';
const CONTACT = 'https://mine.example/contact';

const out = (id: string, result: CheckOutcome['result'], weight: number): CheckOutcome => ({ id, lens: 'clarity', weight, label: id, source: 'rubric', result });
const lenses = (n: number) => ({ clarity: { score: n }, compete: { score: n }, ai: { score: n } });
// Oldest first, as `get` builds it.
const history: PageHistoryRow[] = [
    { id: 1, status: 'done', score: 70, page: null, lenses: lenses(70), at: '2026-11-17' },          // main, recorded no page
    { id: 2, status: 'done', score: 58, page: PRICING, lenses: lenses(58), at: '2026-11-17' },
    { id: 3, status: 'done', score: 79, page: HOME, lenses: lenses(79), at: '2026-11-24' },
    { id: 4, status: 'done', score: 55, page: 'https://www.mine.example/pricing/', lenses: lenses(55), at: '2026-11-24' },
    { id: 5, status: 'unchanged', score: 55, page: PRICING, lenses: null, at: '2026-12-01' },
    { id: 6, status: 'done', score: 82, page: HOME, lenses: lenses(82), at: '2026-12-01' },
];
const latest = [
    { url: HOME, id: 6, at: '2026-12-01', scores: { lenses: lenses(82), outcomes: [out('proof', 'fail', 3), out('faq', 'fail', 2), out('title', 'pass', 1)] }, report: { summary: 'Home is clear.', partialLenses: ['ai'], handoffs: [{ target: 'blog_writer', title: 'T', brief: 'B' }] } },
    { url: PRICING, id: 4, at: '2026-11-24', scores: { lenses: lenses(55), outcomes: [out('table', 'fail', 1), out('price', 'fail', 3)] }, report: { summary: 'Prices are buried.' } },
];
const runs = [
    { id: 8, status: 'running', pageUrl: CONTACT },
    { id: 7, status: 'queued', pageUrl: null },   // recorded no page: the main page's newest
    { id: 6, status: 'done', pageUrl: HOME },
    { id: 5, status: 'unchanged', pageUrl: PRICING },
];
const views = pageViews({ pages: [HOME, PRICING, CONTACT], mainScore: 82, latest, history, runs });

console.log('site-audit-pages');

check('one entry per page, main page first, in the list\'s order', () => {
    assert.deepStrictEqual(views.map((v) => [v.url, v.main]), [[HOME, true], [PRICING, false], [CONTACT, false]]);
});

check('a page shows its OWN latest check: summary, three parts, ideas, parts that went unanswered', () => {
    assert.strictEqual(views[0].latestRunId, 6);
    assert.strictEqual(views[0].summary, 'Home is clear.');
    assert.deepStrictEqual(views[0].partialLenses, ['ai']);
    assert.strictEqual(views[0].handoffs.length, 1);
    assert.strictEqual(views[1].latestRunId, 4);
    assert.strictEqual(views[1].summary, 'Prices are buried.');
    assert.deepStrictEqual(views[1].handoffs, []);
});

check('failed checks only, most important first', () => {
    assert.deepStrictEqual(views[0].failed.map((o) => o.id), ['proof', 'faq']);
    assert.deepStrictEqual(views[1].failed.map((o) => o.id), ['price', 'table']);
});

check('"before" is the same page\'s scored check before the latest — another page\'s check in between never counts', () => {
    assert.strictEqual(views[0].previousScore, 79);                 // run 3, not pricing's run 4 or 5
    assert.deepStrictEqual(views[0].previousLenses, lenses(79));
    // Pricing's newest check (run 5) found nothing changed: since the last check, no change (review of #1043).
    assert.strictEqual(views[1].previousScore, 55);
    // Without that check: run 2, the address matched loosely (www, slash).
    const noUnchanged = pageViews({ pages: [HOME, PRICING, CONTACT], mainScore: 82, latest, history: history.filter((h) => h.id !== 5), runs });
    assert.strictEqual(noUnchanged[1].previousScore, 58);
});

check('an unchanged check keeps the page\'s score and dates it, but is never the "before"', () => {
    assert.strictEqual(views[1].score, 55);
    assert.strictEqual(views[1].at, '2026-12-01');                  // run 5, unchanged
});

check('the main page\'s score is the audit\'s own; a run with no page is the main page\'s, never an extra page\'s', () => {
    assert.strictEqual(views[0].score, 82);
    const oneOld = pageViews({ pages: [HOME, PRICING], mainScore: 70, latest: [], history: [history[0]], runs: [] });
    assert.strictEqual(oneOld[1].score, null);
    assert.strictEqual(oneOld[0].at, '2026-11-17');
});

check('a page with no check yet is empty, not missing', () => {
    assert.deepStrictEqual(views[2], {
        url: CONTACT, main: false, latestRunId: null, at: null, score: null, previousScore: null, lenses: null, previousLenses: null,
        failed: [], summary: null, partialLenses: [], handoffs: [], newestStatus: 'running',
    });
});

check('each page says what its newest check is doing', () => {
    assert.strictEqual(views[0].newestStatus, 'queued');           // run 7 recorded no page: the main page's
    assert.strictEqual(views[1].newestStatus, 'unchanged');
});

check('get sends `pages`, built from each page\'s latest check, never the stored page text', () => {
    const api = read('netlify/functions/site-audits.ts');
    assert.match(api, /pastIdeas, latestRunIds, pages, briefs,/);
    const at = api.indexOf('const extraRows = ');
    const sel = api.slice(at, api.indexOf('const pages = pageViews(', at));
    assert.ok(at > -1 && sel.length > 0);
    assert.ok(!/siteAuditRuns\.pages/.test(sel), 'the per-page rows never select `pages`');
    assert.match(sel, /inArray\(siteAuditRuns\.id, extraIds\)/);
});

check('"Check this page now": run takes one page it scores, checked alone', () => {
    const api = read('netlify/functions/site-audits.ts');
    const body = api.slice(api.indexOf("if (action === 'run')"), api.indexOf("if (action === 'performance')"));
    assert.match(body, /listedPage\(auditPageList\(audit\), body\.pageUrl\)/);
    assert.match(body, /if \(onePage === null && !\(body\.pageUrl == null \|\| body\.pageUrl === ''\)\) return json\(400/);
    assert.match(body, /pageUrl: onePage === audit\.url \? null : onePage, singlePage: true/);
    // Without a page: every page in turn, as before.
    assert.match(body, /onePage === null\n\s*\? \{ auditId: audit\.id, organisationId: orgId, kind, userId \}/);
});

check('a malformed stored check never fails the page list (review of #1038)', () => {
    const bad = pageViews({ pages: [HOME], mainScore: 50, history: [], runs: [], latest: [
        { url: HOME, id: 1, at: '2026-12-01', scores: { lenses: 'x', outcomes: [null, 7, { id: 'a', result: 'fail' }, { id: 'b', result: 'fail', weight: 2 }] }, report: null },
    ] });
    assert.deepStrictEqual(bad[0].failed.map((o) => o.id), ['b', 'a']);
    assert.strictEqual(bad[0].lenses, null);
    const worse = pageViews({ pages: [HOME], mainScore: 50, history: [], runs: [], latest: [{ url: HOME, id: 1, at: 'x', scores: { outcomes: 'nope' }, report: 'nope' }] });
    assert.deepStrictEqual(worse[0].failed, []);
    assert.strictEqual(worse[0].summary, null);
});

check('a page is named loosely but must be one it scores; none = the main page', () => {
    const list = [HOME, PRICING];
    assert.strictEqual(listedPage(list, 'https://www.mine.example/pricing/'), PRICING);
    assert.strictEqual(listedPage(list, 'http://mine.example'), HOME);
    assert.strictEqual(listedPage(list, undefined), HOME);
    assert.strictEqual(listedPage(list, ''), HOME);
    assert.strictEqual(listedPage(list, CONTACT), null);
    assert.strictEqual(listedPage(list, 'https://other.example/pricing'), null);
    assert.strictEqual(listedPage(list, 42), null);
    // check_work names the page the same way.
    const api = read('netlify/functions/site-audits.ts');
    const cw = api.slice(api.indexOf("if (action === 'check_work')"), api.indexOf("if (action === 'check_item'"));
    assert.match(cw, /const pageUrl = listedPage\(auditPageList\(audit\), body\.pageUrl\);\n\s*if \(pageUrl === null\) return json\(400/);
});

console.log(`\n${passed}/${total} passed`);
