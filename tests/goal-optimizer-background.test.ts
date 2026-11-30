// Goals that correct themselves: the nightly run is a dispatcher + `-background` worker, and the
// worker pages through EVERY eligible assistant by id (2026-11-29, follow-up to PR #950).
//
// A scheduled Netlify function is killed at ~10s — one or two model calls across every customer —
// so the 04:00 UTC cron only dispatches (awaited fetch, 202) and the work runs with a 15-minute limit.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { walkByIdCursor } from '../src/utils/id-cursor-walk';
import { triggerGoalOptimizerRun, GOAL_OPTIMIZER_WORKER_PATH } from '../src/utils/trigger-goal-optimizer';
import { landmark } from './landmark';
import { runGoalOptimizerCore, ADJUST_COOLDOWN_MS, type OptimizerDeps, type OptimizerAssistant, type GoalOptimizerResult } from '../src/utils/goal-optimizer-core';
import { isManualMetric, AUTONOMOUS_TUNABLE_FIELDS } from '../src/config/goal-metrics';
import { CONFIG_KEYS, JOB_OWNED_KEYS, isRuntimeStateKey } from '../src/utils/platform-config';
import { execFileSync } from 'node:child_process';
import { canonicalJson } from '../src/utils/site-hosting';

const read = (p: string) => readFileSync(p, 'utf8');
const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: (i + 1) * 3 })); // gaps, like a real table

/** A fake table: rows with id > afterId, ascending, at most limit. Records each call. */
function fakeTable(rows: { id: number }[]) {
    const calls: Array<[number, number]> = [];
    return {
        calls,
        loadPage: async (afterId: number, limit: number) => {
            calls.push([afterId, limit]);
            return rows.filter(r => r.id > afterId).slice(0, limit);
        },
    };
}

// ── Paging ───────────────────────────────────────────────────────────────────

test('every row is handled once, in id order, across pages, cursor = last id of the page', async () => {
    const rows = ids(250);
    const t = fakeTable(rows);
    const seen: number[] = [];
    const r = await walkByIdCursor({ pageSize: 100, loadPage: t.loadPage, handle: async x => { seen.push(x.id); }, shouldStop: () => false });
    assert.deepEqual(seen, rows.map(x => x.id));
    assert.deepEqual(t.calls, [[0, 100], [300, 100], [600, 100]]);
    assert.deepEqual(r, { scanned: 250, pages: 3, truncated: false, resumeAfterId: null });
});

test('an exact multiple of the page size reads one empty page and stops', async () => {
    const t = fakeTable(ids(200));
    const r = await walkByIdCursor({ pageSize: 100, loadPage: t.loadPage, handle: async () => {}, shouldStop: () => false });
    assert.equal(r.scanned, 200);
    assert.equal(r.pages, 3);
    assert.equal(t.calls.at(-1)![0], 600);
});

test('out of time: stops BEFORE the next row and reports the last one finished', async () => {
    const rows = ids(250);
    let handled = 0;
    const r = await walkByIdCursor({
        pageSize: 100, loadPage: fakeTable(rows).loadPage,
        handle: async () => { handled++; }, shouldStop: () => handled >= 120,
    });
    assert.equal(r.scanned, 120);
    assert.equal(r.truncated, true);
    assert.equal(r.resumeAfterId, rows[119].id);
});

test('resuming walks to the end, then wraps round to the start — every row once', async () => {
    const rows = ids(250);
    const seen: number[] = [];
    const resumeFrom = rows[149].id;
    const r = await walkByIdCursor({
        startAfterId: resumeFrom, pageSize: 100, loadPage: fakeTable(rows).loadPage,
        handle: async x => { seen.push(x.id); }, shouldStop: () => false,
    });
    assert.deepEqual(seen, [...rows.slice(150), ...rows.slice(0, 150)].map(x => x.id));
    assert.equal(new Set(seen).size, 250);
    assert.deepEqual({ truncated: r.truncated, resumeAfterId: r.resumeAfterId }, { truncated: false, resumeAfterId: null });
});

