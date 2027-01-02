// tests/mailbox-inbox-db.test.ts
// The Inbox's own writes on REAL Postgres (src/utils/mailbox-actions.ts): one open reply per email however
// often it is pressed, a sent reply takes the email off "Needs you", a new email's text is never stored, and
// another mailbox's email can't be touched. Gmail is faked at fetch; nothing leaves this machine.
//
// Copies of the tables in a throwaway schema, on one connection, as tests/client-work-db.test.ts does.
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging or prod.
//
// Run:  npx tsx tests/mailbox-inbox-db.test.ts

import assert from 'node:assert';
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import { storeSecret } from '../src/utils/vault';
import { listActions, markDealtWith, sendNewEmail, sendReply, setMessageRead, startReply } from '../src/utils/mailbox-actions';

async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
function isLocal(url: string | undefined): url is string {
    try { return !!url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}

async function main() {
    console.log('Inbox — replies and new emails, on real Postgres');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }
    process.env.VAULT_KEK_VERSION = '1';
    process.env.VAULT_KEK_1 = randomBytes(32).toString('hex');
    const schema = `mailbox_inbox_test_${Date.now()}`;
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    const realFetch = globalThis.fetch;
    const calls: { path: string; body: any }[] = [];
    let failSend = false;
    globalThis.fetch = (async (input: any, init?: any) => {
        const u = new URL(String(input?.url ?? input));
        assert.strictEqual(u.hostname, 'gmail.googleapis.com', `unexpected call to ${u.hostname}`);
        calls.push({ path: u.pathname, body: init?.body ? JSON.parse(init.body) : null });
        if (init?.method === 'POST' && failSend) return new Response('{}', { status: 500 });
        if (init?.method === 'POST') return Response.json({ id: 'sent-1', threadId: 't1' });
        return Response.json({ id: 'p1', threadId: 't1', payload: { headers: [
            { name: 'Message-ID', value: '<m1@acme.test>' }, { name: 'From', value: 'Jo <jo@acme.test>' },
            { name: 'Reply-To', value: '<img src=x>@evil' }] } });
    }) as typeof fetch;
    try {
        await sql.unsafe(`CREATE SCHEMA ${schema}`);
        for (const t of ['mailboxes', 'mailbox_messages', 'mailbox_actions', 'vault_secrets']) {
            await sql.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
        }
        await sql.unsafe(`SET search_path TO ${schema}, public`);
        const db = drizzle({ client: sql }) as any;
        const box = async (id: number) => {
            await storeSecret(db, `test/${id}`, { accessToken: 'fake', expiresAt: Date.now() + 3600_000 });
            const [b] = await sql`INSERT INTO mailboxes (organisation_id, user_id, provider, address, vault_ref_key) VALUES (1, ${id}, 'gmail', ${`me${id}@biz.test`}, ${`test/${id}`}) RETURNING id`;
            return { id: b.id, organisationId: 1, userId: id, provider: 'gmail', address: `me${id}@biz.test`, vaultRefKey: `test/${id}`, settings: {} } as any;
        };
        const mine = await box(1); const other = await box(2);
        const email = async (pid: string) => (await sql`INSERT INTO mailbox_messages (mailbox_id, organisation_id, provider_message_id, thread_id, from_address, subject, priority) VALUES (${mine.id}, 1, ${pid}, 't1', 'jo@acme.test', 'Logo?', 'now') RETURNING id`)[0].id as number;
        const row = async (id: number) => (await sql`SELECT priority, is_read FROM mailbox_messages WHERE id = ${id}`)[0];
        const first = await email('p1');

        await check('pressing Write a reply twice opens one reply, to the real sender when Reply-To is rubbish', async () => {
            const [a, b] = await Promise.all([startReply(db, mine, first), startReply(db, mine, first)]);
            assert.strictEqual(a.id, b.id);
            assert.strictEqual((a.payload as any).to, 'jo@acme.test');
            assert.strictEqual((await sql`SELECT count(*)::int AS n FROM mailbox_actions`)[0].n, 1);
        });
        await check('a failed send keeps the email on Needs you; a sent one takes it off', async () => {
            const a = await startReply(db, mine, first);
            failSend = true;
            await assert.rejects(sendReply(db, mine, a.id, 'Yes, of course.', 'send'));
            failSend = false;
            assert.strictEqual((await row(first)).priority, 'now');
            await sendReply(db, mine, (await startReply(db, mine, first)).id, 'Yes, of course.', 'send');
            assert.strictEqual((await row(first)).priority, 'whenever');
        });
        await check('a new email goes out once and is listed without its text', async () => {
            calls.length = 0;
            await sendNewEmail(db, mine, { to: 'sam@new.test', subject: 'Hello', body: 'Secret words' }, 'send');
            assert.strictEqual(calls.filter((c) => c.path.endsWith('/send')).length, 1);
            const a = (await listActions(db, mine.id)).find((x) => (x.payload as any).isNew)!;
            assert.deepStrictEqual([a.status, a.messageId, (a.payload as any).to], ['sent', null, 'sam@new.test']);
            assert.ok(!JSON.stringify(a).includes('Secret words'));
        });
        await check('read, and dealt with', async () => {
            const id = await email('p2');
            await setMessageRead(db, mine, id, true);
            assert.strictEqual((await row(id)).is_read, true);
            await markDealtWith(db, mine, id);
            assert.strictEqual((await row(id)).priority, 'whenever');
        });
        await check('another person\'s mailbox can\'t reach this email', async () => {
            const id = await email('p3');
            await assert.rejects(startReply(db, other, id), /not found/i);
            await assert.rejects(setMessageRead(db, other, id, true), /not found/i);
            await markDealtWith(db, other, id);
            assert.deepStrictEqual({ ...(await row(id)) }, { priority: 'now', is_read: false });
        });
    } finally {
        globalThis.fetch = realFetch;
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await sql.end();
    }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => closeDbPools());
