// tests/mystery-shopper-followups.test.ts — the three follow-ups to the Mystery Shopper's Results tab (2026-12-05):
//   1. a goal whose deadline has gone by says "Target Reached" / "Deadline Passed", not a pace verdict;
//   2. a competitor change names the "Against competitors" check that compares the same field, and opens it;
//   3. "Fixes and competitors" is framed as a card on the Mystery Shopper's Results tab.
//
// Run:  npx tsx tests/mystery-shopper-followups.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalDeadlineOutcome } from '../src/utils/goal-deadline';
import { checkForChange, competitorsPayload, CHECK_FOR_CHANGE } from '../src/utils/site-audit-competitors';
import { describeChanges, type SiteChange } from '../src/utils/site-extract';
import { DETERMINISTIC_CHECKS } from '../src/utils/site-score';
import { summariseGoals } from '../src/utils/goal-summary';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const slice = (hay: string, from: string, to: string) => {
    const a = hay.indexOf(from);
    assert.ok(a >= 0, `marker missing: ${from}`);
    const b = hay.indexOf(to, a + from.length);
    assert.ok(b > a, `end marker missing: ${to}`);
    return hay.slice(a, b);
};

console.log('mystery-shopper-followups');

// ── 1. Goals past their deadline ────────────────────────────────────────────────────────────
const due = new Date('2026-11-27T00:00:00Z');
const at = (iso: string) => new Date(iso);

check('before the deadline day is over: no outcome (the pace verdict stands)', () => {
    const g = { targetDate: due, targetValue: '80', latestValue: '84' };
    assert.strictEqual(goalDeadlineOutcome(g, 'increase', at('2026-11-20T12:00:00Z')), null);
    assert.strictEqual(goalDeadlineOutcome(g, 'increase', at('2026-11-27T23:59:00Z')), null, 'the deadline day itself still counts');
});

check('after the deadline: reached when the latest figure meets the target, missed when not', () => {
    const after = at('2026-12-05T08:00:00Z');
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '80', latestValue: '84' }, 'increase', after), 'reached');
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '80', latestValue: '80' }, 'increase', after), 'reached');
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '80', latestValue: '64' }, 'increase', after), 'missed');
    // A goal met by going DOWN (a cost).
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '5', latestValue: '4' }, 'decrease', after), 'reached');
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '5', latestValue: '7' }, 'decrease', after), 'missed');
    // ISO strings, as the client and JSON carry them.
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due.toISOString(), targetValue: 80, latestValue: 90 }, 'increase', after), 'reached');
});

check('nothing measured, or no date: no outcome', () => {
    const after = at('2026-12-05T08:00:00Z');
    assert.strictEqual(goalDeadlineOutcome({ targetDate: due, targetValue: '80', latestValue: null }, 'increase', after), null);
    assert.strictEqual(goalDeadlineOutcome({ targetDate: null, targetValue: '80', latestValue: '84' }, 'increase', after), null);
    assert.strictEqual(goalDeadlineOutcome({ targetDate: 'not a date', targetValue: '80', latestValue: '84' }, 'increase', after), null);
});

check('every goal payload the screens read carries deadlineOutcome; the stored status is untouched', () => {
    const list = read('netlify/functions/manage-goals.ts');
    assert.ok(list.includes('deadlineOutcome: goalDeadlineOutcome(g, m?.direction),'));
    const cards = read('netlify/functions/get-assistants.ts');
    assert.ok(cards.includes('targetDate: goals.targetDate,'), 'the headline goal needs its date');
    assert.ok(cards.includes('deadlineOutcome: goalDeadlineOutcome(head, metric?.direction),'));
    assert.ok(read('netlify/functions/get-goal-telemetry.ts').includes('deadlineOutcome: goalDeadlineOutcome(goal, metric?.direction),'));
    // A label only: the poller and the edit path never store it.
    assert.ok(!read('netlify/functions/poll-goal-telemetry.ts').includes('goalDeadlineOutcome'));
    assert.ok(!slice(list, 'const RUN_RATE_STATUSES', '\n}\n').includes('deadline'));
});

check('screens: every status label and the review banner go through _goalShownStatus', () => {
    const js = read('assistants.js');
    assert.ok(js.includes("reached:            { label: 'Target Reached'"));
    assert.ok(js.includes("missed:             { label: 'Deadline Passed'"));
    assert.ok(js.includes("reached:           { tone: 'emerald'") && js.includes("missed:            { tone: 'gray'"));
    assert.ok(!/_GOAL_STATUS_META\[(g|h)\.status\]/.test(js), 'no card reads the raw status for its label');
    assert.ok(js.includes('const status = _goalShownStatus(data.goal);'));
    const step = slice(js, 'function _goalNextStep(', 'window._buildAssistantCardGoals');
    assert.ok(step.includes("h.deadlineOutcome === 'missed'") && step.includes('open the goal to set a new one'));
});

