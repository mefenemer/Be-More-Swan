// netlify/functions/lead-threads.ts
// The Conversations read API — the human-facing surface over Phase 2's lead_threads /
// lead_messages (docs/lead-generator-revenue-engine-plan.md §5.1-5.2).
//
//   POST { action: 'list',   assistantId, state?, cursor? }
//        → { threads: ThreadSummary[], counts, nextCursor }
//   POST { action: 'board',  assistantId }
//        → { rows: BoardRow[], counts, truncated } — every SENT lead (and approved-but-unsent one)
//          with its outreach phase, for the staged Outreach tab
//   POST { action: 'get',    assistantId, threadId }
//        → { thread, messages: Message[], enrolment }
//   POST { action: 'nudge',  assistantId, threadId }
//        → { ok, sent, enrolment }        — bring the next chaser forward to now
//   POST { action: 'stop_follow_ups', assistantId, threadId }
//        → { ok, enrolment }              — stop the cadence, permanently
//   POST { action: 'calendar', assistantId, from?, to? }
//        → { followUps: PendingFollowUp[] } — the chasers DUE in a window, for the Calendar tab
//   POST { action: 'reschedule_follow_up', assistantId, threadId, nextSendAt }
//        → { ok, enrolment }              — move the next chaser; the past is refused
//   POST { action: 'reply', assistantId, threadId, body, subject? }
//        → { sent, reason?, message }     — answer a prospect from the tenant's own mailbox
//   POST { action: 'record_direct_reply', assistantId, threadId, note? }
//        → { ok, halted }                 — they answered the tenant's OWN inbox; stop chasing them
//
// ── Read-only ABOUT THE THREAD, deliberately ──────────────────────────────────
// Everything that WRITES lead_threads / lead_messages has exactly one owner: src/utils/lead-threads.ts,
// for the same reason recordEvent() is the only ledger writer. That has not changed, and this
// function must not become a second writer of those tables — it projects what they recorded.
// `reply` sends an email and then calls that owner's `recordOutboundMessage` to write the
// transcript; it issues no INSERT of its own.
//
// ── Why `reply` exists ────────────────────────────────────────────────────────
// Every other part of this loop was built: outreach goes out, replies come in, the cadence halts,
// the outcome is recorded. The one thing missing was answering — the warmest lead in the pipeline
// had to be replied to from the tenant's own inbox, outside the thread, and that answer was never
// recorded. So the transcript ended at "they replied" and the next chase was drafted with no idea
// what the human had already said.
//
// ⚠️ It is NOT a second outreach path. Cold outreach is gated by qualification, approval,
// suppression, do-not-contact and the personal-inbox rule because WE chose the recipient. Here a
// human is answering someone who wrote to them first — so the gates that apply are the ones about
// the RECIPIENT's wishes (opt-out) and the law (postal address in a commercial email), not the ones
// about whether this lead should have been contacted at all. Read the gate block for which is which.
//
// The two actions added above write `sequence_enrolments`, which is a DIFFERENT table with a
// different owner (src/utils/outreach-sequences.ts), and they go through that owner's helpers
// rather than issuing their own UPDATEs. They are here because of a gap users hit immediately:
// the follow-up cadence was entirely automatic with no handle on it anywhere in the product, so
// "where do chaser emails come from?" and "they told me to stop by phone" had no answer and no
// control. A worker that can only be waited on is not a feature the user has.
//
// ── The gap this closes ───────────────────────────────────────────────────────
// Phase 2a shipped the reply path and Phase 2b the sequence engine, both server-side, with NO
// surface that renders a thread. Outreach could be sent, replied to, classified and halted and a
// user could see none of it. That is what this reads back.

import { appendSignature, signatureFromContext } from '../../src/utils/outreach-signature';
import { and, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import {
    aiAssistants, assistantRecords, leadMessages, leadThreads, organisations, sequenceEnrolments, users,
} from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { haltReasonLabel } from '../../src/config/outreach-sequences';
import { leadOutreachPhase } from '../../src/config/lead-outreach-phase';
import { haltEnrolment, previewFollowUps } from '../../src/utils/outreach-sequences';
import { loadOutreachOffer, offerLinkForThread } from '../../src/utils/outreach-offer';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { drainSequenceSends } from './process-sequence-sends';
// The `reply` action's send path. Every one of these is the same helper the two existing send sites
// use — a second copy of the footer, the alias or the suppression check is how the three drift apart.
import { buildThreadReplyEnvelope, recordInboundMessage, recordOutboundMessage } from '../../src/utils/lead-threads';
import { isUsablePostalAddress } from '../../src/config/outreach-footer';
import { checkSuppression } from '../../src/utils/suppression';
import { recordEvent } from '../../src/utils/revenue-ledger';
import { getBlueprintVersion } from '../../src/utils/blueprint-version';
import { getIcpSnapshot } from '../../src/utils/icp-snapshot';
import { sendGmailMessage } from '../../src/utils/gmail';
import { sendOutlookMessage } from '../../src/utils/outlook';
import { IntegrationError } from '../../src/utils/workspace-integrations';
import { withLambda } from '@netlify/aws-lambda-compat';

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/**
 * One page of threads. Threads are far lower-volume than signals, so this is generous.
 *
 * ⚠️ Raised from 40 to 200 when the Conversations tab gained client-side filtering, sorting and
 * grouping. Those controls compare the RENDERED cell across every conversation the client holds —
 * so a small server page silently redefines "filter to Replied" as "filter to Replied among the
 * forty most recent", which is the failure mode where the strip says 3 and the truth is 40. The
 * client drains the cursor to a cap of its own and says so when it hits it; this size just makes
 * that drain one request instead of five.
 */
const PAGE_SIZE = 200;

/** Excerpt length for the list view. Full bodies are only ever pulled by `get`. */
const EXCERPT_CHARS = 180;

/**
 * The deal outcome off a lead record's `data`, or null.
 *
 * ⚠️ Lifts ONE key rather than returning `data` wholesale. The rest of it — the outreach draft,
 * the scoring rationale, the contact provenance — is nothing this screen renders, and this is the
 * response that already has to be careful about what it selects (`reply_token` is never in it).
 *
 * Null is returned for all three of "nothing recorded yet", "no linked record" and "data is not an
 * object", because the screen treats them identically: there is no outcome to show.
 *
 * ⚠️ This is the CURRENT outcome as stamped on the record, which is the latest one — correcting an
 * outcome overwrites `data.dealOutcome` while APPENDING a second row to the revenue ledger. Any
 * aggregate reading the ledger must take the latest terminal event per record itself.
 */
function dealOutcomeOf(data: unknown): Record<string, unknown> | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const outcome = (data as Record<string, unknown>).dealOutcome;
    if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return null;
    return outcome as Record<string, unknown>;
}

/**
 * The lead's running notes off its record `data`, or ''.
 *
 * Lifted for the same reason `dealOutcome` is, and with the same restraint — one key, never the
 * whole blob. The Conversations tab is where a user learns the things notes are FOR ("they rang
 * back", "wrong contact, try the founder"), and until this shipped the only way to write one down
 * was to leave the conversation and find the lead on another tab. lead-generation.ts `add_note`
 * appends; this only reads what it stored, so the two cannot disagree about the format.
 */
function notesOf(data: unknown): string {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
    const notes = (data as Record<string, unknown>).notes;
    return typeof notes === 'string' ? notes : '';
}

