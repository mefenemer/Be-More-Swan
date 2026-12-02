// netlify/functions/lead-send-jobs.ts
// Background "Approve & send" runs for the Leads board (Phase 1b, docs/lead-board-plan.md §4 decision 6).
//
//   GET  ?assistantId                         → { job, waiting, cap }  the board's banner
//   POST { assistantId, action: 'start', ids } → { jobId, ids, total, days }
//        Queues the leads (only To approve leads never emailed; others drop) and stamps each as
//        waiting. The BROWSER then approves the returned ids through the records endpoint's bulk
//        approve — the existing path, with its ledger event and hand-offs — and the worker
//        (process-lead-sends.ts) sends each through send_outreach on working days, 50 a day.
//   POST { assistantId, action: 'stop', jobId }    → nothing more sends; waiting leads back to To approve
//   POST { assistantId, action: 'resume', jobId }  → a paused run carries on
//   POST { assistantId, action: 'unqueue', recordId } → one waiting lead back to To approve, unsent
//
// Auth: aura_session + requireTenant (impersonation is read-only); the assistant must be in the
// caller's org AND one the member may open.

import { and, eq, sql } from 'drizzle-orm';
import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { aiAssistants } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { canAccessAssistant } from '../../src/utils/assistant-access';
import { cancelQueuedLead, firstEmailCap, releaseQueuedLeads, roundStartSql } from '../../src/utils/lead-send-queue';
import { MAX_FIRST_EMAILS_PER_ORG_PER_DAY } from '../../src/config/outreach-sequences';
import { workingDaysFor } from '../../src/config/lead-send-schedule';
import { LEAD_BOARD_SELECT_CAP } from '../../src/config/lead-board-query';

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** Runs the board still shows: running or paused, or finished/stopped in the last 3 days. */
const SHOW_FINISHED_DAYS = 3;

