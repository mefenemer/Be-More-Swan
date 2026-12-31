// tests/onboarding-mentor-not-hired-db.test.ts
// The set-up guide must not count the automatic Business Mentor as a hired assistant, on REAL Postgres.
//
// Every workspace gets a Mentor, live from the first page load (src/utils/mentor-provision.ts). The
// guide counted it, so "Choose your assistant" through "Your assistant goes live" were ticked for a
// customer who had hired nobody (2026-12-31).
//
// ⚠️ The database checks run ONLY against localhost (CI's rls job), like trial-lead-searches-db.test.ts.
//
// Run:  npx tsx tests/onboarding-mentor-not-hired-db.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import { computeOnboardingProgress } from '../src/utils/onboarding-progress';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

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

const ASSISTANT_STEPS = ['assistant_selection', 'assistant_onboarding', 'preparing', 'go_live'];

async function main() {
    console.log('Set-up guide — the Business Mentor is not a hired assistant');

    await check('the dashboard checklist leaves workspace roles out of both assistant lookups', () => {
        const src = readFileSync(join(root, 'netlify/functions/get-onboarding-progress.ts'), 'utf8');
        const lookups = src.split('.from(aiAssistants)').slice(1).map((s) => s.slice(0, s.indexOf('.limit(1)')));
        assert.strictEqual(lookups.length, 2);
        for (const l of lookups) assert.match(l, /takesASeat\(\)/);
    });

    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ database checks skipped — no LOCAL database (CI rls job only)'); return; }

    const schema = `onboarding_mentor_test_${Date.now()}`;
    const admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    for (const t of ['organisations', 'user_profiles', 'plans', 'ai_assistants', 'onboarding_drafts', 'users', 'org_products']) {
        await admin.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING DEFAULTS)`);
        // Only the columns each check sets matter here.
        const cols = await admin`SELECT column_name FROM information_schema.columns
            WHERE table_schema = ${schema} AND table_name = ${t} AND is_nullable = 'NO'`;
        for (const c of cols) await admin.unsafe(`ALTER TABLE ${schema}.${t} ALTER COLUMN "${c.column_name}" DROP NOT NULL`);
    }
    const client = postgres(url, { max: 4, connection: { search_path: schema } });
    const db = drizzle({ client }) as any;

    const add = (id: number, org: number, type: string | null, status = 'complete', active = true) => client`
        INSERT INTO ai_assistants (id, organisation_id, configuration, provisioning_status, is_active)
        VALUES (${id}, ${org}, ${JSON.stringify(type ? { type } : {})}::text::jsonb, ${status}, ${active})`;
    const done = (p: Awaited<ReturnType<typeof computeOnboardingProgress>>) => p.steps.filter((s) => s.done).map((s) => s.key);

    try {
        await check('only the Mentor: no assistant step, and not products either, is ticked', async () => {
            await add(10, 1, 'business_mentor');
            const p = await computeOnboardingProgress(db, 1, 1);
            assert.deepStrictEqual(done(p), []);
            assert.strictEqual(p.primaryAssistantId, null);
        });

        await check('a hired assistant still being set up ticks the first two steps, and is the one linked to', async () => {
            await add(20, 2, 'website_assistant', 'complete', false);
            await add(21, 2, 'business_mentor'); // newer than the hire
            const p = await computeOnboardingProgress(db, 2, 1);
            assert.deepStrictEqual(done(p), ['assistant_selection', 'assistant_onboarding']);
            assert.strictEqual(p.primaryAssistantId, 20);
        });

        await check('a live hired assistant ticks them all, an older row with no type included', async () => {
            await add(30, 3, 'business_mentor');
            await add(31, 3, null);
            const d = done(await computeOnboardingProgress(db, 3, 1));
            for (const k of ['products', ...ASSISTANT_STEPS]) assert.ok(d.includes(k), k);
        });

        await check('adding another: a Mentor that arrives after the baseline does not finish the new journey', async () => {
            await add(40, 4, 'blog_writer');
            const { maxAssistantId } = await computeOnboardingProgress(db, 4, 1);
            assert.strictEqual(maxAssistantId, 40);
            await add(41, 4, 'business_mentor');
            const scope = { isNewMode: true, sinceAssistantId: maxAssistantId, sinceDraftId: 0 };
            const before = done(await computeOnboardingProgress(db, 4, 1, scope));
            for (const k of ASSISTANT_STEPS) assert.ok(!before.includes(k), k);
            await add(42, 4, 'website_assistant');
            const after = done(await computeOnboardingProgress(db, 4, 1, scope));
            for (const k of ASSISTANT_STEPS) assert.ok(after.includes(k), k);
        });
    } finally {
        await client.end();
        await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
    }
}

main()
    .catch((err) => { console.error(err); process.exitCode = 1; })
    .finally(async () => { await closeDbPools(); console.log(`\n${passed} passed`); });
