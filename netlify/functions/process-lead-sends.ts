// netlify/functions/process-lead-sends.ts
// The background first-email sender (Leads board Phase 1b, docs/lead-board-plan.md §4 decision 6).
//
// Sends what waits in lead_send_queue (db/z-lead-send-queue.sql): the leads of a background
// "Approve & send" run, and any single send that hit the day's cap of
// MAX_FIRST_EMAILS_PER_ORG_PER_DAY first emails. Every 10 minutes; staging drives it through
// run-lead-sends.ts (branch deploys never fire native crons).
//
// ⚠️ It never sends an email itself. Each lead goes through lead-generation's own `send_outreach`,
// IN-PROCESS (leadGenerationAction), as the person who approved it — so do-not-contact,
// suppression, the named-inbox gate, the postal address, the task allowance and the daily cap all
// apply at send time, from the one place they are written. `fromQueue` makes the cap answer
// 'daily_cap' (wait) instead of queueing the lead a second time.
//
// Pacing (src/config/lead-send-schedule.ts): working days, 09:00–17:00 in the workspace's time zone,
// the day's remaining budget spread over the ticks left — never 50 at 9am.
//
// Outcomes per lead:
//   sent                         → row 'sent', job.sent + 1
//   daily_cap                    → back to 'queued' for the next working day
//   a workspace-wide problem     → the RUN pauses (inbox disconnected, no postal address, task
//     (STOP_REASONS)               allowance): nothing else would send either. The user resumes it.
//   suppression_check_failed / an error → retried later (3 tries, then skipped)
//   any other refusal            → row 'skipped', the lead back in To approve, job.skipped + 1
//
// Claims rows with a 5-minute lease (FOR UPDATE SKIP LOCKED), so overlapping ticks never send a lead
// twice; the queue's partial unique index means a lead waits at most once.

import { withLambda } from '@netlify/aws-lambda-compat';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { leadGenerationAction } from './lead-generation';
import { firstEmailCap, releaseQueuedLeads } from '../../src/utils/lead-send-queue';
import { nextWindowOpen, sendsThisTick } from '../../src/config/lead-send-schedule';
import { requireOrgMembership } from '../../src/utils/tenant';
import { canAccessAssistant } from '../../src/utils/assistant-access';
import { createNotification } from '../../src/utils/notify';

type Db = ReturnType<typeof getDb>;

/** Wall-clock budget per tick, under the scheduled function's limit. */
const BUDGET_MS = 20_000;
const LEASE_MINUTES = 5;
const MAX_ATTEMPTS = 3;

/** Refusals that would refuse every lead in the workspace: the run pauses until the user fixes it. */
export const STOP_REASONS: Record<string, string> = {
    no_provider: 'No sending inbox is connected.',
    not_connected: 'Your sending inbox is disconnected.',
    no_postal_address: 'Your business postal address is missing (anti-spam law requires one).',
    task_limit: 'This month’s task allowance is used up.',
    approver_left: 'The person who approved these emails can no longer use this assistant.',
};
/** Refusals worth trying again later rather than skipping the lead. */
const RETRY_REASONS = new Set(['suppression_check_failed']);

export interface LeadSendResult { orgs: number; claimed: number; sent: number; skipped: number; waiting: number; paused: number; finished: number }

type ClaimedRow = {
    id: number; organisation_id: number; ai_assistant_id: number; assistant_record_id: number;
    job_id: number | null; created_by: number | null; age_s: number; attempts: number;
};

export async function drainLeadSends(now: Date = new Date(), db: Db = getDb()): Promise<LeadSendResult> {
    const started = Date.now();
    const result: LeadSendResult = { orgs: 0, claimed: 0, sent: 0, skipped: 0, waiting: 0, paused: 0, finished: 0 };

    // A crashed tick's claims go back to the queue once their lease runs out.
    await db.execute(sql`UPDATE lead_send_queue SET status = 'queued', lease_until = NULL, updated_at = now()
                          WHERE status = 'sending' AND lease_until < now()`);

    const orgRows = await db.execute<{ organisation_id: number }>(sql`
        SELECT DISTINCT q.organisation_id FROM lead_send_queue q
          LEFT JOIN lead_send_jobs j ON j.id = q.job_id
         WHERE q.status = 'queued' AND q.next_attempt_at <= now()
           AND (q.job_id IS NULL OR j.status = 'running')
         LIMIT 200`);

    for (const { organisation_id: orgId } of orgRows) {
        if (Date.now() - started > BUDGET_MS) break;
        result.orgs += 1;
        const cap = await firstEmailCap(db, Number(orgId), now);
        if (!cap.window.open) continue;   // outside working hours: the rows stay due for the next window
        if (cap.remaining <= 0) {
            // The day's budget is spent: everything due waits for the next working day's window.
            await db.execute(sql`UPDATE lead_send_queue SET next_attempt_at = ${nextWindowOpen(now, cap.timeZone).toISOString()}, updated_at = now()
                                  WHERE organisation_id = ${orgId} AND status = 'queued' AND next_attempt_at <= now()`);
            continue;
        }
        const n = sendsThisTick(cap.remaining, cap.window.minutesLeft);
        const claimed = await db.execute<ClaimedRow>(sql`
            UPDATE lead_send_queue SET status = 'sending', attempts = attempts + 1, updated_at = now(),
                   lease_until = now() + make_interval(mins => ${LEASE_MINUTES})
             WHERE id IN (
                SELECT q.id FROM lead_send_queue q
                  LEFT JOIN lead_send_jobs j ON j.id = q.job_id
                 WHERE q.organisation_id = ${orgId} AND q.status = 'queued' AND q.next_attempt_at <= now()
                   AND (q.job_id IS NULL OR j.status = 'running')
                 ORDER BY q.next_attempt_at, q.id
                 LIMIT ${n}
                 FOR UPDATE OF q SKIP LOCKED)
            RETURNING id, organisation_id, ai_assistant_id, assistant_record_id, job_id, created_by, extract(epoch FROM now() - created_at)::int AS age_s, attempts`);
        result.claimed += claimed.length;
        for (const row of claimed) {
            if (Date.now() - started > BUDGET_MS) {
                await requeue(db, row.id, now);   // out of time: hand it straight back
                continue;
            }
            const outcome = await sendQueued(db, row, now);
            if (outcome !== 'other') result[outcome] += 1;
            if (outcome === 'paused' || outcome === 'waiting') break;   // nothing else in this workspace would go now
        }
    }

    result.finished = await finishJobs(db);
    return result;
}

