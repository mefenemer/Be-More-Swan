// src/utils/lead-send-queue.ts
// The daily first-email cap and the queue behind it (Leads board Phase 1b, db/z-lead-send-queue.sql).
//
// - firstEmailCap(): how many first emails this workspace has sent today (its own local day) and
//   how many it may still send. Counted from the leads themselves: a first email WE sent stamps
//   data.outreachSentAt + data.outreachSentVia 'google' | 'microsoft' (lead-generation send_outreach);
//   "Mark as sent" stamps 'manual' and is not counted, and replies / follow-ups never touch it.
// - queueFirstEmail(): a lead over the cap waits in lead_send_queue and is stamped
//   data.outreachQueuedAt, which puts it in Emailed › Waiting to send on the board.
// - releaseQueuedLeads(): a waiting lead taken out of the queue (stopped, skipped) goes back to
//   To approve with nothing sent.

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { bookingSettings, leadSendQueue } from '../../db/schema';
import { MAX_FIRST_EMAILS_PER_ORG_PER_DAY } from '../config/outreach-sequences';
import { nextWindowOpen, sendWindow } from '../config/lead-send-schedule';
import { safeTimeZone } from './mentor-morning';

type Db = ReturnType<typeof getDb>;

/**
 * SQL: when this lead's CURRENT approach began — data.roundStartedAt for a second approach ("Try
 * again later"), else the beginning of time. A thread created before it is an earlier round's, so
 * it never means "emailed in this round". `alias` is the assistant_records alias in the query.
 * Naive UTC, to compare with lead_threads.created_at (TIMESTAMP).
 */
export function roundStartSql(alias: 'r') {
    const col = sql.raw(`${alias}.data->>'roundStartedAt'`);
    return sql`COALESCE(CASE WHEN pg_input_is_valid(${col}, 'timestamptz') THEN (${col})::timestamptz AT TIME ZONE 'UTC' END, '-infinity'::timestamp)`;
}

/** The workspace's time zone (Opening hours & bookings), Europe/London when unset. */
export async function workspaceTimeZone(db: Db, orgId: number): Promise<string> {
    try {
        const [row] = await db.select({ tz: bookingSettings.timezone }).from(bookingSettings)
            .where(eq(bookingSettings.organisationId, orgId)).limit(1);
        return safeTimeZone(row?.tz);
    } catch {
        return safeTimeZone(null);
    }
}

export interface FirstEmailCap {
    timeZone: string;
    sentToday: number;
    remaining: number;
    /** The local day's send window right now. */
    window: ReturnType<typeof sendWindow>;
}

