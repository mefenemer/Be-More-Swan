// tests/mystery-shopper-round3.test.ts — the owner's third Mystery Shopper round (2026-12-04): Settings in sections with
// "Suggest" buttons, five competitors, the "Overall Website Score" card in place of "All pages" plus the separate
// overall card, one merged "Why … isn't higher" list with "How to fix it" and "Copy suggestion" (no "Ask … how to fix
// this"), Needs you without the site name, and the Results tab as one "Goals & Metrics" section.
//
// Run:  npx tsx tests/mystery-shopper-round3.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const tab = read('src/components/assistant-site-audit.js');
const assistants = read('assistants.js');
const registry = read('src/components/assistant-dashboard-registry.js');

console.log('mystery-shopper-round3');

check('Settings: the pages together and the competitors together, each with a Suggest button that fills empty boxes only', () => {
    assert.ok(tab.includes('data-sa-settings-pages') && tab.includes('Pages it scores'));
    assert.ok(tab.includes('data-sa-settings-competitors'));
    assert.ok(tab.includes("suggestBtn('pages', 'Suggest pages')") && tab.includes("suggestBtn('competitors', 'Suggest competitors')"));
    assert.match(tab, /const empty = live \? \[\.\.\.live\.querySelectorAll\(`input\[name="\$\{field\}"\]`\)\]\.filter\(\(i\) => !i\.value\.trim\(\)\) : \[\];/);
    assert.match(read('src/components/disruptive-ui-registry.js'), /filter\(Boolean\)\.slice\(0, 5\);\n/);
});

check('one "Overall Website Score" card across the top; the separate overall card is gone', () => {
    assert.ok(tab.includes('Overall Website Score'));
    assert.ok(tab.includes('style="grid-column:1 / -1'));
    assert.ok(!tab.includes('function overallBlock('), 'overallBlock removed');
    assert.ok(!tab.includes('overallBlock(audit)'));
    assert.ok(!/>All pages</.test(tab), 'no "All pages" card label');
});

check('missed checks and suggested fixes are one list, most important first, each with a suggestion beside it', () => {
    assert.ok(!tab.includes('Other suggested fixes'));
    assert.ok(!tab.includes('how to fix this'), 'no "Ask … how to fix this"');
    assert.ok(!tab.includes('data-sa-ask='));
    assert.match(tab, /\.sort\(\(p, q\) => q\.rank - p\.rank \|\| p\.i - q\.i\)/);
    assert.ok(tab.includes('How to fix it') && tab.includes('data-sa-copy-advice'));
    assert.ok((tab.match(/>Copy suggestion</g) || []).length >= 3, 'Copy suggestion on fixes, linked fixes and advice');
});

check('Needs you: the page by its path, and no "missed check to decide on"', () => {
    assert.ok(!tab.includes('missed check to decide on') && !tab.includes('missed check with a suggested fix'));
    assert.ok(tab.includes('suggested fix ready to review'));
    assert.match(tab, /return path \? decodeURI\(path\) : 'Homepage';/);
    // A brief another assistant reads keeps the site name.
    assert.match(tab, /check of \$\{fullPageName\(page \|\| state\.data\.audit\.url\)\}/);
});

check('Results: one "Goals & Metrics" section — Goals first, then Metrics — for the Mystery Shopper', () => {
    assert.match(registry, /goalsAndMetrics: true,\n    \},\n\n    lead_qualifier:/);
    assert.ok(assistants.includes('function _layoutGoalsAndMetrics(on)'));
    assert.ok(assistants.includes('Goals &amp; Metrics'));
    const fn = assistants.slice(assistants.indexOf('function _layoutGoalsAndMetrics(on)'));
    assert.ok(fn.indexOf('id="results-gm-goals"') < fn.indexOf('id="results-gm-metrics"'), 'Goals before Metrics');
    // Undone before the Results moves (they need #tab-goals in the panel), redone after them.
    const apply = assistants.indexOf('_layoutGoalsAndMetrics(false);');
    assert.ok(apply > 0 && apply < assistants.indexOf("['goal-progress-card', 'performance-metrics-card', 'autopilot-status-card'].forEach"));
    assert.ok(assistants.includes('if (cfg.goalsAndMetrics && !cfg.hideGoals) _layoutGoalsAndMetrics(true);'));
    assert.match(tab, /const metricsBox = document\.getElementById\('results-gm-metrics'\);/);
});

check('the help article says the same words as the tab', () => {
    const sql = read('db/z-mystery-shopper-round3-help-2026-12-04.sql');
    for (const w of ['Suggest pages', 'Suggest competitors', 'Overall Website Score', 'How to fix it', 'Copy suggestion', 'Goals & Metrics', "Why this page's score isn't higher"]) {
        assert.ok(sql.includes(w), `help says "${w}"`);
    }
    for (const w of ['Other suggested fixes', '**All pages**']) assert.ok(!sql.includes(w), `help no longer says "${w}"`);
    for (const w of ['Suggest pages', 'Suggest competitors', 'Overall Website Score', 'How to fix it', 'Copy suggestion']) assert.ok(tab.includes(w), `tab says "${w}"`);
});

console.log(`\n${passed}/${total} passed`);
