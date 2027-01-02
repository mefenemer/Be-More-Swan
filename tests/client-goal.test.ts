// tests/client-goal.test.ts
// The Clients page's monthly income goal (src/config/client-goal.ts): which goal a month had, and the sums.
//
// Run:  npx tsx tests/client-goal.test.ts

import assert from 'node:assert';
import { buildIncome, goalFor, readGoal } from '../src/config/client-goal';
import type { ReportRows } from '../src/config/client-report';

function test(name: string, fn: () => void) {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const TODAY = '2027-07-10';
const inv = (amountPence: number, o: Partial<ReportRows['invoices'][number]>) => ({ id: 1, clientId: 1, reference: null, amountPence, status: 'sent', dueDate: null, paidAt: null, cardPayments: [], ...o });
const paid = (pence: number, at: string) => inv(pence, { status: 'paid', paidAt: new Date(at) });

test('a month keeps the goal it had, and a removed goal is none', () => {
    const rows = [{ fromMonth: '2027-06', pence: 0 }, { fromMonth: '2026-11', pence: 100 }, { fromMonth: '2027-03', pence: 200 }];
    assert.deepStrictEqual(['2026-10', '2026-11', '2027-02', '2027-05', '2027-06', '2027-09'].map((m) => goalFor(rows, m)), [null, 100, 100, 200, null, null]);
});
test('a goal is pounds above nothing, or blank to remove it', () => {
    assert.deepStrictEqual([readGoal('£3,000'), readGoal('99.50'), readGoal(''), readGoal(null)], [300_000, 9_950, null, null]);
    for (const bad of ['0', '-5', 'lots', '99999999999']) assert.throws(() => readGoal(bad));
});
test('paid, due this month, overdue, due later, and what is left to find', () => {
    const rows = [paid(120_000, '2027-06-30T23:30:00Z'), paid(5_000, '2027-06-30T22:30:00Z'), inv(40_000, { dueDate: '2027-06-20' }), inv(30_000, { dueDate: '2027-07-31' }), inv(20_000, {}), inv(70_000, { dueDate: '2027-08-01' })];
    assert.deepStrictEqual(buildIncome(rows, 300_000, '2027-07', TODAY),
        { month: '2027-07', goalPence: 300_000, paidPence: 120_000, duePence: 90_000, overduePence: 40_000, laterPence: 70_000, toFindPence: 90_000 });
    assert.strictEqual(buildIncome(rows, 200_000, '2027-07', TODAY).toFindPence, 0);
    assert.strictEqual(buildIncome(rows, null, '2027-07', TODAY).toFindPence, 0);
});
test('a card payment for less than the invoice is paid, and only the rest is due', () => {
    const part = inv(50_000, { dueDate: '2027-07-20', cardPayments: [{ id: 'pi', pence: 20_000, at: '2027-07-02T10:00:00Z', refundedPence: 0, extra: true }] });
    const r = buildIncome([part], 60_000, '2027-07', TODAY);
    assert.deepStrictEqual([r.paidPence, r.duePence, r.toFindPence], [20_000, 30_000, 10_000]);
});
test('a past month counts only what was paid in it', () => {
    const r = buildIncome([paid(5_000, '2027-06-15T10:00:00Z'), inv(40_000, { dueDate: '2027-06-20' })], 20_000, '2027-06', TODAY);
    assert.deepStrictEqual([r.paidPence, r.duePence, r.laterPence, r.toFindPence], [5_000, 0, 0, 15_000]);
});
