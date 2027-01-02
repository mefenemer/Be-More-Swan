// tests/client-repeat.test.ts
// When a repeating task is next due (src/config/client-repeat.ts). Making the next one is in tests/client-work-db.test.ts.
//
// Run:  npx tsx tests/client-repeat.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { nextDue, REPEAT_WORDS, REPEATS } from '../src/config/client-repeat';
import { clientCardFrom } from '../src/config/client-chat';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
const today = '2027-01-02'; // a Saturday

check('the next date follows the last one, whenever it was finished', () => {
    assert.strictEqual(nextDue('2027-01-04', 'week', today), '2027-01-11');
    assert.strictEqual(nextDue('2027-01-04', 'fortnight', today), '2027-01-18');
    assert.strictEqual(nextDue('2027-01-01', 'weekday', today), '2027-01-04');
    assert.strictEqual(nextDue('2026-12-15', 'quarter', today), '2027-03-15');
    assert.strictEqual(nextDue('2026-06-01', 'year', today), '2027-06-01');
});
check('missed ones are skipped, and today still counts', () => {
    assert.strictEqual(nextDue('2026-12-07', 'week', today), '2027-01-04');
    assert.strictEqual(nextDue('2026-12-26', 'week', today), '2027-01-02');
    assert.strictEqual(nextDue('2026-08-10', 'month', today), '2027-01-10');
});
check('the end of a month stays the end, and 29 February comes back', () => {
    assert.strictEqual(nextDue('2027-01-31', 'month', today), '2027-02-28');
    assert.strictEqual(nextDue('2027-02-28', 'month', today, 31), '2027-03-31');
    assert.strictEqual(nextDue('2028-02-29', 'year', today), '2029-02-28');
    assert.strictEqual(nextDue('2031-02-28', 'year', today, 29), '2032-02-29');
});
check('the page offers the same choices, in the same words', () => {
    const js = readFileSync('clients.js', 'utf8');
    const m = js.match(/const REPEAT = (\{[^}]+\})/)!;
    assert.deepStrictEqual(Object.keys(REPEAT_WORDS), [...REPEATS]);
    for (const [k, v] of Object.entries(REPEAT_WORDS)) assert.ok(m[1].includes(`${k}: '${v}'`), k);
});
check('the Mentor can add one by chat, with a date', () => {
    const work = { clients: [], projects: [], tasks: [], invoices: [] };
    const card = (fields: object) => clientCardFrom({ type: 'client_work_proposal', items: [{ op: 'add', kind: 'task', fields }] }, work) as any;
    assert.deepStrictEqual(card({ title: 'Invoices', dueDate: '2027-01-04', repeat: 'week' }).items[0].lines.at(-1), { label: 'Repeats', to: 'Every week', from: null });
    assert.match(card({ title: 'Invoices', repeat: 'week' }).error, /needs a due date/);
    const done = { id: 7, clientId: null, projectId: null, title: 'Invoices', owedBy: 'me', waitingOn: null, priority: 'normal', dueDate: '2027-01-04', dueNote: null, status: 'done', source: 'manual' };
    const late = clientCardFrom({ type: 'client_work_proposal', items: [{ op: 'change', kind: 'task', id: 7, fields: { repeat: 'week' } }] }, { ...work, tasks: [done] }) as any;
    assert.match(late.error, /is finished/);
});
if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
