// tests/mystery-shopper-competitors.test.ts — "Your competitors" on the Mystery Shopper's Results tab (2026-12-04):
// 30 days of competitor changes (not the last check only), a side by side with your main page, the checks you fail
// against them, and a pointer from the Website tab in place of the old card at its foot.
//
// Run:  npx tsx tests/mystery-shopper-competitors.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { competitorsPayload, pageFacts, MAX_CHANGES_SHOWN } from '../src/utils/site-audit-competitors';
import type { SitePage } from '../src/utils/site-extract';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const page = (over: { h1?: string[]; ctas?: string[]; prices?: string[]; proof?: string[]; thin?: boolean } = {}): SitePage => ({
    url: 'https://x.example/', https: true, wordCount: 500, thin: !!over.thin,
    seo: { title: null, description: null, ogTitle: null, ogImage: null, canonical: null, hasViewport: true, lang: 'en', noindex: false, schemaTypes: [] },
    hero: { h1: over.h1 ?? [], subheadline: null, primaryCtas: (over.ctas ?? []).map((text) => ({ text, href: '#' })) as SitePage['hero']['primaryCtas'] },
    structure: { h2: [], h3: [], ctas: [], pricingSignals: over.prices ?? [], proofSnippets: over.proof ?? [], faqQuestions: [], formCount: 0, imageCount: 0, imagesMissingAlt: 0, internalLinks: [] },
    bodyExcerpt: '',
});

console.log('mystery-shopper-competitors');

check('every change in the window, newest first, per competitor — not the last check only', () => {
    const out = competitorsPayload({
        urls: ['https://www.rival.example/', 'https://quiet.example'],
        rows: [
            { at: '2026-11-20T10:00:00Z', changes: [{ url: 'https://rival.example', changes: ['Headline changed from "A" to "B"'] }, { url: 'https://quiet.example', changes: [] }] },
            { at: new Date('2026-12-01T10:00:00Z'), changes: [{ url: 'https://rival.example/', changes: ['Pricing added: "From £19"', 'Proof added: "4.9 stars"'] }] },
            { at: '2026-12-03T10:00:00Z', changes: [{ url: 'https://rival.example', changes: [] }] },   // the last check: nothing
            { at: '2026-11-25T10:00:00Z', changes: null },
        ],
        pages: null, readAt: null, siteKey: 'site',
    });
    const [rival, quiet] = out.competitors;
    assert.strictEqual(rival.url, 'https://www.rival.example/', 'keeps the address as saved');
    assert.strictEqual(rival.changeCount, 3, 'www and trailing slash match the recorded address');
    assert.deepStrictEqual(rival.changes.map((c) => c.text), ['Pricing added: "From £19"', 'Proof added: "4.9 stars"', 'Headline changed from "A" to "B"']);
    assert.strictEqual(rival.changes[0].at, '2026-12-01T10:00:00.000Z');
    assert.strictEqual(quiet.changeCount, 0);
    assert.strictEqual(out.days, 30);
    const week = competitorsPayload({ urls: ['https://rival.example'], rows: [
        { at: '2026-12-01T10:00:00Z', changes: [{ url: 'https://rival.example', changes: ['a', 'b'] }] },
        { at: '2026-11-20T10:00:00Z', changes: [{ url: 'https://rival.example', changes: ['c'] }] },
    ], pages: null, readAt: null, siteKey: 'site', now: new Date('2026-12-04T12:00:00Z') });
    assert.strictEqual(week.competitors[0].weekCount, 2);
});

