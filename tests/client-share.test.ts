// tests/client-share.test.ts
// The client's private project page (src/config/client-share.ts): what goes where, and what an answer must hold.
// Links, saving and answering are in tests/client-work-db.test.ts.
// Run:  npx tsx tests/client-share.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { buildClientPage, readAnswer, readShown, readViews, waitsOnClient, type SharedTask } from '../src/config/client-share';

let failed = 0;
const check = (name: string, fn: () => void) => { try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); } };
const client = { name: 'Harbour Bakery', contactName: 'Ana Lima' };
const task = (id: number, x: Partial<SharedTask> = {}): SharedTask => ({ id, title: `T${id}`, status: 'open', owedBy: 'me', waitingOn: null, dueDate: null, clientView: 'see', clientAnswer: null, ...x });

check('each task goes under its own heading, and one that isn’t shared goes nowhere', () => {
    const page = buildClientPage({ business: 'Us', name: 'Menu', status: 'active', dueDate: null, client }, [
        task(1), task(2, { clientView: null }), task(3, { clientView: 'approve' }), task(4, { owedBy: 'them' }), task(5, { owedBy: 'them', waitingOn: 'Printer Co' }),
        task(6, { status: 'done', clientView: 'approve' }), task(7, { status: 'dropped' }),
    ]);
    const ids = (l: Array<{ id: number }>) => l.map((t) => t.id);
    assert.deepStrictEqual([ids(page.approve), ids(page.needed), ids(page.doing), ids(page.done)], [[3], [4], [1, 5], [6]]);
    assert.ok(!JSON.stringify(page).includes('Printer Co'), 'who else the business waits for is its own affair');
});
check('waiting on the client: by business, full name or first name', () => {
    assert.deepStrictEqual([null, 'harbour  bakery', 'Ana Lima', 'ana', 'Anabel', 'Sam'].map((w) => waitsOnClient(w, client)), [true, true, true, true, false, false]);
    assert.strictEqual(waitsOnClient('Sam', { name: 'X', contactName: null }), false);
});
check('an answer needs a name, and a change needs saying', () => {
    assert.deepStrictEqual(readAnswer({ answer: 'approved', by: ' Ana ', note: '' }), { answer: 'approved', by: 'Ana', note: null });
    assert.throws(() => readAnswer({ answer: 'approved', by: ' ' }), /your name/);
    assert.throws(() => readAnswer({ answer: 'changes', by: 'Ana' }), /like changed/);
    assert.throws(() => readAnswer({ answer: 'paid', by: 'Ana' }), /Choose/);
});
check('only the three choices are accepted for a task', () => {
    assert.deepStrictEqual(readViews([{ id: 1, view: '' }, { id: 2, view: 'approve' }]), [{ id: 1, view: null }, { id: 2, view: 'approve' }]);
    for (const bad of [null, [{ id: 1, view: 'all' }], [{ id: 0, view: 'see' }], [null]]) assert.throws(() => readViews(bad), /could not be read/);
});
check('files: a tick or not for each, and the page is given only what it shows', () => {
    assert.deepStrictEqual([readShown(undefined), readShown([{ id: 2, show: true }])], [[], [{ id: 2, show: true }]]);
    for (const bad of [null, [{ id: 1 }], [{ id: 0, show: true }], [{ id: 1, show: 'yes' }]]) assert.throws(() => readShown(bad), /could not be read/);
    const row = { id: 1, name: 'Proof.pdf', url: null, sizeBytes: 9, r2Key: 'secret' };
    assert.deepStrictEqual(buildClientPage({ business: 'Us', name: 'M', status: 'active', dueDate: null, client }, [], [row]).files, [{ id: 1, name: 'Proof.pdf', url: null, sizeBytes: 9 }]);
});
check('opening the page never changes anything, and it is never indexed or framed', () => {
    const fn = readFileSync('netlify/functions/client-project.ts', 'utf8');
    assert.ok(fn.indexOf("if (event.httpMethod === 'GET') {") < fn.indexOf('await answerTask('));
    const look = readFileSync('src/utils/client-public-page.ts', 'utf8');
    for (const h of ['noindex', "frame-ancestors 'none'", "'Referrer-Policy': 'no-referrer'"]) assert.ok(look.includes(h), h);
});
if (failed) { console.error(`${failed} failed`); process.exitCode = 1; }
