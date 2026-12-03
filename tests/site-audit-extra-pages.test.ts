// tests/site-audit-extra-pages.test.ts — feature request #76: the Mystery Shopper scores several pages
// each week (src/utils/site-audit.ts executeAuditRun → queueNextPage) and leads with an overall score,
// the average of each listed page's latest score (refreshOverallScore).
//
// Run:  npx tsx tests/site-audit-extra-pages.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditPageList, latestRunPerPage, MAX_EXTRA_PAGES, nextPageAfter, overallScoreOf } from '../src/utils/site-audit';
import { rawFromSetup, setupAnswersFor, validateSettings, type SiteAuditSettings } from '../src/utils/site-audit-setup';
import { itemRunStatus } from '../src/utils/site-audit-check-work';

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
const HOW = 'https://mine.example/how-it-works';
const PRICING = 'https://mine.example/pricing';
const current: SiteAuditSettings = {
    url: HOME, icp: null, conversionGoal: null, competitorUrls: [], checkWeekday: 1, extraPages: [HOW],
};

console.log('\nPages it scores');
check('the main page comes first, then the other pages, repeats dropped, at most 1 + 4', () => {
    assert.deepStrictEqual(auditPageList({ url: HOME, extraPages: [HOW, HOME, HOW, PRICING] }), [HOME, HOW, PRICING]);
    assert.deepStrictEqual(auditPageList({ url: HOME, extraPages: null }), [HOME]);
    const many = Array.from({ length: 9 }, (_, i) => `${HOME}p${i}`);
    assert.strictEqual(auditPageList({ url: HOME, extraPages: many }).length, 1 + MAX_EXTRA_PAGES);
});
check('the week runs page by page and stops after the last', () => {
    const pages = [HOME, HOW, PRICING];
    assert.strictEqual(nextPageAfter(pages, HOME), HOW);
    assert.strictEqual(nextPageAfter(pages, HOW), PRICING);
    assert.strictEqual(nextPageAfter(pages, PRICING), null);
    assert.strictEqual(nextPageAfter(pages, 'https://mine.example/gone'), null);   // taken off the list: no chain
});
check('the overall score is the average of the pages that have a score', () => {
    assert.strictEqual(overallScoreOf([90, 55]), 73);       // 72.5 rounds up
    assert.strictEqual(overallScoreOf([90, null, 56]), 73); // a page not scored yet doesn't count as 0
    assert.strictEqual(overallScoreOf([80]), 80);           // one page: its own score
    assert.strictEqual(overallScoreOf([null, undefined]), null);
});

