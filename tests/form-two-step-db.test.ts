// tests/form-two-step-db.test.ts
// A two-step sign-up through the real handler on REAL Postgres: step one alone leaves a subscribed
// contact; step two adds to that same sign-up and never makes a second one, lifts an opt-out, or
// tells a stranger anything about an address.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging/prod.
//
// Run:  npx tsx tests/form-two-step-db.test.ts

import assert from 'node:assert';
import postgres from 'postgres';
import { closeDbPools } from '../db/client';

process.env.JWT_SECRET ||= 'two-step-test-secret';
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
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }
    const sql = postgres(url, { max: 1 });
    const { default: handler } = await import('../netlify/functions/audience-public');
    const key = `aud_${Date.now().toString(16).padStart(24, '0')}`;
    const [org] = await sql`INSERT INTO organisations (name, slug) VALUES ('Two step test', ${`two-step-${Date.now()}`}) RETURNING id`;
    try {
        const definition = {
            fields: [
                { id: 'f_email', type: 'email', label: 'Email', required: true, target: { kind: 'contact', column: 'email' } },
                { id: 'f_name', type: 'text', label: 'Your name', required: true, target: { kind: 'contact', column: 'first_name' } },
                { id: 'f_many', type: 'radio', label: 'How many?', options: [{ value: '1', label: '1 to 2' }, { value: '3', label: '3 to 5' }], target: { kind: 'custom', key: 'how_many' } },
                { id: 'f_kind', type: 'radio', label: 'Which?', options: [{ value: 'food', label: 'Food' }, { value: 'art', label: 'Art' }], target: { kind: 'tag' } },
            ],
            secondStep: { heading: 'More', intro: '', buttonLabel: 'Finish' },
            audience: { doubleOptIn: false, segmentId: null, tags: ['Waiting list'] },
        };
        const [f] = await sql`INSERT INTO audience_forms (organisation_id, public_key, double_opt_in, definition) VALUES (${org.id}, ${key}, false, ${sql.json(definition)}) RETURNING id`;
        let n = 0;
        const post = async (body: object) => {
            const res: Response = await (handler as any)(new Request('https://example.com/api/audience/subscribe', {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': `10.9.8.${++n}` },
                body: JSON.stringify({ key, ms: 9000, hp: '', ...body }),
            }), {});
            return { status: res.status, body: await res.json() as { ok?: boolean; error?: string; code?: string; continue?: string } };
        };
        const contacts = (email: string) => sql`SELECT id, status, first_name, custom_fields FROM audience_contacts WHERE organisation_id = ${org.id} AND email = ${email}`;
        const count = async (t: string, id: number) => Number((await sql.unsafe(`SELECT count(*) n FROM ${t} WHERE contact_id = ${id}`))[0].n);
        const tagsOf = async (id: number) => (await sql`SELECT s.name FROM audience_contact_segments c JOIN audience_segments s ON s.id = c.segment_id WHERE c.contact_id = ${id} ORDER BY 1`).map((r) => r.name);
        let token = '';

        await check('step one alone: subscribed, consent recorded, tagged', async () => {
            const r = await post({ partial: true, answers: { f_email: 'Sam@Example.com' } });
            assert.strictEqual(r.status, 200, r.body.error);
            token = r.body.continue!;
            assert.ok(token);
            const [c] = await contacts('sam@example.com');
            assert.strictEqual(c.status, 'subscribed');
            assert.ok(await count('audience_consent_events', c.id) >= 1);
            assert.deepStrictEqual(await tagsOf(c.id), ['Waiting list']);
        });
        await check('step two is still checked, then joins the same sign-up', async () => {
            const [before] = await contacts('sam@example.com');
            const events = await count('audience_consent_events', before.id);
            const bad = await post({ continue: token, answers: { f_many: '3' } });
            assert.ok(bad.status === 400 && /name/i.test(bad.body.error!));
            const ok = await post({ continue: token, answers: { f_name: 'Sam', f_many: '3', f_kind: 'food', f_email: 'other@example.com' } });
            assert.strictEqual(ok.status, 200, ok.body.error);
            const [c] = await contacts('sam@example.com');
            assert.deepStrictEqual([c.first_name, c.status], ['Sam', 'subscribed']);
            assert.ok(JSON.stringify(c.custom_fields).includes('how_many'));
            assert.strictEqual(await count('audience_form_submissions', c.id), 1);
            assert.strictEqual(await count('audience_consent_events', c.id), events);
            assert.deepStrictEqual(await tagsOf(c.id), ['Food', 'Waiting list']);
            assert.strictEqual((await contacts('other@example.com')).length, 0, 'the browser cannot name another address');
        });
        await check('an address that left stays out: same answers as anyone, nothing written', async () => {
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source) VALUES (${org.id}, 'gone@example.com', 'unsubscribed', 'web_form')`;
            const one = await post({ partial: true, answers: { f_email: 'gone@example.com' } });
            assert.ok(one.status === 200 && one.body.continue);
            const two = await post({ continue: one.body.continue, answers: { f_name: 'Gone' } });
            assert.strictEqual(two.status, 200);
            const [c] = await contacts('gone@example.com');
            assert.deepStrictEqual([c.status, c.first_name], ['unsubscribed', null]);
        });
        await check('a bot caught at step one gets a token too; a made-up token is refused', async () => {
            assert.ok((await post({ partial: true, hp: 'x', answers: { f_email: 'bot@example.com' } })).body.continue);
            const r = await post({ continue: 'AAAA', answers: { f_name: 'X' } });
            assert.deepStrictEqual([r.status, r.body.code], [400, 'continue_expired']);
        });
        await check('a token got without signing up writes nothing to an existing contact or its records', async () => {
            const bot = await post({ partial: true, hp: 'x', answers: { f_email: 'sam@example.com' } });
            const [c0] = await contacts('sam@example.com');
            const rec = () => sql`SELECT id, answers, tags FROM audience_form_submissions WHERE contact_id = ${c0.id} ORDER BY id`;
            const before = await rec();
            assert.strictEqual((await post({ continue: bot.body.continue, answers: { f_name: 'Mallory', f_many: '1', f_kind: 'art' } })).status, 200);
            assert.deepStrictEqual((await contacts('sam@example.com'))[0], c0);
            assert.deepStrictEqual([...await rec()], [...before]);
            assert.deepStrictEqual(await tagsOf(c0.id), ['Food', 'Waiting list']);
        });
        await check('double opt-in: step two never tags someone already subscribed without their click', async () => {
            const { saveSecondStep } = await import('../netlify/functions/audience-public');
            const { getDb } = await import('../db/client');
            const [c] = await contacts('sam@example.com');
            const [s] = await sql`INSERT INTO audience_form_submissions (organisation_id, form_id, contact_id, definition_hash, consent_text, surface, answers, tags) VALUES (${org.id}, ${f.id}, ${c.id}, 'x', '', 'embed', '{}', '[]') RETURNING id`;
            await saveSecondStep(getDb(), { organisationId: org.id, formId: f.id, doubleOptIn: true, email: 'sam@example.com', submissionId: s.id, answers: { contact: {}, custom: {}, stored: {}, tags: ['Art'] } as never });
            assert.deepStrictEqual(await tagsOf(c.id), ['Food', 'Waiting list']);
        });
        await check('a page loaded before the form was split still signs up in one go', async () => {
            const r = await post({ answers: { f_email: 'old@example.com', f_name: 'Old' } });
            assert.ok(r.status === 200 && !r.body.continue, r.body.error);
            assert.strictEqual((await contacts('old@example.com'))[0].first_name, 'Old');
        });
    } finally {
        await sql`DELETE FROM organisations WHERE id = ${org.id}`.catch(() => {});
        await sql.end();
    }
    console.log(`\n${passed} checks passed.`);
}
main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => closeDbPools());
