// tests/admin-workspace-billing.test.ts
// Admin → Workspaces, checked on prod 2026-12-09:
//   1. "Paying" counted 100%-off comps (Kudzu and Be More Swan paid £0.00) as paying customers.
//   2. "Renews / ends" was blank for every subscription: plans.expires_at stays empty, the date is in Stripe.
//   3. Connection expiry showed raw access-token dates: Google always "today", Asana/Jira a past date while active.
// Run: npx tsx tests/admin-workspace-billing.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { applyStripeBilling, mapWorkspaceSummaryRow, WORKSPACE_SUMMARY_SQL, onPaidPlan } from '../src/utils/admin-workspaces';
import { subscriptionTerms, withTimeout, type SubscriptionTerms } from '../src/utils/admin-workspace-stripe';
import { expiryState, loadWorkspaceDetail } from '../src/utils/admin-workspace-detail';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
const pending: Promise<void>[] = [];
function check(name: string, fn: () => void | Promise<void>) {
    pending.push((async () => {
        try { await fn(); passed++; console.log(`  ✓ ${name}`); }
        catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
    })());
}
const dialect = new PgDialect();

const now = new Date('2026-12-09T12:00:00Z');
const row = (o: Record<string, unknown>) => mapWorkspaceSummaryRow({ id: 1, name: 'W', plan_status: 'active', plan_type: 'subscription', plan_name: 'The Busywork Buster', ...o }, now);
const billed = (monthlyGbp: number, discount: string | null = null) => ({ monthlyGbp, discount, interval: 'month' as const });

// ── 1. Paying ────────────────────────────────────────────────────────────────
check('a 100%-off comp is not paying; a billed plan is', () => {
    const [comp, pays] = applyStripeBilling(
        [row({ id: 40, stripe_subscription_id: 'sub_comp' }), row({ id: 43, stripe_subscription_id: 'sub_pay' })],
        new Map([['sub_comp', billed(0, 'LAUNCH 100% off')], ['sub_pay', billed(29)]]),
    );
    assert.deepStrictEqual([comp.paying, comp.billingSource, comp.billedMonthlyGbp, comp.billingDiscount], [false, 'stripe', 0, 'LAUNCH 100% off']);
    assert.deepStrictEqual([pays.paying, pays.billingSource, pays.billedMonthlyGbp], [true, 'stripe', 29]);
});

check('beta, trial, expired and subscription-less plans are never paying', () => {
    const out = applyStripeBilling([
        row({ plan_type: 'beta', stripe_subscription_id: 'sub_b' }),
        row({ plan_type: 'trial', stripe_subscription_id: 'sub_t' }),
        row({ plan_status: 'expired', stripe_subscription_id: 'sub_e' }),
        row({ stripe_subscription_id: null }),
        row({ plan_status: null, plan_type: null, plan_name: null }),
    ], new Map([['sub_b', billed(29)], ['sub_t', billed(29)], ['sub_e', billed(29)]]));
    assert.deepStrictEqual(out.map((w) => [w.paying, w.billingSource]), Array(5).fill([false, 'none']));
});

check('when Stripe does not answer, the plan decides and the row says it was not checked', () => {
    const [a] = applyStripeBilling([row({ stripe_subscription_id: 'sub_x' })], null);
    const [b] = applyStripeBilling([row({ stripe_subscription_id: 'sub_y' })], new Map());
    for (const w of [a, b]) assert.deepStrictEqual([w.paying, w.billingSource, w.billedMonthlyGbp], [true, 'unchecked', null]);
});

check('past_due, cancelling and downgrading are still on a paid plan', () => {
    for (const s of ['past_due', 'cancelling', 'downgrading']) assert.ok(onPaidPlan({ planStatus: s, planType: 'subscription' }), s);
    assert.ok(!onPaidPlan({ planStatus: 'cancelled', planType: 'subscription' }));
});