test('a run that handles nothing keeps the old resume point instead of starting over', async () => {
    const r = await walkByIdCursor({ startAfterId: 42, pageSize: 100, loadPage: fakeTable(ids(250)).loadPage, handle: async () => {}, shouldStop: () => true });
    assert.deepEqual({ truncated: r.truncated, resumeAfterId: r.resumeAfterId }, { truncated: true, resumeAfterId: 42 });
});

test('an empty table is one read and done', async () => {
    const r = await walkByIdCursor({ pageSize: 100, loadPage: fakeTable([]).loadPage, handle: async () => {}, shouldStop: () => false });
    assert.deepEqual(r, { scanned: 0, pages: 1, truncated: false, resumeAfterId: null });
});

// ── Hand-off ─────────────────────────────────────────────────────────────────

const realFetch = globalThis.fetch;
const env = { ...process.env };
afterEach(() => { globalThis.fetch = realFetch; process.env = { ...env }; });

function stubFetch(respond: () => Promise<Response>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return respond(); }) as typeof fetch;
    return calls;
}

test('the dispatch POSTs to the -background worker with the cron secret and counts 202 as accepted', async () => {
    process.env.CRON_TRIGGER_SECRET = 's3cret';
    process.env.BASE_URL = 'https://example.test/';
    const calls = stubFetch(async () => new Response(null, { status: 202 }));
    assert.equal(await triggerGoalOptimizerRun('daily-cron'), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://example.test/.netlify/functions/autonomous-goal-optimizer-background');
    assert.ok(GOAL_OPTIMIZER_WORKER_PATH.endsWith('-background'));
    assert.equal(calls[0].init.method, 'POST');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer s3cret');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { reason: 'daily-cron' });
});

test('a refused or failed dispatch says so (false), never a silent "nothing off track"', async () => {
    process.env.CRON_TRIGGER_SECRET = 's3cret';
    process.env.BASE_URL = 'https://example.test';
    stubFetch(async () => new Response('no', { status: 500 }));
    assert.equal(await triggerGoalOptimizerRun('x'), false);
    stubFetch(async () => { throw new Error('network'); });
    assert.equal(await triggerGoalOptimizerRun('x'), false);
});

test('no secret = no dispatch at all', async () => {
    delete process.env.CRON_TRIGGER_SECRET;
    process.env.BASE_URL = 'https://example.test';
    const calls = stubFetch(async () => new Response(null, { status: 202 }));
    assert.equal(await triggerGoalOptimizerRun('x'), false);
    assert.equal(calls.length, 0);
});

test('the trigger AWAITS the fetch, or the worker can be frozen before it is invoked', () => {
    assert.match(read('src/utils/trigger-goal-optimizer.ts'), /const res = await fetch\(/);
});

test('⚠️ neither entry point runs the work inline — both dispatch; the worker runs it', () => {
    for (const rel of ['netlify/functions/autonomous-goal-optimizer.ts', 'netlify/functions/run-goal-optimizer.ts']) {
        const src = read(rel);
        const handler = src.slice(landmark(src, 'export default withLambda'));
        assert.doesNotMatch(handler, /runGoalOptimizer\(/, `${rel} runs the optimizer inline — it will be killed at ~10s`);
        assert.match(handler, /await triggerGoalOptimizerRun\(/, `${rel} does not dispatch to the background worker`);
        assert.match(handler, /dispatched \? 202 :/);
    }
    assert.match(read('netlify/functions/autonomous-goal-optimizer-background.ts'), /await runGoalOptimizer\(\)/);
});

test('the worker and the staging trigger fail closed on the shared secret', () => {
    for (const rel of ['netlify/functions/autonomous-goal-optimizer-background.ts', 'netlify/functions/run-goal-optimizer.ts']) {
        const src = read(rel);
        assert.match(src, /if \(!secret\)/, `${rel} must refuse when CRON_TRIGGER_SECRET is unset`);
        assert.match(src, /statusCode: 503/);
        assert.match(src, /statusCode: 401/);
        assert.ok(landmark(src, 'statusCode: 401') < landmark(src, rel.includes('background') ? 'runGoalOptimizer()' : 'triggerGoalOptimizerRun('), `${rel}: auth before work`);
    }
});

test('the cron stays on the dispatcher; the worker has no schedule; staging pokes the trigger', () => {
    const toml = read('netlify.toml');
    assert.match(toml, /\[functions\.autonomous-goal-optimizer\]\s*\n\s*schedule\s*=\s*"0 4 \* \* \*"/);
    assert.doesNotMatch(toml, /\[functions\.autonomous-goal-optimizer-background\]/);
    const wf = read('.github/workflows/staging-crons.yml');
    assert.match(wf, /^\s+run-goal-optimizer\s+86400\s+\d+$/m, 'staging never fires Netlify crons — the workflow must call the trigger');
});

test('the worker pages by id from the saved resume point, inside the 15-minute background limit', async () => {
    const src = read('netlify/functions/autonomous-goal-optimizer.ts');
    assert.match(src, /gt\(aiAssistants\.id, afterId\)/);
    assert.match(src, /\.orderBy\(asc\(aiAssistants\.id\)\)/);
    assert.match(src, /^\s+readResumePoint,$/m);
    assert.match(src, /setPlatformConfig\(CONFIG_KEYS\.GOAL_OPTIMIZER_LAST_RUN/);
    const m = src.match(/export const RUN_BUDGET_MS = (\d+) \* 60_000;/);
    assert.ok(m, 'RUN_BUDGET_MS missing');
    const minutes = Number(m![1]);
    assert.ok(minutes >= 5 && minutes <= 13, `${minutes} min must leave room for the call in flight before Netlify's 15`);
});

// ── The worker's rules, run with fakes (src/utils/goal-optimizer-core.ts) ───────────────────────


const FIELD = 'posting_frequency';
const assistant = (id: number, orgId = 1): OptimizerAssistant => ({
    id, name: `A${id}`, role: 'Social Media Assistant', organisationId: orgId, userId: 100 + id,
    onboardingContext: { [FIELD]: 'once a week' },
});

/** Run the core and insist it really ran (not skipped for the lock). */
async function run(deps: OptimizerDeps): Promise<GoalOptimizerResult> {
    const r = await runGoalOptimizerCore(deps);
    assert.ok(!('skipped' in r), 'the run was skipped for the lock');
    return r as GoalOptimizerResult;
}

/** A fake estate. Every dep records its call, so tests can read the order and the counts. */
function fakeWorld(assistants: OptimizerAssistant[], over: Partial<OptimizerDeps> = {}) {
    const calls: string[] = [];
    const audits: Array<{ id: number; at: number }> = [];
    const charges: string[] = [];
    const summaries: any[] = [];
    let clock = 1_000_000;
    const deps: OptimizerDeps = {
        now: () => clock,
        budgetMs: 12 * 60_000,
        pageSize: 100,
        goalAdjustmentTasks: 2,
        readResumePoint: async () => summaries.at(-1)?.resumeAfterId ?? null,
        loadPage: async (afterId, limit) => assistants.filter(a => a.id > afterId).slice(0, limit),
        tierAllows: async () => { calls.push('tier'); return true; },
        offTrackGoals: async (a) => { calls.push(`offTrack:${a.id}`); return [{ id: 900 + a.id, metricKey: 'instagram_followers' }]; },
        adjustedSince: async (id, since) => { calls.push(`recent:${id}`); return audits.some(x => x.id === id && x.at >= since.getTime()); },
        hasCapacity: async () => { calls.push('capacity'); return true; },
        generate: async (a) => { calls.push(`model:${a.id}`); return JSON.stringify({ field: FIELD, value: 'three times a week' }); },
        aiDisabled: async () => false,
        claimRun: async () => true,
        releaseRun: async () => {},
        noteSkipped: async () => {},
        // The real one is a transaction: the audit row exists exactly when the save happened.
        saveWithAudit: async (a) => { calls.push(`save+audit:${a.id}`); audits.push({ id: a.id, at: clock }); return 'saved'; },
        notify: async (a) => { calls.push(`notify:${a.id}`); return true; },
        charge: async (a, ref) => { calls.push(`charge:${a.id}`); charges.push(ref); },
        writeSummary: async (s) => { summaries.push(s); },
        log: () => {},
        ...over,
    };
    return { deps, calls, audits, charges, summaries, tick: (ms: number) => { clock += ms; } };
}

test('fixtures are real: a polled metric, a manual one, and an allowed field', () => {
    assert.equal(isManualMetric('instagram_followers'), false);
    assert.equal(isManualMetric('manual_revenue'), true);
    assert.ok(AUTONOMOUS_TUNABLE_FIELDS[FIELD]);
});

test('per assistant: plan → off track → not adjusted tonight → capacity → model → save+audit → notify → charge', async () => {
    const w = fakeWorld([assistant(7)]);
    const r = await run(w.deps);
    assert.deepEqual(w.calls, ['tier', 'offTrack:7', 'recent:7', 'capacity', 'model:7', 'save+audit:7', 'notify:7', 'charge:7']);
    assert.deepEqual(w.charges, [`goal:907:${FIELD}`]);
    assert.equal(r.adjusted, 1);
});

test('⚠️ a second run the same night changes and charges nothing (retry, re-dispatch or manual POST)', async () => {
    const w = fakeWorld([assistant(1), assistant(2), assistant(3)]);
    await run(w.deps);
    w.tick(10 * 60_000);
    const again = await run(w.deps);
    assert.equal(again.adjusted, 0);
    assert.equal(again.skippedRecent, 3);
    assert.equal(w.charges.length, 3, 'one charge per assistant per night');
    assert.equal(w.calls.filter(c => c.startsWith('model:')).length, 3, 'no model call on the rerun');
    // The next night, it is allowed again.
    w.tick(ADJUST_COOLDOWN_MS);
    assert.equal((await run(w.deps)).adjusted, 3);
});

test('no capacity: no model call, no charge', async () => {
    const w = fakeWorld([assistant(1)], { hasCapacity: async () => false });
    const r = await run(w.deps);
    assert.ok(!w.calls.some(c => c.startsWith('model:')));
    assert.equal(w.charges.length, 0);
    assert.equal(r.adjusted, 0);
});

test('free (0 tasks): capacity is not asked', async () => {
    const w = fakeWorld([assistant(1)], { goalAdjustmentTasks: 0 });
    await run(w.deps);
    assert.ok(!w.calls.includes('capacity'));
});

test('user-reported goals never trigger a rewrite', async () => {
    const w = fakeWorld([assistant(1)], { offTrackGoals: async () => [{ id: 1, metricKey: 'manual_revenue' }] });
    await run(w.deps);
    assert.ok(!w.calls.some(c => c.startsWith('model:') || c.startsWith('save')));
});

test('a field off the allow-list, or an unchanged value, is never saved', async () => {
    for (const reply of [{ field: 'hard_rules', value: 'x' }, { field: FIELD, value: 'once a week' }, { field: FIELD, value: '  ' }]) {
        const w = fakeWorld([assistant(1)], { generate: async () => JSON.stringify(reply) });
        await run(w.deps);
        assert.ok(!w.calls.some(c => c.startsWith('save')), JSON.stringify(reply));
    }
});

test('the brief changed while the model wrote (owner edit / concurrent run): nothing logged, told or charged', async () => {
    const w = fakeWorld([assistant(1)], { saveWithAudit: async () => 'changed' });
    const r = await run(w.deps);
    assert.equal(r.conflicts, 1);
    assert.equal(r.becameIneligible, 0);
    assert.ok(!w.calls.some(c => /^(notify|charge):/.test(c)));
});

test('⚠️ switched off / paused / archived after its page was read: not told, not charged, counted apart', async () => {
    const w = fakeWorld([assistant(1)], { saveWithAudit: async () => 'ineligible' });
    const r = await run(w.deps);
    assert.equal(r.becameIneligible, 1);
    assert.equal(r.conflicts, 0, 'an owner switch-off is not an edit conflict');
    assert.ok(!w.calls.some(c => /^(notify|charge):/.test(c)));
    assert.equal(w.summaries[0].becameIneligible, 1, 'the summary shows the guard firing');
});

test('save + audit fail together: nothing told, nothing charged, and a rerun may try again', async () => {
    const w = fakeWorld([assistant(1)], { saveWithAudit: async () => { throw new Error('audit insert failed → rolled back'); } });
    const r = await run(w.deps);
    assert.equal(r.failed, 1);
    assert.ok(!w.calls.some(c => /^(notify|charge):/.test(c)));
});

test('⚠️ AI switched off mid-run: stops before the next assistant, resumes from there, says why', async () => {
    let off = false;
    const w = fakeWorld(Array.from({ length: 5 }, (_, i) => assistant(i + 1)), { aiDisabled: async () => off });
    const base = w.deps.charge;
    w.deps.charge = async (a, ref) => { await base(a, ref); if (a.id === 2) off = true; };
    const r = await run(w.deps);
    assert.equal(r.adjusted, 2);
    assert.equal(r.haltReason, 'ai_disabled');
    assert.equal(r.truncated, true);
    assert.equal(r.resumeAfterId, 2, 'assistant 3 was never handled, so tomorrow starts there');
    assert.equal(w.calls.filter(c => c.startsWith('model:')).length, 2);
});

test('a notification that does not land is retried once; still nothing = not charged', async () => {
    let n = 0;
    const w = fakeWorld([assistant(1)], { notify: async () => { n++; return false; } });
    const r = await run(w.deps);
    assert.equal(n, 2);
    assert.equal(w.charges.length, 0);
    assert.equal(r.savedUncharged, 1);

    let m = 0;
    const w2 = fakeWorld([assistant(1)], { notify: async () => (++m === 2) });
    assert.equal((await run(w2.deps)).adjusted, 1, 'second attempt landed → charged');
});

test('one assistant throwing does not stop the ones after it', async () => {
    const w = fakeWorld([assistant(1), assistant(2), assistant(3)]);
    const base = w.deps.offTrackGoals;
    w.deps.offTrackGoals = async (a) => { if (a.id === 2) throw new Error('bad row'); return base(a); };
    const r = await run(w.deps);
    assert.deepEqual({ adjusted: r.adjusted, failed: r.failed }, { adjusted: 2, failed: 1 });
});

test('every assistant across pages, and a timed-out run resumes where it stopped the next night', async () => {
    const estate = Array.from({ length: 250 }, (_, i) => assistant(i + 1, (i % 7) + 1));
    const w = fakeWorld(estate);
    const base = w.deps.generate;
    w.deps.generate = async (a, s, u) => { w.tick(5_000); return base(a, s, u); }; // 5s a model call
    const first = await run(w.deps);
    assert.equal(first.truncated, true);
    assert.ok(first.adjusted > 100 && first.adjusted < 250, `got ${first.adjusted}`);
    assert.equal(first.resumeAfterId, first.adjusted, 'resume after the last assistant finished');
    assert.equal(w.summaries.length, 1);

    w.tick(ADJUST_COOLDOWN_MS);
    const second = await run(w.deps);
    const modelled = w.calls.filter(c => c.startsWith('model:')).map(c => Number(c.slice(6)));
    assert.equal(modelled[first.adjusted], first.adjusted + 1, 'second night starts after the resume point');
    assert.ok(new Set(modelled).size === 250, 'by the second night every assistant has had a turn');
    assert.ok(second.adjusted > 0);
});

test('a run that fails partway saves its summary with the error and where it got to', async () => {
    const estate = Array.from({ length: 150 }, (_, i) => assistant(i + 1));
    const w = fakeWorld(estate);
    w.deps.loadPage = async (afterId, limit) => {
        if (afterId >= 100) throw new Error('CONNECT_TIMEOUT');
        return estate.filter(a => a.id > afterId).slice(0, limit);
    };
    const r = await run(w.deps);
    assert.equal(r.error, 'CONNECT_TIMEOUT');
    assert.equal(r.adjusted, 100);
    assert.equal(r.resumeAfterId, 100);
    assert.equal(w.summaries.length, 1);
    assert.equal(w.summaries[0].resumeAfterId, 100);
    assert.equal(w.summaries[0].error, 'CONNECT_TIMEOUT');
});

test('one run at a time: a second run while the lock is held does nothing and writes nothing', async () => {
    let held: string | null = null;
    const released: string[] = [];
    const w = fakeWorld([assistant(1)], {
        claimRun: async (id) => { if (held) return false; held = id; return true; },
        releaseRun: async (id) => { released.push(id); if (held === id) held = null; },
    });
    const noted: string[] = [];
    w.deps.noteSkipped = async (id) => { noted.push(id); };
    held = 'someone-else';
    const r = await runGoalOptimizerCore(w.deps);
    assert.deepEqual(r, { skipped: 'already_running' });
    assert.equal(noted.length, 1, 'the turned-away run leaves a trace on the lock row');
    assert.equal(w.summaries.length, 0, 'never overwrites the running one\'s resume point');
    assert.equal(w.calls.length, 0);

    held = null;
    await run(w.deps);
    assert.equal(released.length, 1, 'the lock is released after the run');
    assert.equal(held, null);
});

test('a lock release that fails is logged, and does not hide the result', async () => {
    const logs: string[] = [];
    const w = fakeWorld([assistant(1)], { releaseRun: async () => { throw new Error('connection dropped'); }, log: (m) => { logs.push(m); } });
    const r = await run(w.deps);
    assert.equal(r.adjusted, 1);
    assert.ok(logs.some(m => m.includes('could not release the run lock')), logs.join('\n'));
});

test('the lock is released even when the run throws', async () => {
    let released = 0;
    const w = fakeWorld([assistant(1)], {
        readResumePoint: async () => { throw new Error('settings unreadable'); },
        releaseRun: async () => { released++; },
    });
    await assert.rejects(runGoalOptimizerCore(w.deps));
    assert.equal(released, 1);
});

test('AI already off at the start: no walk, but the summary says so and keeps the resume point', async () => {
    const w = fakeWorld([assistant(1)], { aiDisabled: async () => true, readResumePoint: async () => 42 });
    const r = await run(w.deps);
    assert.equal(r.haltReason, 'ai_disabled');
    assert.equal(r.resumeAfterId, 42);
    assert.equal(w.calls.length, 0);
    assert.equal(w.summaries.length, 1);
    assert.equal(w.summaries[0].haltReason, 'ai_disabled');
});

test('the real worker wires the guard, the compare-and-swap and the audit row it reads back', () => {
    const src = read('netlify/functions/autonomous-goal-optimizer.ts');
    assert.match(src, /return runGoalOptimizerCore\(\{/);
    assert.match(src, /budgetMs: RUN_BUDGET_MS/);
    assert.match(src, /saveWithAudit: \(a, newCtx, change\) => saveGoalChange\(db, a, newCtx, change\),/);
    assert.match(src, /export function saveGoalChange\([\s\S]*?return db\.transaction\(async \(tx\) => \{/);
    assert.match(src, /IS NOT DISTINCT FROM \$\{before\}::jsonb/);
    assert.match(src, /aiDisabled: isGlobalAiDisabled,/);
    assert.doesNotMatch(src, /return \{ skipped: 'ai_disabled' \}/, 'AI-off is recorded by the core, not skipped silently');
    // ⚠️ The owner may switch it off, pause or archive the assistant after its page was read: the save
    // re-checks the same eligibility the page read used.
    const save = src.slice(landmark(src, 'export function saveGoalChange('));
    assert.match(save, /stillEligible\(\),/);
    // No row written → say why: still eligible means the brief changed, otherwise the owner stopped it.
    assert.match(save, /return still \? 'changed' : 'ineligible';/);
    assert.match(save, /return 'saved';/);
    // A turned-away run notes itself on the lock row without touching updated_at (the lease).
    const note = src.slice(landmark(src, 'noteSkipped: async'), landmark(src, 'loadPage: '));
    assert.match(note, /jsonb_build_object\('lastSkippedAt'/);
    // …and the next claim carries it over instead of wiping it.
    const claim = src.slice(landmark(src, 'claimRun: async'), landmark(src, 'releaseRun: async'));
    assert.match(claim, /EXCLUDED\.value \|\| jsonb_strip_nulls\(jsonb_build_object\(\s*'lastSkippedAt', platform_config\.value->'lastSkippedAt'/);
    // An expected overlap is a warning, not an error.
    const core = read('src/utils/goal-optimizer-core.ts');
    const skip = core.slice(landmark(core, 'if (!(await deps.claimRun(runId)))'), landmark(core, "return { skipped: 'already_running' };"));
    assert.match(skip, /console\.warn\(msg/);
    assert.doesNotMatch(note, /updated_at/);
    assert.match(src, /\.where\(and\(stillEligible\(\), gt\(aiAssistants\.id, afterId\)\)\)/);
    // The lock is atomic in SQL and frees itself after the 15-minute hard limit.
    assert.match(src, /ON CONFLICT \(key\) DO UPDATE[\s\S]*?SET value = EXCLUDED\.value[\s\S]*?updated_at = now\(\)\s+WHERE platform_config\.value \? 'releasedAt'/);
    assert.match(src, /const LOCK_STALE_MINUTES = 16;/);
    const sqlFile = read('db/z-audit-logs-goal-optimizer-index.sql');
    assert.match(sqlFile, /CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_logs_autonomous_optimize_idx ON audit_logs \(resource_id, created_at\) WHERE action_type = 'AUTONOMOUS_OPTIMIZE'/);
    assert.equal((sqlFile.match(/;/g) || []).length, 0, 'one statement: CONCURRENTLY cannot run in a transaction');
    assert.match(src, /gte\(auditLogs\.createdAt, since\)/);
    // The guard reads the same action the audit writes.
    assert.equal((src.match(/actionType, AUDIT_ACTION\)|actionType: AUDIT_ACTION/g) || []).length, 2);
    assert.match(read('netlify/functions/autonomous-goal-optimizer-background.ts'), /statusCode: 200, body: JSON\.stringify\(\{ error/);
});

test('the goal optimizer\'s lock and resume point are never written by hand in Admin / Master Data', () => {
    assert.match(read('netlify/functions/admin-api.ts'), /if \(isJobOwnedKey\(cfgKey\)\)/);
    const md = read('netlify/functions/master-data-api.ts');
    assert.equal((md.match(/isJobOwnedKey\(/g) || []).length, 2, 'master data: POST and DELETE');
    assert.deepEqual([...JOB_OWNED_KEYS].sort(), ['goal_optimizer.last_run', 'goal_optimizer.lock']);
});

test('⚠️ every row a job writes about its own database is kept out of seeds', () => {
    // Every setPlatformConfig caller except Admin's own settings screens is a job writing runtime state.
    const SETTINGS_WRITERS = new Set(['netlify/functions/admin-platform-reviews.ts']);
    const files = execFileSync('git', ['grep', '-l', 'setPlatformConfig(', '--', 'netlify', 'src'], { encoding: 'utf8' })
        .trim().split('\n').filter(f => f !== 'src/utils/platform-config.ts' && !SETTINGS_WRITERS.has(f));
    assert.ok(files.length >= 10, `found ${files.length} writers`);
    const values = CONFIG_KEYS as Record<string, string>;
    for (const f of files) {
        const src = read(f);
        // Every call, whatever its first argument: a literal or computed key must not slip past unchecked.
        for (const m of src.matchAll(/setPlatformConfig\(\s*([^,)]*)/g)) {
            const arg = m[1].trim();
            const lit = arg.match(/^'([^']+)'$/);
            const key = lit ? lit[1]
                : arg.startsWith('CONFIG_KEYS.') ? values[arg.slice(12)]
                : /^[A-Za-z_]\w*$/.test(arg) ? (src.match(new RegExp(`const ${arg} = '([^']+)'`)) || [])[1]
                : undefined;
            assert.ok(key, `${f}: could not resolve the key \`${arg}\` — use a constant, and add it to RUNTIME_STATE_KEYS`);
            assert.ok(isRuntimeStateKey(key), `${f} writes ${key}, which is missing from RUNTIME_STATE_KEYS`);
        }
    }
    // Writers that skip setPlatformConfig. Each known one is accounted for; a new file fails until it is.
    const RAW_WRITERS: Record<string, string> = {
        'src/utils/platform-config.ts': 'setPlatformConfig itself',
        'netlify/functions/db-seed.ts': 'the seed import',
        'netlify/functions/admin-api.ts': 'settings screens + pending_role_change:<uuid> (RUNTIME_STATE_PREFIXES)',
        'netlify/functions/master-data-api.ts': 'hand edits (isJobOwnedKey guard)',
        'netlify/functions/site-theme.ts': 'site theme setting',
        'netlify/functions/autonomous-goal-optimizer.ts': 'goal_optimizer.lock (in RUNTIME_STATE_KEYS)',
    };
    // Raw SQL as well as drizzle, and every verb: a job can keep its state with an UPDATE or DELETE alone.
    const raw = execFileSync('git', ['grep', '-ilE', '(INTO|UPDATE|DELETE FROM) platform_config|(insert|update|delete)\\(platformConfig\\)', '--', 'netlify', 'src'], { encoding: 'utf8' })
        .trim().split('\n');
    for (const f of raw) assert.ok(RAW_WRITERS[f], `${f} writes platform_config directly — if it is a job's own state, add its key to RUNTIME_STATE_KEYS, then list it here`);
    assert.ok(isRuntimeStateKey(CONFIG_KEYS.GOAL_OPTIMIZER_LOCK));
    assert.ok(isRuntimeStateKey('pending_role_change:7d1c-uuid'), 'a pending super_admin promotion names a users.id of THIS database');
    // admin-api builds the key from the same constant, so the prefix cannot drift from what it writes.
    const admin = read('netlify/functions/admin-api.ts');
    assert.ok(!admin.includes('`pending_role_change:'), 'no hand-typed prefix left in admin-api');
    assert.match(admin, /key:\s*`\$\{ROLE_CHANGE_REQUEST_PREFIX\}\$\{requestId\}`/);
    assert.ok(!isRuntimeStateKey('pending_role_changes'), 'prefix match only, with its colon');
});

test('seeds skip runtime state on export, dry run and apply', () => {
    const seed = read('netlify/functions/db-seed.ts');
    assert.match(seed, /\.filter\(r => !isRuntimeStateKey\(r\.key\)\)/, 'export');
    assert.match(seed, /if \(isRuntimeStateKey\(row\.key\)\) continue;/, 'apply');
    assert.match(seed, /if \(isRuntimeStateKey\(row\.key\)\) \{ stats\.skips\+\+; continue; \}/, 'dry run');
    // The dry run compares jsonb by content, so an identical row counts as a skip, not an update.
    assert.match(seed, /const changed = canonicalJson\(ex\.value\) !== canonicalJson\(row\.value\);/);
    assert.equal(canonicalJson({ b: 1, a: [1, { y: 2, x: 1 }] }), canonicalJson({ a: [1, { x: 1, y: 2 }], b: 1 }));
    assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: '1' }));
});
