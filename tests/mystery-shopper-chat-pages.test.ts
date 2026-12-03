// tests/mystery-shopper-chat-pages.test.ts — Slice 4 of docs/mystery-shopper-pages-first-plan.md: the Mystery
// Shopper's chat knows every page (its own failed checks, summary and items), its cards name a page, and the
// review notes held over from #1039 / #1043.
//
// Run:  npx tsx tests/mystery-shopper-chat-pages.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pageViews, type PageHistoryRow } from '../src/utils/site-audit-pages';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const snapshot = read('src/utils/site-audit-snapshot.ts');
const registry = read('src/components/disruptive-ui-registry.js');
const session = read('src/components/chat-session.js');
const prompt = read('netlify/functions/chat-orchestrator.ts');
const tab = read('src/components/assistant-site-audit.js');

console.log('mystery-shopper-chat-pages');

// ── ▲/▼ after a check that found nothing changed (review of #1043) ─────────────
const HOME = 'https://mine.example/';
const PRICING = 'https://mine.example/pricing';
const lenses = (n: number) => ({ clarity: { score: n }, compete: { score: n }, ai: { score: n } });
const history: PageHistoryRow[] = [
    { id: 1, status: 'done', score: 58, page: PRICING, lenses: lenses(58), at: '2026-11-17' },
    { id: 2, status: 'done', score: 55, page: PRICING, lenses: lenses(55), at: '2026-11-24' },
    { id: 3, status: 'unchanged', score: 55, page: PRICING, lenses: null, at: '2026-12-01' },
    { id: 4, status: 'done', score: 79, page: HOME, lenses: lenses(79), at: '2026-11-24' },
    { id: 5, status: 'done', score: 82, page: HOME, lenses: lenses(82), at: '2026-12-01' },
];
const latest = [
    { url: HOME, id: 5, at: '2026-12-01', scores: { lenses: lenses(82), outcomes: [] }, report: {} },
    { url: PRICING, id: 2, at: '2026-11-24', scores: { lenses: lenses(55), outcomes: [] }, report: {} },
];

check('a newer check that found nothing changed means "no change since the last check", not the round before', () => {
    const [, pricing] = pageViews({ pages: [HOME, PRICING], mainScore: 82, latest, history, runs: [] });
    assert.strictEqual(pricing.score, 55);
    assert.strictEqual(pricing.previousScore, 55);            // was 58: "▼ 3" a week after nothing changed
    assert.deepStrictEqual(pricing.previousLenses, lenses(55));
});

check('a page whose newest check re-scored still compares with its check before', () => {
    const [home] = pageViews({ pages: [HOME, PRICING], mainScore: 82, latest, history, runs: [] });
    assert.strictEqual(home.previousScore, 79);
    assert.deepStrictEqual(home.previousLenses, lenses(79));
});

check('the main page: an unchanged check after its latest compares with its own score', () => {
    const h = [...history, { id: 6, status: 'unchanged', score: 82, page: null, lenses: null, at: '2026-12-02' } as PageHistoryRow];
    const [home] = pageViews({ pages: [HOME, PRICING], mainScore: 82, latest, history: h, runs: [] });
    assert.strictEqual(home.previousScore, 82);
});