async function requeue(db: Db, id: number, at: Date) {
    await db.execute(sql`UPDATE lead_send_queue SET status = 'queued', lease_until = NULL, next_attempt_at = ${at.toISOString()}, updated_at = now() WHERE id = ${id}`);
}

async function skip(db: Db, row: ClaimedRow, reason: string, detail: string | null, release = true) {
    await db.execute(sql`UPDATE lead_send_queue SET status = 'skipped', reason = ${reason}, detail = ${detail}, lease_until = NULL, updated_at = now() WHERE id = ${row.id}`);
    if (row.job_id) await db.execute(sql`UPDATE lead_send_jobs SET skipped = skipped + 1, updated_at = now() WHERE id = ${row.job_id}`);
    if (release) await releaseQueuedLeads(db, row.organisation_id, [row.assistant_record_id]);
}

async function pauseJob(db: Db, row: ClaimedRow, reason: string, detail: string | null) {
    if (!row.job_id) return;
    const paused = await db.execute<{ id: number; created_by: number | null; ai_assistant_id: number }>(sql`
        UPDATE lead_send_jobs SET status = 'paused', pause_reason = ${reason}, pause_detail = ${detail}, updated_at = now()
         WHERE id = ${row.job_id} AND status = 'running'
        RETURNING id, created_by, ai_assistant_id`);
    const job = paused[0];
    if (!job?.created_by) return;   // already paused (notified then), or nobody to tell
    const [a] = await db.execute<{ name: string | null }>(sql`SELECT name FROM ai_assistants WHERE id = ${job.ai_assistant_id}`);
    await createNotification(db, 'lead_send_job_paused', {
        userId: Number(job.created_by),
        category: 'suggested_action',
        context: { assistant: { name: a?.name || 'Your Lead Generator' }, job: { reason: STOP_REASONS[reason] || detail || 'Something needs your attention.' } },
        metadata: { assistantId: job.ai_assistant_id, jobId: job.id, reason },
    });
}

