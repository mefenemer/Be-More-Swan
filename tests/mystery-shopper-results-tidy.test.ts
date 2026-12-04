// tests/mystery-shopper-results-tidy.test.ts — the Mystery Shopper's Results tab tidy (2026-12-04): the Website Score
// goal moves the moment the overall score does (it said 84 while the card said 64 for up to an hour), Goals open on
// arrival with "Update goal progress", no separate "Metrics" label, and "Performance Metrics" renamed "Fixes and
// competitors" without the score tile the Overall Website Score card already shows.
//
// Run:  npx tsx tests/mystery-shopper-results-tidy.test.ts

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
const audit = read('src/utils/site-audit.ts');
const assistants = read('assistants.js');
const registry = read('src/components/assistant-dashboard-registry.js');
const page = read('assistant-detail.html');
const slice = (hay: string, from: string, to: string) => {
    const a = hay.indexOf(from);
    assert.ok(a >= 0, `marker missing: ${from}`);
    const b = hay.indexOf(to, a + from.length);
    assert.ok(b > a, `end marker missing: ${to}`);
    return hay.slice(a, b);
};

console.log('mystery-shopper-results-tidy');

check('refreshOverallScore re-measures the Website Score goals straight after saving the overall score', () => {
    const fn = slice(audit, 'export async function refreshOverallScore(', '\n}\n');
    const save = fn.indexOf('set({ overallScore: overall })');
    const sync = fn.indexOf('await syncScoreGoals(db, audit);');
    assert.ok(save > 0 && sync > save, 'goal sync after the overall score is written');
});

check('syncScoreGoals: active site_health_score goals of this assistant and workspace, forced past the cadence, never throws', () => {
    const fn = slice(audit, 'async function syncScoreGoals(', '\n}\n');
    assert.ok(fn.includes("eq(goals.metricKey, 'site_health_score')"));
    assert.ok(fn.includes('eq(goals.assistantId, audit.aiAssistantId)') && fn.includes('eq(goals.organisationId, audit.organisationId)'));
    assert.ok(fn.includes('eq(goals.isActive, true)'));
    assert.ok(fn.includes("await import('../../netlify/functions/poll-goal-telemetry')"));
    assert.ok(fn.includes('force: true'));
    assert.ok(/try \{[\s\S]*\} catch \(err\) \{[\s\S]*console\.warn/.test(fn), 'wrapped in try/catch');
    // The poller still reads the overall score, so the two agree.
    assert.match(read('netlify/functions/poll-goal-telemetry.ts'), /case 'site_health_score':[\s\S]{0,400}coalesce\(\$\{siteAudits\.overallScore\}, \$\{siteAudits\.currentScore\}\)/);
});

check('Goals & Metrics: no separate "Metrics" label; Goals open on arrival; the button says what it checks', () => {
    const fn = slice(assistants, 'function _layoutGoalsAndMetrics(on) {', '\nconst _GM_METRICS_TITLE_ON');
    assert.ok(!fn.includes('>Metrics</h3>'), 'the Metrics label is gone');
    assert.ok(fn.includes('id="results-gm-goals"') && fn.includes('id="results-gm-metrics"'));
    assert.ok(fn.includes("marker.setAttribute('data-fold-open', '')"), 'fold opens the Goals card');
    assert.ok(fn.includes('if (goalsFold) goalsFold.open = true;'), 'and opens it if already folded');
    assert.ok(fn.includes("refreshBtn.dataset.gmLabel = '1';"));
    assert.ok(assistants.includes("return btn.dataset.gmLabel ? 'Update goal progress' : 'Check again now';"));
    // The click restores from the layout it is in now, never from text saved at the click (review of #1066).
    const wire = slice(assistants, 'function _wireGoalRefreshButton(', 'function _goalRefreshLabel(');
    assert.ok(!wire.includes('const original'));
    assert.strictEqual((wire.match(/btn\.textContent = _goalRefreshLabel\(btn\)/g) || []).length, 2);
    // Undone for the next assistant (the view is reused).
    const off = slice(fn, 'if (!on) {', 'wrap.remove();');
    assert.ok(off.includes("querySelector('[data-gm-open]')?.remove()"));
    assert.ok(off.includes('delete refreshBtn.dataset.gmLabel'));
    assert.ok(off.includes("getElementById('metrics-title')?.classList.add(..._GM_METRICS_TITLE_OFF)"));
});

check('the metrics card title is set per role, "Performance Metrics" by default', () => {
    assert.ok(page.includes('<h3 id="metrics-title" class="text-sm font-bold text-gray-700 uppercase tracking-wide">Performance Metrics</h3>'));
    assert.ok(assistants.includes("setText('metrics-title', cfg.metricsTitle || 'Performance Metrics');"));
    const ms = slice(registry, 'mystery_shopper: {', 'goalsAndMetrics: true,');
    assert.ok(ms.includes("metricsTitle: 'Fixes and competitors'"));
});

check('Mystery Shopper metrics: three tiles, no score tile, in slot order', () => {
    const ms = slice(registry, 'mystery_shopper: {', 'hideReviewQueue: true,');
    assert.ok(!ms.includes("label: 'Website Score'"), 'score tile gone');
    const labels = [...ms.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
    assert.deepStrictEqual(labels, ['Needs You', 'Proven', 'Competitor Radar']);
    const fn = slice(assistants, 'async function _loadSiteAuditMetrics(assistantId) {', '\n}\n');
    assert.ok(fn.includes("valEl('engagement').textContent = String(m.fixesWaiting ?? 0);"));
    assert.ok(fn.includes("valEl('reach').textContent = String(m.fixesDone ?? 0);"));
    assert.ok(fn.includes("valEl('ctr').textContent = m.competitorCount ? String(m.competitorChanges ?? 0) : '—';"));
    assert.ok(!fn.includes('m.score'), 'the score is not repeated');
});

check('help article: new file, same title, words match the screen', () => {
    const sql = read('db/z-mystery-shopper-results-tidy-help-2026-12-04.sql');
    assert.ok(sql.includes("'Mystery Shopper: Each Page''s Score and Findings'"));
    for (const w of ['**Update goal progress**', '**Fixes and competitors.**', 'already open']) assert.ok(sql.includes(w), w);
    assert.ok(!sql.includes('always matches'), 'no overclaim (review of #1066)');
    assert.ok(!sql.includes('**Performance Metrics.**') && !sql.includes('**Check again now**'));
    assert.strictEqual((sql.match(/;/g) || []).length, 3, 'no semicolons inside the body');
});

check('chat describes the tidied Results tab', () => {
    const chat = read('netlify/functions/chat-orchestrator.ts');
    const fn = slice(chat, 'function mysteryShopperSurfaces(): string {', '\n}\n');
    assert.ok(fn.includes('"Update goal progress"') && fn.includes('"Fixes and competitors"'));
    assert.ok(!fn.includes('"Performance Metrics"') && !fn.includes('"Check again now"'));
});

console.log(`\n${passed}/${total} passed`);
