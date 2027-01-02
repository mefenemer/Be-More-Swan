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
import { closePayPage, invoicePaid, invoiceRefunded, payLinks, payPath, payView, readPayPath, setCardPayments, startPayment } from '../src/utils/client-invoice-pay';
import { cancelInvoice, loadInvoicePdf, loadInvoiceSettings, loadOlderInvoices, reviewInvoice, saveInvoiceSettings, sendInvoice, sendReminder } from '../src/utils/client-invoice';
import { applyClientCard, loadClientPageForChat } from '../src/utils/client-chat';
import { clientFromWonDeal, loadContactClient, loadLinkedContacts, loadPersonClient, makeClientFromContact, resubscribeLink, unlinkContact } from '../src/utils/client-contacts';
import { answerQuote, invoiceFromQuote, loadQuotePdf, quoteLink, readQuotePath, reviewQuote, reviseQuote, saveQuote, saveQuoteSettings, sendQuote, sendQuoteReminder, versionOf, withdrawQuote } from '../src/utils/client-quote';
import { ukToday } from '../src/config/client-work';
import { addMonths } from '../src/config/client-report';
import { loadBoard, moveTask, saveBoard } from '../src/utils/client-board';
import { answerTask, loadClientPage, openSharedFile, readSharePath, saveShare, shareLink, sharePath } from '../src/utils/client-share';
import { clientsOfBots, linkWork, loadLinkedItems, loadWork, moveBotClient, peekMeetingClient, setMeetingClient } from '../src/utils/client-items';
import { clientsByEmail } from '../src/utils/client-contacts';
import { saveGoal } from '../src/utils/client-goal';
import { loadIncome, loadReport } from '../src/utils/client-report';
import { addFromContent, copyToContent } from '../src/utils/client-content';
import { deleteFile, fileUploaded, loadFiles, openFile, purgeFiles, saveFile, startUpload, type Store } from '../src/utils/client-files';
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
        for (const t of ['work_quotes', 'work_quote_settings', 'work_clients', 'work_projects', 'work_tasks', 'work_invoices', 'assistant_records', 'user_organisations', 'users', 'meeting_bots', 'meeting_imports', 'work_client_contacts', 'work_client_items', 'work_boards', 'work_income_goals', 'work_invoice_settings', 'stripe_connect_accounts', 'audience_contacts', 'audience_segments', 'audience_contact_segments', 'audience_confirmations', 'audience_consent_events', 'lead_opt_outs', 'organisations', 'notifications', 'work_files', 'storage_usage', 'content_assets', 'plans', 'master_plans']) {
            await sql.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
        }
        await sql.unsafe(`SET search_path TO ${schema}, public`);
        const db = drizzle({ client: sql }) as any;
        const client = await saveClient(db, A, { name: 'Harbour Bakery' });
        const other = await saveClient(db, A, { name: 'Northside Physio' });
        const project = await saveProject(db, A, { clientId: client, name: 'Menu', fee: '1200', hoursSpent: '16' });
        const task = await saveTask(db, A, { title: 'Send proofs', projectId: project });
        const invoice = await saveInvoice(db, A, { clientId: client, amount: '600' });

        await check('files: listed once uploaded, counted by their real size, kept to the workspace, and cleaned up after', async () => {
            const held = new Map<string, number>();
            const store: Store = { putUrl: async (k) => `put:${k}`, size: async (k) => held.get(k) ?? null, getUrl: async (k, _m, as) => `${k}|${as}`, copy: async (a, b) => { held.set(b, held.get(a)!); }, remove: async (k) => { held.delete(k); } };
            const used = async () => Number((await sql`SELECT used_bytes FROM storage_usage WHERE organisation_id = ${A}`)[0]?.used_bytes ?? 0);
            const c = await saveClient(db, A, { name: 'Files Ltd' });
            const p = await saveProject(db, A, { clientId: c, name: 'Brochure' });
            const add = async (name: string, size: number, to: Record<string, unknown> = { projectId: p }) => {
                const up = await startUpload(db, A, 1, { name, size, ...to }, store);
                held.set(up.uploadUrl.slice(4), size); await fileUploaded(db, A, { id: up.id }, store); return up.id;
            };
            const up = await startUpload(db, A, 1, { name: 'Draft 1.pdf', size: 10, projectId: p }, store);
            const key = up.uploadUrl.slice(4);
            assert.match(key, new RegExp(`^${A}/client_file/[0-9a-f-]+\\.pdf$`));
            await assert.rejects(fileUploaded(db, A, { id: up.id }, store), /didn’t finish/);
            assert.deepStrictEqual(await loadFiles(db, A), [], 'not listed until it is there');
            held.set(key, 3_000);
            await assert.rejects(fileUploaded(db, B, { id: up.id }, store), /could not be found/);
            await fileUploaded(db, A, { id: up.id }, store);
            await assert.rejects(fileUploaded(db, A, { id: up.id }, store), /could not be found/, 'once');
            assert.strictEqual(await used(), 3_000, 'the size storage has, not the one sent');
            assert.deepStrictEqual((await loadFiles(db, A)).map((f) => [f.name, f.clientId, f.projectId, f.sizeBytes]), [['Draft 1.pdf', c, p, 3_000]], 'a project decides the client');
            assert.match(await openFile(db, A, up.id, store), /\|inline; filename="Draft 1\.pdf"/);
            await assert.rejects(openFile(db, B, up.id, store), /could not be found/);
            await assert.rejects(saveFile(db, B, { id: up.id, name: 'Mine', projectId: p }), /could not be found/);
            await assert.rejects(startUpload(db, B, 1, { name: 'a.pdf', size: 1, projectId: p }, store), /could not be found/);
            await assert.rejects(deleteFile(db, B, up.id), /could not be found/);
            await assert.rejects(startUpload(db, A, 1, { name: 'a.pdf', size: 1 }, store), /Choose a client/);

            // Past 2 GB, where the count used to stop.
            await sql`UPDATE storage_usage SET used_bytes = 2147483647 WHERE organisation_id = ${A}`;
            const big = await add('Big.docx', 5_000, { clientId: c });
            assert.strictEqual(await used(), 2_147_488_647);
            await deleteItem(db, A, { kind: 'file', id: big });
            assert.strictEqual(await used(), 2_147_483_647);
            await sql`UPDATE storage_usage SET used_bytes = 3000 WHERE organisation_id = ${A}`;
            // Bigger than it said, or than the plan has room for: refused, and not counted.
            const sly = await startUpload(db, A, 1, { name: 'sly.pdf', size: 1, clientId: c }, store);
            held.set(sly.uploadUrl.slice(4), 26 * 1024 * 1024);
            await assert.rejects(fileUploaded(db, A, { id: sly.id }, store), /up to 25 MB/);
            const [mp] = await sql`INSERT INTO master_plans (tier_key, name, monthly_price_gbp, storage_limit_bytes) VALUES ('t', 'T', 0, 4000) RETURNING id`;
            await sql`INSERT INTO plans (organisation_id, plan_name, master_plan_id) VALUES (${A}, 'T', ${mp.id})`;
            await assert.rejects(startUpload(db, A, 1, { name: 'a.pdf', size: 1_001, clientId: c }, store), /storage is full/);
            await sql`DELETE FROM plans`;
            assert.strictEqual(await used(), 3_000);

            // Links take no room, and can be moved and renamed.
            const link = await saveFile(db, A, { url: 'drive.google.com/x', clientId: c }, 1);
            assert.strictEqual((await loadFiles(db, A))[0].name, 'drive.google.com');
            await saveFile(db, A, { id: link, name: 'Photos', url: 'https://dropbox.com/y', projectId: p });
            await saveFile(db, A, { id: up.id, name: 'Final', clientId: c });
            assert.deepStrictEqual((await loadFiles(db, A)).map((f) => [f.name, f.url, f.projectId]), [['Photos', 'https://dropbox.com/y', p], ['Final.pdf', null, null]]);
            await assert.rejects(openFile(db, A, link, store), /could not be found/);
            // The project moves to another client, and its files go too. Deleting that client takes them.
            await saveProject(db, A, { id: p, clientId: other, name: 'Brochure' });
            assert.deepStrictEqual((await loadFiles(db, A)).map((f) => f.clientId), [other, c]);
            await saveProject(db, A, { id: p, clientId: c, name: 'Brochure' });
            await deleteItem(db, A, { kind: 'client', id: c });
            assert.deepStrictEqual(await loadFiles(db, A), []);
            assert.strictEqual(await used(), 0);

            // Nightly: what was deleted, and uploads a day old that never finished. A file that won't go is kept for the next night.
            const waiting = await startUpload(db, A, 1, { name: 'new.pdf', size: 1, clientId: other }, store);
            const stale = await startUpload(db, A, 1, { name: 'old.pdf', size: 1, clientId: other }, store);
            await sql`UPDATE work_files SET created_at = now() - interval '2 days' WHERE id = ${stale.id}`;
            const ids = async () => (await sql`SELECT id FROM work_files ORDER BY id`).map((r) => r.id);
            await purgeFiles(db, async (k) => { if (k === key) return false; held.delete(k); return true; });
            assert.deepStrictEqual(await ids(), [up.id, waiting.id]);
            assert.deepStrictEqual([...held.keys()], [key]);
            await purgeFiles(db, async () => true);
            assert.deepStrictEqual(await ids(), [waiting.id]);
        });
        await check('files on the client\'s page: only the ones chosen, and off it when the link stops or they move', async () => {
            process.env.JWT_SECRET ||= 'test-secret';
            const held: Store = { putUrl: async (k) => `put:${k}`, size: async () => 10, getUrl: async (k) => `get:${k}`, copy: async () => {}, remove: async () => {} };
            const cl = await saveClient(db, A, { name: 'Files Ltd' });
            const pr = await saveProject(db, A, { clientId: cl, name: 'Brochure' });
            const pr2 = await saveProject(db, A, { clientId: cl, name: 'Website' });
            const add = async (x: object) => { const u = await startUpload(db, A, 1, { name: 'proof.pdf', size: 10, ...x }, held); await fileUploaded(db, A, { id: u.id }, held); return u.id; };
            const [shown, kept, away] = [await add({ projectId: pr }), await add({ projectId: pr }), await add({ projectId: pr2 })];
            const link = await saveFile(db, A, { url: 'https://drive.google.com/x', name: 'Photos', projectId: pr }, 1);
            const share = (x: object) => saveShare(db, A, { id: pr, on: true, tasks: [], ...x }, null, 'https://x.test');
            const open = async (url: string) => (await readSharePath(db, new URL(url).pathname, async () => true))!;
            const url = (await share({ files: [{ id: shown, show: true }, { id: link, show: true }, { id: away, show: true }, { id: kept, show: false }] })).url!;
            const p = await open(url);
            const on = async (q = p) => (await loadClientPage(db, q)).files.map((f) => f.id);
            assert.deepStrictEqual(await on(), [link, shown]);
            assert.match(await openSharedFile(db, p, String(shown), held), /^get:/);
            for (const id of [kept, away, link, 999_999]) await assert.rejects(openSharedFile(db, p, String(id), held), /no longer on this page/);
            await share({});
            assert.deepStrictEqual(await on(), [link, shown], 'saved without files, as the chat does: left alone');
            await saveFile(db, A, { id: shown, name: 'Final', projectId: pr });
            assert.deepStrictEqual(await on(), [link, shown], 'renamed, it stays');
            for (const projectId of [pr2, pr]) await saveFile(db, A, { id: shown, name: 'Final', projectId });
            assert.deepStrictEqual(await on(), [link], 'moved away and back, it must be chosen again');
            await share({ files: [{ id: shown, show: true }] });
            await deleteFile(db, A, link);
            assert.deepStrictEqual(await on(), [shown]);
            await saveShare(db, A, { id: pr, on: false }, null, 'https://x.test');
            assert.deepStrictEqual(await on(await open((await share({})).url!)), [], 'a new link starts empty');
            await share({ files: [{ id: shown, show: true }] });
            await saveProject(db, A, { id: pr, clientId: other, name: 'Brochure' });
            assert.deepStrictEqual((await loadFiles(db, A)).filter((f) => f.clientSees), [], 'another client\'s project now');
            for (const id of [pr, pr2]) await deleteItem(db, A, { kind: 'project', id });
            await deleteItem(db, A, { kind: 'client', id: cl });
        });
        await check('copies to and from My Content: the person\'s own, real copies, counted, and only pictures and videos go back', async () => {
            const held = new Map<string, number>([[`content/org-${A}/user-1/v.mp4`, 30_000_000], ['library/music/x.mp3', 5], [`content/org-${B}/user-1/x.png`, 5]]);
            const store: Store = { putUrl: async (k) => k, size: async (k) => held.get(k) ?? null, getUrl: async (k) => k, copy: async (a, b) => { held.set(b, held.get(a)!); }, remove: async (k) => { held.delete(k); } };
            const cl = await saveClient(db, A, { name: 'Copies Ltd' });
            const asset = async (x: Record<string, unknown>) => (await sql`INSERT INTO content_assets ${sql({ user_id: 1, organisation_id: A, name: 'Launch video', asset_type: 'video', mime_type: 'video/mp4', storage_key: `content/org-${A}/user-1/v.mp4`, status: 'pending', ...x })} RETURNING id`)[0].id as number;
            const add = (assetId: number, userId = 1, org = A) => addFromContent(db, org, userId, { assetId, clientId: cl }, store);
            const used = async () => Number((await sql`SELECT used_bytes AS n FROM storage_usage WHERE organisation_id = ${A}`)[0]?.n ?? 0);
            const before = await used();
            const video = await asset({});
            const copy = await add(video);
            const [f] = await loadFiles(db, A);
            assert.deepStrictEqual([f.id, f.name, f.mimeType, f.sizeBytes, f.clientSees, await used() - before], [copy, 'Launch video.mp4', 'video/mp4', 30_000_000, false, 30_000_000]);
            assert.strictEqual(held.size, 4, 'a file of its own');
            await add(await asset({ name: 'Moodboard', asset_type: 'link', mime_type: null, storage_key: null, external_url: 'https://pinterest.com/x' }));
            assert.deepStrictEqual((await loadFiles(db, A))[0].url, 'https://pinterest.com/x');
            await assert.rejects(add(video, 2), /no longer in My Content/, 'somebody else\'s My Content');
            await assert.rejects(add(video, 1, B), /no longer in My Content/);
            await assert.rejects(add(await asset({ status: 'rejected' })), /no longer in My Content/);
            for (const storage_key of ['library/music/x.mp3', `content/org-${B}/user-1/x.png`]) await assert.rejects(add(await asset({ storage_key })), /can’t be copied/);
            await assert.rejects(add(await asset({ storage_key: `content/org-${A}/user-1/gone.mp4` })), /missing/);

            // Back the other way.
            const ok = async () => ({ safe: true });
            const made = await copyToContent(db, A, 2, { id: copy }, store, ok);
            const [a] = await sql`SELECT user_id, organisation_id, name, asset_type, file_size, storage_key, status FROM content_assets WHERE id = ${made}`;
            assert.deepStrictEqual([a.user_id, a.organisation_id, a.name, a.asset_type, a.file_size, a.status, held.has(a.storage_key)], [2, A, 'Launch video.mp4', 'video', 30_000_000, 'pending', true]);
            await assert.rejects(copyToContent(db, A, 2, { id: copy }, store, async () => ({ safe: false, reason: 'No.' })), /No\./);
            await assert.rejects(copyToContent(db, B, 2, { id: copy }, store, ok), /could not be found/);
            const doc = await startUpload(db, A, 1, { name: 'a.pdf', size: 5, clientId: cl }, store);
            held.set(doc.uploadUrl, 5); await fileUploaded(db, A, { id: doc.id }, store);
            await assert.rejects(copyToContent(db, A, 2, { id: doc.id }, store, ok), /Only pictures and videos/);
            await sql`DELETE FROM content_assets`;
            await deleteItem(db, A, { kind: 'client', id: cl });
            assert.strictEqual(await used(), before);
        });
        await check('the board: own columns, moves, Done is the task\'s own status, and no other workspace\'s', async () => {
            const at = async (id: number) => { const t = (await loadClientWork(db, A)).tasks.find((x) => x.id === id)!; return [t.status, t.boardColumn]; };
            const id = await saveTask(db, A, { title: 'Board task' });
            await moveTask(db, A, { id, column: 'doing' });
            assert.deepStrictEqual(await at(id), ['open', 'doing']);
            await moveTask(db, A, { id, column: 'done' });
            assert.deepStrictEqual(await at(id), ['done', 'doing']);
            await setTaskDone(db, A, { id, done: false });
            assert.deepStrictEqual(await at(id), ['open', 'doing'], 'back where it was');
            await saveTask(db, A, { id, title: 'Board task, renamed' });
            assert.deepStrictEqual(await at(id), ['open', 'doing'], 'an edit leaves it there');
            await assert.rejects(moveTask(db, A, { id, column: 'nowhere' }), /no longer on the board/);
            await assert.rejects(moveTask(db, B, { id, column: 'done' }), /could not be found/);
            await saveBoard(db, A, { columns: [{ id: 'todo', name: 'Ideas' }, { name: 'With client' }, { id: 'done', name: 'Done' }] });
            const cols = await loadBoard(db, A);
            assert.deepStrictEqual(cols.map((c) => c.name), ['Ideas', 'With client', 'Done']);
            assert.deepStrictEqual(await at(id), ['open', null], 'its column was removed');
            await moveTask(db, A, { id, column: cols[1].id });
            assert.deepStrictEqual(await at(id), ['open', cols[1].id]);
            assert.strictEqual((await loadBoard(db, B)).length, 4);
            await deleteItem(db, A, { kind: 'task', id });
            const p = await saveProject(db, A, { clientId: client, name: 'Noted', notes: 'Use the blue logo' });
            await saveProject(db, A, { id: p, clientId: client, name: 'Noted again' });
            assert.strictEqual((await loadClientWork(db, A)).projects.find((x) => x.id === p)!.notes, 'Use the blue logo');
            await deleteItem(db, A, { kind: 'project', id: p });
        });
        await check('a repeating task: finishing makes the next one once, and un-ticking takes it back', async () => {
            const open = async () => (await loadClientWork(db, A)).tasks.filter((t) => t.title === 'Send report' && t.status === 'open');
            await assert.rejects(saveTask(db, A, { title: 'Send report', repeat: 'month' }), /needs a due date/);
            const id = await saveTask(db, A, { title: 'Send report', projectId: project, priority: 'high', dueDate: '2098-01-31', repeat: 'month' });
            await Promise.all([setTaskDone(db, A, { id, done: true }), setTaskDone(db, A, { id, done: true })]);
            const [next, ...more] = await open();
            assert.deepStrictEqual([more.length, next.dueDate, next.repeat, next.priority, next.projectId], [0, '2098-02-28', 'month', 'high', project]);
            assert.strictEqual((await loadClientWork(db, A)).tasks.find((t) => t.id === id)!.repeat, null);
            await setTaskDone(db, A, { id, done: false });
            assert.deepStrictEqual((await open()).map((t) => [t.id, t.repeat]), [[id, 'month']], 'undone');
            await moveTask(db, A, { id, column: 'done' });
            const [feb] = await open();
            await saveTask(db, A, { id: feb.id, title: 'Send report', projectId: project, dueDate: '2098-02-28', repeat: 'month' });
            // Changed since, so un-ticking the first leaves it, and the first no longer repeats.
            await setTaskDone(db, A, { id, done: false });
            assert.deepStrictEqual((await open()).map((t) => t.repeat).sort(), ['month', null].sort());
            await deleteItem(db, A, { kind: 'task', id });
            await setTaskDone(db, A, { id: feb.id, done: true });
            const [mar] = await open();
            assert.strictEqual(mar.dueDate, '2098-03-31', 'the day first chosen');
            await saveTask(db, A, { id: mar.id, title: 'Send report', dueDate: '2098-03-31', repeat: '' });
            await setTaskDone(db, A, { id: mar.id, done: true });
            assert.strictEqual((await open()).length, 0, 'stopped');
            for (const t of (await loadClientWork(db, A)).tasks.filter((x) => x.title === 'Send report')) await deleteItem(db, A, { kind: 'task', id: t.id });
        });
        await check('an invoice is numbered once, frozen when sent, and a draft again if the email fails', async () => {
            const C = 990_003;
            const route = async () => ({ route: { provider: 'gmail', replyTo: null } }) as any;
            const mails: any[] = [];
            const ok = { resolveRoute: route, deliver: (async (_d: any, _r: any, _o: any, m: any) => { mails.push(m); return null; }) as any };
            const bad = { resolveRoute: route, deliver: (async () => { throw new Error('mailbox down'); }) as any };
            const cl = await saveClient(db, C, { name: 'Fern & Co', contactName: 'Ana Reed', email: 'ana@fern.test', billingAddress: '2 Quay Road' });
            const draft = (price: string, over = {}) => saveInvoice(db, C, { clientId: cl, lines: [{ description: 'Logo', quantity: '2', price }], ...over });
            const one = await draft('100'); const two = await draft('50');
            const review = (id: number) => reviewInvoice(db, C, { id }, '2027-01-01', route);
            const send = async (id: number, deps: any, over = {}) => { const r = await review(id); return sendInvoice(db, C, { ...r, id, ...over }, deps, '2027-01-01'); };
            await assert.rejects(review(one), /invoice details/);
            await saveInvoiceSettings(db, C, { businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Bank transfer', nextNumber: '7' });

            await assert.rejects(send(one, bad), /Nothing has gone/);
            const after = (await loadClientWork(db, C)).invoices.find((i) => i.id === one)!;
            assert.deepStrictEqual([after.status, after.issued, after.reference, after.dueDate], ['to_send', false, 'INV-007', null]);
            await assert.rejects(send(one, ok, { totalPence: 1 }), /changed since/);

            // Two presses at once: one email.
            const both = await Promise.allSettled([send(one, ok), send(one, ok)]);
            assert.deepStrictEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
            assert.strictEqual(mails.length, 1);
            assert.ok(mails[0].attachments[0].filename === 'Invoice-INV-007.pdf' && mails[0].to === 'ana@fern.test');
            assert.strictEqual((await send(two, ok, { by: 'hand' })).number, 'INV-008');
            assert.strictEqual(mails.length, 1);
            assert.strictEqual((await loadInvoiceSettings(db, C))!.nextNumber, 9);

            // What the client has can't change, whatever happens to the client's own details.
            await assert.rejects(saveInvoice(db, C, { id: one, clientId: cl, lines: [{ description: 'x', price: '1' }] }), /can’t be changed/);
            await assert.rejects(deleteItem(db, C, { kind: 'invoice', id: one }), /Cancel it instead/);
            await assert.rejects(deleteItem(db, C, { kind: 'client', id: cl }), /Past client/);
            await assert.rejects(draft('5', { reference: 'inv-007' }).then((id) => review(id)), /already has the number/);
            await saveClient(db, C, { id: cl, name: 'Fern & Co', email: 'ana@fern.test' });
            assert.strictEqual((await loadClientWork(db, C)).clients[0].billingAddress, '2 Quay Road');
            assert.ok((await loadInvoicePdf(db, C, one)).pdf.length > 500);
            await assert.rejects(loadInvoicePdf(db, B, one), /could not be found/);

            await assert.rejects(send(one, ok, { again: true }), /only just been emailed/);
            // A reminder: once a minute, and only while unpaid.
            const remind = (deps: any) => sendReminder(db, C, { id: one, to: 'ana@fern.test', subject: 'Reminder', message: 'Hi' }, deps);
            await assert.rejects(remind(bad), /Nothing has gone/);
            await remind(ok);
            await assert.rejects(remind(ok), /only just gone/);
            assert.strictEqual((await loadClientWork(db, C)).invoices.find((i) => i.id === one)!.reminders, 1);
            // Chat marks it paid through the same save.
            const row = (await loadClientWork(db, C)).invoices.find((i) => i.id === one)!;
            await applyClientCard(db, C, { items: [{ op: 'change', kind: 'invoice', id: one, fields: { status: 'paid' } }] });
            await assert.rejects(remind(ok), /marked as paid/);
            await assert.rejects(cancelInvoice(db, C, { id: one }), /unpaid/);
            assert.ok(row.issued && row.amountPence === 20_000);
            await cancelInvoice(db, C, { id: two });
            await assert.rejects(setInvoiceStatus(db, C, { id: two, status: 'paid' }), /could not be found/);
            assert.ok(!(await loadClientWork(db, C)).invoices.some((i) => i.id === two));
            assert.deepStrictEqual((await loadOlderInvoices(db, C, new Date(0))).map((i) => [i.id, i.status]), [[two, 'cancelled']]);

            // A project given to another client leaves a sent invoice with the client it went to.
            const cl2 = await saveClient(db, C, { name: 'Other' });
            const p = await saveProject(db, C, { clientId: cl, name: 'Site' });
            const three = await draft('20', { projectId: p }); await send(three, ok);
            await saveProject(db, C, { id: p, clientId: cl2, name: 'Site' });
            const kept = (await loadClientWork(db, C)).invoices.find((i) => i.id === three)!;
            assert.deepStrictEqual([kept.clientId, kept.projectId], [cl, null]);
        });
        await check('an invoice paid by card: one payment page, recorded once, and late money is kept and flagged', async () => {
            process.env.JWT_SECRET ||= 'test-secret';
            const D = 990_004; const base = 'https://app.test';
            // A stand-in for Stripe: the same key gives the same page, as Stripe's does.
            const pages = new Map<string, any>(); const keys = new Map<string, string>();
            const stripe: any = { checkout: { sessions: {
                create: async (p: any, o: any) => {
                    if (!keys.has(o.idempotencyKey)) { const id = `cs_${keys.size + 1}`; keys.set(o.idempotencyKey, id); pages.set(id, { id, status: 'open', payment_status: 'unpaid', currency: 'gbp', amount_total: p.line_items[0].price_data.unit_amount, metadata: p.metadata, url: `https://stripe.test/${id}`, account: o.stripeAccount }); }
                    return pages.get(keys.get(o.idempotencyKey)!);
                },
                retrieve: async (id: string) => pages.get(id),
                expire: async (id: string) => { Object.assign(pages.get(id), { status: 'expired', url: null }); },
            } } };
            const pay = (id: string, intent: string) => Object.assign(pages.get(id), { status: 'complete', payment_status: 'paid', url: null, payment_intent: intent });
            const cl = await saveClient(db, D, { name: 'Fern & Co', billingAddress: '2 Quay Road' });
            await saveInvoiceSettings(db, D, { businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Bank transfer' });
            const sent = async (price: string) => {
                const id = await saveInvoice(db, D, { clientId: cl, lines: [{ description: 'Logo', price }] });
                const link = await payLinks(db, D, base);
                const r = await reviewInvoice(db, D, { id }, '2027-01-01', async () => ({ route: {} }) as any, link);
                await sendInvoice(db, D, { ...r, id, by: 'hand' }, {}, '2027-01-01', link);
                return { id, words: r.message };
            };
            const row = async (id: number) => (await sql`SELECT status, card_payments AS p, issued FROM work_invoices WHERE id = ${id}`)[0];

            await assert.rejects(setCardPayments(db, D, true), /Finish setting up Stripe/);
            const early = await sent('100');
            assert.ok(!early.words.includes('/pay/') && !(await row(early.id)).issued.payUrl);
            assert.strictEqual((await payView(db, early.id))!.state, 'off');
            await sql`INSERT INTO stripe_connect_accounts (organisation_id, stripe_account_id, charges_enabled) VALUES (${D}, 'acct_d', true)`;
            await setCardPayments(db, D, true);
            await saveInvoiceSettings(db, D, { businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Bank transfer' });
            assert.strictEqual((await loadInvoiceSettings(db, D))!.cardPayments, true); // saving the details leaves it on

            const one = (await sent('100')).id;
            assert.ok((await row(one)).issued.payUrl === `${base}${payPath(one)}` && readPayPath(payPath(one)) === one);
            const urls = await Promise.all([startPayment(db, one, base, stripe), startPayment(db, one, base, stripe)]) as any[];
            assert.ok(urls[0].url && urls[0].url === urls[1].url && ((await startPayment(db, one, base, stripe)) as any).url === urls[0].url);
            assert.strictEqual(pages.get('cs_1').account, 'acct_d');
            assert.strictEqual((await payView(db, one, true, stripe))!.state, 'due'); // back without paying
            pay('cs_1', 'pi_1');
            assert.strictEqual(await invoicePaid(db, 'acct_other', pages.get('cs_1')), false);
            assert.strictEqual((await row(one)).status, 'sent');
            // Their return and the webhook together: recorded once.
            await Promise.all([payView(db, one, true, stripe), invoicePaid(db, 'acct_d', pages.get('cs_1'))]);
            assert.strictEqual(await invoicePaid(db, 'acct_d', pages.get('cs_1')), false);
            let r = await row(one);
            assert.deepStrictEqual([r.status, r.p.length, r.p[0].pence, r.p[0].extra], ['paid', 1, 10_000, undefined]);
            assert.strictEqual(((await startPayment(db, one, base, stripe)) as any).state, 'paid');
            await assert.rejects(setInvoiceStatus(db, D, { id: one, status: 'sent' }), /Refund it in your Stripe/);

            // Refunded in Stripe, reopened, and paid again on a new page.
            const refund = (pence: number) => invoiceRefunded(db, 'acct_d', { metadata: pages.get('cs_1').metadata, payment_intent: 'pi_1', amount_refunded: pence } as any);
            await refund(10_000); await refund(4_000);
            assert.strictEqual((await row(one)).p[0].refundedPence, 10_000);
            await setInvoiceStatus(db, D, { id: one, status: 'sent' });
            assert.strictEqual(((await startPayment(db, one, base, stripe)) as any).url, 'https://stripe.test/cs_2');

            // Marked paid by hand closes the page; money that still arrives is kept and flagged, not lost.
            assert.strictEqual(await closePayPage(db, D, one, stripe), false);
            assert.strictEqual(pages.get('cs_2').status, 'expired');
            await sql`UPDATE work_invoices SET status = 'paid' WHERE id = ${one}`;
            await setInvoiceStatus(db, D, { id: one, status: 'sent' }); // a slip, undone: they get a page that works
            assert.strictEqual(((await startPayment(db, one, base, stripe)) as any).url, 'https://stripe.test/cs_3');
            await closePayPage(db, D, one, stripe);
            await sql`UPDATE work_invoices SET status = 'paid' WHERE id = ${one}`;
            pay('cs_2', 'pi_2');
            assert.strictEqual(await invoicePaid(db, 'acct_d', pages.get('cs_2')), true);
            r = await row(one);
            assert.deepStrictEqual([r.status, r.p.length, r.p[1].extra], ['paid', 2, true]);

            // Cancelling one the client has just paid is refused, and the payment recorded.
            const two = (await sent('50')).id;
            await startPayment(db, two, base, stripe); pay('cs_4', 'pi_3');
            await assert.rejects(cancelInvoice(db, D, { id: two }, stripe), /just paid this by card/);
            assert.strictEqual((await row(two)).status, 'paid');
            const three = (await sent('50')).id;
            await startPayment(db, three, base, stripe);
            await cancelInvoice(db, D, { id: three }, stripe);
            assert.ok(pages.get('cs_5').status === 'expired' && (await payView(db, three))!.state === 'cancelled');
        });
        await check('another workspace can’t read, change, delete or attach to any of it', async () => {
            const tries = [
                () => saveClient(db, B, { id: client, name: 'x' }), () => saveProject(db, B, { clientId: client, name: 'x' }), () => saveTask(db, B, { title: 'x', projectId: project }),
                () => saveTask(db, B, { id: task, title: 'x' }), () => saveInvoice(db, B, { clientId: client, amount: '1' }), () => setTaskDone(db, B, { id: task, done: true }),
                () => setInvoiceStatus(db, B, { id: invoice, status: 'paid' }), ...['client', 'project', 'task', 'invoice'].map((kind) => () => deleteItem(db, B, { kind, id: { client, project, task, invoice }[kind] })),
            ];
            for (const t of tries) await assert.rejects(t(), /could not be found/);
            assert.deepStrictEqual(await loadClientWork(db, B), { clients: [], projects: [], tasks: [], invoices: [], quotes: [] });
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
                { op: 'add', kind: 'client', fields: { name: 'Acme' } }, { op: 'add', kind: 'project', fields: { clientId: 'new', name: 'Website', fee: '2000' } }, { op: 'add', kind: 'task', fields: { projectId: 'new', title: 'Send the quote' } },
                { op: 'change', kind: 'task', id: task, fields: { status: 'done' } }, { op: 'change', kind: 'invoice', id: invoice, fields: { status: 'sent', dueDate: '2027-01-15' } },
            ] });
            const after = await loadClientWork(db, A);
            const acme = after.clients.find((c) => c.name === 'Acme')!;
            assert.strictEqual(after.projects.find((p) => p.name === 'Website')!.clientId, acme.id);
            const quote = after.tasks.find((t) => t.title === 'Send the quote')!;
            assert.deepStrictEqual([quote.clientId, quote.projectId], [acme.id, after.projects.find((p) => p.name === 'Website')!.id], 'a task on a project added by the same card');
            assert.strictEqual(after.tasks.find((t) => t.id === task)!.status, 'done');
            const i = after.invoices.find((x) => x.id === invoice)!;
            assert.deepStrictEqual([i.status, i.dueDate, i.amountPence], ['sent', '2027-01-15', 60_000], 'only the named fields change');
            await assert.rejects(applyClientCard(db, A, { items: [{ op: 'add', kind: 'client', fields: { name: 'Nope' } }, { op: 'change', kind: 'task', id: 999_999, fields: { status: 'done' } }] }), /could not be found/);
            await assert.rejects(applyClientCard(db, B, { items: [{ op: 'change', kind: 'task', id: task, fields: { title: 'x' } }] }), /could not be found/);
            assert.strictEqual((await loadClientWork(db, A)).clients.length, before.clients.length + 1);
        });
        await check('a quote: sent once, answered on its page, and made into a client, a project and an invoice only when accepted', async () => {
            process.env.JWT_SECRET ||= 'test-secret';
            const Q = 990_006; const T = '2027-01-01'; const base = 'https://x.test';
            const mails: any[] = [];
            const resolveRoute = async () => ({ route: { provider: 'gmail', replyTo: null } }) as any;
            const ok = { resolveRoute, deliver: (async (_d: any, _r: any, _o: any, m: any) => { mails.push(m); return null; }) as any };
            const bad = { resolveRoute, deliver: (async () => { throw new Error('mailbox down'); }) as any };
            const one = async (id: number) => (await loadClientWork(db, Q)).quotes!.find((q) => q.id === id)!;
            const ana = { toName: 'Fern & Co', toContact: 'Ana Reed', toEmail: 'Ana@fern.test', toAddress: '2 Quay Road', title: 'New website', lines: [{ description: 'Design', quantity: '2', price: '500' }] };
            const review = (id: number, kind?: string) => reviewQuote(db, Q, { id, kind }, base, T, resolveRoute);
            const send = async (id: number, deps: any, over = {}) => sendQuote(db, Q, { ...await review(id), id, ...over }, base, deps, T);
            const page = async (id: number) => (await readQuotePath(db, new URL((await quoteLink(db, Q, { id }, base)).url!).pathname, async () => true))!;
            const answer = async (id: number, answer: string, over = {}, today = T) => { const q = await page(id); return answerQuote(db, q, { answer, by: 'Ana', note: 'Less please', version: versionOf(q), ...over }, today); };

            await assert.rejects(saveQuote(db, Q, ana), /switched off/);
            await saveQuoteSettings(db, Q, { enabled: true, nextNumber: '4', chaseDays: '7', terms: 'Half up front.' });
            const id = await saveQuote(db, Q, ana);
            await assert.rejects(review(id), /business details/);
            await saveInvoiceSettings(db, Q, { businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Secret bank 12-34-56' });
            await assert.rejects(send(id, bad), /Nothing has gone/);
            assert.deepStrictEqual([(await one(id)).status, (await one(id)).reference, (await one(id)).validUntil], ['draft', 'QU-004', null]);
            await assert.rejects(send(id, ok, { totalPence: 1 }), /changed since/);
            const both = await Promise.allSettled([send(id, ok), send(id, ok)]);
            assert.deepStrictEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
            const link = (await quoteLink(db, Q, { id }, base)).url!;
            assert.ok(mails.length === 1 && mails[0].text.includes(link) && !mails[0].text.includes('[the link') && mails[0].attachments[0].filename === 'Quote-QU-004.pdf', 'the real link is in the words');
            assert.strictEqual((await loadClientWork(db, Q)).clients.length, 0, 'not a client yet');
            assert.ok(!JSON.stringify((await page(id)).issued).includes('12-34-56'), 'no bank details');
            assert.strictEqual(await readQuotePath(db, new URL(link).pathname.replace(/.$/, (c) => (c === '0' ? '1' : '0')), async () => true), null);
            assert.strictEqual(await readQuotePath(db, new URL(link).pathname, async () => false), null, 'the page is off there');
            assert.strictEqual((await one(id)).chaseOn, [T, ukToday()].sort().at(-1) === T ? '2027-01-08' : (await one(id)).chaseOn);
            await assert.rejects(loadQuotePdf(db, B, id, base), /could not be found/);
            await assert.rejects(reviseQuote(db, B, { id }), /could not be found/);
            await assert.rejects(saveQuote(db, Q, { ...ana, id }), /has been sent/);

            // A change is asked for, and the quote goes again. The page they had open can't accept the new one.
            const stale = await page(id);
            await assert.rejects(answer(id, 'changes', { note: '' }), /what you would like changed/);
            await answer(id, 'changes');
            assert.deepStrictEqual([(await one(id)).status, (await one(id)).answer!.note], ['changes', 'Less please']);
            await reviseQuote(db, Q, { id });
            await assert.rejects(answerQuote(db, stale, { answer: 'accepted', by: 'Ana', version: versionOf(stale) }, T), /being changed/);
            await saveQuote(db, Q, { ...ana, id, lines: [{ description: 'Design', quantity: '1', price: '800' }] });
            await send(id, ok, { by: 'hand' });
            assert.deepStrictEqual([(await one(id)).reference, (await quoteLink(db, Q, { id }, base)).url], ['QU-004', link], 'the same number and link');
            await assert.rejects(answerQuote(db, stale, { answer: 'accepted', by: 'Ana', version: versionOf(stale) }, T), /changed since/);
            await assert.rejects(answer(id, 'accepted', {}, '2099-01-01'), /run out/);
            await sendQuoteReminder(db, Q, { id, to: 'ana@fern.test', subject: 'Hi', message: 'Hi' }, base, ok, T);
            await assert.rejects(sendQuoteReminder(db, Q, { id, to: 'ana@fern.test', subject: 'Hi', message: 'Hi' }, base, ok, T), /only just/);
            await assert.rejects(invoiceFromQuote(db, Q, { id }), /Only an accepted/);

            // Two presses: one client, one project.
            const open = await page(id); const yes = { answer: 'accepted', by: 'Ana', version: versionOf(open) };
            await Promise.all([answerQuote(db, open, yes, T), answerQuote(db, open, yes, T)]);
            let w = await loadClientWork(db, Q); const [c] = w.clients; const [p] = w.projects; const q = await one(id);
            assert.deepStrictEqual([w.clients.length, c.name, c.email, c.billingAddress, w.projects.length, p.name, p.feePence, q.clientId, q.projectId], [1, 'Fern & Co', 'ana@fern.test', '2 Quay Road', 1, 'New website', 80_000, c.id, p.id]);
            await assert.rejects(withdrawQuote(db, Q, { id }), /just been accepted/);
            await assert.rejects(reviseQuote(db, Q, { id }), /accepted/);
            await assert.rejects(deleteItem(db, Q, { kind: 'quote', id }), /records/);
            await assert.rejects(deleteItem(db, Q, { kind: 'client', id: c.id }), /accepted a quote/);
            // Registered for VAT since the quote: the agreed price stands, and no rate is made up.
            await sql`UPDATE work_invoice_settings SET vat_number = 'GB123456789' WHERE organisation_id = ${Q}`;
            const inv = await invoiceFromQuote(db, Q, { id });
            assert.ok((await sql`SELECT lines FROM work_invoices WHERE id = ${inv}`)[0].lines.every((l: any) => !('vat' in l)));
            await sql`UPDATE work_invoice_settings SET vat_number = NULL WHERE organisation_id = ${Q}`;
            assert.strictEqual(await invoiceFromQuote(db, Q, { id }), inv, 'once');
            w = await loadClientWork(db, Q);
            assert.deepStrictEqual(w.invoices.map((i) => [i.id, i.status, i.amountPence, i.clientId, i.projectId]), [[inv, 'to_send', 80_000, c.id, p.id]]);

            // Extra work on that project adds to its fee. A second quote to the same new person finds the same client.
            const more = await saveQuote(db, Q, { clientId: c.id, projectId: p.id, title: 'Shop', lines: [{ description: 'Shop', price: '200' }] });
            await send(more, ok, { by: 'hand' }); await answer(more, 'accepted');
            const again = await saveQuote(db, Q, { ...ana, title: 'Logo' });
            await send(again, ok, { by: 'hand' }); await answer(again, 'accepted');
            w = await loadClientWork(db, Q);
            assert.deepStrictEqual([w.clients.length, w.projects.map((x) => x.feePence).sort()], [1, [100_000, 100_000]]);

            const no = await saveQuote(db, Q, { ...ana, title: 'Flyers' });
            await send(no, ok, { by: 'hand' });
            await assert.rejects(deleteItem(db, Q, { kind: 'quote', id: no }), /Withdraw it first/);
            await answer(no, 'declined');
            await assert.rejects(answer(no, 'accepted').catch((e) => { throw e; }), /closed|Invalid URL|null/);
            await deleteItem(db, Q, { kind: 'quote', id: no });
            assert.strictEqual(await one(no), undefined);
            await saveQuoteSettings(db, Q, { enabled: false });
            assert.strictEqual((await sql`SELECT terms FROM work_quote_settings WHERE organisation_id = ${Q}`)[0].terms, 'Half up front.', 'kept for next time');
        });
        await check('chat runs the rest of the page: columns, lines, a client page, linked work, cancelling and deleting', async () => {
            process.env.JWT_SECRET ||= 'test-secret';
            const E = 990_005;
            const did = { id: 'post-3', description: 'Wrote a post', createdAt: new Date().toISOString() };
            const team = { loadTeam: async () => [{ id: 4, name: 'Sam' }], recentWorkFor: async () => [did] } as any;
            const cancelled: number[] = [];
            const deps = {
                loadWork: ((d: any, o: number, a: any) => loadWork(d, o, a, team)) as typeof loadWork, linkWork: ((d: any, o: number, b: any, a: any) => linkWork(d, o, b, a, team)) as typeof linkWork,
                cancelInvoice: (async (d: any, o: number, b: any) => { cancelled.push(b.id); await cancelInvoice(d, o, b); }) as typeof cancelInvoice,
            };
            const chat = (...items: any[]) => applyClientCard(db, E, { items }, null, deps);
            const now = () => loadClientWork(db, E);
            await chat({ op: 'add', kind: 'client', fields: { name: 'Quill', billingAddress: '1 Lane' } }, { op: 'add', kind: 'project', fields: { clientId: 'new', name: 'Book', addNote: 'Blue cover' } },
                { op: 'add', kind: 'task', fields: { projectId: 'new', title: 'Proof', column: 'doing' } }, { op: 'add', kind: 'invoice', fields: { projectId: 'new', lines: [{ description: 'Design', quantity: 2, price: '50' }] } },
                { op: 'change', kind: 'work', fields: { key: 'post-3', clientId: 'new' } });
            let w = await now(); const [c] = w.clients; const [p] = w.projects; const [t] = w.tasks; const [i] = w.invoices;
            assert.deepStrictEqual([c.billingAddress, p.notes, t.boardColumn, t.status, i.amountPence, (i.lines as any[]).length], ['1 Lane', 'Blue cover', 'doing', 'open', 10_000, 1]);
            assert.deepStrictEqual((await loadLinkedItems(db, E, null)).map((l) => l.clientId), [c.id]);
            await chat({ op: 'change', kind: 'board', fields: { columns: ['To do', { id: 'doing', name: 'Doing' }, 'Printer', 'Done'] } }, { op: 'change', kind: 'page', id: p.id, fields: { on: true, tasks: [{ id: t.id, view: 'see' }] } },
                { op: 'change', kind: 'invoice', id: i.id, fields: { dueDate: '2098-01-01' } });
            const columns = await loadBoard(db, E);
            assert.deepStrictEqual(columns.map((x) => x.name), ['To do', 'Doing', 'Printer', 'Done']);
            w = await now();
            assert.deepStrictEqual([w.projects[0].shared, w.tasks[0].clientView, w.invoices[0].amountPence, (w.invoices[0].lines as any[]).length], [true, 'see', 10_000, 1]);
            await chat({ op: 'change', kind: 'task', id: t.id, fields: { column: 'done' } });
            await chat({ op: 'change', kind: 'task', id: t.id, fields: { column: columns[2].id } });
            assert.deepStrictEqual((await now()).tasks.map((x) => [x.status, x.boardColumn]), [['open', columns[2].id]], 'out of Done opens it again');

            await saveInvoiceSettings(db, E, { businessName: 'Sample Studio', address: '1 Test Street', paymentDetails: 'Secret bank 12-34-56' });
            const route = async () => ({ error: 'none' }) as any;
            const r = await reviewInvoice(db, E, { id: i.id }, '2027-01-01', route);
            await sendInvoice(db, E, { id: i.id, number: r.number, totalPence: r.totalPence, by: 'hand' }, {}, '2027-01-01');
            const view = await loadClientPageForChat(db, E, 1, null, '2027-01-02');
            assert.ok(view.invoicing.ready && view.reports?.length === 2 && !JSON.stringify(view).includes('12-34-56'));
            await assert.rejects(chat({ op: 'delete', kind: 'client', id: c.id }), /Past client/);
            await chat({ op: 'change', kind: 'invoice', id: i.id, fields: { status: 'cancelled' } });
            assert.deepStrictEqual([cancelled, (await now()).invoices.length], [[i.id], 0]);
            await assert.rejects(applyClientCard(db, B, { items: [{ op: 'delete', kind: 'project', id: p.id }] }), /could not be found/);
            await chat({ op: 'delete', kind: 'task', id: t.id }, { op: 'delete', kind: 'project', id: p.id });
            w = await now();
            assert.deepStrictEqual([w.tasks.length, w.projects.length, w.clients.length], [0, 0, 1]);
        });

        // ── An Audience contact who becomes a client ──
        const person = async (org: number, email: string, status = 'subscribed', company: string | null = null) => (await sql`INSERT INTO audience_contacts (organisation_id, email, first_name, company, status) VALUES (${org}, ${email}, 'Ana', ${company}, ${status}) RETURNING id`)[0].id as number;
        const tagged = async (id: number) => (await sql`SELECT 1 FROM audience_contact_segments cs JOIN audience_segments s ON s.id = cs.segment_id WHERE cs.contact_id = ${id} AND s.name = 'Client' AND s.kind = 'tag'`).length;
        await check('a contact becomes one client however often it is pressed, tagged, with their emails unchanged', async () => {
            const ana = await person(A, 'ana@fern.test', 'unsubscribed', 'Fern & Co');
            const made = await makeClientFromContact(db, A, { contactId: ana, name: 'Fern & Co', contactName: 'Ana', email: 'ana@fern.test' });
            assert.strictEqual(await makeClientFromContact(db, A, { contactId: ana, name: 'Again' }), made);
            assert.strictEqual(await tagged(ana), 1);
            assert.deepStrictEqual((await loadLinkedContacts(db, A)).filter((c) => c.clientId === made).map((c) => [c.id, c.status]), [[ana, 'unsubscribed']]);
            const ben = await person(A, 'ben@fern.test', 'subscribed', 'fern & co');
            assert.strictEqual((await loadContactClient(db, A, ben)).likelyId, made, 'the same company is suggested');
            assert.strictEqual(await makeClientFromContact(db, A, { contactId: ben, clientId: made }), made);
            await unlinkContact(db, A, { contactId: ben });
            assert.strictEqual(await tagged(ben), 0);
            await deleteItem(db, A, { kind: 'client', id: made });
            assert.strictEqual(await tagged(ana), 0);
            assert.strictEqual((await sql`SELECT status FROM audience_contacts WHERE id = ${ana}`)[0].status, 'unsubscribed', 'the contact stays');
        });
        await check('another workspace can’t use, link or unlink a contact', async () => {
            const c = await person(A, 'cy@x.test'); const theirs = await saveClient(db, B, { name: 'Theirs' });
            for (const f of [() => makeClientFromContact(db, B, { contactId: c, name: 'x' }), () => makeClientFromContact(db, A, { contactId: c, clientId: theirs }), () => loadContactClient(db, B, c), () => resubscribeLink(db, B, c, 'https://x.test')]) await assert.rejects(f(), /could not be found/);
            const mine = await makeClientFromContact(db, A, { contactId: c, name: 'Cy' });
            await unlinkContact(db, B, { contactId: c });
            assert.ok((await loadLinkedContacts(db, A)).some((x) => x.id === c && x.clientId === mine));
        });
        await check('a client saved with an Audience email is linked; one that isn’t there is not added', async () => {
            const d = await person(A, 'dee@y.test');
            const id = await saveClient(db, A, { name: 'Dee', email: 'DEE@y.test' });
            assert.ok((await loadLinkedContacts(db, A)).some((x) => x.id === d && x.clientId === id));
            await saveClient(db, A, { name: 'Eve', email: 'eve@y.test' });
            assert.strictEqual((await sql`SELECT 1 FROM audience_contacts WHERE email = 'eve@y.test'`).length, 0);
        });
        await check('someone who wrote in or booked becomes a client, in the Audience or not', async () => {
            const p = { name: 'Fay', email: 'Fay@site.test' };
            const before = await loadPersonClient(db, A, p);
            assert.deepStrictEqual([before.client, before.contact.id, before.contact.email], [null, null, 'fay@site.test']);
            const ids = await Promise.all([1, 2].map(() => makeClientFromContact(db, A, { person: p, name: 'Fay', email: p.email })));
            assert.strictEqual(ids[0], ids[1], 'a double press makes one client');
            assert.strictEqual((await loadPersonClient(db, A, p)).client!.id, ids[0]);
            assert.strictEqual((await loadPersonClient(db, B, p)).client, null);
            assert.strictEqual((await sql`SELECT 1 FROM audience_contacts WHERE email = 'fay@site.test'`).length, 0, 'never added to the Audience');
            for (let i = 0; i < 2; i++) await makeClientFromContact(db, A, { person: { name: 'Gus', email: 'gus@site.test' }, clientId: ids[0] });
            const fay = (await loadClientWork(db, A)).clients.find((c) => c.id === ids[0])!;
            assert.deepStrictEqual([fay.email, fay.notes], [p.email, 'Also: Gus, gus@site.test'], 'kept on the client, once');
            assert.strictEqual((await loadPersonClient(db, A, { name: 'Gus', email: 'gus@site.test' })).client!.id, ids[0], 'and known next time');
            assert.strictEqual((await loadPersonClient(db, A, { name: 'Us', email: 'us@site.test' })).client, null, 'only the whole address counts');
            const named = await saveClient(db, A, { name: 'Named', contactName: 'Ann' });
            await makeClientFromContact(db, A, { person: { name: 'Jo', email: 'jo@site.test' }, clientId: named });
            assert.strictEqual((await loadClientWork(db, A)).clients.find((c) => c.id === named)!.email, null, 'Jo’s email isn’t put beside Ann');
            const edited = await makeClientFromContact(db, A, { person: { name: 'Kit', email: 'kit@site.test' }, name: 'Kit', email: 'accounts@kit.test' });
            assert.strictEqual((await loadPersonClient(db, A, { name: 'Kit', email: 'kit@site.test' })).client!.id, edited);
            await assert.rejects(makeClientFromContact(db, B, { person: { name: 'x', email: 'x@site.test' }, clientId: ids[0] }), /could not be found/);
            const hal = await person(A, 'hal@site.test');
            const made = await makeClientFromContact(db, A, { person: { name: 'Hal', email: 'hal@site.test' }, name: 'Hal' });
            assert.ok((await loadLinkedContacts(db, A)).some((c) => c.id === hal && c.clientId === made), 'an Audience contact is linked');
        });
        await check('a won deal makes a client and a project with its value, once', async () => {
            const deal = { name: 'Gull Ltd', contactName: 'Gia', email: 'gia@gull.test', projectName: 'First project', valueGbp: 4800.5 };
            assert.deepStrictEqual(await clientFromWonDeal(db, A, deal), { result: 'created', name: 'Gull Ltd', project: true });
            assert.deepStrictEqual(await clientFromWonDeal(db, A, deal), { result: 'existing', name: 'Gull Ltd', project: false });
            assert.strictEqual((await clientFromWonDeal(db, A, { ...deal, name: 'Harbour Bakery', email: 'other@harbour.test' })).result, 'existing', 'a client with no email is matched by name');
            await saveClient(db, A, { name: 'Ivy', email: 'ivy@one.test' });
            assert.strictEqual((await clientFromWonDeal(db, A, { ...deal, name: 'Ivy', email: 'ivy@two.test' })).result, 'created', 'same name, different email: somebody else');
            const w = await loadClientWork(db, A); const g = w.clients.filter((c) => c.name === 'Gull Ltd');
            assert.strictEqual(g.length, 1);
            assert.deepStrictEqual(w.projects.filter((p) => p.clientId === g[0].id).map((p) => p.feePence), [480_050]);
        });
        await check('a re-subscribe link is only for a client who unsubscribed, and changes nothing by itself', async () => {
            const link = async (email: string, status: string) => { const id = await person(A, email, status); await makeClientFromContact(db, A, { contactId: id, name: email }); return id; };
            const un = await link('un@z.test', 'unsubscribed');
            const r = await resubscribeLink(db, A, un, 'https://x.test'); await resubscribeLink(db, A, un, 'https://x.test');
            assert.match(r.url, /^https:\/\/x\.test\/api\/audience\/confirm\?t=/);
            assert.strictEqual((await sql`SELECT 1 FROM audience_confirmations WHERE contact_id = ${un}`).length, 1, 'one live link');
            assert.strictEqual((await sql`SELECT status FROM audience_contacts WHERE id = ${un}`)[0].status, 'unsubscribed');
            for (const s of ['subscribed', 'complained', 'bounced']) await assert.rejects(resubscribeLink(db, A, await link(`${s}@z.test`, s), 'https://x.test'));
            await assert.rejects(resubscribeLink(db, A, await person(A, 'no@z.test', 'unsubscribed'), 'https://x.test'), /Only a client/);
            const stopped = await link('stop@z.test', 'unsubscribed');
            await sql`INSERT INTO lead_opt_outs (organisation_id, email, reason, source) VALUES (${A}, 'stop@z.test', 'unsubscribe', 'manual')`;
            await assert.rejects(resubscribeLink(db, A, stopped, 'https://x.test'), /stop contacting/);
        });
        await check('the monthly report adds up what was saved, for this workspace only', async () => {
            const D = 990_094; const E = 990_095; const today = ukToday(); const month = today.slice(0, 7);
            const cl = await saveClient(db, D, { name: 'Oak & Ivy' });
            const p = { clientId: cl, name: 'Shop', fee: '900' };
            const id = await saveProject(db, D, { ...p, hoursSpent: '10' });
            await saveProject(db, D, { ...p, id, hoursSpent: '12.5' });
            await saveProject(db, D, { ...p, id, hoursSpent: '12' });
            const t = await saveTask(db, D, { title: 'Photos', projectId: id });
            await setTaskDone(db, D, { id: t, done: true });
            const paid = await saveInvoice(db, D, { clientId: cl, amount: '250' });
            await setInvoiceStatus(db, D, { id: paid, status: 'paid' });
            await saveInvoice(db, D, { clientId: cl, amount: '80', status: 'sent', dueDate: '2026-01-01' });
            await saveInvoice(db, D, { clientId: cl, amount: '999' });
            const r = await loadReport(db, D, null, month);
            assert.deepStrictEqual(r.total, { tasks: 1, received: 0, hours: 2, hoursLogged: true, inPence: 25_000, owedPence: 8_000, overduePence: 8_000 });
            assert.deepStrictEqual([r.clients.length, r.clients[0].name, r.clients[0].projects, r.months.length], [1, 'Oak & Ivy', [{ name: 'Shop', hours: 2 }], 12]);
            const old = await loadReport(db, D, null, r.months[3]);
            assert.deepStrictEqual([old.total.inPence, old.total.tasks, old.total.owedPence], [0, 0, 8_000]);
            assert.strictEqual((await loadReport(db, E, null, month)).clients.length, 0);
        });
        await check('the income goal: set, changed, removed and kept to its workspace, with last month\'s left alone', async () => {
            const D = 990_094; const E = 990_096; const month = ukToday().slice(0, 7); const last = addMonths(month, -1);
            await sql`INSERT INTO work_income_goals (organisation_id, from_month, pence) VALUES (${D}, ${last}, 50000)`;
            await saveGoal(db, D, { amount: '£1,000' });
            const now = await loadIncome(db, D);
            assert.deepStrictEqual(now, { month, goalPence: 100_000, paidPence: 25_000, duePence: 8_000, overduePence: 8_000, laterPence: 0, toFindPence: 67_000 });
            assert.deepStrictEqual((await loadReport(db, D, null, month)).income, now, 'Reports agrees with Today');
            assert.strictEqual((await loadReport(db, D, null, last)).income.goalPence, 50_000);
            await applyClientCard(db, D, { items: [{ op: 'change', kind: 'goal', fields: { amount: '1200' } }] });
            assert.strictEqual((await loadIncome(db, D)).goalPence, 120_000);
            await saveGoal(db, D, { amount: '' });
            assert.deepStrictEqual([(await loadIncome(db, D)).goalPence, (await loadReport(db, D, null, last)).income.goalPence, (await loadIncome(db, E)).goalPence], [null, 50_000, null]);
        });
        await check('work is linked to one client, moved, unlinked, and kept to its workspace and assistant', async () => {
            const at = new Date();
            const deps = {
                loadTeam: async () => [{ id: 7, name: 'Nia' }, { id: 8, name: 'Sol' }],
                recentWorkFor: async (_d: any, org: number, a: any) => (org === A && a.id === 7 ? [
                    { id: `rec-ok-${rec.id}`, description: 'You approved the meeting: Kick-off.', createdAt: at }, { id: `rec-${rec.id}`, description: 'Wrote up a meeting: Kick-off.', createdAt: new Date(at.getTime() - 9e5) },
                ] : []),
            } as any;
            const key = `rec-${rec.id}`; const go = (b: any, org = A, access: any = null) => linkWork(db, org, { key, assistantId: 7, ...b }, access, deps);
            const [t] = await sql`INSERT INTO work_tasks (organisation_id, title, source, meeting_record_id, meeting_text) VALUES (${A}, 'Link me', 'meeting', ${rec.id}, 'Link me') RETURNING id`;
            const taskClient = async () => (await sql`SELECT client_id FROM work_tasks WHERE id = ${t.id}`)[0].client_id;
            await assert.rejects(go({ clientId: client }, B), /could not be found/);
            await assert.rejects(go({ clientId: client }, A, [8]), /could not be found/);
            await assert.rejects(go({ clientId: client, key: 'rec-999999' }), /could not be found/);
            await go({ clientId: client });
            assert.strictEqual(await taskClient(), client, 'the meeting’s task goes with it');
            const w = await loadWork(db, A, null, deps);
            assert.deepStrictEqual(w.items.map((i) => [i.key, i.clientId, i.description]), [[key, client, 'You approved the meeting: Kick-off.']]);
            await go({ clientId: other });
            assert.deepStrictEqual([await taskClient(), (await loadLinkedItems(db, A, null)).map((l) => l.clientId)], [other, [other]]);
            assert.strictEqual((await loadLinkedItems(db, A, [8])).length, 0);
            assert.strictEqual((await loadReport(db, A, null, ukToday().slice(0, 7))).clients.find((c) => c.id === other)!.work.length, 1);
            await assert.rejects(go({ clientId: null }, A, [8]), /could not be found/);
            await go({ clientId: null }, B);
            assert.strictEqual((await loadLinkedItems(db, A, null)).length, 1);
            await go({ clientId: null });
            assert.deepStrictEqual([(await loadLinkedItems(db, A, null)).length, await taskClient()], [0, null]);
            await go({ clientId: client });
            assert.strictEqual(await taskClient(), client, 'it can be linked again');
            await go({ clientId: null });
        });
        await check('an approved meeting named after one client is theirs, with its tasks', async () => {
            const cl = await saveClient(db, A, { name: 'Quayside Yoga', email: 'Hi@Quay.test' });
            const [m] = await sql`INSERT INTO assistant_records (organisation_id, ai_assistant_id, record_type, title, data) VALUES (${A}, 7, 'meeting', 'Quayside Yoga: monthly call', '{}') RETURNING id`;
            assert.strictEqual(await addMeetingTasks(db, A, m.id, [{ description: 'Send timetable' }]), 1);
            assert.strictEqual((await loadClientWork(db, A)).tasks.find((t) => t.title === 'Send timetable')!.clientId, cl);
            assert.deepStrictEqual((await loadLinkedItems(db, A, null)).map((l) => [l.key, l.clientId]), [[`rec-${m.id}`, cl]]);
            assert.strictEqual((await clientsByEmail(db, A)).get('hi@quay.test'), cl);
            // Unlinked by hand: sending the meeting again leaves it so.
            await linkWork(db, A, { key: `rec-${m.id}`, clientId: null }, null);
            await addMeetingTasks(db, A, m.id, [{ description: 'Send timetable' }, { description: 'Book hall' }]);
            assert.strictEqual((await loadLinkedItems(db, A, null)).length, 0);
            assert.deepStrictEqual((await loadClientWork(db, A)).tasks.filter((t) => ['Send timetable', 'Book hall'].includes(t.title)).map((t) => t.clientId), [null, null]);
            const [q] = await sql`INSERT INTO assistant_records (organisation_id, ai_assistant_id, record_type, title, data) VALUES (${A}, 7, 'meeting', 'Quayside Yoga hello', '{}') RETURNING id`;
            await addMeetingTasks(db, A, q.id, []);
            assert.strictEqual((await loadLinkedItems(db, A, null)).length, 1, 'a meeting with no tasks is linked too');
            await saveClient(db, A, { name: 'Quayside Two', email: 'hi@quay.test' });
            assert.ok(!(await clientsByEmail(db, A)).has('hi@quay.test'));
        });
        await check('the client chosen for a call goes with its minutes, "No client" included, and is never guessed over', async () => {
            const cl = await saveClient(db, A, { name: 'Tidewater Books' });
            let n = 0;
            const booked = async (title: string) => {
                const [b] = await sql`INSERT INTO meeting_bots (organisation_id, ai_assistant_id, source, platform, meeting_url, title, join_at, length_limit_minutes, recall_region, status) VALUES (${A}, 7, 'link', 'google_meet', ${`https://meet.google.com/a-${++n}`}, ${title}, now(), 60, 'eu', 'scheduled') RETURNING id`;
                return b.id as number;
            };
            const writtenUp = async (bot: number, title: string) => {
                const [r] = await sql`INSERT INTO assistant_records (organisation_id, ai_assistant_id, record_type, title, data) VALUES (${A}, 7, 'meeting', ${title}, '{}') RETURNING id`;
                const [i] = await sql`INSERT INTO meeting_imports (organisation_id, ai_assistant_id, platform, external_id, record_id, status) VALUES (${A}, 7, 'google_meet', ${`x-${bot}`}, ${r.id}, 'written') RETURNING id`;
                await sql`UPDATE meeting_bots SET import_id = ${i.id}, status = 'done' WHERE id = ${bot}`;
                return r.id as number;
            };
            const clientOfTask = async (t: string) => (await loadClientWork(db, A)).tasks.find((x) => x.title === t)!.clientId;
            const before = (await loadLinkedItems(db, A, null)).length;
            // Chosen at booking; the minutes' own name says nothing about them.
            const first = await booked('Catch-up');
            await setMeetingClient(db, A, { botId: first, clientId: cl }, null);
            const second = await booked('Catch-up');
            await moveBotClient(db, A, first, second);
            assert.deepStrictEqual([...await clientsOfBots(db, A, [first, second])], [[second, cl]], 'sent early: the client goes with it');
            assert.strictEqual((await loadLinkedItems(db, A, null)).length, before, 'a call not written up is not finished work');
            const rec1 = await writtenUp(second, 'Shop window plans');
            assert.deepStrictEqual(await peekMeetingClient(db, A, rec1), { clientId: cl, chosen: true });
            assert.strictEqual((await loadLinkedItems(db, A, null)).length, before, 'looking saves nothing');
            await addMeetingTasks(db, A, rec1, [{ description: 'Measure window' }]);
            assert.strictEqual(await clientOfTask('Measure window'), cl);
            // "No client", though the name says otherwise.
            const third = await booked('Tidewater Books');
            await setMeetingClient(db, A, { botId: third, clientId: null }, null);
            const rec2 = await writtenUp(third, 'Tidewater Books');
            await addMeetingTasks(db, A, rec2, [{ description: 'Plan the year' }]);
            assert.strictEqual(await clientOfTask('Plan the year'), null);
            // Changed afterwards, its tasks move.
            await setMeetingClient(db, A, { recordId: rec2, clientId: cl }, null);
            assert.strictEqual(await clientOfTask('Plan the year'), cl);
            await setMeetingClient(db, A, { recordId: rec2, clientId: null }, null);
            assert.strictEqual(await clientOfTask('Plan the year'), null);
            // Nothing chosen: by name, as before.
            const rec3 = await writtenUp(await booked('Tidewater Books'), 'Spring');
            assert.deepStrictEqual(await peekMeetingClient(db, A, rec3), { clientId: cl, chosen: false });
            await assert.rejects(setMeetingClient(db, B, { recordId: rec3, clientId: null }, null), /could not be found/);
            await assert.rejects(setMeetingClient(db, A, { recordId: rec3, clientId: cl }, [8]), /could not be found/);
            const theirs = await saveClient(db, B, { name: 'Elsewhere' });
            await assert.rejects(setMeetingClient(db, A, { recordId: rec3, clientId: theirs }, null), /could not be found/);
        });
        await check('the client page: only chosen tasks, one answer each, and the link dies when it is turned off', async () => {
            process.env.JWT_SECRET ??= 'test-secret';
            await sql`INSERT INTO organisations (id, name, slug) VALUES (${A}, 'Marmalade', 'marmalade')`;
            await sql`INSERT INTO user_organisations (user_id, organisation_id, role) VALUES (1, ${A}, 'owner')`;
            const open = (url: string) => readSharePath(db, new URL(url).pathname, async () => true);
            const cl = await saveClient(db, A, { name: 'Lime Cafe', contactName: 'Ana Lima' });
            const pr = await saveProject(db, A, { clientId: cl, name: 'Spring menu', fee: '1200', hoursSpent: '16', notes: 'Slow payer' });
            const hidden = await saveTask(db, A, { title: 'Chase Ana', projectId: pr });
            const see = await saveTask(db, A, { title: 'Photos', projectId: pr, owedBy: 'them', waitingOn: 'Ana' });
            const ok = await saveTask(db, A, { title: 'Second\ndraft', notes: 'Slow payer', projectId: pr, dueDate: '2098-01-04', repeat: 'week' });
            const elsewhere = await saveTask(db, A, { title: 'Other project', projectId: project });
            const tasks = [{ id: hidden, view: '' }, { id: see, view: 'see' }, { id: ok, view: 'approve' }, { id: elsewhere, view: 'see' }];
            await assert.rejects(saveShare(db, B, { id: pr, on: true, tasks: [] }, null, 'https://x.test'), /could not be found/);
            await assert.rejects(saveShare(db, B, { id: pr, on: true, tasks }, null, 'https://x.test'), /could not be found/);
            assert.strictEqual((await shareLink(db, A, { id: pr }, null, 'https://x.test')).url, null);
            const url = (await saveShare(db, A, { id: pr, on: true, tasks }, null, 'https://x.test/')).url!;
            assert.strictEqual((await shareLink(db, A, { id: pr }, null, 'https://x.test')).url, url);
            const p = (await open(url))!;
            assert.strictEqual(await readSharePath(db, new URL(url).pathname, async () => false), null, 'the Clients page is off');
            assert.strictEqual(await open(url.slice(0, -1) + (url.endsWith('0') ? '1' : '0')), null);
            const page = await loadClientPage(db, p);
            assert.deepStrictEqual([page.approve, page.needed, page.doing, page.done].map((l) => l.map((t) => t.id)), [[ok], [see], [], []]);
            assert.ok(!/Slow payer|Chase|1200|120000|Other project/.test(JSON.stringify(page)));
            const say = (x: object) => answerTask(db, p, { task: String(ok), title: 'Second\r\ndraft', by: 'Ana', ...x });
            const row = async (id: number) => (await loadClientWork(db, A)).tasks.find((t) => t.id === id) as any;
            await assert.rejects(say({ answer: 'changes' }), /like changed/);
            await assert.rejects(say({ answer: 'approved', title: 'First draft' }), /has been changed/);
            for (const task of [hidden, see, elsewhere, 'x']) await assert.rejects(say({ answer: 'approved', task: String(task) }), /no longer waiting|could not be found/);
            const asked = async () => (await sql`SELECT type, resolved_at IS NOT NULL AS closed FROM notifications ORDER BY id`).map((n) => [n.type, n.closed]);
            await say({ answer: 'changes', note: 'Bigger prices' });
            assert.deepStrictEqual(await asked(), [['client_change_requested', false]]);
            await say({ answer: 'changes', note: 'Much bigger' });
            assert.deepStrictEqual(await asked(), [['client_change_requested', true], ['client_change_requested', false]], 'only the latest one needs them');
            await say({ answer: 'changes', note: 'Bigger prices' });
            assert.deepStrictEqual([(await row(ok)).status, (await row(ok)).clientAnswer.note], ['open', 'Bigger prices']);
            await say({ answer: 'approved' });
            await say({ answer: 'approved' });
            assert.deepStrictEqual((await asked()).slice(2), [['client_change_requested', true], ['client_project_answer', false]]);
            assert.deepStrictEqual([(await row(ok)).status, (await row(ok)).clientAnswer.answer], ['done', 'approved']);
            const next = (await loadClientWork(db, A)).tasks.filter((t) => t.title === 'Second\ndraft' && t.status === 'open') as any[];
            assert.deepStrictEqual(next.map((t) => [t.clientView, t.clientAnswer, t.notes]), [['approve', null, 'Slow payer']], 'one more, unanswered, with its notes');
            await saveTask(db, A, { id: next[0].id, title: 'Second\ndraft', projectId: pr, dueDate: '2098-01-11' });
            assert.strictEqual((await row(next[0].id)).notes, 'Slow payer', 'left alone when it was not sent');
            await saveTask(db, A, { id: next[0].id, title: 'Second\ndraft', projectId: pr, dueDate: '2098-01-11', notes: ' ' });
            assert.strictEqual((await row(next[0].id)).notes, null);
            // Ticking the task off, or deleting it, answers the request too.
            for (const done of [true, false]) {
                const id = await saveTask(db, A, { title: 'Flyer', projectId: pr });
                await saveShare(db, A, { id: pr, on: true, tasks: [{ id, view: 'approve' }] }, null, 'https://x.test');
                await say({ task: String(id), title: 'Flyer', answer: 'changes', note: 'Smaller' });
                assert.deepStrictEqual((await asked()).at(-1), ['client_change_requested', false]);
                // Moved first, it has lost the client's answer but still needs doing.
                if (done) await saveTask(db, A, { id, title: 'Flyer', projectId: project });
                assert.deepStrictEqual((await asked()).at(-1), ['client_change_requested', false]);
                await (done ? setTaskDone(db, A, { id, done: true }) : deleteItem(db, A, { kind: 'task', id }));
                assert.deepStrictEqual((await asked()).at(-1), ['client_change_requested', true]);
                if (done) await deleteItem(db, A, { kind: 'task', id });
            }
            // So does deleting the client, and only for that client's tasks.
            const gone = await saveClient(db, A, { name: 'Gone Ltd' });
            const lost = await saveTask(db, A, { title: 'Lost', clientId: gone });
            await sql`INSERT INTO notifications (user_id, type, title, message, metadata) SELECT user_id, 'client_change_requested', 't', 'm', jsonb_build_object('taskId', x) FROM (SELECT user_id FROM notifications LIMIT 1) n, unnest(ARRAY[${lost}::int, ${see}::int]) WITH ORDINALITY AS u(x, o) ORDER BY o`;
            await deleteItem(db, A, { kind: 'client', id: gone });
            assert.deepStrictEqual((await asked()).slice(-2), [['client_change_requested', true], ['client_change_requested', false]]);
            // Moved to another project, a task leaves the page.
            await saveTask(db, A, { id: see, title: 'Photos', projectId: project });
            assert.strictEqual((await row(see)).clientView, null);
            // Finished long ago: off the Clients page, still on the client's, and still the owner's to take off.
            await sql`UPDATE work_tasks SET completed_at = now() - interval '30 days' WHERE id = ${ok}`;
            assert.strictEqual(await row(ok), undefined);
            assert.deepStrictEqual((await shareLink(db, A, { id: pr }, null, 'https://x.test')).done.map((t) => t.id), [ok]);
            await saveShare(db, A, { id: pr, on: true, tasks: [{ id: ok, view: '' }] }, null, 'https://x.test');
            assert.strictEqual((await loadClientPage(db, p)).done.length, 0);
            await saveShare(db, A, { id: pr, on: false }, null, 'https://x.test');
            assert.strictEqual(await open(url), null);
            await assert.rejects(answerTask(db, p, { task: String(next[0].id), title: 'Second draft', by: 'Ana', answer: 'approved' }), /no longer waiting/, 'the page was still open');
            const again = (await saveShare(db, A, { id: pr, on: true, tasks: [] }, null, 'https://x.test')).url!;
            assert.strictEqual((await loadClientPage(db, (await open(again))!)).approve.length, 0, 'a new link starts empty');
            assert.ok(again !== url && !(await open(url)) && await open(again));
            // Another client's project: the first client's link stops and nothing is shown.
            await saveProject(db, A, { id: pr, clientId: other, name: 'Spring menu' });
            assert.strictEqual(await open(again), null);
            assert.ok((await loadClientWork(db, A)).tasks.filter((t) => t.projectId === pr).every((t) => !t.clientView));
            assert.ok(sharePath(1, 'a') !== sharePath(1, 'b'));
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
