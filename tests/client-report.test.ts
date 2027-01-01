// tests/client-report.test.ts
// The Clients page's monthly report (src/config/client-report.ts): which month things count in, and the sums.
//
// Run:  npx tsx tests/client-report.test.ts

import assert from 'node:assert';
import { buildReport, logHours, paymentsOf, readMonth, reportMonths, type ReportRows } from '../src/config/client-report';
import { loadAssistantWork } from '../src/utils/client-report';

let failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
const TODAY = '2027-07-10';
const at = (s: string) => new Date(s);
const inv = (o: Partial<ReportRows['invoices'][number]>) => ({ id: 1, clientId: 1, reference: 'INV-1', amountPence: 10_000, status: 'paid', dueDate: null, paidAt: at('2027-07-02T10:00:00Z'), cardPayments: [], ...o });
const card = (o = {}) => ({ id: 'pi', pence: 10_000, at: '2027-07-02T10:00:00.000Z', refundedPence: 0, ...o });
const pence = (i: ReportRows['invoices'][number]) => paymentsOf(i).reduce((n, p) => n + p.pence, 0);

async function main() {
    await check('hours: each change is logged on its day, and corrections net off', () => {
        const a = logHours([], 16, 20, '2027-07-01');
        assert.deepStrictEqual(a, [{ on: '2027-07-01', hours: 4 }]);
        assert.deepStrictEqual(logHours(a, 20, 18.5, '2027-07-01'), [{ on: '2027-07-01', hours: 2.5 }]);
        assert.deepStrictEqual(logHours(a, 20, 21, '2027-07-02').length, 2);
        assert.deepStrictEqual(logHours(a, 20, 16, '2027-07-01'), []);
        assert.deepStrictEqual(logHours(a, 20, 20, '2027-07-03'), a);
        assert.deepStrictEqual(logHours([], null, 3, '2027-07-01'), [{ on: '2027-07-01', hours: 3 }]);
    });
    await check('money in: by hand, by card, refunded, and paid twice are each counted once', () => {
        assert.strictEqual(pence(inv({})), 10_000);
        assert.strictEqual(pence(inv({ cardPayments: [card()] })), 10_000);
        assert.strictEqual(pence(inv({ cardPayments: [card({ refundedPence: 10_000 })] })), 0);
        assert.strictEqual(pence(inv({ cardPayments: [card({ extra: true, at: '2027-07-05T10:00:00Z' })] })), 20_000);
        assert.strictEqual(pence(inv({ status: 'cancelled', paidAt: null, cardPayments: [card({ extra: true })] })), 10_000);
        // Refunded by card, then paid by bank transfer.
        assert.strictEqual(pence(inv({ paidAt: at('2027-07-09T10:00:00Z'), cardPayments: [card({ refundedPence: 10_000 })] })), 10_000);
        assert.strictEqual(pence(inv({ status: 'sent', paidAt: null })), 0);
    });
    await check('a month is a UK month, compared with the one before, and owed is as of now', () => {
        const rows: ReportRows = {
            clients: [{ id: 1, name: 'Acme', status: 'active' }, { id: 2, name: 'Quiet', status: 'active' }],
            projects: [{ id: 5, clientId: 1, name: 'Site', hoursLog: [{ on: '2027-06-30', hours: 2 }, { on: '2027-07-01', hours: 3.5 }] }],
            tasks: [
                { id: 1, clientId: 1, projectId: 5, title: 'July in the UK', owedBy: 'me', completedAt: at('2027-06-30T23:30:00Z') },
                { id: 2, clientId: 1, projectId: null, title: 'June', owedBy: 'me', completedAt: at('2027-06-30T22:30:00Z') },
                { id: 3, clientId: null, projectId: null, title: 'Own', owedBy: 'me', completedAt: at('2027-07-03T09:00:00Z') },
                { id: 4, clientId: 1, projectId: null, title: 'Logo files', owedBy: 'them', completedAt: at('2027-07-03T09:00:00Z') },
            ],
            invoices: [inv({}), inv({ id: 2, status: 'sent', paidAt: null, dueDate: '2027-07-09' }), inv({ id: 3, status: 'sent', paidAt: null, dueDate: TODAY })],
        };
        const r = buildReport(rows, '2027-07', TODAY);
        assert.deepStrictEqual(r.total, { tasks: 2, received: 1, hours: 3.5, hoursLogged: true, inPence: 10_000, owedPence: 20_000, overduePence: 10_000 });
        assert.deepStrictEqual(r.before, { tasks: 1, received: 0, hours: 2, hoursLogged: true, inPence: 0 });
        assert.deepStrictEqual(r.clients.map((c) => c.name), ['Acme', 'No client']);
        assert.deepStrictEqual(r.clients[0].done.map((d) => [d.title, d.project]), [['July in the UK', 'Site'], ['Logo files', null]]);
    });
    await check('only the last 12 months can be asked for', () => {
        assert.strictEqual(reportMonths('2027-01-31').at(-1), '2026-02');
        assert.strictEqual(readMonth(undefined, TODAY), '2027-07');
        for (const m of ['2027-08', '2026-07', 'x', ['2027-07']]) assert.throws(() => readMonth(m, TODAY), /last 12 months/);
    });
    await check('assistants: finished work in the month only, hidden ones left out, a failed read says so', async () => {
        const items = (n: number, createdAt: string, status = 'success') => Array.from({ length: n }, (_, i) => ({ id: `${i}`, type: 't', icon: '', description: `Did ${i}`, createdAt: at(createdAt), status }));
        const deps = {
            loadTeam: async () => [1, 2, 3, 4].map((id) => ({ id, name: `A${id}`, roleKey: null, roleLabel: null, lifecycleStatus: null })),
            recentWorkFor: async (_d: any, _o: number, a: any) => {
                if (a.id === 2) throw new Error('down');
                if (a.id === 3) return items(300, '2027-07-08T09:00:00Z');
                return [...items(2, '2027-06-08T09:00:00Z'), ...items(4, '2027-07-08T09:00:00Z'), ...items(1, '2027-06-09T09:00:00Z', 'failed')];
            },
        } as any;
        const error = console.error; console.error = () => {};
        const r = await loadAssistantWork(null, 1, '2027-06', [1, 2, 3], deps);
        console.error = error;
        assert.deepStrictEqual(r.map((a) => [a.id, a.count, a.atLeast, !!a.failed]), [[1, 2, false, false], [2, 0, false, true], [3, 0, true, false]]);
    });
    if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
}
main();