check('a busy competitor is capped, with the full count kept', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Section heading added: "${i}"`);
    const out = competitorsPayload({ urls: ['https://busy.example'], rows: [{ at: '2026-12-01T00:00:00Z', changes: [{ url: 'https://busy.example', changes: many }] }], pages: null, readAt: null, siteKey: 'site' });
    assert.strictEqual(out.competitors[0].changes.length, MAX_CHANGES_SHOWN);
    assert.strictEqual(out.competitors[0].changeCount, 20);
    const wk = competitorsPayload({ urls: ['https://busy.example'], rows: [{ at: '2026-12-03T00:00:00Z', changes: [{ url: 'https://busy.example', changes: many }] }], pages: null, readAt: null, siteKey: 'site', now: new Date('2026-12-04T00:00:00Z') });
    assert.strictEqual(wk.competitors[0].weekCount, 20, 'the week is counted before the cap (review of #1067)');
});

check('a competitor taken off the list gets no row; one added since has an empty one', () => {
    const out = competitorsPayload({ urls: ['https://new.example'], rows: [{ at: '2026-12-01T00:00:00Z', changes: [{ url: 'https://gone.example', changes: ['x'] }] }], pages: null, readAt: null, siteKey: 'site' });
    assert.deepStrictEqual(out.competitors.map((c) => [c.url, c.changeCount, c.facts]), [['https://new.example', 0, null]]);
});

check('side by side: your page under the site key, theirs by address; a thin page is no facts', () => {
    const out = competitorsPayload({
        urls: ['https://rival.example', 'https://js.example'],
        rows: [],
        pages: {
            site: page({ h1: ['Your AI team'], ctas: ['Start free'], prices: [] , proof: ['"Saved me hours" — Sam'] }),
            'https://rival.example/': page({ h1: ['Hire an AI team in a day', 'Second'], ctas: ['Book a demo'], prices: ['From £19', '£49', '£99'], proof: [] }),
            'https://js.example': page({ thin: true, h1: ['x'] }),
        },
        readAt: '2026-12-03T11:18:42Z', siteKey: 'site',
    });
    assert.deepStrictEqual(out.you, { headline: 'Your AI team', button: 'Start free', priceCount: 0, prices: [], proofCount: 1, proof: ['"Saved me hours" — Sam'] });
    assert.deepStrictEqual(out.competitors[0].facts, { headline: 'Hire an AI team in a day', button: 'Book a demo', priceCount: 3, prices: ['From £19', '£49'], proofCount: 0, proof: [] });
    assert.strictEqual(out.competitors[1].facts, null);
    assert.strictEqual(out.readAt, '2026-12-03T11:18:42.000Z');
});

check('pageFacts survives a page saved before a field existed', () => {
    assert.strictEqual(pageFacts(null), null);
    const old = { thin: false, hero: {}, structure: {} } as unknown as SitePage;
    assert.deepStrictEqual(pageFacts(old), { headline: null, button: null, priceCount: 0, prices: [], proofCount: 0, proof: [] });
});

check('get sends it: main-page changes from the same 30-day window as the tile, and one run\'s pages', () => {
    const fn = read('netlify/functions/site-audits.ts');
    const get = fn.slice(fn.indexOf("if (action === 'get') {"), fn.indexOf("if (action === 'save') {"));
    assert.ok(get.includes('competitorsPayload({'));
    assert.ok(get.includes('const changeRows = await competitorChangeRows(audit.id);'));
    const rows = fn.slice(fn.indexOf('async function competitorChangeRows('), fn.indexOf('async function auditFor('));
    assert.ok(rows.includes('make_interval(days => ${COMPETITOR_HISTORY_DAYS})'));
    assert.ok(rows.includes("eq(siteAuditRuns.status, 'done')"));
    assert.ok(rows.includes('jsonb_array_length(c->\'changes\') > 0'), 'runs with no change do not use up the limit');
    // The tile counts the same rows the same way, for the competitors saved now (review of #1067).
    const perf = fn.slice(fn.indexOf("if (action === 'performance') {"), fn.indexOf("if (action === 'calendar') {"));
    assert.ok(perf.includes('competitorsPayload({ urls: competitorUrls, rows: await competitorChangeRows(audit.id)'));
    assert.ok(!perf.includes('jsonb_array_elements'), 'no second way of counting');
    assert.ok(get.includes('eq(siteAuditRuns.id, latest.id)'), 'pages of the latest main-page check only');
    assert.ok(/checkWork, checkWorkAvailable, stalledChecks, itemChecks, websiteHelper, competitors,\n/.test(get));
});

check('Results tab: the card after the chart; the Website tab keeps a pointer, not the card', () => {
    const tab = read('src/components/assistant-site-audit.js');
    assert.ok(tab.includes("card(trendCardHtml(audit)) + card(competitorsCard(audit))"));
    assert.ok(!tab.includes('competitorsBlock('), 'the old card is gone');
    assert.ok(!tab.includes('>What your competitors changed<'), 'no card by the old name');
    assert.ok(tab.includes('${competitorNote()}'), 'pointer in the Website tab header');
    assert.ok(tab.includes('const recent = views.filter((c) => c.weekCount > 0);'));
    const card = tab.slice(tab.indexOf('function competitorsCard('), tab.indexOf('function competitorNote('));
    for (const w of ['Your competitors', 'data-sa-competitor-table', "Where they're ahead of you", 'What they changed', "x.o.lens === 'compete'"]) assert.ok(card.includes(w), w);
    // Clicks: a check opens its card; the pointer and the tile open this card; Edit competitors goes to the Website tab.
    assert.ok(tab.includes("openReviewItem(openItem.dataset.saOpenItem, openItem.dataset.saOpenPage)"));
    assert.ok(tab.includes("if (t('[data-sa-goto-competitors]')) { openCompetitorsCard(); return; }"));
    assert.ok(tab.includes("#performance-metrics-card [data-sa-goto-competitors]"));
    assert.ok(tab.includes("if (e.target.closest('#site-audit-results-host')) document.getElementById('maintab-btn-website')?.click();"));
    assert.ok(read('assistants.js').includes('data-sa-goto-competitors class="font-bold text-emerald-800 underline">See the changes</button>'));
});

check('chat sends them to the Results tab, not the old card', () => {
    const chat = read('netlify/functions/chat-orchestrator.ts');
    const fn = chat.slice(chat.indexOf('function mysteryShopperSurfaces(): string {'), chat.indexOf('// ── Social Media assistant: its own dashboard surfaces'));
    assert.ok(!fn.includes('What your competitors changed'));
    assert.ok(fn.includes('"Your competitors"') && fn.includes('"Where they\'re ahead of you"') && fn.includes('"See the changes"'));
});

check('the competitor alert points at the Results tab', () => {
    assert.ok(read('src/utils/site-audit.ts').includes("'More changes are listed on the Results tab.'"));
    assert.ok(!read('src/utils/site-audit.ts').includes('listed on the Website tab'));
});

check('help article: new file, same title, describes the card', () => {
    const sql = read('db/z-mystery-shopper-competitors-help-2026-12-04.sql');
    assert.ok(sql.includes("'Mystery Shopper: Each Page''s Score and Findings'"));
    for (const w of ['**Your competitors**', "**Where they're ahead of you**", '**What they changed**', '**See the changes**', '**Update goal progress**']) assert.ok(sql.includes(w), w);
    assert.ok(!sql.includes('**What your competitors changed**'));
    assert.strictEqual((sql.match(/;/g) || []).length, 3, 'no semicolons inside the body');
});

console.log(`\n${passed}/${total} passed`);
