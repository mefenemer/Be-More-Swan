// src/utils/newsletter-segment-flow.ts — email flows for ONE segment or tag (db/z-segment-email-flows.sql).
// tests/segment-email-flows.test.ts, tests/segment-email-flows-db.test.ts.
//
// Why: a business whose customers sign up free and pay later needs two series — one for the free players, one for the
// people who start paying. "Everyone who subscribes" and "fills in a form" both happen once, at sign-up; becoming a
// paying customer happens months later, to somebody already on the list.
//
//   • WHO STARTS: anybody subscribed who is in the flow's segment (hand-picked, tag or rule-based), found by a sweep on
//     the 15-minute worker — so it does not matter HOW they got in (a form, by hand, an import, the API changing a
//     custom field a rule reads). A sign-up is also checked on the spot, so the first email is not 15 minutes late.
//   • WHO DOES NOT: people already in the segment when the flow was switched on (newsletter_sequence_baseline), unless
//     the owner chose to include them. Switching a flow on must never email a whole existing list by surprise.
//   • ONCE EVER per flow, like every flow: the unique (sequence, contact) index.
//   • WHO STOPS PART WAY: a 'segment' flow stops for somebody who left its segment (stop_on_leave), and ANY flow stops
//     for somebody who joined its stop segment. Asked at each send, never stored.
//
// ⚠️ EVERY DOUBT POINTS TO "DO NOT SEND". A segment that is gone, or whose rules no longer make sense, compiles to null
// and null never means "everyone" — it starts nobody, and holds the emails of people part way through.

import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import {
    audienceContacts, audienceContactSegments, audienceSegments, newsletterSequenceBaseline,
    newsletterSequenceEnrolments, newsletterSequenceSteps, newsletterSequences,
} from '../../db/schema';
import { buildSegmentCondition, checkRuleReferences, parseRules } from './audience-segment-rules';
import { mintUnsubscribeToken } from './newsletter-send';

type Db = ReturnType<typeof getDb>;

/** The newsletter_sequences.trigger_event of a flow that joining a segment or tag starts. */
export const SEGMENT_TRIGGER = 'segment';

/**
 * People one flow may start per 15-minute sweep. The send worker handles 50 emails a tick for EVERY workspace, so
 * "include the 3,000 people already in it" has to trickle in rather than hold up everybody else's welcome emails.
 */
export const SEGMENT_ENROL_BATCH = 25;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Is this audience_contacts row in this segment?" for a rule set or a membership list. Null = cannot be answered. */
async function conditionFor(db: Db, organisationId: number, seg: { id: number; kind: string; rules: unknown }): Promise<SQL | null> {
    if (seg.kind === 'dynamic') {
        // A rule naming a deleted tag still compiles, and "is not tagged <deleted>" matches everybody.
        if (await checkRuleReferences(db, organisationId, seg.rules)) return null;
        return buildSegmentCondition(organisationId, seg.rules);
    }
    return sql`EXISTS (
        SELECT 1 FROM ${audienceContactSegments}
         WHERE ${audienceContactSegments.contactId} = ${audienceContacts.id}
           AND ${audienceContactSegments.segmentId} = ${seg.id})`;
}

/** The same, by id. Null when the segment is gone, is another workspace's, or its rules cannot be used. */
export async function segmentMemberCondition(db: Db, organisationId: number, segmentId: number | null): Promise<SQL | null> {
    if (!segmentId) return null;
    const [seg] = await db.select({ id: audienceSegments.id, kind: audienceSegments.kind, rules: audienceSegments.rules })
        .from(audienceSegments)
        .where(and(eq(audienceSegments.id, segmentId), eq(audienceSegments.organisationId, organisationId))).limit(1);
    return seg ? conditionFor(db, organisationId, seg) : null;
}

/**
 * Should a new flow for this segment stop for people who leave it? Yes, unless its rules let people drift out on their
 * own: "joined in the last 7 days" would cut a 9-day flow short for everybody, and "has never been emailed" would end
 * it after the first email. The owner can still choose either.
 */
export async function defaultStopOnLeave(db: Db, organisationId: number, segmentId: number | null): Promise<boolean> {
    if (!segmentId) return true;
    const [seg] = await db.select({ kind: audienceSegments.kind, rules: audienceSegments.rules }).from(audienceSegments)
        .where(and(eq(audienceSegments.id, segmentId), eq(audienceSegments.organisationId, organisationId))).limit(1);
    if (seg?.kind !== 'dynamic') return true;
    const parsed = parseRules(seg.rules);
    return !(parsed.ok && parsed.rules.conditions.some((c) => ['joined', 'opened', 'emailed'].includes(c.field)));
}

