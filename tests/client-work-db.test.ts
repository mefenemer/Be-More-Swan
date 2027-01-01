// tests/client-work-db.test.ts
// The Clients page's saves on REAL Postgres (src/utils/client-work.ts): one workspace can't touch
// another's rows, a meeting's action items are added once however they are edited or deleted, and a member
// can't change a task from a meeting of an assistant they can't use.
//
// Copies of the tables in a throwaway schema, on one connection, as tests/visual-briefs-db.test.ts does.
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging or prod.
//
// Run:  npx tsx tests/client-work-db.test.ts

import assert from 'node:assert';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import { applyClientCard } from '../src/utils/client-chat';
import { addMeetingTasks, deleteItem, loadClientWork, saveClient, saveInvoice, saveProject, saveTask, setInvoiceStatus, setTaskDone } from '../src/utils/client-work';

async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
function isLocal(url: string | undefined): url is string {
    try { return !!url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}

async function main() {
    console.log('Clients page — saves, on real Postgres');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }
    const schema = `client_work_test_${Date.now()}`;
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    // addMeetingTasks reads the flag through db/client (the public schema), so it is switched on there for a
    // workspace id nothing else uses, and put back at the end.
    const A = 990_001; const B = 990_002;
    const [before] = await sql`SELECT allowed_workspace_ids AS ids FROM public.feature_flags WHERE key = 'client_work'`;
    try {
        if (before) await sql`UPDATE public.feature_flags SET allowed_workspace_ids = ${[A]} WHERE key = 'client_work'`;
        else await sql`INSERT INTO public.feature_flags (key, enabled, rollout_percentage, allowed_workspace_ids) VALUES ('client_work', false, 0, ${[A]})`;
        await sql.unsafe(`CREATE SCHEMA ${schema}`);
        for (const t of ['work_clients', 'work_projects', 'work_tasks', 'work_invoices', 'assistant_records', 'user_organisations', 'users']) {
            await sql.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
        }
        await sql.unsafe(`SET search_path TO ${schema}, public`);
        const db = drizzle({ client: sql }) as any;
        const client = await saveClient(db, A, { name: 'Harbour Bakery' });
        const other = await saveClient(db, A, { name: 'Northside Physio' });
        const project = await saveProject(db, A, { clientId: client, name: 'Menu', fee: '1200', hoursSpent: '16' });
        const task = await saveTask(db, A, { title: 'Send proofs', projectId: project });
        const invoice = await saveInvoice(db, A, { clientId: client, amount: '600' });

        await check('another workspace can’t read, change, delete or attach to any of it', async () => {
            const tries = [
                () => saveClient(db, B, { id: client, name: 'x' }), () => saveProject(db, B, { clientId: client, name: 'x' }), () => saveTask(db, B, { title: 'x', projectId: project }),
                () => saveTask(db, B, { id: task, title: 'x' }), () => saveInvoice(db, B, { clientId: client, amount: '1' }), () => setTaskDone(db, B, { id: task, done: true }),
                () => setInvoiceStatus(db, B, { id: invoice, status: 'paid' }), ...['client', 'project', 'task', 'invoice'].map((kind) => () => deleteItem(db, B, { kind, id: { client, project, task, invoice }[kind] })),
            ];
            for (const t of tries) await assert.rejects(t(), /could not be found/);
            assert.deepStrictEqual(await loadClientWork(db, B), { clients: [], projects: [], tasks: [], invoices: [] });
        });
        await check('a project moved to another client takes its tasks with it', async () => {
            await saveProject(db, A, { id: project, clientId: other, name: 'Menu' });
            assert.strictEqual((await loadClientWork(db, A)).tasks.find((t) => t.id === task)!.clientId, other);
            await assert.rejects(saveTask(db, A, { title: 'x', clientId: client, projectId: project }), /different client/);
        });

        const [rec] = await sql`INSERT INTO assistant_records (organisation_id, ai_assistant_id, record_type, title, data) VALUES (${A}, 7, 'meeting', 'Kick-off', '{}') RETURNING id`;
        const items = [{ description: 'Send Priya the timeline', assignee: null, dueDate: 'by Friday' }, { description: 'Share brand photos', assignee: 'Sam' }];
        const meeting = async () => (await loadClientWork(db, A)).tasks.filter((t) => t.source === 'meeting').sort((a, b) => a.id - b.id);
        await check('a meeting’s action items are added once, even after one is renamed and deleted', async () => {
            assert.strictEqual(await addMeetingTasks(db, A, rec.id, items), 2);
            const [first] = await meeting();
            await saveTask(db, A, { id: first.id, title: 'Timeline to Priya' });
            assert.strictEqual(await addMeetingTasks(db, A, rec.id, items), 0);
            await deleteItem(db, A, { kind: 'task', id: first.id });
            assert.strictEqual(await addMeetingTasks(db, A, rec.id, items), 0);
            assert.deepStrictEqual((await meeting()).map((t) => t.title), ['Share brand photos']);
        });
        await check('someone who can’t use that assistant can’t see or change its meeting’s tasks', async () => {
            const [t] = await meeting();
            assert.ok(!(await loadClientWork(db, A, [8])).tasks.some((x) => x.id === t.id));
            for (const f of [() => setTaskDone(db, A, { id: t.id, done: true }, [8]), () => saveTask(db, A, { id: t.id, title: 'x' }, [8]), () => deleteItem(db, A, { kind: 'task', id: t.id }, [8])]) await assert.rejects(f(), /could not be found/);
            await setTaskDone(db, A, { id: t.id, done: true }, [7]);
        });
        await check('a chat card saves everything on it, or nothing', async () => {
            const before = await loadClientWork(db, A);
            await applyClientCard(db, A, { items: [
                { op: 'add', kind: 'client', fields: { name: 'Acme' } }, { op: 'add', kind: 'project', fields: { clientId: 'new', name: 'Website', fee: '2000' } },
                { op: 'change', kind: 'task', id: task, fields: { status: 'done' } }, { op: 'change', kind: 'invoice', id: invoice, fields: { status: 'sent', dueDate: '2027-01-15' } },
            ] });
            const after = await loadClientWork(db, A);
            const acme = after.clients.find((c) => c.name === 'Acme')!;
            assert.strictEqual(after.projects.find((p) => p.name === 'Website')!.clientId, acme.id);
            assert.strictEqual(after.tasks.find((t) => t.id === task)!.status, 'done');
            const i = after.invoices.find((x) => x.id === invoice)!;
            assert.deepStrictEqual([i.status, i.dueDate, i.amountPence], ['sent', '2027-01-15', 60_000], 'only the named fields change');
            await assert.rejects(applyClientCard(db, A, { items: [{ op: 'add', kind: 'client', fields: { name: 'Nope' } }, { op: 'change', kind: 'task', id: 999_999, fields: { status: 'done' } }] }), /could not be found/);
            await assert.rejects(applyClientCard(db, B, { items: [{ op: 'change', kind: 'task', id: task, fields: { title: 'x' } }] }), /could not be found/);
            assert.strictEqual((await loadClientWork(db, A)).clients.length, before.clients.length + 1);
        });
    } finally {
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        if (before) await sql`UPDATE public.feature_flags SET allowed_workspace_ids = ${before.ids} WHERE key = 'client_work'`;
        else await sql`DELETE FROM public.feature_flags WHERE key = 'client_work'`;
        await sql.end();
        await closeDbPools();
    }
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