/**
 * Has this conversation's lead been erased at the request of the person it named?
 *
 * One key off the same blob, for the same reason as the two above. The screen needs it because an
 * erased thread has NO contact address — that is what erasing it did — and without this the erasure
 * control would read that as "no address held" and offer to erase all over again, on a lead where
 * the work is done and the only true thing left to say is when it happened.
 */
function erasedAtOf(data: unknown): string | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const at = (data as Record<string, unknown>).erasedAt;
    return typeof at === 'string' && at.trim() ? at : null;
}

/**
 * Composite cursor over (updatedAt, id) — the exact ORDER BY below.
 *
 * updatedAt is the right sort key because src/utils/lead-threads.ts stamps it on every message in
 * either direction, so "most recently active" and "most recently updated" are the same thing. An
 * OFFSET would drift as replies land mid-pagination.
 */
function encodeCursor(c: { updatedAt: string; id: number }): string {
    return Buffer.from(`${c.updatedAt}|${c.id}`, 'utf8').toString('base64url');
}
function decodeCursor(raw: unknown): { updatedAt: Date; id: number } | null {
    if (typeof raw !== 'string' || !raw) return null;
    try {
        const [ts, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
        const d = new Date(ts);
        const n = Number(id);
        if (Number.isNaN(d.getTime()) || !Number.isInteger(n)) return null;
        return { updatedAt: d, id: n };
    } catch { return null; }
}

type Db = ReturnType<typeof getDb>;

/** One thread's message rollup — counts, the latest excerpt and the latest reply's classification. */
interface ThreadRollup {
    messageCount: number; inboundCount: number;
    lastExcerpt: string; lastDirection: string | null;
    classification: string | null; sentiment: string | null;
}

/**
 * Per-thread message rollup in ONE query, for `list` and `board`.
 *
 * `left(body, N)` keeps full message bodies out of the response entirely — a page of threads would
 * otherwise ship every word ever exchanged, and both callers only render a one-line preview.
 */
async function loadThreadRollups(db: Db, orgId: number, threadIds: number[]): Promise<Map<number, ThreadRollup>> {
    const rollup = new Map<number, ThreadRollup>();
    if (!threadIds.length) return rollup;
    const msgs = await db
        .select({
            leadThreadId: leadMessages.leadThreadId,
            direction: leadMessages.direction,
            classification: leadMessages.classification,
            sentiment: leadMessages.sentiment,
            occurredAt: leadMessages.occurredAt,
            excerpt: sql<string>`left(${leadMessages.body}, ${EXCERPT_CHARS})`,
        })
        .from(leadMessages)
        .where(and(
            eq(leadMessages.organisationId, orgId),
            inArray(leadMessages.leadThreadId, threadIds),
        ))
        .orderBy(leadMessages.leadThreadId, leadMessages.occurredAt);

    for (const m of msgs) {
        const cur = rollup.get(m.leadThreadId) ?? {
            messageCount: 0, inboundCount: 0, lastExcerpt: '', lastDirection: null,
            classification: null, sentiment: null,
        };
        cur.messageCount += 1;
        if (m.direction === 'inbound') {
            cur.inboundCount += 1;
            // Latest inbound classification wins — it's what the thread means NOW, not what
            // the first reply happened to say.
            cur.classification = m.classification ?? cur.classification;
            cur.sentiment = m.sentiment ?? cur.sentiment;
        }
        // Rows arrive ordered by occurredAt, so the final write is the newest message.
        cur.lastExcerpt = m.excerpt ?? '';
        cur.lastDirection = m.direction;
        rollup.set(m.leadThreadId, cur);
    }
    return rollup;
}

/**
 * Cadence state per thread. sequence_enrolments is unique on lead_thread_id, so this is at most one
 * row each. `lastError` is selected for the outreach phase (a cadence retrying and failing needs
 * attention) and is never returned to the browser as text.
 */
async function loadThreadEnrolments(db: Db, orgId: number, threadIds: number[]) {
    const enrolments = !threadIds.length ? [] : await db
        .select({
            leadThreadId: sequenceEnrolments.leadThreadId,
            state: sequenceEnrolments.state,
            haltReason: sequenceEnrolments.haltReason,
            lastStepSent: sequenceEnrolments.lastStepSent,
            nextSendAt: sequenceEnrolments.nextSendAt,
            lastError: sequenceEnrolments.lastError,
        })
        .from(sequenceEnrolments)
        .where(and(
            eq(sequenceEnrolments.organisationId, orgId),
            inArray(sequenceEnrolments.leadThreadId, threadIds),
        ));
    return new Map(enrolments.map((e) => [e.leadThreadId, e]));
}

/** The `sequence` object both `list` and `board` return. Null when follow-ups never started. */
function sequenceSummary(e: { state: string; haltReason: string | null; lastStepSent: number; nextSendAt: Date | null } | undefined) {
    return e ? {
        state: e.state,
        haltReason: e.haltReason,
        haltReasonLabel: haltReasonLabel(e.haltReason),
        lastStepSent: e.lastStepSent,
        nextSendAt: e.nextSendAt?.toISOString() ?? null,
    } : null;
}

/**
 * Upper bound on rows `board` returns. Same reasoning as the Conversations tab's MAX_THREADS: the
 * staged tab filters client-side, so the whole set has to be there — and past this many the
 * response says `truncated` rather than quietly showing part of it.
 */
const BOARD_MAX = 1000;

/** A thread's four states, in the order a user thinks about them. */
const THREAD_STATES = ['open', 'replied', 'stalled', 'closed'] as const;

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    // userId is used by `reply` alone — lead_messages.edited_by records WHO wrote an answer, which is
    // the only thing that distinguishes a human reply from an agent-drafted one in the transcript.
    const { organisationId: orgId, userId } = ctx;

    let body: {
        action?: string; assistantId?: number; threadId?: number; state?: string; cursor?: string;
        from?: string; to?: string; nextSendAt?: string; replyBody?: string; subject?: string; note?: string;
    };
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

    const action = String(body.action || 'list');
    const assistantId = Number(body.assistantId);

    // IDOR guard — the assistant instance must belong to the caller's org. Every query below is
    // additionally scoped by organisationId, so a thread id from another tenant reads as missing.
    // `onboardingContext` is selected for the `reply` action alone: the mailbox a reply is sent from
    // is the assistant's own setup answer (outreachEmailProvider), exactly as it is for the opener.
    const [assistant] = await db
        .select({ id: aiAssistants.id, name: aiAssistants.name, onboardingContext: aiAssistants.onboardingContext })
        .from(aiAssistants)
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId)))
        .limit(1);
    if (!assistant) return json(404, { error: 'Assistant not found.' });

    try {
        // ── list ──────────────────────────────────────────────────────────────
        if (action === 'list') {
            const cursor = decodeCursor(body.cursor);
            const stateFilter = THREAD_STATES.includes(body.state as typeof THREAD_STATES[number])
                ? String(body.state)
                : null;

            const scope = and(
                eq(leadThreads.organisationId, orgId),
                eq(leadThreads.aiAssistantId, assistantId),
            );

            // Counts are over the WHOLE set, not the filtered page — the state chips have to show
            // what you'd get by clicking them, which a count of the current filter cannot tell you.
            const countRows = await db
                .select({ state: leadThreads.state, n: sql<number>`count(*)::int` })
                .from(leadThreads)
                .where(scope)
                .groupBy(leadThreads.state);

            const counts = { total: 0, open: 0, replied: 0, stalled: 0, closed: 0 } as Record<string, number>;
            for (const r of countRows) {
                counts[r.state] = Number(r.n) || 0;
                counts.total += Number(r.n) || 0;
            }

            const rows = await db
                .select({
                    id: leadThreads.id,
                    state: leadThreads.state,
                    channel: leadThreads.channel,
                    contactEmail: leadThreads.contactEmail,
                    lastOutboundAt: leadThreads.lastOutboundAt,
                    lastInboundAt: leadThreads.lastInboundAt,
                    updatedAt: leadThreads.updatedAt,
                    createdAt: leadThreads.createdAt,
                    assistantRecordId: leadThreads.assistantRecordId,
                    recordTitle: assistantRecords.title,
                    // Same one key as `get` lifts (see dealOutcomeOf) — on the list it answers
                    // "which of these are closed out?" without opening each one, which is the
                    // question that makes a list of conversations navigable at all.
                    recordData: assistantRecords.data,
                })
                .from(leadThreads)
                .leftJoin(assistantRecords, eq(assistantRecords.id, leadThreads.assistantRecordId))
                .where(and(
                    scope,
                    ...(stateFilter ? [eq(leadThreads.state, stateFilter)] : []),
                    // Strictly after (updatedAt, id) in the sort order.
                    ...(cursor ? [or(
                        lt(leadThreads.updatedAt, cursor.updatedAt),
                        and(eq(leadThreads.updatedAt, cursor.updatedAt), lt(leadThreads.id, cursor.id)),
                    )!] : []),
                ))
                .orderBy(desc(leadThreads.updatedAt), desc(leadThreads.id))
                .limit(PAGE_SIZE + 1);

            const page = rows.slice(0, PAGE_SIZE);
            const last = page[page.length - 1];
            const nextCursor = rows.length > PAGE_SIZE && last
                ? encodeCursor({ updatedAt: last.updatedAt.toISOString(), id: last.id })
                : null;

            const threadIds = page.map((t) => t.id);

            const rollup = await loadThreadRollups(db, orgId, threadIds);
            const enrolmentByThread = await loadThreadEnrolments(db, orgId, threadIds);

            return json(200, {
                counts,
                nextCursor,
                threads: page.map((t) => {
                    const r = rollup.get(t.id);
                    const e = enrolmentByThread.get(t.id);
                    return {
                        id: t.id,
                        state: t.state,
                        channel: t.channel,
                        contactEmail: t.contactEmail,
                        // The lead's name. Falls back to the address because a thread opened against
                        // a deleted record still has to be identifiable.
                        title: t.recordTitle || t.contactEmail || `Thread #${t.id}`,
                        assistantRecordId: t.assistantRecordId,
                        dealOutcome: dealOutcomeOf(t.recordData),
                        // The list carries the notes too, so opening a row can offer "Add note"
                        // (and show what is already there) without a second round trip per row.
                        notes: notesOf(t.recordData),
                        messageCount: r?.messageCount ?? 0,
                        inboundCount: r?.inboundCount ?? 0,
                        lastExcerpt: r?.lastExcerpt ?? '',
                        lastDirection: r?.lastDirection ?? null,
                        classification: r?.classification ?? null,
                        sentiment: r?.sentiment ?? null,
                        lastOutboundAt: t.lastOutboundAt?.toISOString() ?? null,
                        lastInboundAt: t.lastInboundAt?.toISOString() ?? null,
                        updatedAt: t.updatedAt.toISOString(),
                        createdAt: t.createdAt.toISOString(),
                        sequence: sequenceSummary(e),
                    };
                }),
            });
        }

        // ── board ─────────────────────────────────────────────────────────────
        // The staged Outreach tab's data: every lead that has been SENT — by the app or marked sent
        // by hand — plus approved leads still waiting for the user to send them, each with its
        // outreach phase from src/config/lead-outreach-phase.ts. docs/lead-outreach-restructure-plan.md.
        //
        // Two sources, because a sent lead does not always have a thread: "Mark outreach sent" mints
        // none (lead-generation.ts), and those leads are exactly the ones the app cannot chase, so
        // leaving them out would hide them. So: this assistant's threads, plus its approved /
        // scheduled lead records that no thread points at.
        //
        // ⚠️ The Review cards (pending_approval) are NOT here — they keep their own source, the
        // assistant-records ?deliverable=1 slice, whose predicate has one home.
        if (action === 'board') {
            const threadRows = await db
                .select({
                    id: leadThreads.id,
                    state: leadThreads.state,
                    channel: leadThreads.channel,
                    contactEmail: leadThreads.contactEmail,
                    lastOutboundAt: leadThreads.lastOutboundAt,
                    lastInboundAt: leadThreads.lastInboundAt,
                    updatedAt: leadThreads.updatedAt,
                    createdAt: leadThreads.createdAt,
                    assistantRecordId: leadThreads.assistantRecordId,
                    recordTitle: assistantRecords.title,
                    recordApprovalStatus: assistantRecords.approvalStatus,
                    recordScheduledFor: assistantRecords.scheduledFor,
                    recordData: assistantRecords.data,
                })
                .from(leadThreads)
                .leftJoin(assistantRecords, eq(assistantRecords.id, leadThreads.assistantRecordId))
                .where(and(
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .orderBy(desc(leadThreads.updatedAt), desc(leadThreads.id))
                .limit(BOARD_MAX + 1);

            // One row per LEAD. A lead re-approved after its first conversation can carry an older
            // thread too; the newest one (first, in this order) is the conversation that is live.
            const seenRecords = new Set<number>();
            const threads = threadRows.filter((t) => {
                if (t.assistantRecordId == null) return true;
                if (seenRecords.has(t.assistantRecordId)) return false;
                seenRecords.add(t.assistantRecordId);
                return true;
            });

            const recordRows = await db
                .select({
                    id: assistantRecords.id,
                    title: assistantRecords.title,
                    approvalStatus: assistantRecords.approvalStatus,
                    scheduledFor: assistantRecords.scheduledFor,
                    data: assistantRecords.data,
                    updatedAt: assistantRecords.updatedAt,
                    createdAt: assistantRecords.createdAt,
                })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistantId),
                    eq(assistantRecords.recordType, 'lead'),
                    inArray(assistantRecords.approvalStatus, ['approved', 'scheduled']),
                ))
                .orderBy(desc(assistantRecords.updatedAt), desc(assistantRecords.id))
                .limit(BOARD_MAX + 1);
            const threadless = recordRows.filter((r) => !seenRecords.has(r.id));

            const threadIds = threads.map((t) => t.id);
            const rollup = await loadThreadRollups(db, orgId, threadIds);
            const enrolmentByThread = await loadThreadEnrolments(db, orgId, threadIds);

            // Lifted one key at a time off the record blob, never the blob itself — same restraint as
            // dealOutcomeOf. These two say how the lead was contacted when there is no thread to ask.
            const sentOf = (data: unknown) => {
                const d = (data && typeof data === 'object' && !Array.isArray(data)) ? data as Record<string, unknown> : {};
                return {
                    outreachSentAt: typeof d.outreachSentAt === 'string' ? d.outreachSentAt : null,
                    outreachSentVia: typeof d.outreachSentVia === 'string' ? d.outreachSentVia : null,
                    // A second approach (Try again later): the browser's rephase reads these.
                    outreachRound: typeof d.outreachRound === 'number' ? d.outreachRound : null,
                    roundStartedAt: typeof d.roundStartedAt === 'string' ? d.roundStartedAt : null,
                };
            };

            const rows = [
                ...threads.map((t) => {
                    const r = rollup.get(t.id);
                    const e = enrolmentByThread.get(t.id);
                    const phase = leadOutreachPhase({
                        approvalStatus: t.recordApprovalStatus,
                        data: t.recordData,
                        threadState: t.state,
                        enrolment: e ?? null,
                        threadCreatedAt: t.createdAt ?? null,
                    });
                    return {
                        key: `t:${t.id}`,
                        threadId: t.id,
                        recordId: t.assistantRecordId,
                        title: t.recordTitle || t.contactEmail || `Thread #${t.id}`,
                        ...phase,
                        approvalStatus: t.recordApprovalStatus ?? null,
                        state: t.state,
                        channel: t.channel,
                        contactEmail: t.contactEmail,
                        ...sentOf(t.recordData),
                        chaseReminderAt: t.recordScheduledFor?.toISOString() ?? null,
                        dealOutcome: dealOutcomeOf(t.recordData),
                        notes: notesOf(t.recordData),
                        messageCount: r?.messageCount ?? 0,
                        inboundCount: r?.inboundCount ?? 0,
                        lastExcerpt: r?.lastExcerpt ?? '',
                        lastDirection: r?.lastDirection ?? null,
                        classification: r?.classification ?? null,
                        sentiment: r?.sentiment ?? null,
                        lastOutboundAt: t.lastOutboundAt?.toISOString() ?? null,
                        lastInboundAt: t.lastInboundAt?.toISOString() ?? null,
                        updatedAt: t.updatedAt.toISOString(),
                        createdAt: t.createdAt.toISOString(),
                        sequence: sequenceSummary(e),
                    };
                }),
                ...threadless.map((rec) => ({
                    key: `r:${rec.id}`,
                    threadId: null,
                    recordId: rec.id,
                    title: rec.title,
                    ...leadOutreachPhase({ approvalStatus: rec.approvalStatus, data: rec.data, threadState: null, enrolment: null }),
                    approvalStatus: rec.approvalStatus,
                    state: null,
                    channel: null,
                    contactEmail: null,
                    ...sentOf(rec.data),
                    chaseReminderAt: rec.scheduledFor?.toISOString() ?? null,
                    dealOutcome: dealOutcomeOf(rec.data),
                    notes: notesOf(rec.data),
                    messageCount: 0,
                    inboundCount: 0,
                    lastExcerpt: '',
                    lastDirection: null,
                    classification: null,
                    sentiment: null,
                    lastOutboundAt: null,
                    lastInboundAt: null,
                    updatedAt: rec.updatedAt.toISOString(),
                    createdAt: rec.createdAt.toISOString(),
                    sequence: null,
                })),
            ].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));

            // Counts over the whole returned set, by phase and by group, so the stage strip and the
            // groups inside each stage are counted by the same function that placed each row.
            const counts: { total: number; needsAttention: number; phases: Record<string, number>; groups: Record<string, number> } = {
                total: rows.length, needsAttention: 0, phases: {}, groups: {},
            };
            for (const row of rows) {
                counts.phases[row.phase] = (counts.phases[row.phase] ?? 0) + 1;
                counts.groups[row.group] = (counts.groups[row.group] ?? 0) + 1;
                if (row.needsAttention) counts.needsAttention += 1;
            }

            // How many follow-ups the plan sends, for "Chaser 2 of 3". Read-only (previewFollowUps
            // provisions nothing); null when it cannot be read, and 0 when chasing is switched off.
            const plan = await previewFollowUps(db, assistantId);

            return json(200, {
                rows,
                counts,
                plan: { steps: plan ? (plan.enabled ? plan.steps.length : 0) : null },
                truncated: threadRows.length > BOARD_MAX || recordRows.length > BOARD_MAX,
            });
        }

        // ── calendar ──────────────────────────────────────────────────────────
        // Every follow-up this assistant is going to SEND in a date window — the Calendar tab's
        // pending-outreach chips.
        //
        // ⚠️ This is a different fact from the chips the calendar already drew. Those come from
        // assistant_records (`approval_status='scheduled'`), and for a lead `scheduled_for` is the
        // CHASE REMINDER: the opening email has already gone out and the date is a prompt for a
        // human. Nothing sends on it. The rows below are the opposite — `next_send_at` IS the
        // worker's queue (process-sequence-sends.ts claims on it), so each one is an email that
        // will actually be delivered on that date unless something stops it.
        //
        // Active enrolments only, and only ones with a date. A halted/completed row has
        // next_send_at NULL by invariant, so the state filter is belt-and-braces against a row
        // that broke it — a terminal enrolment drawn on a calendar is a send that is never coming.
        if (action === 'calendar') {
            const from = body.from ? new Date(String(body.from)) : null;
            const to = body.to ? new Date(String(body.to)) : null;
            if ((from && isNaN(from.getTime())) || (to && isNaN(to.getTime()))) {
                return json(400, { error: 'from/to must be valid dates.' });
            }

            const rows = await db
                .select({
                    enrolmentId: sequenceEnrolments.id,
                    threadId: sequenceEnrolments.leadThreadId,
                    assistantRecordId: sequenceEnrolments.assistantRecordId,
                    contactEmail: sequenceEnrolments.contactEmail,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                    nextSendAt: sequenceEnrolments.nextSendAt,
                    threadState: leadThreads.state,
                    threadContactEmail: leadThreads.contactEmail,
                    recordTitle: assistantRecords.title,
                })
                .from(sequenceEnrolments)
                // ⚠️ INNER join to the thread. The ASSISTANT scope lives there, the same reason
                // nudge/stop join it rather than reading the enrolment alone.
                .innerJoin(leadThreads, eq(leadThreads.id, sequenceEnrolments.leadThreadId))
                .leftJoin(assistantRecords, eq(assistantRecords.id, sequenceEnrolments.assistantRecordId))
                .where(and(
                    eq(sequenceEnrolments.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                    eq(sequenceEnrolments.state, 'active'),
                    sql`${sequenceEnrolments.nextSendAt} IS NOT NULL`,
                    ...(from ? [gte(sequenceEnrolments.nextSendAt, from)] : []),
                    ...(to ? [lte(sequenceEnrolments.nextSendAt, to)] : []),
                ))
                .orderBy(sequenceEnrolments.nextSendAt);

            return json(200, {
                followUps: rows.map((r) => ({
                    enrolmentId: r.enrolmentId,
                    threadId: r.threadId,
                    assistantRecordId: r.assistantRecordId,
                    // Same fallback chain the list action uses: a thread whose record was deleted
                    // still has to be identifiable on the grid.
                    title: r.recordTitle || r.contactEmail || r.threadContactEmail || `Thread #${r.threadId}`,
                    contactEmail: r.contactEmail || r.threadContactEmail,
                    // The step this send WILL be, not the one already sent. The user is looking at
                    // a future email; numbering it by what has gone is off by one on every chip.
                    nextStep: (r.lastStepSent ?? 0) + 1,
                    lastStepSent: r.lastStepSent ?? 0,
                    nextSendAt: r.nextSendAt?.toISOString() ?? null,
                    // The worker refuses to send into a thread that is no longer 'open'. A chip for
                    // one of those is drawn, but drawn as blocked rather than as a pending send.
                    threadState: r.threadState,
                })),
            });
        }

        // ── reschedule_follow_up ──────────────────────────────────────────────
        // Move the next chaser to another moment — the Calendar tab's drag-and-drop.
        //
        // The mirror image of `nudge`, which is the same one-column write pinned to now(). Every
        // safety gate stays exactly where it was: this only says WHEN the worker should next look
        // at this row, and the worker re-checks the reply halt, suppression, do-not-contact, the
        // per-org daily ceiling and the step ceiling when it gets there. Moving a date can
        // therefore never cause a send that would otherwise have been refused.
        //
        // ⚠️ The past is refused server-side, not only in the UI. `next_send_at` is a due-date
        // queue — a date behind now() means "send on the next tick", so accepting one would quietly
        // turn a mis-drop into an immediate cold email. The client shows the same rule as a dialog
        // before it ever gets here; this is what makes the rule true rather than merely displayed.
        if (action === 'reschedule_follow_up') {
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId) || threadId <= 0) {
                return json(400, { error: 'A threadId is required.' });
            }
            const when = body.nextSendAt ? new Date(String(body.nextSendAt)) : null;
            if (!when || isNaN(when.getTime())) {
                return json(400, { error: 'nextSendAt (a valid date) is required.' });
            }
            // A minute of slack, so a drop onto today at a time that has just ticked past is not
            // rejected for being a few seconds old.
            if (when.getTime() < Date.now() - 60_000) {
                return json(400, {
                    error: 'A follow-up email cannot be scheduled in the past.',
                    code: 'PAST_DATE',
                });
            }

            const [row] = await db
                .select({
                    enrolmentId: sequenceEnrolments.id,
                    enrolmentState: sequenceEnrolments.state,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                    threadState: leadThreads.state,
                })
                .from(leadThreads)
                .leftJoin(sequenceEnrolments, eq(sequenceEnrolments.leadThreadId, leadThreads.id))
                .where(and(
                    eq(leadThreads.id, threadId),
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .limit(1);

            if (!row) return json(404, { error: 'Conversation not found.' });
            if (!row.enrolmentId) {
                return json(409, {
                    error: 'There is no follow-up sequence on this conversation.',
                    code: 'NOT_ENROLLED',
                });
            }
            if (row.enrolmentState !== 'active') {
                return json(409, {
                    error: 'Follow-ups on this conversation have stopped, so there is no next one to move.',
                    code: 'NOT_ACTIVE',
                });
            }

            await db.update(sequenceEnrolments)
                .set({ nextSendAt: when, updatedAt: new Date() })
                .where(eq(sequenceEnrolments.id, row.enrolmentId));

            return json(200, {
                ok: true,
                enrolment: {
                    state: row.enrolmentState,
                    lastStepSent: row.lastStepSent ?? 0,
                    nextSendAt: when.toISOString(),
                },
            });
        }

        // ── get ───────────────────────────────────────────────────────────────
        if (action === 'get') {
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId) || threadId <= 0) {
                return json(400, { error: 'A threadId is required.' });
            }

            const [thread] = await db
                .select({
                    id: leadThreads.id,
                    state: leadThreads.state,
                    channel: leadThreads.channel,
                    contactEmail: leadThreads.contactEmail,
                    lastOutboundAt: leadThreads.lastOutboundAt,
                    lastInboundAt: leadThreads.lastInboundAt,
                    createdAt: leadThreads.createdAt,
                    assistantRecordId: leadThreads.assistantRecordId,
                    recordTitle: assistantRecords.title,
                    // For the "Record outcome" control on the thread. Only `dealOutcome` is lifted
                    // out below — the rest of a lead's `data` (the outreach draft, the scoring
                    // rationale, the contact provenance) has no business on this screen, and this
                    // response is already the one that must not leak `reply_token`.
                    recordData: assistantRecords.data,
                })
                .from(leadThreads)
                .leftJoin(assistantRecords, eq(assistantRecords.id, leadThreads.assistantRecordId))
                .where(and(
                    eq(leadThreads.id, threadId),
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .limit(1);
            if (!thread) return json(404, { error: 'Conversation not found.' });

            // replyToken is deliberately NOT selected. It is the inbound alias secret — anyone
            // holding it can post a message into this thread through the Parse endpoint.
            const messages = await db
                .select({
                    id: leadMessages.id,
                    direction: leadMessages.direction,
                    fromEmail: leadMessages.fromEmail,
                    subject: leadMessages.subject,
                    body: leadMessages.body,
                    generatedBody: leadMessages.generatedBody,
                    templateVersion: leadMessages.templateVersion,
                    classification: leadMessages.classification,
                    sentiment: leadMessages.sentiment,
                    objections: leadMessages.objections,
                    occurredAt: leadMessages.occurredAt,
                    editedByName: users.firstName,
                })
                .from(leadMessages)
                .leftJoin(users, eq(users.id, leadMessages.editedBy))
                .where(and(
                    eq(leadMessages.organisationId, orgId),
                    eq(leadMessages.leadThreadId, threadId),
                ))
                .orderBy(leadMessages.occurredAt, leadMessages.id);

            const [enrolment] = await db
                .select({
                    state: sequenceEnrolments.state,
                    haltReason: sequenceEnrolments.haltReason,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                    nextSendAt: sequenceEnrolments.nextSendAt,
                    lastError: sequenceEnrolments.lastError,
                })
                .from(sequenceEnrolments)
                .where(and(
                    eq(sequenceEnrolments.organisationId, orgId),
                    eq(sequenceEnrolments.leadThreadId, threadId),
                ))
                .limit(1);

            // The outreach offer's link for THIS conversation (src/utils/outreach-offer.ts), so the
            // reply composer can put it in when they answer "yes, send it". A gift form's link is
            // signed with this thread, so a sign-up through it is credited here. Never throws.
            const offer = await loadOutreachOffer(db, orgId, assistantId);
            const offerUrl = await offerLinkForThread(db, offer, thread.id, resolveBaseUrl((event.headers || {}) as Record<string, string | undefined>));
            const offerLink = offerUrl && offer.kind !== 'reply'
                ? { url: offerUrl, label: offer.kind === 'gift' ? `Insert the "${offer.giftLabel}" link` : 'Insert your offer link', tracked: offer.kind === 'gift' }
                : null;

            return json(200, {
                offerLink,
                thread: {
                    id: thread.id,
                    state: thread.state,
                    channel: thread.channel,
                    contactEmail: thread.contactEmail,
                    title: thread.recordTitle || thread.contactEmail || `Thread #${thread.id}`,
                    assistantRecordId: thread.assistantRecordId,
                    // How this deal ended, if it has. Drives the "Record outcome" / "Change
                    // outcome" control and the banner above it. Null covers three different
                    // things, all of which mean the same to this screen: nothing recorded yet, no
                    // linked record at all, and a `data` blob that isn't an object.
                    dealOutcome: dealOutcomeOf(thread.recordData),
                    notes: notesOf(thread.recordData),
                    erasedAt: erasedAtOf(thread.recordData),
                    lastOutboundAt: thread.lastOutboundAt?.toISOString() ?? null,
                    lastInboundAt: thread.lastInboundAt?.toISOString() ?? null,
                    createdAt: thread.createdAt.toISOString(),
                },
                messages: messages.map((m) => ({
                    id: m.id,
                    direction: m.direction,
                    fromEmail: m.fromEmail,
                    subject: m.subject,
                    body: m.body,
                    // The mockup's "show changes vs template" diff needs both halves; the flag is
                    // what makes an edited message distinguishable at a glance without shipping a
                    // diff algorithm to the client for every message.
                    edited: !!m.generatedBody && m.generatedBody !== m.body,
                    generatedBody: m.generatedBody,
                    editedByName: m.editedByName,
                    templateVersion: m.templateVersion,
                    classification: m.classification,
                    sentiment: m.sentiment,
                    objections: Array.isArray(m.objections) ? m.objections : [],
                    occurredAt: m.occurredAt.toISOString(),
                })),
                enrolment: enrolment ? {
                    state: enrolment.state,
                    haltReason: enrolment.haltReason,
                    haltReasonLabel: haltReasonLabel(enrolment.haltReason),
                    lastStepSent: enrolment.lastStepSent,
                    nextSendAt: enrolment.nextSendAt?.toISOString() ?? null,
                    lastError: enrolment.lastError,
                } : null,
            });
        }

        // ── nudge / stop_follow_ups ───────────────────────────────────────────
        // Both act on the thread's sequence enrolment, so they share the lookup.
        if (action === 'nudge' || action === 'stop_follow_ups') {
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId) || threadId <= 0) {
                return json(400, { error: 'A threadId is required.' });
            }

            // ⚠️ The thread is joined in rather than the enrolment read on its own. sequence_enrolments
            // carries an organisation_id, but the ASSISTANT scope lives on the thread — without the
            // join, a threadId belonging to another of this org's assistants would be actionable
            // from a page that is not showing it.
            const [row] = await db
                .select({
                    enrolmentId: sequenceEnrolments.id,
                    enrolmentState: sequenceEnrolments.state,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                    assistantRecordId: sequenceEnrolments.assistantRecordId,
                    discoveredLeadId: sequenceEnrolments.discoveredLeadId,
                    threadState: leadThreads.state,
                    contactEmail: leadThreads.contactEmail,
                })
                .from(leadThreads)
                .leftJoin(sequenceEnrolments, eq(sequenceEnrolments.leadThreadId, leadThreads.id))
                .where(and(
                    eq(leadThreads.id, threadId),
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .limit(1);

            if (!row) return json(404, { error: 'Conversation not found.' });
            if (!row.enrolmentId) {
                // No cadence was ever started on this conversation — a lead emailed manually, or one
                // whose enrolment was never created. Saying so beats a generic failure: there is
                // nothing broken and nothing to retry.
                return json(409, {
                    error: 'There is no follow-up sequence on this conversation.',
                    code: 'NOT_ENROLLED',
                });
            }

            const ref = {
                id: row.enrolmentId,
                organisationId: orgId,
                aiAssistantId: assistantId,
                assistantRecordId: row.assistantRecordId ?? null,
                discoveredLeadId: row.discoveredLeadId ?? null,
                lastStepSent: row.lastStepSent ?? 0,
            };

            if (action === 'stop_follow_ups') {
                if (row.enrolmentState !== 'active') {
                    return json(409, { error: 'Follow-ups on this conversation have already stopped.', code: 'NOT_ACTIVE' });
                }
                // 'manual' is the closed vocabulary's own key for "a human stopped it", and
                // haltEnrolment writes the sequence_halted ledger row with actor 'user'. Never
                // invent a reason string here — the CHECK constraint would reject the row and the
                // halt would be lost, leaving an active enrolment that keeps sending.
                const ok = await haltEnrolment(db, ref, 'manual', null);
                if (!ok) return json(502, { error: 'Could not stop the follow-ups — please try again.' });
                return json(200, { ok: true, enrolment: { state: 'halted', haltReason: 'manual', haltReasonLabel: haltReasonLabel('manual'), lastStepSent: ref.lastStepSent, nextSendAt: null } });
            }

            // ── nudge ─────────────────────────────────────────────────────────
            if (row.enrolmentState !== 'active') {
                return json(409, { error: 'Follow-ups on this conversation have stopped, so there is no next one to send.', code: 'NOT_ACTIVE' });
            }
            // The worker refuses to send into a thread that is no longer 'open' (that is Phase 2a's
            // reply detection acting as 2b's stop condition). Checking here too means the user gets
            // the REASON rather than a button that appears to do nothing.
            if (row.threadState !== 'open') {
                return json(409, { error: 'They have already replied — follow-ups stop once a conversation is live.', code: 'NOT_OPEN' });
            }

            // Bring the next step forward. This is the ONLY thing this action changes: every
            // safety gate the cadence has — the claim lease, the per-(thread,step) idempotency
            // check, the reply halt, the suppression check, the per-org daily ceiling and the
            // per-enrolment step ceiling — is enforced by the worker below, on this row, exactly as
            // it would be on a scheduled tick. A "send now" that bypassed those would be a way to
            // email a suppressed domain by clicking twice.
            await db.update(sequenceEnrolments)
                .set({ nextSendAt: new Date(), updatedAt: new Date() })
                .where(eq(sequenceEnrolments.id, row.enrolmentId));

            // Run the worker inline and AWAIT it. An un-awaited trigger is how jobs get stranded in
            // this codebase; and the whole point of the button is that the user finds out what
            // happened while they are still looking at the screen. The drain carries its own wall-
            // clock budget, and anything it does not reach keeps its place for the hourly cron.
            let sent = 0;
            try {
                ({ sent } = await drainSequenceSends());
            } catch (e) {
                // The row is already due, so the cron will still get it. Report the honest
                // "queued, not sent" rather than failing a request whose write succeeded.
                console.warn('[lead-threads] inline sequence drain failed after nudge', e);
            }

            const [after] = await db
                .select({
                    state: sequenceEnrolments.state,
                    haltReason: sequenceEnrolments.haltReason,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                    nextSendAt: sequenceEnrolments.nextSendAt,
                    lastError: sequenceEnrolments.lastError,
                })
                .from(sequenceEnrolments)
                .where(eq(sequenceEnrolments.id, row.enrolmentId))
                .limit(1);

            // `sent` counts the whole drain, not just this enrolment — the honest signal that OUR
            // follow-up went out is that the step counter moved.
            const advanced = (after?.lastStepSent ?? 0) > (row.lastStepSent ?? 0);
            return json(200, {
                ok: true,
                sent: advanced,
                drainSent: sent,
                enrolment: after ? {
                    state: after.state,
                    haltReason: after.haltReason,
                    haltReasonLabel: haltReasonLabel(after.haltReason),
                    lastStepSent: after.lastStepSent,
                    nextSendAt: after.nextSendAt?.toISOString() ?? null,
                    lastError: after.lastError,
                } : null,
            });
        }

        // ── reply ─────────────────────────────────────────────────────────────
        // Answer a prospect in their own thread, from the tenant's connected mailbox.
        //
        // ── Which gates apply, and which deliberately do not ──────────────────
        // APPLIED, because they are about the recipient's wishes and the law:
        //   • checkSuppression — covers lead_opt_outs (address grain, "stop emailing me") AND the
        //     tenant's CRM suppression list. Someone who has asked to be left alone must not receive
        //     a reply either, however warmly it is meant. Fails closed, like every other caller.
        //   • the postal-address gate — this is still a commercial email, so CAN-SPAM/CASL still
        //     want a physical address, and the footer that carries it also carries the opt-out link.
        //
        // NOT applied, deliberately:
        //   • the do-not-contact verdict from qualification. That answers "should we have emailed
        //     this company at all", and it is moot: they wrote to US. Blocking here would mean a
        //     mis-scored prospect who replied could never be answered, which is worse than the
        //     thing the gate protects against — and a genuine "never contact us" is an opt-out,
        //     which IS enforced above.
        //   • the personal-inbox confirmation. It exists because we harvested an address and chose
        //     to write to a named stranger. Here the address is the one they emailed us from.
        //
        // Sending does NOT halt the cadence. A reply from the prospect already did that
        // (recordInboundMessage flips the thread), and on a still-'open' thread a manual message is
        // additive — "Stop follow-ups" is the control for stopping them, and it is right there.
        if (action === 'reply') {
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId) || threadId <= 0) {
                return json(400, { error: 'A threadId is required.' });
            }
            const replyBody = typeof body.replyBody === 'string' ? body.replyBody.trim().slice(0, 8000) : '';
            if (!replyBody) return json(400, { error: 'A reply cannot be empty.' });

            // ⚠️ The thread's alias credential is deliberately NOT selected here — this file must not
            // hold it (tests/lead-threads.test.ts enforces that, and the Reply-To alias plus the
            // unsubscribe link derived from it are why). The envelope is built by the module that owns
            // the table: buildThreadReplyEnvelope in src/utils/lead-threads.ts.
            const [thread] = await db
                .select({
                    id: leadThreads.id,
                    contactEmail: leadThreads.contactEmail,
                    assistantRecordId: leadThreads.assistantRecordId,
                    discoveredLeadId: leadThreads.discoveredLeadId,
                })
                .from(leadThreads)
                .where(and(
                    eq(leadThreads.id, threadId),
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .limit(1);
            if (!thread) return json(404, { error: 'Conversation not found.' });

            const recipient = (thread.contactEmail || '').trim();
            if (!recipient) {
                return json(200, {
                    sent: false, reason: 'no_recipient',
                    message: 'This conversation has no email address on it, so there is nothing to reply to.',
                });
            }

            // The mailbox. Same onboarding answer the opener reads, and the same mapping —
            // 'microsoft' is the stored answer, 'outlook' is the OAuth provider key.
            const onboarding = (assistant.onboardingContext && typeof assistant.onboardingContext === 'object'
                && !Array.isArray(assistant.onboardingContext))
                ? assistant.onboardingContext as Record<string, unknown> : {};
            const provider = typeof onboarding.outreachEmailProvider === 'string' ? onboarding.outreachEmailProvider : '';
            if (provider !== 'google' && provider !== 'microsoft') {
                // Not an error: plenty of tenants chose to send outreach themselves. Hand the text
                // back so the answer is not lost, and say where it has to go.
                return json(200, {
                    sent: false, reason: 'no_provider', to: recipient,
                    message: 'No mailbox is connected to this assistant, so nothing was sent. Copy your reply and send it from your own email — connect a mailbox in Connections to send from here.',
                });
            }

            const suppression = await checkSuppression(db, orgId, recipient);
            if (suppression.suppressed) {
                // ⚠️ Three different refusals, three different sentences. Telling somebody their
                // own suppression list blocked a send that was actually stopped by the recipient
                // unsubscribing sends them to look in the wrong place — and the difference is the
                // one thing they can act on.
                const message = suppression.unknown
                    ? 'Nothing was sent: we could not check your lists just now. Try again in a moment.'
                    : suppression.retryAfter
                        ? `Nothing was sent: this person asked for no emails until ${suppression.retryAfter.toISOString().slice(0, 10)}. The cadence resumes on its own after that.`
                        : suppression.source === 'audience'
                            ? 'Nothing was sent: this person unsubscribed from your emails, so no assistant may contact them.'
                            : 'Nothing was sent: this address has asked not to be contacted, or is on your suppression list.';
                return json(200, {
                    sent: false,
                    reason: suppression.unknown ? 'suppression_check_failed'
                        : suppression.retryAfter ? 'paused'
                        : suppression.source === 'audience' ? 'unsubscribed' : 'suppressed',
                    to: recipient,
                    message,
                });
            }

            const [orgRow] = await db
                .select({ name: organisations.name, postalAddress: organisations.outreachPostalAddress })
                .from(organisations)
                .where(eq(organisations.id, orgId))
                .limit(1);
            if (!isUsablePostalAddress(orgRow?.postalAddress)) {
                return json(200, {
                    sent: false, reason: 'no_postal_address', to: recipient,
                    message: 'Nothing was sent: add your business postal address in Business Information first — anti-spam law requires one in every outreach email.',
                });
            }

            // Subject. Threading is what makes this land as part of the same conversation in the
            // prospect's client, so it is derived from the last message rather than written fresh.
            //
            // ⚠️ Existing Re:/Fwd: prefixes are stripped before one is added. Left alone, a
            // three-turn conversation reads "Re: Re: Re: Quick note for Harbour View" — and the
            // opener's subject is already the weakest line in the thread ([[outreach-subject-four-seams]]).
            const [lastMessage] = await db
                .select({ subject: leadMessages.subject })
                .from(leadMessages)
                .where(and(eq(leadMessages.organisationId, orgId), eq(leadMessages.leadThreadId, threadId)))
                .orderBy(desc(leadMessages.occurredAt), desc(leadMessages.id))
                .limit(1);
            const typedSubject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 300) : '';
            const base = (typedSubject || lastMessage?.subject || `Your enquiry`).replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim();
            const subject = typedSubject && /^\s*re\s*:/i.test(typedSubject) ? typedSubject : `Re: ${base}`;

            // The finished envelope: recipient, threaded subject, footered wire copy, the Reply-To
            // alias so their answer comes back into THIS thread rather than into the tenant's inbox
            // where nothing would record it, and the one-click unsubscribe header.
            const outgoing = await buildThreadReplyEnvelope(db, threadId, {
                organisationId: orgId,
                aiAssistantId: assistantId,
                subject,
                // A reply typed in the Conversations tab carries the same signature as the first email.
                body: appendSignature(replyBody, signatureFromContext(assistant.onboardingContext)),
                senderName: orgRow?.name ?? assistant.name ?? '',
                postalAddress: orgRow?.postalAddress,
            });
            if (!outgoing) {
                // The gates above already proved the thread and its address exist, so this is a real
                // failure rather than a state — a database error inside the owner module, which logs it.
                return json(502, { error: 'Could not prepare that reply — please try again.' });
            }

            try {
                if (provider === 'microsoft') await sendOutlookMessage(db, orgId, outgoing);
                else await sendGmailMessage(db, orgId, outgoing);
            } catch (e) {
                if (e instanceof IntegrationError) {
                    return json(200, {
                        sent: false, reason: 'not_connected', to: recipient,
                        message: 'Nothing was sent: the mailbox connection needs reauthorising. Reconnect it in Connections, then send again.',
                    });
                }
                throw e;
            }

            // Past here the email has gone. Bookkeeping only — none of it may surface as a failure.
            //
            // `generatedBody: null` on purpose: the transcript's `edited` flag means "a human changed
            // the agent's draft", and there was no draft. `editedBy` still records the author, which
            // is what makes "Sent by you" distinguishable from "Sent by your assistant" in the thread.
            await recordOutboundMessage(db, threadId, {
                organisationId: orgId,
                fromEmail: null,
                subject,
                body: replyBody,
                generatedBody: null,
                editedBy: userId ?? null,
            });

            // ⚠️ `manual_reply_sent`, NOT `outreach_sent`. Reply rate is replies ÷ leads emailed, and
            // "leads emailed" means leads WE chose to approach — counting a human's answer as
            // outreach would let a tenant improve their own reply rate by replying, and would file a
            // human's words in the Activity feed as something the assistant did.
            // Both attribution keys are supplied, like every other emit site (plan §7.2): the ICP
            // snapshot resolves through the lead's own campaign, so a human reply is segmented by the
            // targeting that found the prospect rather than by today's onboarding answers.
            // tests/icp-snapshot.test.ts scans for exactly this and fails a call site that omits either.
            await recordEvent(db, 'manual_reply_sent', {
                organisationId: orgId,
                aiAssistantId: assistantId,
                assistantRecordId: thread.assistantRecordId,
                discoveredLeadId: thread.discoveredLeadId,
                actor: 'user',
                actorUserId: userId,
                blueprintVersion: await getBlueprintVersion(db, assistantId),
                icpSnapshot: await getIcpSnapshot(db, {
                    discoveredLeadId: thread.discoveredLeadId,
                    aiAssistantId: assistantId,
                }),
                payload: { threadId, provider, chars: replyBody.length },
            });

            return json(200, {
                sent: true, to: recipient, subject,
                message: `Sent to ${recipient}. Their answer will land back in this conversation.`,
            });
        }

        // ── record_direct_reply ───────────────────────────────────────────────
        // The blind spot in the reply loop, and the only one that keeps SENDING.
        //
        // Outreach goes out from the tenant's own mailbox with Reply-To set to the thread's alias, so
        // a prospect who presses Reply lands back in the product. But Reply-To is a request, not a
        // guarantee: Reply-All, a forwarded thread, a phone call followed by an email, or a client
        // that simply favours the From header all put the answer in the TENANT's inbox instead. We
        // never see it. Nothing reads their mailbox — that would need a mail-scope OAuth consent this
        // product does not ask for, and reading a user's whole inbox to catch this is a wildly
        // disproportionate remedy.
        //
        // ⚠️ The damage is not that the reply is missing from the transcript. It is that the thread
        // stays 'open', so the cadence believes nobody answered and keeps chasing someone who did —
        // which the sequence worker's own comments call the single most damaging thing this system
        // can do. This action is the human closing that loop in one press.
        //
        // Deliberately NOT a notification and NOT an email: nothing is sent here. It records what the
        // user already knows, and everything downstream (halt, state, ledger) follows from that.
        if (action === 'record_direct_reply') {
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId) || threadId <= 0) {
                return json(400, { error: 'A threadId is required.' });
            }

            const [row] = await db
                .select({
                    id: leadThreads.id,
                    state: leadThreads.state,
                    contactEmail: leadThreads.contactEmail,
                    assistantRecordId: leadThreads.assistantRecordId,
                    discoveredLeadId: leadThreads.discoveredLeadId,
                    enrolmentId: sequenceEnrolments.id,
                    enrolmentState: sequenceEnrolments.state,
                    lastStepSent: sequenceEnrolments.lastStepSent,
                })
                .from(leadThreads)
                .leftJoin(sequenceEnrolments, eq(sequenceEnrolments.leadThreadId, leadThreads.id))
                .where(and(
                    eq(leadThreads.id, threadId),
                    eq(leadThreads.organisationId, orgId),
                    eq(leadThreads.aiAssistantId, assistantId),
                ))
                .limit(1);
            if (!row) return json(404, { error: 'Conversation not found.' });

            // ⚠️ Stop the cadence FIRST. Everything else here is bookkeeping; this is the part that
            // prevents another email going to someone who has already answered, and it must not be
            // skipped because a later step failed.
            let halted = false;
            if (row.enrolmentId && row.enrolmentState === 'active') {
                halted = await haltEnrolment(db, {
                    id: row.enrolmentId,
                    organisationId: orgId,
                    aiAssistantId: assistantId,
                    assistantRecordId: row.assistantRecordId ?? null,
                    discoveredLeadId: row.discoveredLeadId ?? null,
                    lastStepSent: row.lastStepSent ?? 0,
                }, 'replied', 'replied directly to the sender, recorded by hand');
            }

            // Put it in the transcript. `recordInboundMessage` is the owner's writer and it also flips
            // the thread to 'replied', which is what every other surface reads — the Conversations
            // filter, the cadence's own pre-send check, and the reply-rate aggregate.
            //
            // The body is NOT NULL, and what goes in it must never be mistaken for the prospect's
            // words. If the user pasted what they said, that is stored as-is; if not, the row says
            // plainly that the text was not copied in.
            const note = typeof body.note === 'string' ? body.note.trim().slice(0, 8000) : '';
            const messageId = await recordInboundMessage(db, threadId, {
                organisationId: orgId,
                fromEmail: row.contactEmail ?? null,
                subject: 'Replied directly (recorded by hand)',
                body: note || '(They replied to your own email address rather than the tracked one, so we '
                    + 'never received it. Recorded here so follow-ups stop; the text was not copied in.)',
            });

            // Counted as a reply, because it IS one — a reply rate that ignored these would understate
            // engagement and make the outreach copy look worse than it is. actor 'user' and
            // source 'direct_to_sender' are what separate it from one the system actually received;
            // inbound-email.ts writes the same event with actor 'system'.
            await recordEvent(db, 'reply_received', {
                organisationId: orgId,
                aiAssistantId: assistantId,
                assistantRecordId: row.assistantRecordId,
                discoveredLeadId: row.discoveredLeadId,
                actor: 'user',
                actorUserId: userId,
                blueprintVersion: await getBlueprintVersion(db, assistantId),
                icpSnapshot: await getIcpSnapshot(db, {
                    discoveredLeadId: row.discoveredLeadId,
                    aiAssistantId: assistantId,
                }),
                payload: { threadId, messageId, source: 'direct_to_sender', hadText: !!note, sequencesHalted: halted ? 1 : 0 },
            });

            return json(200, {
                ok: true,
                halted,
                message: halted
                    ? 'Recorded. Follow-up emails to them have stopped.'
                    : 'Recorded. No follow-ups were running on this conversation.',
            });
        }

        return json(400, { error: `Unknown action "${action}".` });
    } catch (err) {
        // lead_threads / lead_messages arrive with db/lead-threads.sql and sequence_enrolments with
        // db/outreach-sequences.sql — both MANUAL applies. On an un-migrated environment say so
        // plainly; a generic 502 sends you looking for a bug that isn't there.
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('does not exist') && (msg.includes('column') || msg.includes('relation'))) {
            console.error('[lead-threads] schema not migrated — apply db/lead-threads.sql + db/outreach-sequences.sql', err);
            return json(503, { error: 'Conversations are not set up on this environment yet.', code: 'MIGRATION_PENDING' });
        }
        // postgres-js wraps the real failure — "Failed query" alone tells you nothing, read `cause`.
        const pg = err as { code?: string; constraint_name?: string; cause?: unknown };
        console.error('[lead-threads]', { action, orgId, assistantId, pgCode: pg?.code, cause: pg?.cause }, err);
        return json(502, { error: 'Conversations are having trouble right now — please try again.' });
    }
});
