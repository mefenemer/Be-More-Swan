// tests/audience-come-back-db.test.ts
// Unsubscribed, removed by the owner, then signs up again (owner, 2027-01-01) — through the real delete, sign-up and
// confirm handlers on REAL Postgres, ending at the question every send asks (audience-consent.ts).
//
// The bug: removing them kept a block that nothing ever lifted, so they came back as "Subscribed" and were never emailed.
// What must still never happen: anyone else undoing an unsubscribe — the owner adding them, or a stranger typing
// their address into a form.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging/prod. Resend is faked.
//
// Run:  npx tsx tests/audience-come-back-db.test.ts

import assert from 'node:assert';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';
import { closeDbPools, getDb } from '../db/client';
import { checkAudienceConsent } from '../src/utils/audience-consent';

process.env.JWT_SECRET ||= 'come-back-test-secret';
process.env.RESEND_API_KEY ||= 're_test';
process.env.BASE_URL = 'https://example.com';
let passed = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
function isLocal(url: string | undefined): url is string {
    try { return !!url && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); }
    catch { return false; }
}

async function main() {
    console.log('A removed contact signs up again (real Postgres)');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }
    const sql = postgres(url, { max: 1 });
    const mails: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const to = String(input instanceof Request ? input.url : input);
        assert.ok(to.startsWith('https://api.resend.com/'), `unexpected request to ${to}`);
        mails.push(String(init?.body ?? ''));
        return new Response(JSON.stringify({ id: 'mail_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const stamp = Date.now();
    const [org] = await sql`INSERT INTO organisations (name, slug) VALUES ('Come back test', ${`come-back-${stamp}`}) RETURNING id`;
    const [user] = await sql`INSERT INTO users (email) VALUES (${`come-back-${stamp}@example.com`}) RETURNING id`;
    try {
        await sql`INSERT INTO user_organisations (user_id, organisation_id, role) VALUES (${user.id}, ${org.id}, 'owner')`;
        await sql`INSERT INTO newsletter_sending_domains (organisation_id, domain, status, verified_at) VALUES (${org.id}, ${`come-back-${stamp}.example.com`}, 'verified', now())`;
        const { default: contacts } = await import('../netlify/functions/audience-contacts');
        const { default: front } = await import('../netlify/functions/audience-public');
        const call = (h: unknown, req: Request): Promise<Response> => (h as any)(req, {});
        const cookie = `aura_session=${jwt.sign({ userId: user.id, activeOrganisationId: org.id }, process.env.JWT_SECRET!)}`;
        const row = async (email: string) => (await sql`SELECT id, status, consent_basis, confirmed_at, unsubscribed_at FROM audience_contacts WHERE organisation_id = ${org.id} AND email = ${email}`)[0];
        const emailable = async (email: string) => (await checkAudienceConsent(getDb(), org.id, email)).sendable;
        const events = async (email: string) => (await sql`SELECT event FROM audience_consent_events WHERE organisation_id = ${org.id} AND email = ${email} ORDER BY id`).map((r) => r.event);

        const forms: Record<string, string> = {};
        for (const [name, double] of [['double', true], ['single', false]] as const) {
            forms[name] = `aud_${(stamp + (double ? 1 : 0)).toString(16).padStart(24, '0')}`;
            await sql`INSERT INTO audience_forms (organisation_id, public_key, double_opt_in) VALUES (${org.id}, ${forms[name]}, ${double})`;
        }
        let ip = 0;
        const signUp = async (form: string, email: string) => {
            const r = await call(front, new Request('https://example.com/api/audience/subscribe', {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': `10.9.7.${++ip}` },
                body: JSON.stringify({ key: forms[form], ms: 9000, hp: '', email }),
            }));
            return { status: r.status, body: await r.json() };
        };
        const pressConfirm = async () => {
            const t = /confirm\?t=([\w-]+)/.exec(mails.at(-1) ?? '')?.[1];
            assert.ok(t, 'a confirmation email went');
            return call(front, new Request('https://example.com/api/audience/confirm', {
                method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `t=${t}`,
            }));
        };
        const leaveAndRemove = async (email: string, status = 'unsubscribed') => {
            const [c] = await sql`INSERT INTO audience_contacts (organisation_id, email, status, source, consent_basis, confirmed_at, unsubscribed_at)
                VALUES (${org.id}, ${email}, ${status}, 'web_form', 'single_opt_in', '2026-01-01', now()) RETURNING id`;
            const r = await call(contacts, new Request(`https://example.com/.netlify/functions/audience-contacts?id=${c.id}`, { method: 'DELETE', headers: { cookie } }));
            assert.deepStrictEqual(await r.json(), { deleted: true, optOutRetained: true, status });
        };

        for (const form of ['double', 'single']) {
            await check(`${form} opt-in form: asked to confirm, then subscribed on the new consent and emailable`, async () => {
                const email = `${form}@example.com`;
                await leaveAndRemove(email);
                mails.length = 0;
                const fresh = await signUp(form, `new-${email}`);
                assert.strictEqual(mails.length, form === 'double' ? 1 : 0, 'a new person is treated as the form says');
                const r = await signUp(form, email);
                assert.deepStrictEqual(r, fresh, 'and the page tells nobody which of the two they are');
                assert.strictEqual((await row(email)).status, 'pending');
                assert.strictEqual(await emailable(email), false, 'typing the address is not enough');
                assert.match(await (await pressConfirm()).text(), /You are subscribed/);
                const c = await row(email);
                assert.deepStrictEqual([c.status, c.consent_basis, c.unsubscribed_at], ['subscribed', 'double_opt_in', null]);
                assert.ok(c.confirmed_at > new Date('2026-12-01'));
                assert.strictEqual(await emailable(email), true);
                assert.deepStrictEqual(await events(email), ['erased', 'subscribe_requested', 'resubscribed']);
            });
        }
        await check('unsubscribed but still listed, on a single opt-in form: the same, and the old consent is replaced', async () => {
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source, consent_basis, confirmed_at, unsubscribed_at)
                VALUES (${org.id}, 'listed@example.com', 'unsubscribed', 'manual', 'manual_entry', '2020-01-01', '2020-02-01')`;
            await signUp('single', 'listed@example.com');
            assert.strictEqual((await row('listed@example.com')).status, 'unsubscribed');
            await pressConfirm();
            const c = await row('listed@example.com');
            assert.deepStrictEqual([c.status, c.consent_basis, c.unsubscribed_at], ['subscribed', 'double_opt_in', null]);
            assert.ok(c.confirmed_at.getUTCFullYear() > 2020);
            assert.strictEqual(await emailable('listed@example.com'), true);
        });
        const post = async (body: object) => (await call(contacts, new Request('https://example.com/.netlify/functions/audience-contacts', {
            method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
        }))).json();
        await check('the owner adding them again: shown as unsubscribed, not emailable, and cannot be marked subscribed', async () => {
            const email = 'owner@example.com';
            await leaveAndRemove(email);
            assert.strictEqual((await post({ action: 'create', email })).contact.status, 'unsubscribed');
            const c = await row(email);
            assert.deepStrictEqual([c.status, c.consent_basis, c.confirmed_at], ['unsubscribed', null, null]);
            assert.ok(c.unsubscribed_at, 'with the date they left');
            assert.deepStrictEqual(await events(email), ['erased', 'manual_added']);
            assert.deepStrictEqual(await post({ action: 'status', emails: [email], status: 'subscribed' }), { changed: 0, blocked: 1 });
            assert.deepStrictEqual([(await row(email)).status, await emailable(email)], ['unsubscribed', false]);
            await signUp('single', email);
            await pressConfirm();
            assert.deepStrictEqual([(await row(email)).status, await emailable(email)], ['subscribed', true], 'their own sign-up still brings them back');
        });
        await check('an import: removed people keep their opt-out and count as skipped, others are subscribed', async () => {
            await leaveAndRemove('left@example.com');
            await leaveAndRemove('bounced@example.com', 'bounced');
            // Re-added before this was fixed, so the list wrongly called them subscribed.
            await leaveAndRemove('wrong@example.com');
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source) VALUES (${org.id}, 'wrong@example.com', 'subscribed', 'manual')`;
            const rows = ['left', 'bounced', 'wrong', 'fresh'].map((n) => ({ email: `${n}@example.com` }));
            const r = await post({ action: 'import', declaredConsent: true, rows, final: true });
            assert.deepStrictEqual([r.imported, r.skipped], [1, 3], JSON.stringify(r));
            const got = await Promise.all(rows.map(async (x) => (await row(x.email)).status));
            assert.deepStrictEqual(got, ['unsubscribed', 'bounced', 'unsubscribed', 'subscribed']);
            assert.strictEqual((await row('left@example.com')).consent_basis, null);
        });
        await check('somebody only unsubscribed, never removed, can still be marked subscribed by the owner', async () => {
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source, unsubscribed_at) VALUES (${org.id}, 'asked@example.com', 'unsubscribed', 'web_form', now())`;
            assert.deepStrictEqual(await post({ action: 'status', emails: ['asked@example.com'], status: 'subscribed' }), { changed: 1, blocked: 0 });
            assert.strictEqual(await emailable('asked@example.com'), true);
        });
        await check('somebody who also said "stop" to outreach is not told they are subscribed, because no email would reach them', async () => {
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source, unsubscribed_at) VALUES (${org.id}, 'stop@example.com', 'unsubscribed', 'web_form', now())`;
            await sql`INSERT INTO lead_opt_outs (organisation_id, email, reason, source) VALUES (${org.id}, 'stop@example.com', 'reply_opt_out', 'reply')`;
            await signUp('double', 'stop@example.com');
            assert.match(await (await pressConfirm()).text(), /nothing to confirm/);
            assert.strictEqual((await row('stop@example.com')).status, 'unsubscribed');
            assert.deepStrictEqual(await events('stop@example.com'), ['subscribe_requested']);
        });
        await check('a spam report outlives the removal: no email, nothing written, the same page', async () => {
            await leaveAndRemove('spam@example.com', 'complained');
            mails.length = 0;
            assert.strictEqual((await signUp('double', 'spam@example.com')).status, 200);
            assert.deepStrictEqual([mails.length, await row('spam@example.com')], [0, undefined]);
        });
    } finally {
        globalThis.fetch = realFetch;
        for (const t of ['lead_opt_outs', 'audience_import_jobs', 'audience_consent_events', 'audience_confirmations', 'audience_form_submissions', 'audience_contacts', 'audience_forms', 'newsletter_sending_domains', 'user_organisations']) {
            await sql.unsafe(`DELETE FROM ${t} WHERE organisation_id = $1`, [org.id]);
        }
        await sql`DELETE FROM organisations WHERE id = ${org.id}`;
        await sql`DELETE FROM users WHERE id = ${user.id}`;
        await sql.end();
        await closeDbPools();
    }
    console.log(`\n${passed} passed`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
