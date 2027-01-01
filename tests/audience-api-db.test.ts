// tests/audience-api-db.test.ts
// POST /api/v1/contacts end to end on REAL Postgres: where somebody came from, which segment they are in, and a
// customer who did NOT agree to emails (Open Verdict's free and paying players, 2027-01).
//
// What must never happen: a paying customer who never ticked the box becoming emailable; a re-send of a customer
// stopping the emails of somebody who did agree; a source the owner typed being replaced; a name that matches
// nothing quietly creating a segment; one workspace's key reaching another's segments.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging/prod. It makes its own workspaces
// and deletes them.
//
// Run:  npx tsx tests/audience-api-db.test.ts

import assert from 'node:assert';
import postgres from 'postgres';
import { closeDbPools } from '../db/client';
import { mintApiKey } from '../src/utils/tenant-api-auth';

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
    console.log('The audience API: source, segments and customers who did not agree (real Postgres)');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }

    const sql = postgres(url, { max: 1 });
    const orgs: number[] = [];
    try {
        const { default: handler } = await import('../netlify/functions/audience-api');
        for (const name of ['API test A', 'API test B']) {
            const [o] = await sql`INSERT INTO organisations (name, slug) VALUES (${name}, ${`audience-api-test-${name.slice(-1)}-${Date.now()}`}) RETURNING id`;
            orgs.push(o.id);
        }
        const [org, other] = orgs;
        const key = mintApiKey();
        await sql`INSERT INTO api_keys (organisation_id, name, key_hash, key_prefix) VALUES (${org}, 'test', ${key.hash}, ${key.prefix})`;
        const seg = async (organisationId: number, name: string, kind: string) =>
            (await sql`INSERT INTO audience_segments (organisation_id, name, kind) VALUES (${organisationId}, ${name}, ${kind}) RETURNING id`)[0].id as number;
        await seg(org, 'Free players', 'manual');
        await seg(org, 'Members', 'tag');
        await seg(org, 'Recent', 'dynamic');
        await seg(other, 'Elsewhere', 'manual');

        const post = async (body: Record<string, unknown>, path = 'contacts') => {
            const res = await (handler as unknown as (r: Request, c: unknown) => Promise<Response>)(
                new Request(`http://localhost/api/v1/${path}`, {
                    method: 'POST', headers: { authorization: `Bearer ${key.key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
                }), {});
            return { status: res.status, body: await res.json() as any };
        };
        const contact = async (email: string) => (await sql`
            SELECT id, first_name, last_name, status, source, consent_basis, confirmed_at, source_detail ->> 'cameFrom' AS came_from
              FROM audience_contacts WHERE organisation_id = ${org} AND email = ${email}`)[0];
        const segmentsOf = async (id: number) => (await sql`SELECT s.name FROM audience_contact_segments cs
            JOIN audience_segments s ON s.id = cs.segment_id WHERE cs.contact_id = ${id} ORDER BY s.name`).map((r) => r.name);
        const events = async (id: number) => (await sql`SELECT event FROM audience_consent_events WHERE contact_id = ${id} ORDER BY id`).map((r) => r.event);
        const agreed = { basis: 'double_opt_in', text: 'Ticked the box and opened the emailed link' };

        await check('a free sign-up who agreed: names, source and segment are all saved', async () => {
            const r = await post({ email: 'ann@example.com', firstName: 'Ann', lastName: 'Lee', source: 'Facebook', consent: agreed, segments: { add: ['free PLAYERS'], remove: ['Members'] } });
            assert.strictEqual(r.status, 201);
            assert.deepStrictEqual(r.body.segments, { added: ['Free players'], removed: ['Members'], notFound: [] });
            const c = await contact('ann@example.com');
            assert.deepStrictEqual([c.first_name, c.last_name, c.status, c.source, c.came_from], ['Ann', 'Lee', 'subscribed', 'api', 'Facebook']);
            assert.deepStrictEqual(await segmentsOf(c.id), ['Free players']);
            assert.deepStrictEqual(await events(c.id), ['confirmed']);
        });
        await check('they start paying: moved to the other segment, still subscribed, no new consent claimed', async () => {
            const r = await post({ email: 'ann@example.com', status: 'pending', segments: { add: ['Members'], remove: ['Free players'] } });
            assert.deepStrictEqual([r.status, r.body.contact.status, r.body.statusHonoured], [200, 'subscribed', true]);
            const c = await contact('ann@example.com');
            assert.deepStrictEqual([c.status, c.consent_basis], ['subscribed', 'double_opt_in']);
            assert.deepStrictEqual(await segmentsOf(c.id), ['Members']);
            assert.deepStrictEqual(await events(c.id), ['confirmed']);
        });
        await check('somebody who did not agree is kept but not emailable: no basis, no consent record', async () => {
            const r = await post({ email: 'bo@example.com', firstName: 'Bo', status: 'pending', segments: { add: ['Free players'] } });
            assert.strictEqual(r.status, 201);
            const c = await contact('bo@example.com');
            assert.deepStrictEqual([c.status, c.consent_basis, c.confirmed_at], ['pending', null, null]);
            assert.deepStrictEqual(await segmentsOf(c.id), ['Free players']);
            assert.deepStrictEqual(await events(c.id), []);
        });
        await check('…and agreeing later subscribes them, with the basis and the record', async () => {
            await post({ email: 'bo@example.com', consent: agreed });
            const c = await contact('bo@example.com');
            assert.deepStrictEqual([c.status, c.consent_basis], ['subscribed', 'double_opt_in']);
            assert.ok(c.confirmed_at);
            assert.deepStrictEqual(await events(c.id), ['confirmed']);
        });
        await check('leaving consent out is only for pending: a subscribed write without it is refused', async () => {
            for (const body of [{ email: 'no@example.com' }, { email: 'no@example.com', status: 'subscribed' }, { email: 'no@example.com', status: 'pending', consent: { basis: 'nonsense' } }]) {
                const r = await post(body);
                assert.deepStrictEqual([r.status, r.body.code], [400, 'consent_required']);
            }
            assert.strictEqual(await contact('no@example.com'), undefined);
        });
        await check('a source fills a blank and never replaces one already set', async () => {
            await sql`INSERT INTO audience_contacts (organisation_id, email, status, source, source_detail) VALUES
                (${org}, 'hand@example.com', 'subscribed', 'manual', '{"addedBy":1}'), (${org}, 'set@example.com', 'subscribed', 'manual', '{"cameFrom":"A friend"}')`;
            await post({ email: 'hand@example.com', status: 'pending', source: 'Instagram' });
            await post({ email: 'set@example.com', status: 'pending', source: 'Instagram' });
            const c = await contact('hand@example.com');
            assert.deepStrictEqual([c.source, c.came_from], ['manual', 'Instagram']);
            assert.strictEqual((await contact('set@example.com')).came_from, 'A friend');
            for (const source of ['x'.repeat(61), 'web_form']) {
                const bad = await post({ email: 'set@example.com', status: 'pending', source });
                assert.deepStrictEqual([bad.status, bad.body.code], [400, 'invalid_source']);
            }
        });
        await check('segments in the wrong shape are refused, not ignored', async () => {
            for (const segments of [['Members'], 'Members', { add: 'Members' }]) {
                const bad = await post({ email: 'shape@example.com', status: 'pending', segments });
                assert.deepStrictEqual([bad.status, bad.body.code], [400, 'invalid_segments']);
            }
            assert.strictEqual(await contact('shape@example.com'), undefined);
        });
        await check('a name that is unknown, rule-based or another workspace\'s is reported, never created or joined', async () => {
            const r = await post({ email: 'cy@example.com', status: 'pending', segments: { add: ['Memebrs', 'Recent', 'Elsewhere', 'Members'] } });
            assert.deepStrictEqual(r.body.segments, { added: ['Members'], removed: [], notFound: ['Memebrs', 'Recent', 'Elsewhere'] });
            assert.deepStrictEqual(await segmentsOf((await contact('cy@example.com')).id), ['Members']);
            assert.strictEqual((await sql`SELECT count(*)::int AS n FROM audience_segments WHERE organisation_id = ${org}`)[0].n, 3);
        });
        await check('an unsubscribe still holds for a sync: no date, or a date before they left, never lifts it', async () => {
            await sql`UPDATE audience_contacts SET status = 'unsubscribed' WHERE organisation_id = ${org} AND email = 'bo@example.com'`;
            for (const body of [{ consent: agreed }, { status: 'pending' }, { consent: { ...agreed, givenAt: '2020-01-01T00:00:00Z' } }, { consent: { ...agreed, basis: 'imported_declared', givenAt: new Date().toISOString() } }]) {
                const r = await post({ email: 'bo@example.com', ...body });
                assert.deepStrictEqual([r.body.contact.status, r.body.statusHonoured], ['unsubscribed', false]);
            }
        });
        await check('…but their own newer opt-in brings them back, with the new consent and date', async () => {
            const givenAt = new Date().toISOString();
            const r = await post({ email: 'bo@example.com', consent: { ...agreed, text: 'Ticked it again', givenAt } });
            assert.deepStrictEqual([r.body.contact.status, r.body.statusHonoured], ['subscribed', true]);
            const [c] = await sql`SELECT id, status, unsubscribed_at, confirmed_at FROM audience_contacts WHERE organisation_id = ${org} AND email = 'bo@example.com'`;
            assert.deepStrictEqual([c.status, c.unsubscribed_at], ['subscribed', null]);
            const [ev] = await sql`SELECT event, evidence FROM audience_consent_events WHERE contact_id = ${c.id} ORDER BY id DESC LIMIT 1`;
            assert.deepStrictEqual([ev.event, ev.evidence], ['resubscribed', 'Ticked it again']);
        });
        await check('removed after unsubscribing: a sync adds them back as unsubscribed, a newer opt-in makes them emailable', async () => {
            await sql`INSERT INTO lead_opt_outs (organisation_id, email, reason, source) VALUES (${org}, 'pat@example.com', 'audience_unsubscribed', 'manual')`;
            const held = await post({ email: 'pat@example.com', consent: agreed });
            assert.deepStrictEqual([held.body.contact.status, held.body.statusHonoured], ['unsubscribed', false]);
            await sql`DELETE FROM audience_contacts WHERE organisation_id = ${org} AND email = 'pat@example.com'`;
            await new Promise((r) => setTimeout(r, 5));
            const back = await post({ email: 'pat@example.com', consent: { ...agreed, givenAt: new Date().toISOString() } });
            assert.deepStrictEqual([back.status, back.body.contact.status, back.body.statusHonoured], [201, 'subscribed', true]);
            assert.strictEqual((await sql`SELECT 1 FROM lead_opt_outs WHERE organisation_id = ${org} AND email = 'pat@example.com'`).length, 0);
        });
        await check('a bounce, and "stop" said to cold outreach, are not lifted by a new opt-in', async () => {
            await sql`INSERT INTO lead_opt_outs (organisation_id, email, reason, source) VALUES
                (${org}, 'bounced@example.com', 'audience_bounced', 'manual'), (${org}, 'stop@example.com', 'reply_opt_out', 'reply')`;
            const r = await post({ email: 'bounced@example.com', consent: { ...agreed, givenAt: new Date().toISOString() } });
            assert.deepStrictEqual([r.body.contact.status, r.body.statusHonoured], ['bounced', false]);
            await post({ email: 'stop@example.com', consent: { ...agreed, givenAt: new Date().toISOString() } });
            assert.strictEqual((await sql`SELECT 1 FROM lead_opt_outs WHERE organisation_id = ${org}`).length, 2);
        });
        await check('a date that is nonsense or in the future is refused', async () => {
            for (const givenAt of ['yesterday', '2099-01-01T00:00:00Z']) {
                const r = await post({ email: 'bo@example.com', consent: { ...agreed, givenAt } });
                assert.deepStrictEqual([r.status, r.body.code], [400, 'invalid_given_at']);
            }
        });
        await check('unsubscribe with the address in the body', async () => {
            const r = await post({ email: 'Ann@Example.com' }, 'unsubscribe');
            assert.deepStrictEqual([r.status, r.body.changed], [200, true]);
            const c = await contact('ann@example.com');
            assert.strictEqual(c.status, 'unsubscribed');
            assert.deepStrictEqual(await events(c.id), ['confirmed', 'unsubscribed']);
            assert.strictEqual((await post({}, 'unsubscribe')).status, 400);
        });
    } finally {
        if (orgs.length) {
            for (const t of ['lead_opt_outs', 'audience_consent_events', 'audience_contacts', 'audience_segments', 'api_keys']) {
                await sql.unsafe(`DELETE FROM ${t} WHERE organisation_id = ANY($1)`, [orgs]);
            }
            await sql`DELETE FROM organisations WHERE id = ANY(${orgs})`;
        }
        await sql.end();
        await closeDbPools();
    }
    console.log(`\n${passed} passed`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