console.log('\nSettings');
check('other pages must be on the same site, at most 8, the main page and repeats drop out', () => {
    const ok = validateSettings({ extraPages: [PRICING, 'mine.example/pricing', HOME, 'https://www.mine.example/about'] }, current);
    assert.ok(ok.ok);
    if (ok.ok) assert.deepStrictEqual(ok.settings.extraPages, [PRICING, 'https://www.mine.example/about']);
    const other = validateSettings({ extraPages: ['https://rival.example/pricing'] }, current);
    assert.ok(!other.ok && /isn't on your website/.test(other.error));
    const nine = validateSettings({ extraPages: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((p) => `${HOME}${p}`) }, current);
    assert.ok(!nine.ok && /Up to 8 other pages/.test(nine.error));
    const eight = validateSettings({ extraPages: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((p) => `${HOME}${p}`) }, current);
    assert.ok(eight.ok, 'eight other pages are allowed (owner, 2026-12-03)');
});
check('settings that leave the other pages out keep them; a different website drops them', () => {
    const same = validateSettings({ icp: 'Agency owners' }, current);
    assert.ok(same.ok && same.settings.extraPages.length === 1);
    const moved = validateSettings({ url: PRICING }, current);    // a different page of the same site keeps them
    assert.ok(moved.ok && moved.settings.extraPages[0] === HOW);
    const newSite = validateSettings({ url: 'https://other-business.example/' }, current);
    assert.ok(newSite.ok && newSite.settings.extraPages.length === 0);
});
check('the set-up answers carry the other pages both ways (one per line)', () => {
    const answers = setupAnswersFor({ ...current, extraPages: [HOW, PRICING] });
    assert.strictEqual(answers.extraPages, `${HOW}\n${PRICING}`);
    const back = validateSettings(rawFromSetup(answers), null);
    assert.ok(back.ok && back.settings.extraPages.join() === [HOW, PRICING].join());
});
check('the set-up wizard asks for them', () => {
    assert.match(read('src/public/assistant-onboarding-schemas.js'), /key: 'extraPages',\s*\n\s*label: 'Other pages of your site to score \(up to 8\)'/);
});

console.log('\nOne check per page (source guards)');
const engine = read('src/utils/site-audit.ts');
check('each page is read and compared against its OWN last read and score', () => {
    assert.match(engine, /brief: \{ url: pageUrl, icp: audit\.icp,/);
    assert.match(engine, /const lastHashes = isMain \? \(audit\.lastHashes \?\? \{\}\) as Record<string, string> : \(pageHashes\[pageUrl\] \?\? \{\}\);/);
    assert.match(engine, /previousScore: pageScore,/);
    assert.match(engine, /overallScore: outcome\.status === 'unchanged' \? pageScore : null,/);
});
check('fixes and done-detection stay on their own page', () => {
    assert.match(engine, /whyItMatters: p\.whyItMatters, impact: p\.impact, pageUrl,/);
    assert.match(engine, /: sql`\$\{siteAuditFixes\.pageUrl\} = \$\{pageUrl\}`,/);
    assert.match(engine, /await confirmPassedChecks\(db, audit\.id, pageUrl, runId,/);
});
check('competitor changes and the "ready" alert come from the main page\'s check only', () => {
    assert.match(engine, /changes: isMain \? outcome\.report\.competitorChanges : \[\],/);
    assert.match(engine, /const moved = isMain \? outcome\.report\.competitorChanges\.filter/);
    assert.match(engine, /if \(isMain && !reachedGoal && \(kind !== 'weekly' \|\| ownSiteChanged\)\) \{/);
});
check('the target is for the overall score, refreshed after every scored check', () => {
    assert.match(engine, /const overall = await refreshOverallScore\(db, audit\.id\);\n\s*const reachedGoal = audit\.status === 'active' && overall !== null && overall >= audit\.targetScore;/);
});
check('the next page follows each check, but not after the allowance ran out', () => {
    assert.match(engine, /if \(page\) await queueNextPage\(db, claimed, page\)/);
    assert.match(engine, /ended\.status === 'failed' && ended\.error === TASK_LIMIT_MESSAGE\)\) return;/);
    assert.match(engine, /is no longer one of the pages it scores, so it wasn't checked\. Nothing was charged\./);
});
check('the API keeps the main page\'s check as "latest" and sends each page\'s score', () => {
    const api = read('netlify/functions/site-audits.ts');
    assert.match(api, /sql`\(\$\{siteAuditRuns\.pageUrl\} IS NULL OR \$\{siteAuditRuns\.pageUrl\} = \$\{audit\.url\}\)`\)\)\n\s*\.orderBy\(desc\(siteAuditRuns\.id\)\)\.limit\(1\);/);
    // Each page's score reaches the tab through `pages` (site-audit-pages.ts); `pageScores` went in Slice 3.
    assert.match(api, /const pages = pageViews\(\{\n\s*pages: auditPageList\(audit\),/);
    assert.ok(!/pageScores/.test(api));
    assert.match(api, /'checkWeekday', 'extraPages'\]\) \{/);
    assert.match(api, /pageHashes: _p, \.\.\.auditOut \} = audit;/);
});
check('the card, the goal and the chat read the overall score', () => {
    assert.match(read('netlify/functions/get-assistants.ts'), /coalesce\(\$\{siteAudits\.overallScore\}, \$\{siteAudits\.currentScore\}\)/);
    assert.match(read('netlify/functions/poll-goal-telemetry.ts'), /coalesce\(\$\{siteAudits\.overallScore\}, \$\{siteAudits\.currentScore\}\)/);
    assert.match(read('src/utils/site-audit-snapshot.ts'), /Overall score \(the average of every page's latest score; the target is for this\)/);
    assert.match(read('netlify/functions/chat-orchestrator.ts'), /"extraPages": \["<the whole new list of other pages it scores — omit unless it changes>"\],/);
});
check('the migration is additive', () => {
    const sqlText = read('db/z-mystery-shopper-extra-pages.sql');
    for (const line of [
        'ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS extra_pages JSONB NOT NULL DEFAULT \'[]\'::jsonb;',
        'ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS page_hashes JSONB NOT NULL DEFAULT \'{}\'::jsonb;',
        'ALTER TABLE site_audits ADD COLUMN IF NOT EXISTS overall_score INTEGER;',
        'ALTER TABLE site_audit_runs ADD COLUMN IF NOT EXISTS page_url TEXT;',
    ]) assert.ok(sqlText.includes(line), line);
    assert.ok(!/\bDROP\b|\bRENAME\b/i.test(sqlText.replace(/^--.*$/gm, '')));
});

console.log('\nReview of #998');
check('"is it done?" is answered by a check of the item\'s OWN page', () => {
    const runs = [
        { id: 10, status: 'unchanged', page: HOME },     // tied run: the main page, after a publish
        { id: 11, status: 'done', page: HOW },           // the chain reached the fix's page
        { id: 12, status: 'running', page: PRICING },
    ];
    assert.strictEqual(itemRunStatus(runs, { runId: 10, itemPage: HOW }, HOME), 'done');
    assert.strictEqual(itemRunStatus(runs, { runId: 10, itemPage: null }, HOME), 'unchanged');      // a main-page item
    assert.strictEqual(itemRunStatus(runs.slice(0, 1).concat({ id: 11, status: 'running', page: PRICING }), { runId: 10, itemPage: HOW }, HOME), 'running'); // not reached yet
    // Chain stopped before the item's page: the tied run read another page, so there is no answer (not "nothing changed").
    assert.strictEqual(itemRunStatus([{ id: 10, status: 'unchanged', page: HOME }], { runId: 10, itemPage: HOW }, HOME), null);
    assert.strictEqual(itemRunStatus([{ id: 10, status: 'failed', page: null }], { runId: 10, itemPage: HOW }, HOME), 'failed'); // never got as far as a page
    assert.strictEqual(itemRunStatus([{ id: 9, status: 'done', page: HOW }, { id: 10, status: 'done', page: HOME }], { runId: 10, itemPage: HOW }, HOME), null); // an older run of the page never counts
    assert.strictEqual(itemRunStatus(runs, { runId: null, itemPage: HOW }, HOME), null);
});
check('"Check if this is done" is one page only; the chain stops when the assistant stops working', () => {
    assert.match(read('netlify/functions/site-audits.ts'), /kind: 'manual', userId, pageUrl, singlePage: true \}\);/);
    assert.match(engine, /if \(claimed\.singlePage\) return;/);
    assert.match(engine, /if \(!audit \|\| audit\.status === 'paused' \|\| !audit\.isActive \|\| !CHAIN_STATES\.has\(String\(audit\.lifecycle\)\)\) return;/);
    assert.ok(read('db/z-mystery-shopper-extra-pages.sql').includes('ALTER TABLE site_audit_runs ADD COLUMN IF NOT EXISTS single_page BOOLEAN NOT NULL DEFAULT false;'));
});
check('new pages go at the end, existing pages keep their place', () => {
    const v = validateSettings({ extraPages: [PRICING, HOW] }, current);   // HOW was already on the list
    assert.ok(v.ok && v.settings.extraPages.join() === [HOW, PRICING].join());
});
check('the score history keeps the NEWEST 400 checks', () => {
    assert.match(read('netlify/functions/site-audits.ts'), /\)\)\.orderBy\(desc\(siteAuditRuns\.id\)\)\.limit\(400\)\)\.reverse\(\);/);
});

