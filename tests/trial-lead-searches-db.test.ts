// tests/trial-lead-searches-db.test.ts
// A free trial includes 3 lead searches (src/utils/trial-lead-searches.ts), on REAL Postgres.
//
// WHY A DATABASE TEST. The count must survive a cancelled search (its job row is deleted), must not
// charge one run twice across its many slices, and must hold when several searches start at once.
// Only the real SQL and the real lock can show that.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job), like task-metering-db.test.ts. The
// checks that need no database run everywhere.
//
// Run:  npx tsx tests/trial-lead-searches-db.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import { TRIAL_LEAD_SEARCHES } from '../src/config/discovery-limits';
import { claimTrialSearch, trialSearchAllowance, trialSearchLimitMessage } from '../src/utils/trial-lead-searches';
import { landmark } from './landmark';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

function isLocal(url: string | undefined): url is string {
    if (!url) return false;
    try { return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); }
    catch { return false; }
}

async function main() {
    console.log('Free trial — lead search limit');

    await check('the message names the limit and what to do next', () => {
        assert.match(trialSearchLimitMessage(), new RegExp(`includes ${TRIAL_LEAD_SEARCHES} lead searches`));
        assert.match(trialSearchLimitMessage(), /Choose a plan/);
        assert.match(read('faq.html'), new RegExp(`up to ${TRIAL_LEAD_SEARCHES} lead searches`), 'the FAQ must quote the same number');
    });

    await check('the worker asks before it plans or searches, approved plans included', () => {
        const w = read('netlify/functions/process-discovery-jobs.ts');
        const claim = landmark(w, 'await claimTrialSearch(');
        assert.ok(claim < landmark(w, 'await generateQueries('), 'before the planning model call');
        assert.ok(claim < landmark(w, 'await search(query'), 'before the first paid web search');
        assert.match(w.slice(claim - 250, claim), /searchCallsMade === 0/,
            'keyed on "nothing searched yet": an approved plan arrives with its cursor filled in, so "no cursor" would miss it');
    });

    await check('every button that starts a run refuses first', () => {
        const c = read('netlify/functions/discovery-campaigns.ts');
        for (const [from, to] of [["if (action === 'create')", "if (action === 'list')"],
            ["if (action === 'approve_brief')", "if (action === 'run_now')"],
            ["if (action === 'run_now')", "if (action === 'list_leads')"]]) {
            const block = c.slice(landmark(c, from), landmark(c, to));
            assert.ok(landmark(block, 'trialSearchRefusal(') < landmark(block, 'activeCampaignCapacity('), from);
        }
        const l = read('netlify/functions/lead-generation.ts');
        assert.match(l.slice(landmark(l, "if (action === 'approve_idea')")).slice(0, 3000), /trialSearchAllowance/);
    });

    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ database checks skipped — no LOCAL database (CI rls job only)'); return; }

    const schema = `trial_searches_test_${Date.now()}`;
    const admin = postgres(url, { max: 1 });
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    for (const t of ['task_ledger', 'plans', 'discovery_jobs']) {
        await admin.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
    }
    // Several connections, so searches claimed together really do race.
    const sql = postgres(url, { max: 6, connection: { search_path: schema } });
    try {
        const db = drizzle({ client: sql }) as never;
        const plan = (org: number, type: string, status = 'active') =>
            sql.unsafe(`INSERT INTO plans (organisation_id, plan_name, plan_type, status) VALUES (${org}, 'x', '${type}', '${status}')`);
        const claim = (org: number, jobId: string) => claimTrialSearch(db, { organisationId: org, assistantId: 7, jobId });
        const rows = async (org: number) => Number((await sql.unsafe(`SELECT COUNT(*) AS n FROM task_ledger WHERE organisation_id = ${org}`))[0].n);

        await check('a trial gets its searches, then no more', async () => {
            await plan(1, 'trial');
            for (let i = 0; i < TRIAL_LEAD_SEARCHES; i++) assert.equal(await claim(1, `a${i}`), true);
            assert.equal(await claim(1, 'one-too-many'), false);
            assert.deepEqual(await trialSearchAllowance(db, 1), { onTrial: true, ok: false, used: TRIAL_LEAD_SEARCHES, limit: TRIAL_LEAD_SEARCHES });
        });

        await check('a run already counted carries on, and is counted once', async () => {
            assert.equal(await claim(1, 'a0'), true);
            assert.equal(await rows(1), TRIAL_LEAD_SEARCHES);
        });

        await check('counting a search charges no task', async () => {
            const [r] = await sql.unsafe('SELECT SUM(units) AS n FROM task_ledger');
            assert.equal(Number(r.n), 0);
        });

        await check('searches started together cannot share the last place', async () => {
            await plan(2, 'trial');
            const got = await Promise.all(Array.from({ length: 6 }, (_, i) => claim(2, `b${i}`)));
            assert.equal(got.filter(Boolean).length, TRIAL_LEAD_SEARCHES);
        });

        await check('a run that failed before searching is given back; one that searched is not', async () => {
            await plan(3, 'trial');
            await claim(3, 'c0'); await claim(3, 'c1');
            await sql.unsafe(`INSERT INTO discovery_jobs (job_id, organisation_id, campaign_id, status, search_calls_made)
                              VALUES ('c0', 3, 1, 'failed', 0), ('c1', 3, 1, 'failed', 4)`);
            assert.equal((await trialSearchAllowance(db, 3)).used, 1);
        });

        await check('cancelling a search (its job is deleted) does not give one back', async () => {
            await sql.unsafe(`DELETE FROM discovery_jobs WHERE job_id = 'c1'`);
            assert.equal((await trialSearchAllowance(db, 3)).used, 1);
        });

        await check('choosing a plan lifts the limit at once', async () => {
            await sql.unsafe(`UPDATE plans SET plan_type = 'subscription' WHERE organisation_id = 1`);
            assert.equal(await claim(1, 'after-paying'), true);
            assert.equal((await trialSearchAllowance(db, 1)).onTrial, false);
        });

        await check('paid, beta and plan-less workspaces are never limited or counted', async () => {
            await plan(4, 'subscription'); await plan(5, 'beta');
            for (const org of [4, 5, 6]) {
                for (let i = 0; i < TRIAL_LEAD_SEARCHES + 2; i++) assert.equal(await claim(org, `o${org}-${i}`), true);
                assert.equal(await rows(org), 0);
            }
        });
    } finally {
        await sql.end();
        await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
    }
}

main().then(async () => { await closeDbPools(); console.log(`\n${passed} checks passed`); });