/** Subscribed people in the segment who have not had this flow — the "also start them?" number. Null = unusable. */
export async function countWaitingMembers(db: Db, o: { organisationId: number; sequenceId: number; segmentId: number | null }): Promise<number | null> {
    const inSegment = await segmentMemberCondition(db, o.organisationId, o.segmentId);
    if (!inSegment) return null;
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(audienceContacts).where(and(
        eq(audienceContacts.organisationId, o.organisationId), eq(audienceContacts.status, 'subscribed'), inSegment,
        sql`NOT EXISTS (SELECT 1 FROM ${newsletterSequenceEnrolments}
             WHERE ${newsletterSequenceEnrolments.sequenceId} = ${o.sequenceId} AND ${newsletterSequenceEnrolments.contactId} = ${audienceContacts.id})`,
    ));
    return r?.n ?? 0;
}

/**
 * Record who is in the segment NOW, as the flow is switched on: they are not started. Run inside the same transaction
 * as the switch. `includeExisting` clears the record instead, so the sweep starts them too.
 */
export async function resetBaseline(db: Db, o: { organisationId: number; sequenceId: number; inSegment: SQL; includeExisting: boolean }): Promise<void> {
    await db.delete(newsletterSequenceBaseline).where(eq(newsletterSequenceBaseline.sequenceId, o.sequenceId));
    if (o.includeExisting) return;
    // Subscribed only: somebody still waiting to confirm when the flow goes on joins it when they do.
    await addToBaseline(db, o.sequenceId, and(eq(audienceContacts.organisationId, o.organisationId), eq(audienceContacts.status, 'subscribed'), o.inSegment)!);
}

async function addToBaseline(db: Db, sequenceId: number, who: SQL): Promise<void> {
    await db.execute(sql`
        INSERT INTO ${newsletterSequenceBaseline} (sequence_id, contact_id)
        SELECT ${sequenceId}::int, ${audienceContacts.id} FROM ${audienceContacts} WHERE ${who}
        ON CONFLICT DO NOTHING`);
}

/**
 * A rule-based segment's rules are about to change while flows that start from it are ON. Editing "joined in the last
 * 7 days" to "…3,000 days" would otherwise email everybody the wider rule lets in, so the people it newly matches are
 * treated as already there. Those the OLD rule matched keep their place. Call BEFORE saving, in the same transaction.
 */
export async function holdNewMatches(db: Db, o: { organisationId: number; segmentId: number; newRules: unknown }): Promise<void> {
    const flows = await db.select({ id: newsletterSequences.id }).from(newsletterSequences).where(and(
        eq(newsletterSequences.organisationId, o.organisationId), eq(newsletterSequences.triggerEvent, SEGMENT_TRIGGER),
        eq(newsletterSequences.segmentId, o.segmentId), eq(newsletterSequences.isEnabled, true)));
    if (!flows.length) return;
    const after = buildSegmentCondition(o.organisationId, o.newRules);
    if (!after) return;
    const before = await segmentMemberCondition(db, o.organisationId, o.segmentId);
    for (const f of flows) {
        await addToBaseline(db, f.id, and(
            eq(audienceContacts.organisationId, o.organisationId), eq(audienceContacts.status, 'subscribed'), after,
            before ? sql`(${before}) IS NOT TRUE` : undefined)!);
    }
}

/** Names of the flows that are ON and start from, or stop on, this segment — it cannot be deleted under them. */
export async function flowsUsingSegment(db: Db, organisationId: number, segmentId: number): Promise<string[]> {
    const rows = await db.select({ name: newsletterSequences.name }).from(newsletterSequences).where(and(
        eq(newsletterSequences.organisationId, organisationId), eq(newsletterSequences.isEnabled, true),
        or(and(eq(newsletterSequences.triggerEvent, SEGMENT_TRIGGER), eq(newsletterSequences.segmentId, segmentId)),
            eq(newsletterSequences.stopSegmentId, segmentId))));
    return rows.map((r) => r.name);
}

/**
 * Start every segment flow that is ON for the people who have joined its segment. With `only`, just that contact (a
 * sign-up, on the spot). Never throws: one flow failing must not stop the others, a sign-up, or the send worker.
 * Returns how many people were started.
 */