export default withLambda(async (event) => {
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const orgId = ctx.organisationId;

    const params = event.httpMethod === 'POST'
        ? (() => { try { return JSON.parse(event.body || '{}'); } catch { return null; } })()
        : (event.queryStringParameters || {});
    if (!params || typeof params !== 'object') return json(400, { error: 'Invalid JSON.' });

    const assistantId = Number(params.assistantId);
    if (!Number.isInteger(assistantId)) return json(400, { error: 'assistantId is required.' });
    if (!canAccessAssistant(ctx.assistantAccess, assistantId)) return json(404, { error: 'Assistant not found.' });
    const [owned] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
    if (!owned) return json(404, { error: 'Assistant not found.' });

    try {
        if (event.httpMethod === 'GET') {
            const [job] = await db.execute<Record<string, unknown>>(sql`
                SELECT j.id, j.status, j.pause_reason, j.pause_detail, j.total, j.sent, j.skipped,
                       (SELECT count(*)::int FROM lead_send_queue q WHERE q.job_id = j.id AND q.status IN ('queued','sending')) AS waiting
                  FROM lead_send_jobs j
                 WHERE j.organisation_id = ${orgId} AND j.ai_assistant_id = ${assistantId}
                   AND (j.status IN ('running','paused') OR j.finished_at > now() - make_interval(days => ${SHOW_FINISHED_DAYS}))
                 ORDER BY (j.status IN ('running','paused')) DESC, j.created_at DESC
                 LIMIT 1`);
            const [single] = await db.execute<{ n: number }>(sql`
                SELECT count(*)::int AS n FROM lead_send_queue
                 WHERE organisation_id = ${orgId} AND ai_assistant_id = ${assistantId} AND job_id IS NULL AND status IN ('queued','sending')`);
            const cap = await firstEmailCap(db, orgId);
            const waitingInJob = job ? Number(job.waiting) : 0;
            return json(200, {
                job: job ? {
                    id: Number(job.id), status: job.status, pauseReason: job.pause_reason ?? null, pauseDetail: job.pause_detail ?? null,
                    total: Number(job.total), sent: Number(job.sent), skipped: Number(job.skipped), waiting: waitingInJob,
                    days: workingDaysFor(waitingInJob),
                } : null,
                waitingSingles: Number(single?.n ?? 0),
                cap: { perDay: MAX_FIRST_EMAILS_PER_ORG_PER_DAY, sentToday: cap.sentToday, remaining: cap.remaining },
            });
        }
        if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

        if (params.action === 'start') {
            const ids = Array.isArray(params.ids) ? [...new Set(params.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] as number[] : [];
            if (!ids.length) return json(400, { error: 'Choose some leads.' });
            if (ids.length > LEAD_BOARD_SELECT_CAP) return json(400, { error: `At most ${LEAD_BOARD_SELECT_CAP.toLocaleString('en-GB')} leads at once.` });
            const [active] = await db.execute<{ id: number }>(sql`
                SELECT id FROM lead_send_jobs WHERE organisation_id = ${orgId} AND ai_assistant_id = ${assistantId} AND status IN ('running','paused') LIMIT 1`);
            if (active) return json(409, { error: 'Emails from an earlier batch are still sending. Stop that batch first, or wait until it finishes.', code: 'ACTIVE_RUN' });

            // Only leads still To approve and never emailed; not already waiting; kept (not deleted).
            const eligible: number[] = [];
            for (let i = 0; i < ids.length; i += 500) {
                const slice = ids.slice(i, i + 500);
                const rows = await db.execute<{ id: number }>(sql`
                    SELECT r.id FROM assistant_records r
                     WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'
                       AND r.approval_status = 'pending_approval'
                       AND r.board_stage = 'to_approve'
                       AND NULLIF(r.data->>'outreachSentAt', '') IS NULL
                       AND NOT EXISTS (SELECT 1 FROM lead_threads t WHERE t.assistant_record_id = r.id AND t.organisation_id = r.organisation_id
                                         AND t.created_at >= ${roundStartSql('r')})
                       AND NOT EXISTS (SELECT 1 FROM lead_send_queue q WHERE q.assistant_record_id = r.id AND q.status IN ('queued','sending'))
                       AND r.id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})`);
                for (const r of rows) eligible.push(Number(r.id));
            }
            if (!eligible.length) return json(200, { jobId: null, ids: [], total: 0, days: 0 });

            const [job] = await db.execute<{ id: number }>(sql`
                INSERT INTO lead_send_jobs (organisation_id, ai_assistant_id, created_by, total)
                VALUES (${orgId}, ${assistantId}, ${ctx.userId}, ${eligible.length}) RETURNING id`);
            const jobId = Number(job.id);
            const stampIso = new Date().toISOString();
            for (let i = 0; i < eligible.length; i += 500) {
                const slice = eligible.slice(i, i + 500);
                const list = sql.join(slice.map((id) => sql`${id}`), sql`, `);
                await db.execute(sql`
                    INSERT INTO lead_send_queue (organisation_id, ai_assistant_id, assistant_record_id, job_id, created_by)
                    SELECT ${orgId}, ${assistantId}, x, ${jobId}, ${ctx.userId} FROM unnest(ARRAY[${list}]::int[]) AS x
                    ON CONFLICT DO NOTHING`);
                await db.execute(sql`
                    UPDATE assistant_records
                       SET data = jsonb_set(coalesce(data, '{}'::jsonb), '{outreachQueuedAt}', to_jsonb(${stampIso}::text)), updated_at = now()
                     WHERE organisation_id = ${orgId} AND id IN (${list})`);
            }
            return json(200, { jobId, ids: eligible, total: eligible.length, days: workingDaysFor(eligible.length) });
        }

        if (params.action === 'stop' || params.action === 'resume') {
            const jobId = Number(params.jobId);
            if (!Number.isInteger(jobId)) return json(400, { error: 'jobId is required.' });
            if (params.action === 'resume') {
                const r = await db.execute<{ id: number }>(sql`
                    UPDATE lead_send_jobs SET status = 'running', pause_reason = NULL, pause_detail = NULL, updated_at = now()
                     WHERE id = ${jobId} AND organisation_id = ${orgId} AND ai_assistant_id = ${assistantId} AND status = 'paused' RETURNING id`);
                if (!r.length) return json(409, { error: 'That batch isn’t paused.' });
                await db.execute(sql`UPDATE lead_send_queue SET next_attempt_at = now(), updated_at = now() WHERE job_id = ${jobId} AND status = 'queued'`);
                return json(200, { ok: true });
            }
            const r = await db.execute<{ id: number }>(sql`
                UPDATE lead_send_jobs SET status = 'stopped', finished_at = now(), updated_at = now()
                 WHERE id = ${jobId} AND organisation_id = ${orgId} AND ai_assistant_id = ${assistantId} AND status IN ('running','paused') RETURNING id`);
            if (!r.length) return json(409, { error: 'That batch has already finished.' });
            // 'queued' only: a lead mid-send ('sending') finishes that one send, then the run is over.
            const released = await db.execute<{ assistant_record_id: number }>(sql`
                UPDATE lead_send_queue SET status = 'cancelled', reason = 'stopped', updated_at = now()
                 WHERE job_id = ${jobId} AND status = 'queued' RETURNING assistant_record_id`);
            await releaseQueuedLeads(db, orgId, released.map((x) => Number(x.assistant_record_id)));
            return json(200, { ok: true, released: released.length });
        }

        if (params.action === 'unqueue') {
            const recordId = Number(params.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });
            const [own] = await db.execute<{ id: number }>(sql`
                SELECT id FROM assistant_records WHERE id = ${recordId} AND organisation_id = ${orgId} AND ai_assistant_id = ${assistantId}`);
            if (!own) return json(404, { error: 'Lead not found.' });
            const ok = await cancelQueuedLead(db, orgId, recordId);
            return ok ? json(200, { ok: true }) : json(409, { error: 'This email is already on its way, or was sent.' });
        }

        return json(400, { error: 'Unknown action.' });
    } catch (err) {
        console.error('[lead-send-jobs]', err);
        return json(500, { error: 'That didn’t work. Please try again.' });
    }
});