check('the counts under a headline say the same as the cards: a deadline-over goal is counted as how it ended (review of #1071)', () => {
    const s = summariseGoals([
        { status: 'on_track', deadlineOutcome: 'missed' },
        { status: 'on_track', deadlineOutcome: 'reached' },
        { status: 'at_risk' },
        { status: 'pending', deadlineOutcome: null },
    ]);
    assert.deepStrictEqual(
        { onTrack: s.onTrack, atRisk: s.atRisk, reached: s.reached, deadlinePassed: s.deadlinePassed, pending: s.pending, assessed: s.assessed },
        { onTrack: 0, atRisk: 1, reached: 1, deadlinePassed: 1, pending: 1, assessed: true },
    );
    assert.strictEqual(summariseGoals([{ status: 'pending', deadlineOutcome: 'missed' }]).assessed, true);
    for (const f of ['netlify/functions/get-assistants.ts', 'netlify/functions/manage-goals.ts']) {
        assert.match(read(f), /summariseGoals\([^\n]*deadlineOutcome: goalDeadlineOutcome\(/, f);
    }
    const js = read('assistants.js');
    assert.ok(js.includes('${gs.reached} target reached') && js.includes('${gs.deadlinePassed} deadline passed'));
});

check('chat gives the same word as the cards once the deadline is over (review of #1071)', () => {
    const chat = read('src/utils/chat-goals.ts');
    assert.ok(chat.includes("const s = goalDeadlineOutcome(g, m?.direction) ?? g.status; return GOAL_STATUS_WORDS[s] ?? s;"));
    assert.ok(chat.includes('reached: \'deadline passed, target reached') && chat.includes('missed: \'deadline passed, target not reached'));
});

// ── 2. A change names the check that compares its field ─────────────────────────────────────
check('change labels map to the check that reads the same field — and to nothing else', () => {
    const one = (field: SiteChange['field']) => describeChanges([{ field, kind: 'added', after: 'x' }])[0];
    assert.strictEqual(checkForChange(one('proof')), 'proof_vs');
    assert.strictEqual(checkForChange(one('pricing')), 'pricing_vs');
    assert.strictEqual(checkForChange(one('schema')), 'schema_vs');
    assert.strictEqual(checkForChange(one('primary_cta')), 'cta_vs');
    for (const f of ['title', 'description', 'h1', 'subheadline', 'h2'] as const) assert.strictEqual(checkForChange(one(f)), null, f);
    // "changed from" and "removed" lines keep the same prefix.
    assert.strictEqual(checkForChange(describeChanges([{ field: 'pricing', kind: 'removed', before: '£5' }])[0]), 'pricing_vs');
    assert.strictEqual(checkForChange(describeChanges([{ field: 'proof', kind: 'changed', before: 'a', after: 'b' }])[0]), 'proof_vs');
});

check('every mapped id is a real "Against competitors" check', () => {
    for (const [, id] of CHECK_FOR_CHANGE) {
        const c = DETERMINISTIC_CHECKS.find((x) => x.id === id);
        assert.ok(c, `${id} exists`);
        assert.strictEqual(c!.lens, 'compete', `${id} is a competitor check`);
    }
});

check('the payload carries checkId on the changes that have one (stored history too: it reads the text)', () => {
    const out = competitorsPayload({
        urls: ['https://rival.example'],
        rows: [{ at: '2026-12-01T10:00:00Z', changes: [{ url: 'https://rival.example', changes: ['Proof added: "5 stars"', 'Headline changed from "a" to "b"'] }] }],
        pages: {}, readAt: null, siteKey: 'site', now: new Date('2026-12-05T00:00:00Z'),
    });
    const [proof, head] = [...out.competitors[0].changes].sort((a, b) => a.text.localeCompare(b.text)).reverse();
    assert.strictEqual(proof.checkId, 'proof_vs');
    assert.ok(!('checkId' in head), 'a headline change names no check');
});

check('the card links a change only to a check your pages still miss, and opens it like the list above', () => {
    const js = read('src/components/assistant-site-audit.js');
    const card = slice(js, 'function competitorsCard(audit) {', '\n  }\n');
    assert.ok(card.includes('for (const x of behind) {'), 'built from the same "Where they\'re ahead" list');
    assert.ok(card.includes('const hits = x.checkId ? missedBy.get(x.checkId) : null;'));
    assert.ok(card.includes("if (!hits || !hits.length) return '';"), 'nothing when the check passes');
    assert.ok(card.includes('data-sa-change-check=') && card.includes('data-sa-open-item="${esc(`failed:${first.page}|${first.o.id}`)}"'));
    assert.ok(card.includes('${esc(x.text)}${linkFor(x)}</li>'));
});

// ── 3. Fixes and competitors framed ─────────────────────────────────────────────────────────
check('"Fixes and competitors" gets the card frame on the Results layout and loses it when the layout is undone', () => {
    const js = read('assistants.js');
    assert.ok(js.includes("const _GM_METRICS_CARD = ['bg-white', 'rounded-2xl', 'border', 'border-gray-200', 'shadow-sm', 'p-6'];"));
    const fn = slice(js, 'function _layoutGoalsAndMetrics(on) {', '\nconst _GM_METRICS_CARD');
    const off = slice(fn, 'if (!on) {', 'wrap.remove();');
    assert.ok(off.includes("metrics.classList.remove(..._GM_METRICS_CARD); metrics.classList.add('mb-8');"));
    assert.ok(fn.includes("metrics.classList.remove('mb-8'); metrics.classList.add(..._GM_METRICS_CARD); metricsBox.appendChild(metrics);"));
});

check('help + chat say the same', () => {
    const sql = read('db/z-mystery-shopper-followups-help-2026-12-05.sql');
    assert.ok(sql.includes("'Goals: Setting Targets and Tracking Progress'") && sql.includes("'Mystery Shopper: Each Page''s Score and Findings'"));
    for (const w of ['**Target Reached**', '**Deadline Passed**', '**Compared in**', '**Check again now**']) assert.ok(sql.includes(w), w);
    assert.strictEqual((sql.match(/;/g) || []).length, 4, 'no semicolons inside the bodies');
    const chat = slice(read('netlify/functions/chat-orchestrator.ts'), 'function mysteryShopperSurfaces(): string {', '\n}\n');
    assert.ok(chat.includes('"Compared in “<that check>” →"') && chat.includes('"Fixes and competitors" (a card of its own)'));
});

console.log(`\n${passed}/${total} passed`);
