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
import { firstEmailCap, releaseQueuedLeads, roundStartSql } from '../../src/utils/lead-send-queue';
import { nextWindowOpen, sendsThisTick } from '../../src/config/lead-send-schedule';
import { requireOrgMembership } from '../../src/utils/tenant';
import { canAccessAssistant } from '../../src/utils/assistant-access';
import { createNotification } from '../../src/utils/notify';

type Db = ReturnType<typeof getDb>;

/**
 * Wall-clock budget per tick, checked BETWEEN sends. One send can take a few seconds (longer when it
 * must draft first), so this leaves room under run-lead-sends' 26s timeout and the scheduled
 * function's own limit. A tick killed mid-send is caught by the lease recovery below.
 */
const BUDGET_MS = 15_000;
const LEASE_MINUTES = 5;
const MAX_ATTEMPTS = 3;

/** Refusals that would refuse every lead in the workspace: the run pauses until the user fixes it. */
export const STOP_REASONS: Record<string, string> = {
    no_provider: 'No sending inbox is connected.',
    not_connected: 'Your sending inbox is disconnected.',
    no_postal_address: 'Your business postal address is missing (anti-spam law requires one).',
    task_limit: 'This month’s task allowance is used up.',
    approver_left: 'The person who approved these emails can no longer use this assistant.',
    assistant_paused: 'The Lead Generator is paused or archived.',
};

/**
 * Only an assistant that is switched on and working sends. A paused, system-paused or archived Lead
 * Generator halts its outgoing actions at once — its waiting emails stay waiting (a run pauses).
 */
const ASSISTANT_SENDING = sql`a.is_active AND a.archived_at IS NULL AND a.lifecycle_status IN ('ready_for_work', 'working')`;
/** Refusals worth trying again later rather than skipping the lead. */
const RETRY_REASONS = new Set(['suppression_check_failed']);

export interface LeadSendResult { orgs: number; claimed: number; sent: number; skipped: number; waiting: number; paused: number; finished: number }

type ClaimedRow = {
    id: number; organisation_id: number; ai_assistant_id: number; assistant_record_id: number;
    job_id: number | null; created_by: number | null; age_s: number; attempts: number; confirm_personal: boolean;
};