check('the list query reads the subscription id, and the API never sends it to the page', () => {
    const q = dialect.sqlToQuery(WORKSPACE_SUMMARY_SQL as SQL).sql;
    assert.match(q, /pl\.stripe_subscription_id/);
    assert.match(q, /p\.stripe_subscription_id/);
    const api = read('netlify/functions/admin-api.ts');
    const block = api.slice(api.indexOf("resource === 'workspaces-summary'"), api.indexOf("resource === 'workspace-detail'"));
    assert.match(block, /readBilledForList\(/);
    assert.match(block, /applyStripeBilling\(mapped, billed\)\.map\(\(\{ stripeSubscriptionId: _s, \.\.\.w \}\) => w\)/);
    assert.match(block, /stripeChecked: billed != null/);
});

// ── 2. Renewal date ──────────────────────────────────────────────────────────
const item = (end: number) => ({ items: { data: [{ current_period_end: end, quantity: 1, price: { unit_amount: 2900, currency: 'gbp', recurring: { interval: 'month' } } }] } });
const T = Date.UTC(2027, 0, 1) / 1000;

check('a running subscription renews at its period end', () => {
    const r = subscriptionTerms({ status: 'active', ...item(T) });
    assert.deepStrictEqual([r.renewsAt, r.endsAt, r.billed.monthlyGbp], ['2027-01-01T00:00:00.000Z', null, 29]);
});

check('set to cancel: it ends, it does not renew', () => {
    assert.deepStrictEqual(Object.values(subscriptionTerms({ status: 'active', cancel_at_period_end: true, ...item(T) })).slice(1, 3), [null, '2027-01-01T00:00:00.000Z']);
    const at = Date.UTC(2026, 11, 20) / 1000;
    assert.strictEqual(subscriptionTerms({ status: 'active', cancel_at: at, ...item(T) }).endsAt, '2026-12-20T00:00:00.000Z');
});

check('an ended subscription shows when it ended', () => {
    const r = subscriptionTerms({ status: 'canceled', ended_at: Date.UTC(2026, 10, 1) / 1000, ...item(T) });
    assert.deepStrictEqual([r.renewsAt, r.endsAt], [null, '2026-11-01T00:00:00.000Z']);
});

check('a slow Stripe call gives up instead of holding the page', async () => {
    assert.strictEqual(await withTimeout(new Promise((r) => setTimeout(() => r('late'), 200)), 20), null);
    assert.strictEqual(await withTimeout(Promise.resolve('fast'), 20), 'fast');
});

function fakeDb(byTable: Record<string, Record<string, unknown>[]>) {
    return async (q: SQL) => {
        const s = dialect.sqlToQuery(q).sql;
        const key = Object.keys(byTable).find((t) => new RegExp(`FROM ${t}\\b`).test(s));
        return key ? byTable[key] : [];
    };
}

check('the detail page asks Stripe for the current subscription and shows renewal + billed', async () => {
    const asked: string[] = [];
    const terms: SubscriptionTerms = { status: 'active', renewsAt: '2027-01-01T00:00:00.000Z', endsAt: null, billed: billed(0, 'LAUNCH 100% off') };
    const d = await loadWorkspaceDetail(fakeDb({
        organisations: [{ id: 40, name: 'Kudzu' }],
        plans: [{ plan_name: 'The Busywork Buster', status: 'active', stripe_subscription_id: 'sub_k', stripe_customer_id: 'cus_k' }],
    }), 40, { stripeLive: true, subscriptionTerms: async (id) => { asked.push(id); return terms; } });
    assert.deepStrictEqual(asked, ['sub_k']);
    assert.deepStrictEqual(
        [d?.plan?.stripeChecked, d?.plan?.renewsAt, d?.plan?.endsAt, d?.plan?.billedMonthlyGbp, d?.plan?.billingDiscount],
        [true, '2027-01-01T00:00:00.000Z', null, 0, 'LAUNCH 100% off'],
    );
});

check('no subscription → Stripe is not asked; Stripe failing → stripeChecked false', async () => {
    let calls = 0;
    const noSub = await loadWorkspaceDetail(fakeDb({ organisations: [{ id: 1, name: 'A' }], plans: [{ plan_name: 'Beta', status: 'active' }] }), 1,
        { stripeLive: true, subscriptionTerms: async () => { calls++; return null; } });
    assert.strictEqual(calls, 0);
    assert.strictEqual(noSub?.plan?.stripeChecked, false);
    const failed = await loadWorkspaceDetail(fakeDb({ organisations: [{ id: 2, name: 'B' }], plans: [{ plan_name: 'Pro', status: 'active', stripe_subscription_id: 'sub_z' }] }), 2,
        { stripeLive: true, subscriptionTerms: async () => null });
    assert.deepStrictEqual([failed?.plan?.stripeChecked, failed?.plan?.renewsAt], [false, null]);
});

check('the page reads Renews / Ends from Stripe, never a blank "Renews / ends"', () => {
    const a = read('admin.html');
    assert.ok(!a.includes("'Renews / ends'"));
    assert.match(a, /function _wsRenewalField\(plan\)/);
    assert.match(a, /if \(plan\.renewsAt\) return _wsField\('Renews', _wsDate\(plan\.renewsAt\)\);/);
    assert.match(a, /_wsField\('Billed', _wsBilledDetail\(plan\)\)/);
    assert.match(a, /_wsEsc\(plan\.billingDiscount\)/);
    assert.match(a, /_wsEsc\(w\.billingDiscount\)/);
});

check('the list counts Paying from the server answer', () => {
    const a = read('admin.html');
    assert.match(a, /const _wsPaying = \(w\) => typeof w\.paying === 'boolean' \? w\.paying/);
    assert.match(a, /'billed more than £0 in Stripe'/);
});

// ── 3. Connection expiry ─────────────────────────────────────────────────────
const exp = (o: Partial<Parameters<typeof expiryState>[0]>) => expiryState({ service: 's', active: true, expiresAt: null, autoRenews: false, ...o }, now);

check('auto-renewing services never show a token date (Google today, Asana/Jira in the past)', () => {
    assert.strictEqual(exp({ autoRenews: true, expiresAt: '2026-12-09T13:00:00Z' }), 'auto_renews');
    assert.strictEqual(exp({ autoRenews: true, expiresAt: '2026-11-18T00:00:00Z' }), 'auto_renews');
});

check('a date someone must act on: expired, expiring within 7 days, fine, none, or not active', () => {
    assert.strictEqual(exp({ expiresAt: '2026-11-18T00:00:00Z' }), 'expired');
    assert.strictEqual(exp({ expiresAt: '2026-12-14T00:00:00Z' }), 'expiring');
    assert.strictEqual(exp({ expiresAt: '2027-01-22T00:00:00Z' }), 'ok');
    assert.strictEqual(exp({}), 'no_expiry');
    assert.strictEqual(exp({ active: false, expiresAt: '2026-11-11T00:00:00Z' }), 'not_active');
});

check('the loader marks Google/Asana/Jira and X as auto-renewing; LinkedIn and Meta keep their date', async () => {
    const d = await loadWorkspaceDetail(fakeDb({
        organisations: [{ id: 37, name: 'BMS' }],
        workspace_integrations: [
            { provider: 'gmail', status: 'active', expires_at: '2026-12-09T13:00:00Z' },
            { provider: 'asana', status: 'active', expires_at: '2026-11-18T00:00:00Z' },
            { provider: 'notion', status: 'active', expires_at: null },
        ],
        system_connections: [
            { service_name: 'x', status: 'active', is_active: true, token_expires_at: '2026-12-09T13:00:00Z' },
            { service_name: 'linkedin', status: 'active', is_active: true, token_expires_at: '2027-01-13T00:00:00Z' },
            { service_name: 'facebook', status: 'active', is_active: true, token_expires_at: '2026-12-12T00:00:00Z' },
            { service_name: 'x', status: 'active', is_active: false, token_expires_at: '2026-11-11T00:00:00Z' },
        ],
    }), 37, { stripeLive: true, now });
    assert.deepStrictEqual(d?.connections.map((c) => c.expiryState), ['auto_renews', 'auto_renews', 'no_expiry']);
    assert.deepStrictEqual(d?.socialAccounts.map((c) => c.expiryState), ['auto_renews', 'ok', 'expiring', 'not_active']);
});

check('the page shows the state, under "Reconnect by", not a raw "Token expires" date', () => {
    const a = read('admin.html');
    assert.ok(!a.includes("'Token expires'"));
    assert.strictEqual((a.match(/'Reconnect by'/g) || []).length, 2);
    assert.strictEqual((a.match(/_wsExpiry\(x, x\.(expiresAt|tokenExpiresAt)\)/g) || []).length, 2);
});

Promise.all(pending).then(() => console.log(`\n${passed} checks passed`));