export async function enrolSegmentFlows(db: Db, o: { only?: { organisationId: number; contactId: number }; now?: Date } = {}): Promise<number> {
    let started = 0;
    let flows: Array<{ id: number; organisationId: number; segmentId: number | null; stopSegmentId: number | null }>;
    try {
        flows = await db.select({
            id: newsletterSequences.id, organisationId: newsletterSequences.organisationId,
            segmentId: newsletterSequences.segmentId, stopSegmentId: newsletterSequences.stopSegmentId,
        }).from(newsletterSequences).where(and(
            eq(newsletterSequences.triggerEvent, SEGMENT_TRIGGER), eq(newsletterSequences.isEnabled, true),
            o.only ? eq(newsletterSequences.organisationId, o.only.organisationId) : undefined,
        )).orderBy(asc(newsletterSequences.id));
    } catch (err) {
        console.error('[newsletter-segment-flow] could not read the flows', err);
        return 0;
    }

    for (const f of flows) {
        try {
            const inSegment = await segmentMemberCondition(db, f.organisationId, f.segmentId);
            if (!inSegment) { console.warn('[newsletter-segment-flow] segment missing or unreadable — nobody started', { sequenceId: f.id }); continue; }
            const stopped = f.stopSegmentId ? await segmentMemberCondition(db, f.organisationId, f.stopSegmentId) : null;
            if (f.stopSegmentId && !stopped) { console.warn('[newsletter-segment-flow] stop segment unreadable — nobody started', { sequenceId: f.id }); continue; }

            const [firstStep] = await db.select({ delayDays: newsletterSequenceSteps.delayDays }).from(newsletterSequenceSteps)
                .where(and(eq(newsletterSequenceSteps.sequenceId, f.id), eq(newsletterSequenceSteps.isEnabled, true)))
                .orderBy(asc(newsletterSequenceSteps.stepNumber)).limit(1);
            if (!firstStep) continue;

            // Somebody who has left since the flow went on is no longer "already there": joining again starts them.
            if (!o.only) {
                await db.execute(sql`
                    DELETE FROM ${newsletterSequenceBaseline}
                     WHERE ${newsletterSequenceBaseline.sequenceId} = ${f.id}
                       AND NOT EXISTS (SELECT 1 FROM ${audienceContacts}
                             WHERE ${audienceContacts.id} = ${newsletterSequenceBaseline.contactId} AND ${inSegment})`);
            }

            const people = await db.select({ id: audienceContacts.id, email: audienceContacts.email }).from(audienceContacts).where(and(
                eq(audienceContacts.organisationId, f.organisationId),
                eq(audienceContacts.status, 'subscribed'),
                o.only ? eq(audienceContacts.id, o.only.contactId) : undefined,
                inSegment,
                // ⚠️ IS NOT TRUE, not NOT(…): a rule about a custom field somebody has no value for is NULL.
                stopped ? sql`(${stopped}) IS NOT TRUE` : undefined,
                sql`NOT EXISTS (SELECT 1 FROM ${newsletterSequenceEnrolments}
                     WHERE ${newsletterSequenceEnrolments.sequenceId} = ${f.id} AND ${newsletterSequenceEnrolments.contactId} = ${audienceContacts.id})`,
                sql`NOT EXISTS (SELECT 1 FROM ${newsletterSequenceBaseline}
                     WHERE ${newsletterSequenceBaseline.sequenceId} = ${f.id} AND ${newsletterSequenceBaseline.contactId} = ${audienceContacts.id})`,
            )).orderBy(asc(audienceContacts.id)).limit(SEGMENT_ENROL_BATCH);
            if (!people.length) continue;

            const due = new Date((o.now ?? new Date()).getTime() + (firstStep.delayDays ?? 0) * DAY_MS);
            const rows = await db.insert(newsletterSequenceEnrolments).values(people.map((p) => ({
                organisationId: f.organisationId, sequenceId: f.id, contactId: p.id, email: p.email,
                unsubscribeToken: mintUnsubscribeToken(), nextSendAt: due,
            }))).onConflictDoNothing().returning({ id: newsletterSequenceEnrolments.id });
            started += rows.length;
        } catch (err) {
            console.error('[newsletter-segment-flow] could not start people', { sequenceId: f.id }, err);
        }
    }
    return started;
}

/** Whether somebody part way through a flow should get its next email. 'unknown' = hold it, do not send. */
export async function stopVerdict(
    db: Db,
    o: { organisationId: number; contactId: number; triggerEvent: string; segmentId: number | null; stopOnLeave: boolean; stopSegmentId: number | null },
): Promise<'go' | 'left_segment' | 'joined_stop_segment' | 'unknown'> {
    const isIn = async (segmentId: number | null): Promise<boolean | null> => {
        const cond = await segmentMemberCondition(db, o.organisationId, segmentId);
        if (!cond) return null;
        const [hit] = await db.select({ id: audienceContacts.id }).from(audienceContacts)
            .where(and(eq(audienceContacts.id, o.contactId), eq(audienceContacts.organisationId, o.organisationId), cond)).limit(1);
        return !!hit;
    };
    if (o.stopSegmentId) {
        const joined = await isIn(o.stopSegmentId);
        if (joined === null) return 'unknown';
        if (joined) return 'joined_stop_segment';
    }
    if (o.triggerEvent === SEGMENT_TRIGGER && o.stopOnLeave) {
        const still = await isIn(o.segmentId);
        if (still === null) return 'unknown';
        if (!still) return 'left_segment';
    }
    return 'go';
}