export async function drainLeadSends(now: Date = new Date(), db: Db = getDb()): Promise<LeadSendResult> {
    const started = Date.now();
    const result: LeadSendResult = { orgs: 0, claimed: 0, sent: 0, skipped: 0, waiting: 0, paused: 0, finished: 0 };

    // A crashed tick's claims, once their lease runs out. A row whose lead already has a thread was
    // killed MID-SEND (send_outreach mints the thread just before the provider call), so the email
    // may have gone: never send it again — send_uncertain, the approver checks Sent. The rest wait again.
    // Decided in ONE statement, so an overlapping tick can never claim a row in between:
    //   sent stamp present  → 'sent' (it went; only the queue bookkeeping was lost)
    //   thread, no stamp    → 'skipped' / send_uncertain (it may have gone)
    //   neither             → 'queued' again
    const expired = await db.execute<ClaimedRow & { outcome_status: string }>(sql`
        WITH x AS (
            SELECT q.id,
                   CASE WHEN NULLIF(r.data->>'outreachSentAt', '') IS NOT NULL THEN 'sent'
                        WHEN EXISTS (SELECT 1 FROM lead_threads t WHERE t.assistant_record_id = q.assistant_record_id
                                      AND t.organisation_id = q.organisation_id AND t.created_at >= ${roundStartSql('r')}) THEN 'skipped'
                        ELSE 'queued' END AS next_status
              FROM lead_send_queue q
              LEFT JOIN assistant_records r ON r.id = q.assistant_record_id AND r.organisation_id = q.organisation_id
             WHERE q.status = 'sending' AND q.lease_until < now()
             FOR UPDATE OF q SKIP LOCKED)
        UPDATE lead_send_queue q SET status = x.next_status, lease_until = NULL, updated_at = now(),
               reason = CASE WHEN x.next_status = 'skipped' THEN 'send_uncertain' ELSE q.reason END,
               sent_at = CASE WHEN x.next_status = 'sent' THEN now() ELSE q.sent_at END
          FROM x WHERE q.id = x.id
        RETURNING q.id, q.organisation_id, q.ai_assistant_id, q.assistant_record_id, q.job_id, q.created_by,
                  0 AS age_s, q.attempts, q.confirm_personal, x.next_status AS outcome_status`);
    for (const row of expired) {
        if (row.outcome_status === 'sent') {
            if (row.job_id) await db.execute(sql`UPDATE lead_send_jobs SET sent = sent + 1, updated_at = now() WHERE id = ${row.job_id}`);
        } else if (row.outcome_status === 'skipped') {
            await afterSkip(db, row, 'send_uncertain', null, false);
            await db.execute(sql`UPDATE assistant_records SET data = data - 'outreachQueuedAt' WHERE id = ${row.assistant_record_id} AND organisation_id = ${row.organisation_id}`);
        }
    }

    // A stopped run's leads that were mid-send when Stop was pressed come back here as 'queued':
    // cancel them now and put them back in To approve, so none is left waiting under a dead run.
    const orphaned = await db.execute<{ organisation_id: number; assistant_record_id: number }>(sql`
        UPDATE lead_send_queue q SET status = 'cancelled', reason = 'stopped', lease_until = NULL, updated_at = now()
          FROM lead_send_jobs j
         WHERE q.job_id = j.id AND j.status IN ('stopped', 'done') AND q.status = 'queued'
        RETURNING q.organisation_id, q.assistant_record_id`);
    for (const o of orphaned) await releaseQueuedLeads(db, Number(o.organisation_id), [Number(o.assistant_record_id)]);

    // A run whose Lead Generator was paused or archived pauses too, and says why.
    const assistantPaused = await db.execute<{ id: number; created_by: number | null; ai_assistant_id: number }>(sql`
        UPDATE lead_send_jobs j SET status = 'paused', pause_reason = 'assistant_paused', pause_detail = NULL, updated_at = now()
          FROM ai_assistants a
         WHERE a.id = j.ai_assistant_id AND j.status = 'running' AND NOT (${ASSISTANT_SENDING})
        RETURNING j.id, j.created_by, j.ai_assistant_id`);
    for (const job of assistantPaused) await notifyPaused(db, job, 'assistant_paused', null);

    const orgRows = await db.execute<{ organisation_id: number }>(sql`
        SELECT DISTINCT q.organisation_id FROM lead_send_queue q
          JOIN ai_assistants a ON a.id = q.ai_assistant_id
          LEFT JOIN lead_send_jobs j ON j.id = q.job_id
         WHERE q.status = 'queued' AND q.next_attempt_at <= now()
           AND (q.job_id IS NULL OR j.status = 'running') AND ${ASSISTANT_SENDING}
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
                  JOIN ai_assistants a ON a.id = q.ai_assistant_id
                  LEFT JOIN lead_send_jobs j ON j.id = q.job_id
                 WHERE q.organisation_id = ${orgId} AND q.status = 'queued' AND q.next_attempt_at <= now()
                   AND (q.job_id IS NULL OR j.status = 'running') AND ${ASSISTANT_SENDING}
                 ORDER BY q.next_attempt_at, q.id
                 LIMIT ${n}
                 FOR UPDATE OF q SKIP LOCKED)
            RETURNING id, organisation_id, ai_assistant_id, assistant_record_id, job_id, created_by, extract(epoch FROM now() - created_at)::int AS age_s, attempts, confirm_personal`);
        result.claimed += claimed.length;
        let halt = false;
        for (const row of claimed) {
            // Out of time, or nothing else in this workspace would go now: hand the rest straight
            // back rather than leaving them claimed until their lease runs out.
            if (halt || Date.now() - started > BUDGET_MS) { await requeue(db, row.id, now, true); continue; }
            const outcome = await sendQueued(db, row, now);
            if (outcome !== 'other') result[outcome] += 1;
            if (outcome === 'paused' || outcome === 'waiting') halt = true;
        }
    }

    result.finished = await finishJobs(db);
    return result;
}

