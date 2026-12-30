// tests/segment-email-flows-db.test.ts
// Email flows for one segment or tag on REAL Postgres (src/utils/newsletter-segment-flow.ts, db/z-segment-email-flows.sql).
// The case it was built for: free players get one flow, and when they start paying the rest of it stops and the paying
// members' flow starts. Plus what must never happen: switching a flow on (or widening a segment's rules) emailing a
// whole existing list, reaching somebody unsubscribed or in another workspace, starting anybody twice, or reading a
// broken rule as "everyone".
//
// HOW. Real tables, throwaway workspaces, deleted afterwards. No email is sent: enrolments and verdicts are the subject,
// and the one send-worker check halts before it reaches a mail provider.
//
// ⚠️ Runs ONLY against a database on localhost (CI's rls job) — never staging/prod.
//
// Run:  npx tsx tests/segment-email-flows-db.test.ts

import assert from 'node:assert';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { closeDbPools } from '../db/client';
import {
    countWaitingMembers, defaultStopOnLeave, enrolSegmentFlows, flowsUsingSegment, holdNewMatches, resetBaseline, segmentMemberCondition,
    SEGMENT_ENROL_BATCH, stopVerdict,
} from '../src/utils/newsletter-segment-flow';
import { enrolAfterSignup, enrolInSequence, processDueSequenceSteps } from '../src/utils/newsletter-sequence';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
function isLocal(url: string | undefined): url is string {
    if (!url) return false;
    try { return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname); }
    catch { return false; }
}