/** Today's first-email count and what is left. Fails CLOSED: an unreadable count means no room. */
export async function firstEmailCap(db: Db, orgId: number, now: Date = new Date()): Promise<FirstEmailCap> {
    const timeZone = await workspaceTimeZone(db, orgId);
    const window = sendWindow(now, timeZone);
    let sentToday = MAX_FIRST_EMAILS_PER_ORG_PER_DAY;
    try {
        // ISO strings compare correctly as text (new Date().toISOString() is always UTC 'Z').
        const rows = await db.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM assistant_records
             WHERE organisation_id = ${orgId} AND record_type = 'lead'
               AND data->>'outreachSentVia' IN ('google', 'microsoft')
               AND data->>'outreachSentAt' >= ${window.dayStart.toISOString()}`);
        sentToday = Number(rows[0]?.n ?? 0);
    } catch (err) {
        console.warn('[lead-send-queue] first-email count failed; treating the cap as reached:', err);
    }
    return { timeZone, sentToday, remaining: Math.max(0, MAX_FIRST_EMAILS_PER_ORG_PER_DAY - sentToday), window };
}

/**
 * Put a lead in the queue (idempotent: a lead already waiting stays as it is) and stamp it as waiting.
 * Returns when it can next go out.
 */
export async function queueFirstEmail(db: Db, input: {
    organisationId: number; aiAssistantId: number; assistantRecordId: number; userId: number | null; jobId?: number | null;
    timeZone?: string; now?: Date; confirmPersonal?: boolean;
}): Promise<{ sendsFrom: Date }> {
    const now = input.now ?? new Date();
    const timeZone = input.timeZone ?? await workspaceTimeZone(db, input.organisationId);
    const sendsFrom = nextWindowOpen(now, timeZone);
    await db.insert(leadSendQueue).values({
        organisationId: input.organisationId,
        aiAssistantId: input.aiAssistantId,
        assistantRecordId: input.assistantRecordId,
        jobId: input.jobId ?? null,
        createdBy: input.userId,
        confirmPersonal: input.confirmPersonal === true,
        nextAttemptAt: sendsFrom,
    }).onConflictDoNothing();
    await db.execute(sql`
        UPDATE assistant_records
           SET data = jsonb_set(coalesce(data, '{}'::jsonb), '{outreachQueuedAt}', to_jsonb(${now.toISOString()}::text)),
               updated_at = now()
         WHERE id = ${input.assistantRecordId} AND organisation_id = ${input.organisationId}`);
    return { sendsFrom };
}

/** Mark any waiting queue row for this lead as sent (it went out another way — a direct send). */
export async function markQueuedSent(db: Db, orgId: number, recordId: number): Promise<void> {
    try {
        await db.update(leadSendQueue)
            .set({ status: 'sent', sentAt: new Date(), updatedAt: new Date(), leaseUntil: null })
            .where(and(eq(leadSendQueue.organisationId, orgId), eq(leadSendQueue.assistantRecordId, recordId),
                inArray(leadSendQueue.status, ['queued', 'sending'])));
    } catch (err) {
        console.warn('[lead-send-queue] markQueuedSent failed:', err);
    }
}

/**
 * Leads leaving the queue unsent go back to To approve: approval reset to pending, the waiting stamp
 * cleared. Only leads that were not sent meanwhile (no outreachSentAt) are touched.
 */
export async function releaseQueuedLeads(db: Db, orgId: number, recordIds: number[]): Promise<void> {
    if (!recordIds.length) return;
    for (let i = 0; i < recordIds.length; i += 500) {
        const slice = recordIds.slice(i, i + 500);
        await db.execute(sql`
            UPDATE assistant_records
               SET data = (coalesce(data, '{}'::jsonb) - 'outreachQueuedAt'),
                   approval_status = CASE WHEN approval_status = 'approved' THEN 'pending_approval' ELSE approval_status END,
                   updated_at = now()
             WHERE organisation_id = ${orgId}
               AND id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})
               AND NULLIF(data->>'outreachSentAt', '') IS NULL`);
    }
}

/** A lead given an outcome (Won / Lost / Not a fit) leaves the queue; its outcome now decides where it sits. */
export async function cancelQueuedForOutcome(db: Db, orgId: number, recordId: number): Promise<void> {
    try {
        const rows = await db.update(leadSendQueue)
            .set({ status: 'cancelled', reason: 'has_outcome', updatedAt: new Date(), leaseUntil: null })
            .where(and(eq(leadSendQueue.organisationId, orgId), eq(leadSendQueue.assistantRecordId, recordId),
                eq(leadSendQueue.status, 'queued')))
            .returning({ id: leadSendQueue.id });
        if (rows.length) {
            await db.execute(sql`UPDATE assistant_records SET data = coalesce(data, '{}'::jsonb) - 'outreachQueuedAt'
                                  WHERE id = ${recordId} AND organisation_id = ${orgId}`);
        }
    } catch (err) {
        // The worker re-checks the outcome before every send, so a failure here never sends.
        console.warn('[lead-send-queue] cancelQueuedForOutcome failed:', err);
    }
}

/** One waiting lead out of the queue and back to To approve (the board's "Don’t send it"). */
export async function cancelQueuedLead(db: Db, orgId: number, recordId: number): Promise<boolean> {
    const rows = await db.update(leadSendQueue)
        .set({ status: 'cancelled', updatedAt: new Date(), leaseUntil: null })
        .where(and(eq(leadSendQueue.organisationId, orgId), eq(leadSendQueue.assistantRecordId, recordId),
            eq(leadSendQueue.status, 'queued')))
        .returning({ id: leadSendQueue.id });
    // Only a lead actually taken out of the queue goes back: one mid-send ('sending') is left alone.
    if (rows.length) await releaseQueuedLeads(db, orgId, [recordId]);
    return rows.length > 0;
}