// ── The chat's snapshot: every page ────────────────────────────────────────
check('each other page\'s latest check brings its three parts, summary and failed checks', () => {
    assert.match(snapshot, /scores: siteAuditRuns\.scores, summary: sql<string \| null>`\$\{siteAuditRuns\.report\} ->> 'summary'`/);
    assert.match(snapshot, /lines\.push\(`Latest check of \$\{x\.page\}/);
    assert.match(snapshot, /\.\.\.extraLatest\.map\(\(x\) => \(\{ page: x\.page, failed: outcomesOf\(x\.scores\) \}\)\)/);
});

check('"Why this page\'s score isn\'t higher" is listed per page, and tells the card which page', () => {
    assert.match(snapshot, /`"Why this page's score isn't higher" for \$\{page\}, from its latest check/);
    assert.match(snapshot, /A site_audit_check_update decision for one of these says "pageUrl": "\$\{page\}"/);
    // What they said about a line is matched on its page too: the same check can fail on two pages.
    assert.match(snapshot, /x\.checkId === o\.id && x\.verifiedRunId === null && onPage\(x, page\)/);
});

check('check work and In progress are read for every page, never only the main one', () => {
    assert.ok(!/eq\(siteAuditCheckWork\.pageUrl, audit\.url\)/.test(snapshot), 'no main-page-only filter left');
    assert.match(snapshot, /- check, \$\{w\.id\}\$\{onWhich\(w\)\}/);
    assert.match(snapshot, /- fix, \$\{f\.id\}\$\{onWhich\(f\)\}/);
    assert.match(snapshot, /const onWhich = \(f: \{ pageUrl: string \| null \}\) => \(extras\.length \? ` \(on \$\{f\.pageUrl \|\| audit\.url\}\)` : ''\)/);
});

check('"In progress" offers a check only for pages it still scores; the rest are named as not checkable', () => {
    assert.match(snapshot, /const scoredNow = \(u: string \| null\) => auditPageList\(audit\)\.some\(\(p\) => samePage\(p, u \|\| audit\.url\)\);/);
    assert.match(snapshot, /const accepted = waiting\.filter\(\(f\) => f\.status === 'accepted' && scoredNow\(f\.pageUrl\)\);/);
    assert.match(snapshot, /const work = workAll\.filter\(\(w\) => scoredNow\(w\.pageUrl\)\);/);
    assert.match(snapshot, /belong\$\{goneCount === 1 \? 's' : ''\} to a page it no longer scores, so no check can confirm/);
});

// ── The cards and their handlers ───────────────────────────────────────────
check('site_audit_check with a pageUrl offers "Check this page now" and sends that page to run', () => {
    assert.match(registry, /\$\{pageUrl \? 'Check this page now' : 'Check my site now'\}/);
    assert.match(registry, /new CustomEvent\('siteaudit:check', \{\n\s*bubbles: true,\n\s*detail: \{\n\s*pageUrl,/);
    assert.match(session, /siteAuditPost\(\{ action: 'run', assistantId, \.\.\.\(pageUrl \? \{ pageUrl \} : \{\}\) \}\)/);
});

check('site_audit_check_update decisions carry their page to check_work', () => {
    assert.match(registry, /status: d && d\.status, pageUrl: d && typeof d\.pageUrl === 'string'/);
    assert.match(session, /action: 'check_work', assistantId, checkId: x\.checkId, status: x\.status, \.\.\.\(x\.pageUrl \? \{ pageUrl: x\.pageUrl \} : \{\}\)/);
});

check('the prompt says when to name a page, on both cards', () => {
    assert.match(prompt, /put that page's address, exactly as listed above, in "pageUrl": only that page is checked/);
    assert.match(prompt, /a checkId is per page: give each decision the "pageUrl" its list names/);
    assert.match(prompt, /"type": "site_audit_check", "pageUrl": "<one page it scores/);
});

// ── Review notes held over ──────────────────────────────────────────────────
check('the chat describes "Check this page now" as several pages only, and the per-page heading', () => {
    assert.match(prompt, /only when it scores several pages — "Check this page now"/);
    assert.match(prompt, /headed "Why this page's score isn't higher" when it scores several pages/);
});

check('a score check names its page on "All pages"; "Not done after all" only for a page it still scores', () => {
    assert.match(tab, /const workPagePill = \(w\) => \(multiPage\(\) && !currentPage\(\)/);
    assert.strictEqual((tab.match(/\$\{workPagePill\(w\)\}/g) || []).length, 3, 'In progress / Needs attention cards, Done items and rejected score checks in Archived');
    assert.match(tab, /\$\{confirmed \|\| !pageView\(w\.pageUrl \|\| mainUrl\(\)\) \? '' : `<button type="button" data-sa-check/);
});

check('a Results bar is named by its words (score, band, change), not replaced by an aria-label', () => {
    assert.ok(!/data-sa-results-page="\$\{esc\(p\.url\)\}"[^>]*aria-label/.test(tab));
    assert.match(tab, /<span class="sr-only"> — open it on the Website tab<\/span>/);
});

// ── Help ───────────────────────────────────────────────────────────────────
check('the help article: upserts by title, no semicolon in the body, names the real buttons', () => {
    const sql = read('db/z-mystery-shopper-review-inline-help-2026-12-03.sql');   // the newest text of the article
    assert.match(sql, /ON CONFLICT \(title\) DO UPDATE SET/);
    const from = sql.indexOf('$$', sql.indexOf('INSERT INTO help_articles'));
    const body = sql.slice(from + 2, sql.lastIndexOf('$$'));
    assert.ok(from > -1 && body.length > 1000);
    assert.ok(!body.includes(';'), 'the Neon editor splits pasted scripts on semicolons');
    for (const words of ['Check all pages now', 'Check my site now', 'Check this page now', 'All pages', 'Add a page', 'How your pages compare', 'Everything, all pages', 'Your pages', 'Show as a table', '(no longer scored)']) {
        assert.ok(body.includes(words), `help names "${words}"`);
        assert.ok(tab.includes(words), `the tab says "${words}"`);
    }
});

console.log(`\n${passed}/${total} passed`);