async function main() {
    console.log('Email flows by segment or tag (real Postgres)');
    const url = process.env.NETLIFY_DATABASE_URL;
    if (!isLocal(url)) { console.log('  ⊘ skipped — no LOCAL database (CI rls job only; never staging/prod)'); return; }

    const sql = postgres(url, { max: 1, onnotice: () => {} });
    const db = drizzle({ client: sql }) as never;
    const orgs: number[] = [];
    let n = 0;
    const org = async () => {
        const [o] = await sql`INSERT INTO organisations (name, slug) VALUES ('Segment flow test', 'segflow-' || md5(random()::text)) RETURNING id`;
        orgs.push(Number(o.id)); return Number(o.id);
    };
    const person = async (o: number, status = 'subscribed', custom: Record<string, string> = {}) => {
        const [c] = await sql`INSERT INTO audience_contacts (organisation_id, email, status, custom_fields) VALUES (${o}, ${`p${++n}@example.com`}, ${status}, ${JSON.stringify(custom)}) RETURNING id`;
        return Number(c.id);
    };
    const segment = async (o: number, kind = 'tag', rules: object = {}) => {
        const [s] = await sql`INSERT INTO audience_segments (organisation_id, name, kind, rules) VALUES (${o}, ${`seg ${++n}`}, ${kind}, ${JSON.stringify(rules)}) RETURNING id`;
        return Number(s.id);
    };
    const tag = (c: number, s: number) => sql`INSERT INTO audience_contact_segments (contact_id, segment_id) VALUES (${c}, ${s})`;
    const untag = (c: number, s: number) => sql`DELETE FROM audience_contact_segments WHERE contact_id = ${c} AND segment_id = ${s}`;
    const flow = async (o: number, trigger: string, segmentId: number | null, stopSegmentId: number | null = null) => {
        const [f] = await sql`INSERT INTO newsletter_sequences (organisation_id, name, trigger_event, segment_id, stop_segment_id) VALUES (${o}, ${`flow ${++n}`}, ${trigger}, ${segmentId}, ${stopSegmentId}) RETURNING id`;
        await sql`INSERT INTO newsletter_sequence_steps (organisation_id, sequence_id, step_number, delay_days, subject, body_markdown, rendered_payload) VALUES (${o}, ${f.id}, 1, 0, 'Hello', 'Hi', '{"html":"<p>Hi</p>","text":"Hi"}')`;
        return Number(f.id);
    };
    /** What the endpoint's `enable` does. */
    const switchOn = async (o: number, f: number, segmentId: number | null, includeExisting = false) => {
        if (segmentId) await resetBaseline(db, { organisationId: o, sequenceId: f, inSegment: (await segmentMemberCondition(db, o, segmentId))!, includeExisting });
        await sql`UPDATE newsletter_sequences SET is_enabled = true WHERE id = ${f}`;
    };
    const started = async (f: number) => (await sql`SELECT contact_id FROM newsletter_sequence_enrolments WHERE sequence_id = ${f} ORDER BY contact_id`).map((r) => Number(r.contact_id));

    try {
        const ORG = await org(); const OTHER = await org();
        const players = await segment(ORG); const paying = await segment(ORG);
        const old = await person(ORG); await tag(old, players);
        const playersFlow = await flow(ORG, 'segment', players, paying);
        const payingFlow = await flow(ORG, 'segment', paying);

        await check('off: nobody is started', async () => {
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(playersFlow), []);
        });
        await switchOn(ORG, playersFlow, players); await switchOn(ORG, payingFlow, paying);

        const player = await person(ORG); const later = await person(ORG, 'pending'); const gone = await person(ORG, 'unsubscribed'); const plain = await person(ORG);
        for (const c of [player, later, gone]) await tag(c, players);
        await check('on: new members start; people already there, unconfirmed, unsubscribed or untagged do not; a second sweep adds nobody', async () => {
            assert.strictEqual(await enrolSegmentFlows(db), 1);
            assert.strictEqual(await enrolSegmentFlows(db), 0);
            assert.deepStrictEqual(await started(playersFlow), [player]);
            assert.ok(!(await started(playersFlow)).includes(plain));
        });
        await check('somebody who confirms later starts then', async () => {
            await sql`UPDATE audience_contacts SET status = 'subscribed' WHERE id = ${later}`;
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(playersFlow), [player, later]);
        });
        await check('a player who starts paying: the paying flow starts, the send worker ends the player flow, others carry on', async () => {
            const base = { organisationId: ORG, triggerEvent: 'segment', segmentId: players, stopOnLeave: true, stopSegmentId: paying };
            assert.strictEqual(await stopVerdict(db, { ...base, contactId: player }), 'go');
            await tag(player, paying);
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(payingFlow), [player]);
            // Only the player's enrolment is due, so the worker never gets as far as a mail provider.
            await sql`UPDATE newsletter_sequence_enrolments SET next_send_at = now() + interval '9 days' WHERE NOT (sequence_id = ${playersFlow} AND contact_id = ${player})`;
            const r = await processDueSequenceSteps(db, { baseUrl: 'https://example.com', now: new Date(Date.now() + 60_000) });
            assert.deepStrictEqual([r.due, r.halted, r.sent], [1, 1, 0]);
            const [e] = await sql`SELECT state, halt_reason FROM newsletter_sequence_enrolments WHERE sequence_id = ${playersFlow} AND contact_id = ${player}`;
            assert.deepStrictEqual([e.state, e.halt_reason], ['halted', 'joined_stop_segment']);
            assert.strictEqual(await stopVerdict(db, { ...base, contactId: later }), 'go');
        });
        await check('already paying when tagged a player → never starts the player flow', async () => {
            const both = await person(ORG); await tag(both, players); await tag(both, paying);
            await enrolSegmentFlows(db);
            assert.ok(!(await started(playersFlow)).includes(both));
        });
        await check('leaving the segment stops it, unless the owner turned that off', async () => {
            await untag(later, players);
            const base = { organisationId: ORG, contactId: later, triggerEvent: 'segment', segmentId: players, stopSegmentId: null };
            assert.strictEqual(await stopVerdict(db, { ...base, stopOnLeave: true }), 'left_segment');
            assert.strictEqual(await stopVerdict(db, { ...base, stopOnLeave: false }), 'go');
            assert.strictEqual(await stopVerdict(db, { ...base, triggerEvent: 'subscribed', segmentId: null, stopOnLeave: true }), 'go', 'an ordinary flow is untouched');
        });
        await check('already there at switch-on, leaves and joins again → starts', async () => {
            await untag(old, players); await enrolSegmentFlows(db);
            await tag(old, players); await enrolSegmentFlows(db);
            assert.ok((await started(playersFlow)).includes(old));
        });
        await check('"also send it to those already there" starts them, in small groups', async () => {
            const seg = await segment(ORG, 'manual'); const f = await flow(ORG, 'segment', seg);
            for (let i = 0; i < SEGMENT_ENROL_BATCH + 3; i++) await tag(await person(ORG), seg);
            assert.strictEqual(await countWaitingMembers(db, { organisationId: ORG, sequenceId: f, segmentId: seg }), SEGMENT_ENROL_BATCH + 3);
            await switchOn(ORG, f, seg, true);
            assert.strictEqual(await enrolSegmentFlows(db), SEGMENT_ENROL_BATCH);
            assert.strictEqual(await enrolSegmentFlows(db), 3);
        });

        const byPlan = (value: string) => ({ match: 'all', conditions: [{ field: 'custom', key: 'plan', op: 'is', value }] });
        await sql`INSERT INTO audience_custom_fields (organisation_id, key, label) VALUES (${ORG}, 'plan', 'Plan')`;
        const free = await segment(ORG, 'dynamic', byPlan('free')); const paid = await segment(ORG, 'dynamic', byPlan('paid'));
        const freeFlow = await flow(ORG, 'segment', free, paid);
        await check('rule-based: a field changing moves somebody in and out; no value at all is not "in the stop segment"', async () => {
            const already = await person(ORG, 'subscribed', { plan: 'free' });
            await switchOn(ORG, freeFlow, free);
            const p = await person(ORG); // no plan yet
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(freeFlow), []);
            await sql`UPDATE audience_contacts SET custom_fields = '{"plan":"free"}' WHERE id = ${p}`;
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(freeFlow), [p]);
            await sql`UPDATE audience_contacts SET custom_fields = '{"plan":"paid"}' WHERE id = ${p}`;
            assert.strictEqual(await stopVerdict(db, { organisationId: ORG, contactId: p, triggerEvent: 'segment', segmentId: free, stopOnLeave: false, stopSegmentId: paid }), 'joined_stop_segment');
            const tagFlow = await flow(ORG, 'segment', players, paid); await switchOn(ORG, tagFlow, players);
            const noPlan = await person(ORG); await tag(noPlan, players); await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(tagFlow), [noPlan]);
            assert.ok(!(await started(freeFlow)).includes(already));
        });
        await check('widening the rules of a live segment does not start the people it newly lets in, but keeps those waiting', async () => {
            const trial = await person(ORG, 'subscribed', { plan: 'trial' });
            const waiting = await person(ORG, 'subscribed', { plan: 'free' });
            const wider = { match: 'any', conditions: [...byPlan('free').conditions, ...byPlan('trial').conditions] };
            await holdNewMatches(db, { organisationId: ORG, segmentId: free, newRules: wider });
            await sql`UPDATE audience_segments SET rules = ${JSON.stringify(wider)} WHERE id = ${free}`;
            await enrolSegmentFlows(db);
            const s = await started(freeFlow);
            assert.ok(!s.includes(trial) && s.includes(waiting));
            const newTrial = await person(ORG, 'subscribed', { plan: 'trial' }); await enrolSegmentFlows(db);
            assert.ok((await started(freeFlow)).includes(newTrial));
        });
        await check('a rule naming a deleted tag means nobody, never everybody; part way through is held', async () => {
            const doomed = await segment(ORG);
            const seg = await segment(ORG, 'dynamic', { match: 'all', conditions: [{ field: 'tag', op: 'not_in', value: doomed }] });
            const f = await flow(ORG, 'segment', seg);
            await switchOn(ORG, f, seg, true);
            await sql`DELETE FROM audience_segments WHERE id = ${doomed}`;
            await enrolSegmentFlows(db);
            assert.deepStrictEqual(await started(f), []);
            assert.strictEqual(await stopVerdict(db, { organisationId: ORG, contactId: plain, triggerEvent: 'segment', segmentId: seg, stopOnLeave: true, stopSegmentId: null }), 'unknown');
        });
        await check('stop-when-they-leave starts off for rules people drift out of by themselves', async () => {
            const recent = await segment(ORG, 'dynamic', { match: 'all', conditions: [{ field: 'joined', op: 'within', value: 7 }] });
            assert.deepStrictEqual([await defaultStopOnLeave(db, ORG, recent), await defaultStopOnLeave(db, ORG, free), await defaultStopOnLeave(db, ORG, players)], [false, true, true]);
        });
        await check('another workspace\'s segment is refused', async () => {
            assert.strictEqual(await segmentMemberCondition(db, OTHER, players), null);
        });
        await check('a live flow\'s segments are reported as in use (start and stop); an off one\'s are not', async () => {
            assert.ok((await flowsUsingSegment(db, ORG, paying)).length >= 2);
            await sql`UPDATE newsletter_sequences SET is_enabled = false WHERE id = ${payingFlow}`;
            const seg = await segment(ORG); await flow(ORG, 'segment', seg);
            assert.deepStrictEqual(await flowsUsingSegment(db, ORG, seg), []);
        });
        await check('sign-up into a segment with its own flow starts it at once and replaces the welcome flow; otherwise welcome', async () => {
            const welcome = await flow(OTHER, 'subscribed', null); await switchOn(OTHER, welcome, null);
            const seg = await segment(OTHER); const f = await flow(OTHER, 'segment', seg); await switchOn(OTHER, f, seg);
            const a = await person(OTHER); await tag(a, seg); const b = await person(OTHER);
            for (const c of [a, b]) await enrolAfterSignup(db, { organisationId: OTHER, contactId: c, email: 'x@example.com', formSequenceId: null, skipWelcome: false });
            assert.deepStrictEqual(await started(f), [a]);
            assert.deepStrictEqual(await started(welcome), [b]);
            assert.deepStrictEqual(await enrolInSequence(db, { organisationId: OTHER, contactId: b, email: 'x@example.com', sequenceId: f }), { enrolled: false, reason: 'no_sequence' }, 'never by a form link');
        });
    } finally {
        for (const o of orgs) await sql`DELETE FROM organisations WHERE id = ${o}`.catch((e) => console.error('cleanup', e.message));
        await sql.end();
        await closeDbPools();
    }
    console.log(`\n${passed} passed`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
