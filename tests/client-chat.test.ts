// tests/client-chat.test.ts
// Changing the Clients page by chat (src/config/client-chat.ts): what the Business Mentor is shown, and the
// card rebuilt from the rows. Saving it is in tests/client-work-db.test.ts.
//
// Run:  npx tsx tests/client-chat.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { buildClientItems, clientCardFrom, renderClientWorkForChat, type ClientCard } from '../src/config/client-chat';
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
const card = (items: unknown) => clientCardFrom({ type: 'client_work_proposal', summary: 's', items }, W);
const ok = (items: unknown) => { const c = card(items); assert.ok(c && !('error' in c), JSON.stringify(c)); return c as ClientCard; };
const refused = (items: unknown, why: RegExp) => { const c = card(items); assert.ok(c && 'error' in c); assert.match((c as { error: string }).error, why); };

test('the Mentor sees numbers, names and task words, never a contact, an email address or notes', () => {
    const t = renderClientWorkForChat(W, '2027-01-01');
    assert.match(t, /Today is Friday,? 1 January 2027/);
    assert.match(t, /Fri 2027-01-08/);
    assert.match(t, /#7 "Send menu proof" \(Harbour Bakery, Menu, OVERDUE, was due 2026-12-30, high priority\)/);
    assert.match(t, /#9 £900 INV-4 \(Northside Physio, sent, OVERDUE, was due 2026-12-20\)/);
    assert.doesNotMatch(t, /secret|private words|Sam Private/i);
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
    refused([{ op: 'change', kind: 'client', id: 1, fields: { notes: 'gone' } }], /already says that/);
    refused([{ op: 'delete', kind: 'client', id: 1 }], /add or change/);
    refused([{ op: 'add', kind: 'constructor', fields: {} }], /add or change/);
    refused([], /add or change/);
    refused(Array(6).fill({ op: 'add', kind: 'task', fields: { title: 'x' } }), /up to 5/);
    assert.strictEqual(clientCardFrom({ type: 'mentor_products' }, W), null);
});

test('one click reaches the page’s own saves, and a reply can’t claim it is already saved', () => {
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    assert.match(read('src/components/disruptive-ui-registry.js'), /register\('client_work_proposal'[\s\S]{0,1600}eventName: 'mentor:clientWork'/);
    const chat = read('src/components/chat-session.js');
    assert.match(chat, /onMentorClientWork\(e\) \{\s*if \(mentorAlreadyHandled\(e\)\) return;\s*mentorRun\(e, \(A, d\) => A\.clientWork\(d\.items\)\)/);
    assert.match(read('src/components/mentor-apply.js'), /client-work', \{ action: 'apply_chat', items \}/);
    assert.ok(isPendingActionCard({ type: 'client_work_proposal' }));
});
