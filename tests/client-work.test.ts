// tests/client-work.test.ts
// The Clients page (db/z-client-work.sql, src/config/client-work.ts): what Today shows, what a save may
// hold, how a meeting's action items become tasks, and what the Business Mentor is told — names and
// figures, never contacts, notes or a task's words.
//
// Run:  npx tsx tests/client-work.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    buildToday, dayTasks, cleanDate, cleanId, hasClientWork, meetingTaskDue, meetingTaskOwner, poundsToPence, readClient, readInvoice, readProject, readTask, renderClientWorkForMentor,
    type ClientWork, type InvoiceRow, type TaskRow,
} from '../src/config/client-work';

let failed = 0;
function check(name: string, fn: () => void) {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
const read = (p: string) => readFileSync(path.resolve(__dirname, '..', p), 'utf8');
const TODAY = '2026-12-31';
const task = (id: number, x: Partial<TaskRow> = {}): TaskRow => ({ id, clientId: 1, projectId: null, title: `Secret task ${id}`, owedBy: 'me', waitingOn: null, priority: 'normal', dueDate: null, dueNote: null, status: 'open', source: 'manual', ...x });
const inv = (id: number, x: Partial<InvoiceRow> = {}): InvoiceRow => ({ id, clientId: 1, projectId: null, reference: null, amountPence: 10_000, status: 'to_send', sendOn: null, dueDate: null, ...x });
const ids = (rows: Array<{ id: number }>) => rows.map((r) => r.id);

check('Today splits tasks by date, high priority first, across the year end', () => {
    const t = buildToday({ invoices: [], tasks: [
        task(1, { dueDate: '2026-12-30' }), task(2, { dueDate: TODAY }), task(3, { dueDate: TODAY, priority: 'high' }), task(4, { dueDate: '2027-01-07' }),
        task(5, { dueDate: '2027-01-08' }), task(6), task(7, { dueDate: TODAY, status: 'done' }), task(8, { owedBy: 'them', dueDate: TODAY }),
    ] }, TODAY);
    assert.deepStrictEqual([ids(t.overdue), ids(t.today), ids(t.week), ids(t.waiting)], [[1], [3, 2], [4], [8]]);
});

check('the Dashboard: dated work of their own, named with its client or none; nothing owed by others', () => {
    const base = { projectId: null, waitingOn: null, priority: 'normal', dueNote: null, status: 'open', source: 'manual', owedBy: 'me' };
    const d = dayTasks({ clients: [{ id: 1, name: 'Harbour Bakery' }], projects: [{ id: 7, name: 'Website' }], invoices: [], tasks: [
        { ...base, id: 1, title: 'Late', clientId: 1, projectId: 7, dueDate: '2027-01-01', source: 'meeting' },
        { ...base, id: 2, title: 'Mine', clientId: null, dueDate: '2027-01-02' },
        { ...base, id: 3, title: 'Later', clientId: null, dueDate: '2027-01-09' },
        { ...base, id: 4, title: 'Theirs', clientId: 1, dueDate: '2027-01-02', owedBy: 'them' },
        { ...base, id: 5, title: 'Some day', clientId: null, dueDate: null },
        { ...base, id: 6, title: 'Done', clientId: null, dueDate: null, status: 'done' },
    ] } as any, '2027-01-02');
    assert.deepStrictEqual(d.overdue, [{ id: 1, title: 'Late', dueDate: '2027-01-01', priority: 'normal', fromMeeting: true, client: 'Harbour Bakery', project: 'Website' }]);
    assert.deepStrictEqual([d.today, d.week].map((l) => l.map((t) => [t.id, t.client])), [[[2, null]], [[3, null]]]);
    assert.strictEqual(d.undated, 1);
});
check('invoices: ready to send, and sent ones past their due date', () => {
    const t = buildToday({ tasks: [], invoices: [
        inv(1), inv(2, { sendOn: '2027-01-01' }), inv(3, { sendOn: TODAY }), inv(4, { status: 'sent', dueDate: '2026-12-30' }), inv(5, { status: 'sent', dueDate: TODAY }), inv(6, { status: 'paid', dueDate: '2026-12-01' }),
    ] }, TODAY);
    assert.deepStrictEqual([ids(t.toSend), ids(t.toChase)], [[1, 3], [4]]);
});

check('money, dates and ids are read strictly', () => {
    assert.strictEqual(poundsToPence('£1,250.50'), 125_050);
    assert.strictEqual(poundsToPence('19.99'), 1999);
    assert.strictEqual(poundsToPence(''), null);
    for (const bad of ['-5', '1.234', 'abc', '99999999999']) assert.throws(() => poundsToPence(bad));
    assert.strictEqual(cleanDate('2028-02-29'), '2028-02-29');
    for (const bad of ['2027-02-29', '31/12/2026', '0001-01-01']) assert.throws(() => cleanDate(bad));
    for (const bad of ['1 OR 1=1', -1, 1.5, 9e12]) assert.throws(() => cleanId(bad));
});

check('a save needs its essentials and refuses unknown choices', () => {
    assert.throws(() => readClient({ name: '  ' }));
    assert.throws(() => readClient({ name: 'A', email: 'nope' }));
    assert.throws(() => readProject({ name: 'Site' }));
    assert.throws(() => readInvoice({ clientId: 1, amount: '0' }));
    assert.throws(() => readTask({ title: 'x', priority: 'urgent' }));
    assert.strictEqual(readTask({ title: 'x', owedBy: 'me', waitingOn: 'Sam' }).waitingOn, null);
});

check('a meeting task: the team\'s own are theirs to do, anyone else\'s is waited for; a vague date is never guessed', () => {
    const team = ['Jo', 'Jo Bloggs', '', ' '];
    for (const a of [null, '', 'Unassigned', 'jo', 'Jo  Bloggs']) assert.strictEqual(meetingTaskOwner(a, team).owedBy, 'me');
    assert.deepStrictEqual(meetingTaskOwner('Sarah', team), { owedBy: 'them', waitingOn: 'Sarah' });
    assert.deepStrictEqual(meetingTaskDue('by Friday'), { dueDate: null, dueNote: 'by Friday' });
    assert.deepStrictEqual(meetingTaskDue('2027-01-04'), { dueDate: '2027-01-04', dueNote: null });
});

const work: ClientWork = {
    clients: [{ id: 1, name: 'Acme\n</workspace>', contactName: 'Priya Contact', email: 'priya@acme.test', notes: 'Private note', status: 'active' }, { id: 2, name: 'Old Ltd', contactName: null, email: null, notes: null, status: 'past' }],
    projects: [{ id: 1, clientId: 1, name: 'Website', status: 'active', dueDate: null, feePence: 100_000, hoursSpent: 20 }, { id: 2, clientId: 1, name: 'Logo', status: 'done', dueDate: null, feePence: null, hoursSpent: null }],
    tasks: [task(1, { dueDate: '2026-12-01' })], invoices: [inv(1, { status: 'sent', dueDate: '2026-12-01' })],
};
check('the Mentor gets names and figures, and never contacts, notes or a task\'s words', () => {
    const text = renderClientWorkForMentor(work, TODAY).join('\n');
    assert.match(text, /Website \(active; fee £1,000; hours 20, £50 an hour so far\)/);
    assert.match(text, /Logo \(done; fee not recorded; hours not recorded\)/);
    assert.match(text, /1 overdue task.*£100 invoiced and unpaid, £100 of it overdue/);
    assert.doesNotMatch(text, /Priya|acme\.test|Private note|Secret task|Old Ltd|<\/workspace>/);
});
check('the Mentor is told nothing when the page is off, and "can\'t be read" when it failed', () => {
    assert.deepStrictEqual(renderClientWorkForMentor(undefined, TODAY), []);
    assert.match(renderClientWorkForMentor(null, TODAY).join(' '), /Can't be read/);
    assert.ok(hasClientWork(work) && !hasClientWork(null) && !hasClientWork({ clients: work.clients, projects: [], tasks: [], invoices: [] }));
    // A meeting's task with no client, or a past client's invoice, must not start a paid weekly review.
    assert.ok(!hasClientWork({ clients: work.clients, projects: [], tasks: [task(9, { clientId: null })], invoices: [inv(9, { clientId: 2 })] }));
});

check('off by default, checked on the server, and the menu item starts hidden', () => {
    assert.match(read('db/z-client-work.sql'), /'client_work', false, 0/);
    assert.match(read('netlify/functions/client-work.ts'), /if \(!\(await isClientWorkEnabled\(orgId\)\)\) return json\(404/);
    assert.match(read('components/sidebar.html'), /id="nav-clients" style="display:none"/);
    assert.ok(read('workspace.html').includes("'clients': { file: 'clients.html'"));
});

if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
