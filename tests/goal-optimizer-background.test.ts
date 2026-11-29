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
    assert.match(src, /startAfterId: await readResumePoint\(\)/);
    assert.match(src, /setPlatformConfig\(CONFIG_KEYS\.GOAL_OPTIMIZER_LAST_RUN/);
    const m = src.match(/export const RUN_BUDGET_MS = (\d+) \* 60_000;/);
    assert.ok(m, 'RUN_BUDGET_MS missing');
    const minutes = Number(m![1]);
    assert.ok(minutes >= 5 && minutes <= 13, `${minutes} min must leave room for the call in flight before Netlify's 15`);
});