/** Back to the queue. `uncount`: this claim was not a real attempt (out of time, not approved yet, waiting). */
async function requeue(db: Db, id: number, at: Date, uncount = false) {
    await db.execute(sql`UPDATE lead_send_queue SET status = 'queued', lease_until = NULL, next_attempt_at = ${at.toISOString()},
                          attempts = CASE WHEN ${uncount} THEN greatest(attempts - 1, 0) ELSE attempts END, updated_at = now() WHERE id = ${id}`);
}

async function skip(db: Db, row: ClaimedRow, reason: string, detail: string | null, release = true) {
    await db.execute(sql`UPDATE lead_send_queue SET status = 'skipped', reason = ${reason}, detail = ${detail}, lease_until = NULL, updated_at = now() WHERE id = ${row.id}`);
    await afterSkip(db, row, reason, detail, release);
}

/** A skip's bookkeeping, once the row's status is already 'skipped': the run's count, the lead, the notice. */
async function afterSkip(db: Db, row: ClaimedRow, reason: string, detail: string | null, release: boolean) {
    if (row.job_id) await db.execute(sql`UPDATE lead_send_jobs SET skipped = skipped + 1, updated_at = now() WHERE id = ${row.job_id}`);
    if (release) await releaseQueuedLeads(db, row.organisation_id, [row.assistant_record_id]);
    // A single waiting email (no run, so no banner) that won't go, or any send that may have gone
    // half-way: tell whoever approved it.
    if ((!row.job_id || reason === 'send_uncertain') && row.created_by) {
        const [x] = await db.execute<{ title: string | null; name: string | null }>(sql`
            SELECT r.title, a.name FROM assistant_records r JOIN ai_assistants a ON a.id = r.ai_assistant_id WHERE r.id = ${row.assistant_record_id}`);
        await createNotification(db, 'lead_send_skipped', {
            userId: Number(row.created_by),
            category: 'suggested_action',
            context: {
                assistant: { name: x?.name || 'Your Lead Generator' },
                lead: { name: x?.title || 'a lead', reason: STOP_REASONS[reason] || SKIP_WORDS[reason] || detail || 'it couldn’t be sent.' },
            },
            metadata: { assistantId: row.ai_assistant_id, recordId: row.assistant_record_id, reason },
        });
    }
}

/** Plain words for the per-lead refusals, for the "not sent" notice. */
const SKIP_WORDS: Record<string, string> = {
    do_not_contact: 'it is flagged do-not-contact.',
    suppressed: 'the company is on your suppression list.',
    unsubscribed: 'they unsubscribed from your emails.',
    paused: 'they paused emails from you.',
    personal_inbox_unconfirmed: 'the address looks like a named person’s own inbox. Approve it on its own to confirm.',
    no_recipient: 'there is no email address on it.',
    generator_declined: 'an email couldn’t honestly be written for it.',
    not_approved: 'it was no longer approved.',
    error: 'sending kept failing.',
    send_uncertain: 'something went wrong just as it was sending, so it may have gone. Check your Sent folder before sending it yourself.',
};

async function pauseJob(db: Db, row: ClaimedRow, reason: string, detail: string | null) {
    if (!row.job_id) return;
    const paused = await db.execute<{ id: number; created_by: number | null; ai_assistant_id: number }>(sql`
        UPDATE lead_send_jobs SET status = 'paused', pause_reason = ${reason}, pause_detail = ${detail}, updated_at = now()
         WHERE id = ${row.job_id} AND status = 'running'
        RETURNING id, created_by, ai_assistant_id`);
    if (paused[0]) await notifyPaused(db, paused[0], reason, detail);   // none: already paused (told then)
}