/** One queued lead through send_outreach. Returns which counter it lands in. */
async function sendQueued(db: Db, row: ClaimedRow, now: Date): Promise<'sent' | 'skipped' | 'waiting' | 'paused' | 'other'> {
    const [rec] = await db.execute<{ approval_status: string; sent_at: string | null; has_thread: boolean }>(sql`
        SELECT r.approval_status, NULLIF(r.data->>'outreachSentAt', '') AS sent_at,
               EXISTS (SELECT 1 FROM lead_threads t WHERE t.assistant_record_id = r.id AND t.organisation_id = r.organisation_id) AS has_thread
          FROM assistant_records r
         WHERE r.id = ${row.assistant_record_id} AND r.organisation_id = ${row.organisation_id} AND r.record_type = 'lead'`);
    if (!rec) {
        await db.execute(sql`UPDATE lead_send_queue SET status = 'cancelled', reason = 'gone', lease_until = NULL, updated_at = now() WHERE id = ${row.id}`);
        return 'other';
    }
    // Sent another way meanwhile (a direct send, "Mark as sent"): never a second first email.
    if (rec.sent_at || rec.has_thread) {
        await db.execute(sql`UPDATE lead_send_queue SET status = 'cancelled', reason = 'already_sent', lease_until = NULL, updated_at = now() WHERE id = ${row.id}`);
        await db.execute(sql`UPDATE assistant_records SET data = data - 'outreachQueuedAt' WHERE id = ${row.assistant_record_id} AND organisation_id = ${row.organisation_id}`);
        return 'other';
    }
    if (rec.approval_status !== 'approved') {
        // A background run is approved by the browser right after it starts; give that a moment.
        if (rec.approval_status === 'pending_approval' && Number(row.age_s) < 2 * 3600) {
            await requeue(db, row.id, new Date(now.getTime() + 15 * 60_000));
            return 'other';
        }
        await skip(db, row, 'not_approved', null);
        return 'skipped';
    }

    // Send as the approver, and only while they may still use this assistant.
    const userId = row.created_by ? Number(row.created_by) : null;
    const member = userId ? await requireOrgMembership(db, userId, row.organisation_id) : null;
    if (!userId || !member || !canAccessAssistant(member.assistantIds ?? null, row.ai_assistant_id)) {
        if (row.job_id) {
            await requeue(db, row.id, new Date(now.getTime() + 60 * 60_000));
            await pauseJob(db, row, 'approver_left', null);
            return 'paused';
        }
        await skip(db, row, 'approver_left', null);
        return 'skipped';
    }

    let status = 500;
    let r: Record<string, unknown> = {};
    try {
        const res = await leadGenerationAction(db, { organisationId: row.organisation_id, userId }, {
            body: JSON.stringify({ action: 'send_outreach', assistantId: row.ai_assistant_id, recordId: row.assistant_record_id, fromQueue: true }),
            headers: {},
        });
        status = Number(res?.statusCode ?? 500);
        try { r = JSON.parse(String(res?.body ?? '{}')); } catch { r = {}; }
    } catch (err) {
        console.error(`[process-lead-sends] send failed for record ${row.assistant_record_id}:`, err);
    }

    if (status === 200 && r.sent === true) {
        // send_outreach already marked the queue row sent (markQueuedSent); count it on the run.
        if (row.job_id) await db.execute(sql`UPDATE lead_send_jobs SET sent = sent + 1, updated_at = now() WHERE id = ${row.job_id}`);
        return 'sent';
    }
    const reason = typeof r.reason === 'string' ? r.reason : null;
    const detail = typeof r.detail === 'string' ? r.detail : null;
    if (status === 200 && reason === 'daily_cap') {
        const cap = await firstEmailCap(db, row.organisation_id, now);
        await db.execute(sql`UPDATE lead_send_queue SET status = 'queued', lease_until = NULL, attempts = greatest(attempts - 1, 0),
                              next_attempt_at = ${nextWindowOpen(now, cap.timeZone).toISOString()}, updated_at = now() WHERE id = ${row.id}`);
        return 'waiting';
    }
    if (status === 200 && reason && STOP_REASONS[reason]) {
        await requeue(db, row.id, new Date(now.getTime() + 60 * 60_000));
        if (row.job_id) { await pauseJob(db, row, reason, detail); return 'paused'; }
        return 'waiting';
    }
    if ((status === 200 && reason && RETRY_REASONS.has(reason)) || status !== 200) {
        if (row.attempts >= MAX_ATTEMPTS) { await skip(db, row, reason || 'error', detail); return 'skipped'; }
        await requeue(db, row.id, new Date(now.getTime() + 30 * 60_000));
        return 'other';
    }
    // A refusal about THIS lead (do not contact, suppressed, named inbox unconfirmed, no address…):
    // it goes back to To approve, where the user can see why and decide.
    await skip(db, row, reason || 'not_sent', detail);
    return 'skipped';
}

/** Runs with nothing left to send are done; tell whoever started them. */
async function finishJobs(db: Db): Promise<number> {
    const done = await db.execute<{ id: number; created_by: number | null; ai_assistant_id: number; sent: number; skipped: number }>(sql`
        UPDATE lead_send_jobs j SET status = 'done', finished_at = now(), updated_at = now()
         WHERE j.status = 'running'
           AND NOT EXISTS (SELECT 1 FROM lead_send_queue q WHERE q.job_id = j.id AND q.status IN ('queued', 'sending'))
        RETURNING id, created_by, ai_assistant_id, sent, skipped`);
    for (const job of done) {
        if (!job.created_by) continue;
        const [a] = await db.execute<{ name: string | null }>(sql`SELECT name FROM ai_assistants WHERE id = ${job.ai_assistant_id}`);
        const sent = Number(job.sent);
        const skipped = Number(job.skipped);
        await createNotification(db, 'lead_send_job_finished', {
            userId: Number(job.created_by),
            category: 'state_change',
            context: {
                assistant: { name: a?.name || 'Your Lead Generator' },
                job: {
                    sent: `${sent.toLocaleString('en-GB')} ${sent === 1 ? 'email' : 'emails'}`,
                    skipped: skipped ? `, ${skipped.toLocaleString('en-GB')} skipped and back in To approve` : '',
                },
            },
            metadata: { assistantId: job.ai_assistant_id, jobId: job.id, sent, skipped },
        });
    }
    return done.length;
}

export default withLambda(async () => {
    try {
        const r = await drainLeadSends();
        return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) };
    } catch (err) {
        console.error('[process-lead-sends]', err);
        return { statusCode: 500, body: JSON.stringify({ ok: false }) };
    }
});
