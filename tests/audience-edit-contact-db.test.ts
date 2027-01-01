// tests/audience-edit-contact-db.test.ts
// Editing a contact's email address, source, timezone and email frequency (Audience ▸ a contact ▸ Edit) — on REAL Postgres.
// src/utils/audience-store.ts changeContactEmail.
//
// The address is what consent, campaigns and queued emails are all looked up by, so a careless change could lift an
// unsubscribe, let an old confirmation link confirm a new inbox, or strand a campaign. Each is asserted here.
//
// HOW. Copies of the tables it writes (`LIKE … INCLUDING ALL`, no foreign keys) in a throwaway schema.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging/prod.
//
// Run:  npx tsx tests/audience-edit-contact-db.test.ts

import assert from 'node:assert';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import { changeContactEmail } from '../src/utils/audience-store';

let passed = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
function isLocal(url: string | undefined): url is string {
    if (!url) return false;
    try { return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); }
    catch { return false; }
}

async function main() {
    console.log('Changing a contact\'s email address (real Postgres)');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }

    process.env.JWT_SECRET ||= 'test-only-secret';
    const schema = `audience_edit_test_${Date.now()}`;
    const sql = postgres(url, { max: 1 });
    try {
        await sql.unsafe(`CREATE SCHEMA ${schema}`);
        for (const t of ['audience_contacts', 'audience_consent_events', 'audience_confirmations', 'lead_opt_outs',
            'newsletter_sends', 'newsletter_sequence_enrolments', 'webhook_endpoints', 'webhook_deliveries', 'newsletter_issues', 'organisations',
            'user_organisations', 'audience_custom_fields', 'audience_segments', 'audience_contact_segments']) {
            await sql.unsafe(`CREATE TABLE ${schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
        }
        await sql.unsafe(`SET search_path TO ${schema}`);
        const db = drizzle({ client: sql }) as never;
        const ORG = 5;
        const seed = async (email: string, status = 'subscribed', basis: string | null = 'double_opt_in', confirmed = true, org = ORG): Promise<number> =>
            (await sql.unsafe(`INSERT INTO audience_contacts (organisation_id, email, status, source, consent_basis, confirmed_at)
                VALUES ($1, $2, $3, 'web_form', $4, ${confirmed ? 'now()' : 'NULL'}) RETURNING id`, [org, email, status, basis]))[0].id;
        const row = async (id: number) => (await sql.unsafe(`SELECT email, status, consent_basis FROM audience_contacts WHERE id = ${id}`))[0];
        const blocked = async (email: string) => (await sql.unsafe('SELECT 1 FROM lead_opt_outs WHERE organisation_id = 5 AND email = $1', [email])).length === 1;
        const change = (contactId: number, email: string) => changeContactEmail(db, { organisationId: ORG, contactId, email, userId: 9 });

        await check('a subscriber moves, stays subscribed on the owner\'s word, and the change is on record', async () => {
            const id = await seed('typo@exmaple.com');
            assert.strictEqual(await change(id, '  Typo@Example.com '), 'changed');
            assert.deepStrictEqual({ ...await row(id) }, { email: 'typo@example.com', status: 'subscribed', consent_basis: 'manual_entry' });
            const ev = await sql.unsafe(`SELECT email, event, channel, evidence FROM audience_consent_events WHERE contact_id = ${id}`);
            assert.strictEqual(ev.length, 1);
            assert.strictEqual(ev[0].channel, 'email_change');
            assert.match(ev[0].evidence, /from typo@exmaple\.com to typo@example\.com by user 9/);
            assert.ok(!await blocked('typo@exmaple.com'));
        });

        await check('unsubscribed, complained and suppressed carry over, and the old address stays blocked', async () => {
            for (const status of ['unsubscribed', 'complained', 'suppressed']) {
                const id = await seed(`${status}@old.com`, status);
                assert.strictEqual(await change(id, `${status}@new.com`), 'changed');
                assert.strictEqual((await row(id)).status, status);
                assert.ok(await blocked(`${status}@old.com`));
            }
        });

        await check('a bounce belongs to the old address; somebody who never confirmed goes back to waiting', async () => {
            const ok = await seed('b1@old.com', 'bounced');
            await change(ok, 'b1@new.com');
            assert.strictEqual((await row(ok)).status, 'subscribed');
            assert.ok(await blocked('b1@old.com'));
            for (const [email, basis] of [['b2@old.com', 'double_opt_in'], ['b3@old.com', null]] as const) {
                const id = await seed(email, 'bounced', basis, false);
                await change(id, email.replace('old', 'new'));
                assert.strictEqual((await row(id)).status, 'pending');
            }
        });

        await check('an address already in the audience is refused and nothing changes', async () => {
            await seed('taken@example.com');
            const id = await seed('mine@example.com', 'unsubscribed');
            assert.strictEqual(await change(id, 'TAKEN@example.com'), 'taken');
            assert.strictEqual((await row(id)).email, 'mine@example.com');
            assert.ok(!await blocked('mine@example.com'));
        });

        await check('the same address is a no-op; another organisation\'s contact is not found', async () => {
            const id = await seed('same@example.com');
            assert.strictEqual(await change(id, 'Same@example.com'), 'unchanged');
            assert.strictEqual((await row(id)).consent_basis, 'double_opt_in');
            const other = await seed('theirs@example.com', 'subscribed', 'double_opt_in', true, 6);
            assert.strictEqual(await change(other, 'stolen@example.com'), 'not_found');
            assert.strictEqual((await row(other)).email, 'theirs@example.com');
        });

        await check('a confirmation link sent to the old inbox can no longer confirm the new one', async () => {
            const id = await seed('wait@old.com', 'pending', 'double_opt_in', false);
            await sql.unsafe(`INSERT INTO audience_confirmations (organisation_id, contact_id, token_hash, expires_at) VALUES (5, ${id}, 'h', now() + interval '1 day')`);
            await change(id, 'wait@new.com');
            assert.strictEqual((await row(id)).status, 'pending');
            assert.strictEqual((await sql.unsafe('SELECT 1 FROM audience_confirmations')).length, 0);
        });

        await check('queued emails and a running campaign follow; what was already sent keeps its address', async () => {
            const id = await seed('flow@old.com');
            const send = (issue: number, email: string, status: string, contact: number | null = id) => sql.unsafe(
                `INSERT INTO newsletter_sends (organisation_id, issue_id, contact_id, email, status, unsubscribe_token) VALUES (5, ${issue}, ${contact ?? 'NULL'}, '${email}', '${status}', '${issue}-${email}')`);
            await send(1, 'flow@old.com', 'sent');
            await send(2, 'flow@old.com', 'queued');
            // Issue 3 already holds a copy for the new address, from a contact since deleted.
            await send(3, 'flow@old.com', 'queued');
            await send(3, 'flow@new.com', 'sent', null);
            await sql.unsafe(`INSERT INTO newsletter_sequence_enrolments (organisation_id, sequence_id, contact_id, email, state) VALUES (5, 1, ${id}, 'flow@old.com', 'active'), (5, 2, ${id}, 'flow@old.com', 'completed')`);
            assert.strictEqual(await change(id, 'flow@new.com'), 'changed');
            const sends = await sql.unsafe(`SELECT issue_id, email FROM newsletter_sends WHERE contact_id = ${id} ORDER BY issue_id`);
            assert.deepStrictEqual(sends.map((s) => s.email), ['flow@old.com', 'flow@new.com', 'flow@old.com']);
            const enrolled = await sql.unsafe('SELECT email FROM newsletter_sequence_enrolments ORDER BY sequence_id');
            assert.deepStrictEqual(enrolled.map((e) => e.email), ['flow@new.com', 'flow@old.com']);
        });

        await check('"unsubscribe" in an email sent to the old address stops emails to the new one', async () => {
            const id = await seed('leaver@old.com');
            await sql.unsafe(`INSERT INTO newsletter_sends (organisation_id, issue_id, contact_id, email, status, unsubscribe_token) VALUES (5, 9, ${id}, 'leaver@old.com', 'sent', 'token-for-the-old-email')`);
            await sql.unsafe(`INSERT INTO newsletter_sequence_enrolments (organisation_id, sequence_id, contact_id, email, state) VALUES (5, 9, ${id}, 'leaver@old.com', 'active')`);
            await change(id, 'leaver@new.com');
            // The real handler, on this schema: its own connection takes the search_path from the URL.
            const own = new URL(url);
            own.searchParams.set('search_path', schema);
            process.env.NETLIFY_DATABASE_URL = own.toString();
            const { default: handler } = await import('../netlify/functions/newsletter-unsubscribe');
            const res = await (handler as any)(new Request('https://example.com/api/newsletter/unsubscribe?t=token-for-the-old-email', { method: 'POST' }), {});
            assert.strictEqual(res.status, 200);
            assert.deepStrictEqual({ ...await row(id) }, { email: 'leaver@new.com', status: 'unsubscribed', consent_basis: 'manual_entry' });
            const [e] = await sql.unsafe(`SELECT state FROM newsletter_sequence_enrolments WHERE contact_id = ${id}`);
            assert.strictEqual(e.state, 'halted');
        });

        await check('timezone and email frequency save on the record, on the business\'s word; a bad value saves nothing', async () => {
            const id = await seed('edit@old.com');
            await sql.unsafe(`INSERT INTO user_organisations (user_id, organisation_id, role) VALUES (9, 5, 'owner')`);
            const { default: handler } = await import('../netlify/functions/audience-contacts');
            const cookie = `aura_session=${jwt.sign({ userId: 9, activeOrganisationId: 5 }, process.env.JWT_SECRET!)}`;
            const update = async (body: object): Promise<number> => (await (handler as any)(new Request('https://example.com/.netlify/functions/audience-contacts', {
                method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'update', id, ...body }),
            }), {})).status;
            const saved = async () => ({ ...(await sql.unsafe(`SELECT email, timezone, email_frequency, paused_until > now() + interval '29 days' AS paused FROM audience_contacts WHERE id = ${id}`))[0] });

            for (const bad of [{ timezone: 'Mars/Base' }, { emails: 'unsubscribe' }, { emails: 'sometimes' }]) {
                assert.strictEqual(await update({ email: 'edit@new.com', ...bad }), 400);
            }
            assert.deepStrictEqual(await saved(), { email: 'edit@old.com', timezone: null, email_frequency: 'all', paused: null });

            // With a new address in the same save: the frequency must reach the contact under it.
            assert.strictEqual(await update({ email: 'edit@new.com', timezone: 'Europe/London', emails: 'pause_30' }), 200);
            assert.deepStrictEqual(await saved(), { email: 'edit@new.com', timezone: 'Europe/London', email_frequency: 'all', paused: true });
            assert.strictEqual(await update({ timezone: '', emails: 'monthly' }), 200);
            assert.deepStrictEqual(await saved(), { email: 'edit@new.com', timezone: null, email_frequency: 'monthly', paused: null });
            const [ev] = await sql.unsafe(`SELECT evidence FROM audience_consent_events WHERE contact_id = ${id} AND event = 'frequency_changed'`);
            assert.match(ev.evidence, /at most one a month by user 9/);
        });

        await check('a source set by hand sits beside how they were added, and the list filter follows it', async () => {
            const id = await seed('from@example.com');
            await sql.unsafe(`UPDATE audience_contacts SET source_detail = '{"formId": 3}' WHERE id = ${id}`);
            const { default: handler } = await import('../netlify/functions/audience-contacts');
            const cookie = `aura_session=${jwt.sign({ userId: 9, activeOrganisationId: 5 }, process.env.JWT_SECRET!)}`;
            const base = 'https://example.com/.netlify/functions/audience-contacts';
            const setSource = async (source: string): Promise<number> => (await (handler as any)(new Request(base, {
                method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'update', id, source }),
            }), {})).status;
            const found = async (source: string) => ((await (await (handler as any)(new Request(`${base}?q=from@&source=${encodeURIComponent(source)}`, { headers: { cookie } }), {})).json()).contacts as { source: string }[]).map((c) => c.source);
            const stored = async () => { const [r] = await sql.unsafe(`SELECT source, source_detail FROM audience_contacts WHERE id = ${id}`); return { ...r }; };

            assert.strictEqual(await setSource('  Leeds   Expo '), 200);
            assert.deepStrictEqual(await stored(), { source: 'web_form', source_detail: { formId: 3, cameFrom: 'Leeds Expo' } });
            assert.deepStrictEqual(await found('Leeds Expo'), ['Leeds Expo']);
            assert.deepStrictEqual(await found('web_form'), []);
            for (const bad of ['', 'x'.repeat(61), 'carrier_pigeon']) assert.strictEqual(await setSource(bad), 400);
            assert.strictEqual(await setSource('web_form'), 200);
            assert.deepStrictEqual(await stored(), { source: 'web_form', source_detail: { formId: 3 } });
            assert.deepStrictEqual(await found('web_form'), ['web_form']);

            // Adding somebody who is already here keeps their record but takes the source that was picked.
            const again = await (handler as any)(new Request(base, {
                method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', email: 'from@example.com', source: 'Instagram' }),
            }), {});
            assert.strictEqual(again.status, 200);
            assert.deepStrictEqual(await stored(), { source: 'web_form', source_detail: { formId: 3, cameFrom: 'Instagram' } });
        });

        await check('somebody another website sent without their agreement reads as not opted in, not as awaiting confirmation', async () => {
            await sql.unsafe('DELETE FROM audience_contacts WHERE organisation_id = 5');
            await sql.unsafe(`INSERT INTO audience_contacts (organisation_id, email, status, source, consent_basis) VALUES
                (5, 'player@x.com', 'pending', 'api', NULL), (5, 'asked@x.com', 'pending', 'api', 'double_opt_in'),
                (5, 'form@x.com', 'pending', 'web_form', 'double_opt_in'), (5, 'imported@x.com', 'pending', 'csv_import', NULL),
                (5, 'yes@x.com', 'subscribed', 'api', 'double_opt_in'), (5, 'gone@x.com', 'unsubscribed', 'api', NULL)`);
            const { default: handler } = await import('../netlify/functions/audience-contacts');
            const cookie = `aura_session=${jwt.sign({ userId: 9, activeOrganisationId: 5 }, process.env.JWT_SECRET!)}`;
            const get = async (qs: string) => (await (handler as any)(new Request(`https://example.com/.netlify/functions/audience-contacts?${qs}`, { headers: { cookie } }), {})).json();
            const emails = async (status: string) => ((await get(`status=${status}`)).contacts as { email: string }[]).map((c) => c.email).sort();

            assert.deepStrictEqual(await emails('not_opted_in'), ['player@x.com']);
            assert.deepStrictEqual(await emails('pending'), ['asked@x.com', 'form@x.com', 'imported@x.com']);
            const counts = { pending: 3, not_opted_in: 1, subscribed: 1, unsubscribed: 1 };
            for (const qs of ['', 'countsOnly=1']) {
                const r = await get(qs);
                assert.deepStrictEqual([r.counts, r.total], [counts, 6]);
            }
            // The stored status is untouched: it is what decides who may be emailed.
            const player = (await get('status=not_opted_in')).contacts[0];
            assert.deepStrictEqual([player.status, player.shownStatus], ['pending', 'not_opted_in']);
            const { contact } = await get(`id=${player.id}`);
            assert.deepStrictEqual([contact.status, contact.shownStatus], ['pending', 'not_opted_in']);
        });
    } finally {
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await sql.end();
        await closeDbPools();
    }
    console.log(`\n${passed} passed`);
}
main().catch((err) => { console.error(err); process.exit(1); });