async function notifyPaused(db: Db, job: { id: number; created_by: number | null; ai_assistant_id: number }, reason: string, detail: string | null) {
    if (!job.created_by) return;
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
    // "Already emailed" = a recorded outbound message, NOT merely a thread: send_outreach mints the
    // thread BEFORE sending, so a send refused by the mailbox (or cut off) leaves a thread behind.
    const [rec] = await db.execute<{ approval_status: string; sent_at: string | null; has_thread: boolean; outcome: string | null; board_stage: string | null }>(sql`
        SELECT r.approval_status, NULLIF(r.data->>'outreachSentAt', '') AS sent_at,
               EXISTS (SELECT 1 FROM lead_threads t JOIN lead_messages m ON m.lead_thread_id = t.id AND m.direction = 'outbound'
                        WHERE t.assistant_record_id = r.id AND t.organisation_id = r.organisation_id
                          AND t.created_at >= ${roundStartSql('r')}) AS has_thread,
               NULLIF(r.data->'dealOutcome'->>'outcome', '') AS outcome, r.board_stage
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
    // Decided while it waited — Won, Lost, Not a fit — or deleted: it must never be cold-emailed now.
    if (rec.outcome || rec.board_stage === 'deleted' || rec.approval_status === 'rejected') {
        await db.execute(sql`UPDATE lead_send_queue SET status = 'cancelled', reason = ${rec.outcome ? 'has_outcome' : 'removed'}, lease_until = NULL, updated_at = now() WHERE id = ${row.id}`);
        await db.execute(sql`UPDATE assistant_records SET data = data - 'outreachQueuedAt' WHERE id = ${row.assistant_record_id} AND organisation_id = ${row.organisation_id}`);
        return 'other';
    }
    if (rec.approval_status !== 'approved') {
        // A background run is approved by the browser right after it starts; give that a moment.
        if (rec.approval_status === 'pending_approval' && Number(row.age_s) < 2 * 3600) {
            await requeue(db, row.id, new Date(now.getTime() + 15 * 60_000), true);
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
            // confirmPersonal: the approver confirmed "Email a named individual?" when it was queued.
            body: JSON.stringify({ action: 'send_outreach', assistantId: row.ai_assistant_id, recordId: row.assistant_record_id, fromQueue: true, ...(row.confirm_personal ? { confirmPersonal: true } : {}) }),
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
        if (row.job_id) {
            await requeue(db, row.id, new Date(now.getTime() + 60 * 60_000));
            await pauseJob(db, row, reason, detail);
            return 'paused';
        }
        // A single waiting email has no run to pause and no banner: back to To approve, and say why.
        await skip(db, row, reason, detail);
        return 'skipped';
    }
    // Failed or cut off AFTER send_outreach minted the thread: the provider may already have taken
    // the email (its bookkeeping writes come after the send). Never retry that — a duplicate cold
    // email is worse than one the user re-sends. It stays approved without the waiting stamp, so the
    // board offers "send it yourself / I've sent it", and the approver is told to check Sent.
    if (status !== 200) {
        const [t] = await db.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM lead_threads t JOIN assistant_records r ON r.id = t.assistant_record_id
             WHERE t.assistant_record_id = ${row.assistant_record_id} AND t.organisation_id = ${row.organisation_id}
               AND t.created_at >= ${roundStartSql('r')}`);
        if (Number(t?.n ?? 0) > 0) {
            await skip(db, row, 'send_uncertain', null, false);
            await db.execute(sql`UPDATE assistant_records SET data = data - 'outreachQueuedAt' WHERE id = ${row.assistant_record_id} AND organisation_id = ${row.organisation_id}`);
            return 'skipped';
        }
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