// ── Slice 0 of docs/mystery-shopper-pages-first-plan.md (2026-12-03) ──────────────────────────────────────

check('"I\'ll work on this" reads the line from its OWN page\'s latest check, not the newest check of any page', () => {
    const api = read('netlify/functions/site-audits.ts');
    const body = api.slice(api.indexOf("if (action === 'check_work')"), api.indexOf("if (action === 'check_item'"));
    assert.ok(body.length > 0, 'check_work handler found');
    // The latest-run query is filtered to the page; the main page also owns runs that recorded no page.
    assert.match(body, /pageUrl === audit\.url\s*\?\s*sql`\(\$\{siteAuditRuns\.pageUrl\} IS NULL OR \$\{siteAuditRuns\.pageUrl\} = \$\{pageUrl\}\)`\s*:\s*eq\(siteAuditRuns\.pageUrl, pageUrl\)/);
    // The page must be one it scores; the row is keyed and saved on that page.
    assert.match(body, /const pageUrl = listedPage\(auditPageList\(audit\), body\.pageUrl\);\n\s*if \(pageUrl === null\) return json\(400/);
    assert.match(body, /eq\(siteAuditCheckWork\.pageUrl, pageUrl\)/);
    assert.match(body, /organisationId: orgId, pageUrl, checkId, lens:/);
    assert.ok(!/pageUrl: audit\.url/.test(body), 'no row is pinned to the main page any more');
});

check('each page\'s newest scored check: main page may claim runs with no page, extra pages may not', () => {
    const runs = [ // newest first
        { id: 9, page: PRICING },
        { id: 8, page: HOW },
        { id: 7, page: HOME },
        { id: 6, page: null },
        { id: 5, page: 'https://www.mine.example/pricing/' },
    ];
    assert.deepStrictEqual(latestRunPerPage([HOME, HOW, PRICING], runs), [
        { url: HOME, runId: 7 }, { url: HOW, runId: 8 }, { url: PRICING, runId: 9 },
    ]);
    // An old main-page run that recorded no page is the main page's, never an extra page's.
    assert.deepStrictEqual(latestRunPerPage([HOME, HOW], [{ id: 3, page: null }]), [{ url: HOME, runId: 3 }]);
    // A page with no scored check is left out.
    assert.deepStrictEqual(latestRunPerPage([HOME, HOW], [{ id: 4, page: HOW }]), [{ url: HOW, runId: 4 }]);
});

check('every page\'s newest ideas wait on To review; only older checks\' ideas are Archived', () => {
    const api = read('netlify/functions/site-audits.ts');
    assert.match(api, /pastIdeas, latestRunIds, pages, briefs,/);
    assert.match(api, /page: sql<string \| null>`coalesce\(\$\{siteAuditRuns\.pageUrl\}, \$\{siteAuditRuns\.scores\} ->> 'url'\)`,\n\s*\}\)\.from\(siteAuditRuns\)\.where\(and\(\n\s*eq\(siteAuditRuns\.auditId, audit\.id\), eq\(siteAuditRuns\.status, 'done'\),\n\s*sql`jsonb_typeof/);
    const tab = read('src/components/assistant-site-audit.js');
    const buckets = tab.slice(tab.indexOf('function buckets('), tab.indexOf('function counts('));
    assert.ok(buckets.length > 0, 'buckets() found');
    assert.match(buckets, /if \(newestIds\.has\(r\.runId\) \|\| !on\(r\.page \|\| mainUrl\(\)\)\) continue;/);
    assert.match(buckets, /ideas: \[\.\.\.newestIds\]\.map\(ideaRun\)/);
    assert.ok(!/latest\?\.report\?\.handoffs/.test(buckets), 'To review no longer reads the main page\'s ideas alone');
    // The brief names the page the idea came from.
    assert.match(tab, /briefAndOpen\(who, ideaDraft\(h, run\.page\)/);
});

check('the chat is told about every page\'s waiting ideas, briefs read for those checks', () => {
    const snap = read('src/utils/site-audit-snapshot.ts');
    assert.match(snap, /const ideaRuns = \[\.\.\.\(latestDone \? \[\{ page: audit\.url, id: latestDone\.id, handoffs: mainHandoffs \}\] : \[\]\), \.\.\.extraLatest\]/);
    // Listed even when the main page never scored (review of #1036): the ideas come before `if (latestDone)`.
    assert.ok(snap.indexOf('const ideaRuns = ') < snap.indexOf('    if (latestDone) {'), 'ideas are outside the main-page branch');
    assert.match(snap, /inArray\(siteAuditBriefs\.runId, ideaRuns\.map\(\(r\) => r\.id\)\)/);
    // The main page's check is found even when it is older than the 10 newest runs (review of #1036).
    assert.match(snap, /r\.pageUrl === audit\.url\)\)\n\s*\?\? \(await db\.select\(/);
});

check('chat card keeps up to MAX_EXTRA_PAGES pages, and the brand card still caps extra colours at 4 (review of #1055)', () => {
    const reg = read('src/components/disruptive-ui-registry.js');
    assert.ok(reg.includes(`change.extraPages = ui.extraPages.map((x) => clean(x, 500)).filter(Boolean).slice(0, ${MAX_EXTRA_PAGES});`), 'site_audit_settings card keeps 8 pages');
    assert.ok(reg.includes('changes.secondaryColors = ui.secondaryColors.map((c) => String(c).trim()).filter(Boolean).slice(0, 4);'), 'brand card still keeps 4 colours (server cap)');
});

console.log(`\n${passed}/${total} passed`);
