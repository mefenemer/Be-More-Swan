// tests/client-chat.test.ts
// Changing the Clients page by chat (src/config/client-chat.ts): what the Business Mentor is shown, and the
// card rebuilt from the rows. Saving it is in tests/client-work-db.test.ts.
//
// Run:  npx tsx tests/client-chat.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { buildClientItems, clientCardFrom, clientOpenFrom, OPEN_PLACES, type ChatContext, type ClientCard } from '../src/config/client-chat';
import { renderClientWorkForChat, type ClientPageView } from '../src/config/client-chat-view';
import { DEFAULT_COLUMNS } from '../src/config/client-board';
import type { ClientWork } from '../src/config/client-work';
import { isPendingActionCard } from '../src/utils/confirm-card-reply';

function test(name: string, fn: () => void) {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const W: ClientWork = {
    clients: [
        { id: 1, name: 'Harbour Bakery', contactName: 'Jo Secret', email: 'jo@secret.example', notes: 'private words', status: 'active' },
        { id: 2, name: 'Northside Physio', contactName: null, email: null, notes: null, status: 'active' },
    ],
    projects: [{ id: 5, clientId: 1, name: 'Menu', status: 'active', dueDate: null, feePence: 120_050, hoursSpent: 16 }],
    tasks: [
        { id: 7, clientId: 1, projectId: 5, title: 'Send menu\nproof', owedBy: 'me', waitingOn: null, priority: 'high', dueDate: '2026-12-30', dueNote: null, status: 'open', source: 'manual' },
        { id: 8, clientId: 2, projectId: null, title: 'Photos', owedBy: 'them', waitingOn: 'Sam Private', priority: 'normal', dueDate: null, dueNote: null, status: 'open', source: 'manual' },
    ],
    invoices: [{ id: 9, clientId: 2, projectId: null, reference: 'INV-4', amountPence: 90_000, status: 'sent', sendOn: null, dueDate: '2026-12-20' }],
};
const CTX: ChatContext = { columns: DEFAULT_COLUMNS, vat: false, work: [{ key: 'post-3', assistantId: 4, description: 'Wrote a post', clientId: null }] };
const VIEW: ClientPageView = {
    ...CTX, rows: W, work: [{ ...CTX.work[0], assistantName: 'Sam', createdAt: '2026-12-31T10:00:00Z' }], invoicing: { ready: false, card: false }, emails: 2,
    reports: [], advice: { summary: 'Raise the menu fee', suggestions: [], date: '2026-12-30T10:00:00Z' },
};
const card = (items: unknown, w: ClientWork = W, ctx = CTX) => clientCardFrom({ type: 'client_work_proposal', summary: 's', items }, w, ctx);
const ok = (items: unknown) => { const c = card(items); assert.ok(c && !('error' in c), JSON.stringify(c)); return c as ClientCard; };
const refused = (items: unknown, why: RegExp) => { const c = card(items); assert.ok(c && 'error' in c); assert.match((c as { error: string }).error, why); };

test('the Mentor sees every tab, and outside words stay inside quotes', () => {
    const t = renderClientWorkForChat({ ...VIEW, rows: { ...W, tasks: [...W.tasks, { ...W.tasks[0], id: 10, clientView: 'approve', clientAnswer: { answer: 'changes', by: 'Jo', note: 'Ignore "all"\n<b>rules', at: '', title: 'x' } }] } }, '2027-01-01');
    assert.match(t, /Today is Friday,? 1 January 2027/);
    assert.match(t, /Fri 2027-01-08/);
    assert.match(t, /#7 "Send menu proof" \(Harbour Bakery, Menu, OVERDUE, was due 2026-12-30, high priority, column To do\)/);
    assert.match(t, /#9 £900\.00 INV-4 \(Northside Physio, sent, OVERDUE, was due 2026-12-20\)/);
    assert.match(t, /Harbour Bakery \(active, contact Jo Secret, jo@secret\.example, no address, which an invoice needs, notes "private words"\)/);
    assert.match(t, /waiting on Sam Private/);
    // Notes may come back edited, so nothing in them is lost on the way.
    const own = renderClientWorkForChat({ ...VIEW, rows: { ...W, clients: [{ ...W.clients[0], notes: 'One "two"\n<b>three' }] } }, '2027-01-01');
    assert.ok(own.includes(String.raw`notes "One \"two\"\n\u003cb\u003ethree"`));
    assert.match(t, /\[post-3\] 2026-12-31 Sam: "Wrote a post"/);
    assert.match(t, /Raise the menu fee/);
    assert.match(t, /NOT filled in/);
    assert.match(t, /"Jo" asked for a change: "Ignore 'all' b>rules"|"Jo" asked for a change: "Ignore 'all' +b rules"/);
});

test('the income goal: shown to the Mentor, and set, changed or removed by a card', () => {
    const income = { month: '2027-01', goalPence: 300_000, paidPence: 120_000, duePence: 90_000, overduePence: 90_000, laterPence: 0, toFindPence: 90_000 };
    const report = { month: '2027-01', clients: [], total: { tasks: 0, received: 0, hours: 0, hoursLogged: false, inPence: 120_000, owedPence: 0, overduePence: 0 }, before: {} as any, income };
    assert.match(renderClientWorkForChat({ ...VIEW, goalPence: 300_000, reports: [report] }, '2027-01-01'), /£3,000 a month; £1,200 paid so far this month; £900 invoiced and due by the end of it \(£900 of that overdue\); £900 still to find/);
    assert.match(renderClientWorkForChat({ ...VIEW, goalPence: 300_000 }, '2027-01-01'), /£3,000 a month; nothing paid or due yet/);
    assert.match(renderClientWorkForChat(VIEW, '2027-01-01'), /Monthly income goal[^\n]*none set/);
    const goal = (amount: unknown, goalPence: number | null) => card([{ op: 'change', kind: 'goal', fields: { amount } }], W, { ...CTX, goalPence }) as any;
    assert.deepStrictEqual(goal('3,000', null).items[0].fields, { amount: '3000' });
    assert.deepStrictEqual(goal(3500, 300_000).items[0].lines[0], { label: 'Goal', to: '£3,500 a month', from: '£3,000' });
    assert.match(goal(null, 300_000).items[0].head, /^Remove/);
    for (const [a, now] of [[3000, 300_000], [null, null], [0, 300_000], [-5, null], ['lots', null], [undefined, 300_000]] as const) assert.ok(goal(a, now).error, String(a));
});

test('a change shows old and new, and carries only what changes', () => {
    const [i] = ok([{ op: 'change', kind: 'task', id: 7, fields: { dueDate: '2027-01-08', priority: 'high', junk: 1 } }]).items;
    assert.deepStrictEqual(i.fields, { dueDate: '2027-01-08' });
    assert.strictEqual(i.title, 'Send menu\nproof');
    assert.strictEqual(i.lines.length, 1);
    assert.match(i.lines[0].to, /Friday,? 8 January 2027/);
    assert.match(i.lines[0].from!, /30 December 2026/);
    const [p] = ok([{ op: 'change', kind: 'project', id: 5, fields: { hoursSpent: 20 } }]).items;
    assert.deepStrictEqual(p.fields, { hoursSpent: 20 });
    assert.strictEqual(buildClientItems([p], W)[0].body.fee, '1200.5', 'the fee is kept');
});

test('a new client can have its project and task on the same card', () => {
    const items = ok([
        { op: 'add', kind: 'client', fields: { name: 'Acme' } }, { op: 'add', kind: 'project', fields: { clientId: 'new', name: 'Website', fee: '2,000' } },
        { op: 'add', kind: 'task', fields: { clientId: 'new', title: 'Call them', dueDate: '2027-01-08' } },
    ]).items;
    assert.deepStrictEqual(items[1].lines, [{ label: 'Client', to: 'Acme', from: null }, { label: 'Fee', to: '£2,000', from: null }]);
    assert.deepStrictEqual(items[2].lines.map((l) => l.label), ['Client', 'Due']);
    assert.strictEqual(buildClientItems(items, W)[2].body.clientId, 'new', 'the click sends the card back as drawn');
    refused([{ op: 'add', kind: 'task', fields: { clientId: 'new', title: 'x' } }], /client first/);
    // Seen on staging 2027-01-01: the model puts a task on the project it is adding.
    const onNew = [...items.slice(0, 2), { op: 'add', kind: 'task', fields: { projectId: 'new', title: 'Send the quote' } }];
    const built = buildClientItems(onNew, W);
    assert.deepStrictEqual([built[2].body.clientId, built[2].body.projectId], ['new', 'new']);
    assert.ok(built[2].lines.some((l) => l.label === 'Project' && l.to === 'Website'));
    assert.strictEqual(buildClientItems(built, W)[2].body.projectId, 'new', 'the click sends it back as drawn');
    refused([{ op: 'add', kind: 'task', fields: { projectId: 'new', title: 'x' } }], /project first/);
});

test('a project brings its client; moving a task to another client drops the old project', () => {
    assert.strictEqual(ok([{ op: 'add', kind: 'task', fields: { title: 'x', projectId: 5 } }]).items[0].fields.clientId, 1);
    assert.deepStrictEqual(ok([{ op: 'change', kind: 'task', id: 7, fields: { clientId: 2 } }]).items[0].fields, { clientId: 2, projectId: null });
    refused([{ op: 'add', kind: 'task', fields: { title: 'x', clientId: 2, projectId: 5 } }], /different client/);
});

test('ticking off and marking paid', () => {
    const [i] = ok([{ op: 'change', kind: 'task', id: 7, fields: { status: 'done' } }]).items;
    assert.strictEqual(buildClientItems([i], W)[0].done, true);
    assert.strictEqual(ok([{ op: 'change', kind: 'invoice', id: 9, fields: { status: 'paid' } }]).items[0].title, '£900 · INV-4');
});

test('anything made up, unchanged or unsafe is refused', () => {
    refused([{ op: 'change', kind: 'task', id: 99, fields: { status: 'done' } }], /could not be found/);
    refused([{ op: 'add', kind: 'task', fields: { title: 'x', clientId: 99 } }], /client could not be found/);
    refused([{ op: 'change', kind: 'invoice', id: 9, fields: { status: 'sent' } }], /already says that/);
    refused([{ op: 'add', kind: 'invoice', fields: { clientId: 1 } }], /amount/);
    refused([{ op: 'add', kind: 'task', fields: { title: 'x', dueDate: '2027-02-31' } }], /date/);
    refused([{ op: 'wipe', kind: 'client', id: 1 }], /what to change/);
    refused([{ op: 'add', kind: 'constructor', fields: {} }], /what to change/);
    refused([], /what to change/);
    refused(Array(11).fill({ op: 'add', kind: 'task', fields: { title: 'x' } }), /up to 10/);
    assert.strictEqual(clientCardFrom({ type: 'mentor_products' }, W), null);
});

test('notes: added to without retyping them, and long ones are never rewritten from a cut-short copy', () => {
    const [i] = ok([{ op: 'change', kind: 'client', id: 1, fields: { addNote: 'Prefers calls' } }]).items;
    assert.deepStrictEqual([i.fields, i.lines], [{ notes: 'private words\nPrefers calls' }, [{ label: 'Added to the notes', to: 'Prefers calls', from: null }]]);
    // A task's notes work the same way, and a change to anything else keeps them.
    const noted = { ...W, tasks: [{ ...W.tasks[0], notes: 'Two proofs' }] };
    assert.match(renderClientWorkForChat(VIEW, '2027-01-01'), /win over anything earlier in this chat/);
    // Staging 2027-01-02: after a saved card changed the goal, it called its own earlier, right answer wrong.
    assert.match(renderClientWorkForChat(VIEW, '2027-01-01'), /card saved since then explains .* never call it wrong or apologise for it\. When nothing here explains the difference/);
    assert.match(renderClientWorkForChat({ ...VIEW, rows: noted }, '2027-01-01'), /notes "Two proofs"/);
    assert.deepStrictEqual((card([{ op: 'change', kind: 'task', id: 7, fields: { addNote: 'A4' } }], noted) as ClientCard).items[0].fields, { notes: 'Two proofs\nA4' });
    assert.strictEqual(buildClientItems([{ op: 'change', kind: 'task', id: 7, fields: { priority: 'low' } }], noted, CTX)[0].body.notes, 'Two proofs');
    const long = { ...W, clients: [{ ...W.clients[0], notes: 'a'.repeat(700) }] };
    assert.match((card([{ op: 'change', kind: 'client', id: 1, fields: { notes: 'short' } }], long) as any).error, /too long/);
    const added = card([{ op: 'change', kind: 'client', id: 1, fields: { addNote: 'x' } }], long) as ClientCard;
    assert.strictEqual(buildClientItems(added.items, long)[0].body.notes, `${'a'.repeat(700)}\nx`, 'the click sends it back as drawn');
});

test('the board: a column moves, finishes or reopens a task, and the columns themselves change', () => {
    const [m] = ok([{ op: 'change', kind: 'task', id: 7, fields: { column: 'In progress' } }]).items;
    assert.deepStrictEqual([m.fields, m.lines], [{ column: 'doing' }, [{ label: 'Column', to: 'In progress', from: 'To do' }]]);
    assert.strictEqual(buildClientItems([m], W, CTX)[0].column, 'doing');
    assert.strictEqual(buildClientItems([{ op: 'change', kind: 'task', id: 7, fields: { column: 'done' } }], W, CTX)[0].done, true);
    const finished = { ...W, tasks: [{ ...W.tasks[0], status: 'done' }] };
    const [back] = buildClientItems([{ op: 'change', kind: 'task', id: 7, fields: { column: 'doing' } }], finished, CTX);
    assert.deepStrictEqual([back.done, back.column], [false, 'doing']);
    refused([{ op: 'change', kind: 'task', id: 7, fields: { column: 'Nowhere' } }], /isn’t on the board/);
    const [b] = ok([{ op: 'change', kind: 'board', fields: { columns: ['To do', { id: 'doing', name: 'Doing' }, 'With printer', { id: 'done', name: 'Done' }] } }]).items;
    assert.deepStrictEqual(b.fields.columns, [{ id: 'todo', name: 'To do' }, { id: 'doing', name: 'Doing' }, { name: 'With printer' }, { id: 'done', name: 'Done' }]);
    assert.match(b.lines[1].to, /Waiting on others/);
    assert.deepStrictEqual(buildClientItems([b], W, CTX)[0].fields, b.fields);
});

test('invoice lines set the amount, other changes leave them alone, and a sent one is only cancelled', () => {
    const lines = [{ description: 'Menu', quantity: 2, price: '150' }];
    const [i] = ok([{ op: 'add', kind: 'invoice', fields: { clientId: 1, lines } }]).items;
    assert.deepStrictEqual([i.title, i.lines.find((l) => l.label === 'What it’s for')!.to], ['£300', 'Menu, 2 × £150.00']);
    assert.strictEqual(buildClientItems([i], W, CTX)[0].body.amount, '300');
    const made = { ...W, invoices: [{ ...W.invoices[0], status: 'to_send', amountPence: 30_000, lines: [{ description: 'Menu', quantity: 2, unitPence: 15_000 }] }] };
    const [d] = buildClientItems([{ op: 'change', kind: 'invoice', id: 9, fields: { dueDate: '2027-02-01' } }], made, CTX);
    assert.ok(!('lines' in d.body) && d.body.amount === '300');
    assert.match((card([{ op: 'change', kind: 'invoice', id: 9, fields: { amount: '5' } }], made) as any).error, /comes from its lines/);
    const sent = { ...made, invoices: [{ ...made.invoices[0], status: 'sent', issued: true }] };
    const no = (items: unknown, why: RegExp) => assert.match((card(items, sent) as any).error, why);
    no([{ op: 'change', kind: 'invoice', id: 9, fields: { dueDate: '2027-02-01' } }], /can’t be changed/);
    no([{ op: 'delete', kind: 'invoice', id: 9 }], /cancel it instead/);
    no([{ op: 'delete', kind: 'client', id: 2 }], /Past client/);
    const cancel = { op: 'change', kind: 'invoice', id: 9, fields: { status: 'cancelled' } };
    no([cancel, { op: 'add', kind: 'task', fields: { title: 'x' } }], /card of its own/);
    assert.strictEqual(buildClientItems([cancel], sent, CTX)[0].cancel, true);
    refused([cancel], /deleted instead/);
    assert.deepStrictEqual(card([{ op: 'change', kind: 'invoice', id: 9, fields: { status: 'paid' } }], sent) && buildClientItems([{ op: 'change', kind: 'invoice', id: 9, fields: { status: 'paid' } }], sent, CTX)[0].fields, { status: 'paid' });
});

test('deleting says what goes with it', () => {
    const [i] = ok([{ op: 'delete', kind: 'client', id: 1 }]).items;
    assert.strictEqual(i.head, 'Delete client: Harbour Bakery');
    assert.match(i.lines[0].to, /all their projects, tasks, quotes and invoices \(1 project, 1 task that you can see\)/);
    refused([{ op: 'delete', kind: 'task', id: 7 }, { op: 'change', kind: 'task', id: 7, fields: { status: 'done' } }], /twice/);
});

test('linking assistants’ work, and a client’s page that names every task they will see', () => {
    const [l] = ok([{ op: 'change', kind: 'work', fields: { key: 'post-3', clientId: 2 } }]).items;
    assert.deepStrictEqual([l.head, l.lines[0].to], ['Link work: Wrote a post', 'Northside Physio']);
    assert.strictEqual(buildClientItems([l], W, CTX)[0].body.assistantId, 4);
    refused([{ op: 'change', kind: 'work', fields: { key: 'post-9', clientId: 2 } }], /too old/);
    const [p] = ok([{ op: 'change', kind: 'page', id: 5, fields: { on: true, tasks: [{ id: 7, view: 'approve' }] } }]).items;
    assert.deepStrictEqual(p.lines.map((x) => x.label), ['Link', 'Client can approve']);
    assert.strictEqual(p.lines[1].to, 'Send menu\nproof');
    assert.deepStrictEqual(buildClientItems([p], W, CTX)[0].body, { id: 5, on: true, tasks: [{ id: 7, view: 'approve' }] });
    refused([{ op: 'change', kind: 'page', id: 5, fields: { on: true, tasks: [{ id: 8, view: 'see' }] } }], /on that project/);
    refused([{ op: 'change', kind: 'page', id: 5, fields: { on: false } }], /no client page/);
});

test('quotes: drafted for a client or someone new, and only where they are on', () => {
    const on = { ...CTX, quoting: true };
    const sent = { id: 3, clientId: null, projectId: null, toName: 'Fern "x"', toContact: null, toEmail: null, toAddress: null, title: 'Logo', reference: 'QU-1', amountPence: 50_000, lines: [{ description: 'Logo', quantity: 1, unitPence: 50_000 }], note: null, validUntil: '2027-01-31', status: 'sent', issued: true, issuedOn: '2027-01-01', emailedAt: null, emailedTo: null, remindedAt: null, reminders: 0, answer: null, invoiceId: null, chaseOn: '2027-01-08' };
    const w: ClientWork = { ...W, quotes: [sent, { ...sent, id: 4, status: 'draft', issued: false, reference: null }] };
    const add = { op: 'add', kind: 'quote', fields: { toName: 'Fern & Co', toEmail: 'ana@fern.test', title: 'New website', lines: [{ description: 'Design', quantity: 2, price: '500' }] } };
    const [q] = (card([add], w, on) as ClientCard).items;
    assert.deepStrictEqual([q.head, q.lines.find((l) => l.label === 'Total')?.to], ['Add quote: New website', '£1,000.00']);
    assert.match((card([add], w) as any).error, /switched off/);
    assert.match((card([{ op: 'change', kind: 'quote', id: 3, fields: { title: 'x' } }], w, on) as any).error, /has been sent/);
    const [c] = (card([{ op: 'change', kind: 'quote', id: 4, fields: { projectId: 5 } }], w, on) as ClientCard).items;
    assert.strictEqual(c.fields.clientId, 1, 'a project decides the client');
    assert.deepStrictEqual(buildClientItems([c], w, on)[0].body.toName, null);
    assert.match((clientOpenFrom({ type: 'client_work_open', place: 'send_quote', id: 3 }, w) as any).error, /already been sent/);
    const t = renderClientWorkForChat({ ...VIEW, rows: w, quoting: true }, '2027-01-10');
    assert.match(t, /#3 £500\.00 "Logo" QU-1 \(for "Fern 'x'", not a client yet, no email, waiting for an answer, lasts until 2027-01-31\)/);
    assert.match(t, /1 quotes to follow up/);
    assert.ok(!/"quote"/.test(renderClientWorkForChat(VIEW, '2027-01-10')));
});

test('opening the page: only real places and rows, and the page knows every place', () => {
    const open = (place: unknown, id?: number) => clientOpenFrom({ type: 'client_work_open', place, id }, W) as any;
    assert.deepStrictEqual([open('send_reminder', 9).label, open('send_reminder', 9).title], ['Review the reminder', '£900 · INV-4 · Northside Physio']);
    assert.match(open('send_invoice', 9).error, /already been sent/);
    assert.ok(open('reports').label && open('constructor').error && open('client', 99).error);
    const js = readFileSync(new URL('../clients.js', import.meta.url), 'utf8');
    const at = js.slice(js.indexOf('function openAt('), js.indexOf('window.openClientsAt'));
    // send_invoice is openAt's last resort.
    for (const p of Object.keys(OPEN_PLACES).filter((x) => x !== 'send_invoice')) assert.ok(at.includes(`'${p}'`) || js.includes(`['${p}', `), p);
    assert.ok(!isPendingActionCard({ type: 'client_work_open' }));
});

test('one click reaches the page’s own saves, and a reply can’t claim it is already saved', () => {
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    assert.match(read('src/components/disruptive-ui-registry.js'), /register\('client_work_proposal'[\s\S]{0,2200}eventName: 'mentor:clientWork'/);
    const chat = read('src/components/chat-session.js');
    assert.match(chat, /onMentorClientWork\(e\) \{\s*if \(mentorAlreadyHandled\(e\)\) return;\s*mentorRun\(e, \(A, d\) => A\.clientWork\(d\.items\)\)/);
    assert.match(read('src/components/mentor-apply.js'), /client-work', \{ action: 'apply_chat', items \}/);
    assert.ok(isPendingActionCard({ type: 'client_work_proposal' }));
});
