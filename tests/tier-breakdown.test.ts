// tests/tier-breakdown.test.ts
//
// Run:  npx tsx tests/tier-breakdown.test.ts
//
// Admin dashboard → Subscription Tier Breakdown is split into prod and beta workspaces
// (src/utils/tier-breakdown.ts). Beta = the workspace ever had a plan_type 'beta' row, so a tester
// who moved to a paid plan is still counted under Beta, on the plan they chose.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitTierBreakdown } from '../src/utils/tier-breakdown';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// 1. Splits by beta workspace; a converted tester counts under Beta on their paid plan.
{
    const out = splitTierBreakdown([
        { organisationId: 1, planName: 'Busywork Buster' },
        { organisationId: 2, planName: 'Busywork Buster' },
        { organisationId: 3, planName: 'Saver' },
        { organisationId: 10, planName: 'Beta' },
        { organisationId: 11, planName: 'Beta' },
        { organisationId: 12, planName: 'Saver' },   // ex-tester, now paying
    ], [10, 11, 12]);
    assert.deepStrictEqual(out.prod, [{ planName: 'Busywork Buster', c: 2 }, { planName: 'Saver', c: 1 }]);
    assert.deepStrictEqual(out.beta, [{ planName: 'Beta', c: 2 }, { planName: 'Saver', c: 1 }]);
}

// 2. No beta workspaces → everything is prod; empty input → two empty lists; null name → 'Unknown'.
{
    const out = splitTierBreakdown([{ organisationId: 1, planName: null }], []);
    assert.deepStrictEqual(out, { prod: [{ planName: 'Unknown', c: 1 }], beta: [] });
    assert.deepStrictEqual(splitTierBreakdown([], [1]), { prod: [], beta: [] });
}

// 3. Ties are ordered by name so the card does not reshuffle between loads.
{
    const out = splitTierBreakdown([
        { organisationId: 1, planName: 'Saver' },
        { organisationId: 2, planName: 'Buster' },
    ], []);
    assert.deepStrictEqual(out.prod.map((t) => t.planName), ['Buster', 'Saver']);
}

// 4. Wiring: the dashboard API returns the split, and the card renders both columns.
{
    const api = read('netlify/functions/admin-api.ts');
    assert.ok(api.includes('tierBreakdownSplit,'), 'admin-api dashboard must return tierBreakdownSplit');
    assert.ok(api.includes('eq(plans.planType, BETA_PLAN_TYPE)'), 'beta workspaces = any plan_type beta row');
    const html = read('admin.html');
    assert.ok(html.includes('d.tierBreakdownSplit'), 'admin.html must read tierBreakdownSplit');
    assert.ok(html.includes("_tierCol('Prod'") && html.includes("_tierCol('Beta'"), 'card shows Prod and Beta columns');
}

console.log('tier-breakdown: all checks passed');
