// process-scenario-jobs.ts — outbound drain for the Integration Scenario Library
// (Scenario Type A, "Handoff" push: BMS ➔ external tool).
//
// Scheduled every minute (see netlify.toml) and POST-invokable for manual draining,
// mirroring process-discovery-jobs. For each queued scenario_jobs row it:
//   1. atomically claims the row,
//   2. resolves the tenant's enabled outbound recipes for the job's assistant + trigger,
//   3. maps the subject → payload per each recipe's stored field map, and
//   4. executes it — Tier 1 via the shared ACTION_HANDLERS registry (runAction), Tier 2
//      by POSTing the mapped payload to the recipe's universal webhook URL.
// Partial failures retry with backoff (attempt/next_retry_at); a job only fails terminally
// after max_attempts.

import { Handler } from '@netlify/functions';
import { and, eq, lte, or, isNull, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { activeScenarios, scenarioJobs, users, workspaceIntegrations } from '../../db/schema';
import { runAction } from './sync-action';
import {
    getMatchingOutboundScenarios,
    buildActionPayload,
    buildWebhookPayload,
    buildMeetingWebhookPayload,
    MEETING_WEBHOOK_RECIPE,
    type TriggerSubject,
} from '../../src/utils/scenario-engine';
import { logApiCall } from '../../src/utils/vault';
import { claimMeetingHandoff, finishMeetingHandoff, runsOncePerMeeting } from '../../src/utils/meeting-handoff-once';
import { sendWebhookOnce, webhookLedger } from '../../src/utils/webhook-handoff-once';
import { isNoMailboxResult } from '../../src/utils/meeting-followup-send';
import { TASK_TOOL_RECIPES } from '../../src/config/recipe-settings';
import { withLambda } from '@netlify/aws-lambda-compat';


const BATCH = 25;
const RETRY_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes between attempts

type Db = ReturnType<typeof getDb>;

/** A valid user id is required for the integration_api_calls audit row. Prefer the
 *  integration's connector; fall back to any member of the org. */
async function resolveActorUserId(db: Db, organisationId: number, integrationId: number | null): Promise<number | null> {
    if (integrationId != null) {
        const [wi] = await db.select({ connectedBy: workspaceIntegrations.connectedBy })
            .from(workspaceIntegrations).where(eq(workspaceIntegrations.id, integrationId)).limit(1);
        if (wi?.connectedBy) return wi.connectedBy;
    }
    const [u] = await db.select({ id: users.id }).from(users)
        .where(eq(users.organisationId, organisationId)).orderBy(users.id).limit(1);
    return u?.id ?? null;
}

async function fail(db: Db, job: typeof scenarioJobs.$inferSelect, message: string) {
    const attempt = job.attempt + 1;
    const terminal = attempt >= job.maxAttempts;
    await db.update(scenarioJobs).set({
        status: terminal ? 'failed' : 'queued',
        attempt,
        nextRetryAt: terminal ? null : new Date(Date.now() + RETRY_BACKOFF_MS),
        errorMessage: message.slice(0, 500),
        updatedAt: new Date(),
    }).where(eq(scenarioJobs.id, job.id));
}

async function processJob(db: Db, job: typeof scenarioJobs.$inferSelect): Promise<'completed' | 'retried' | 'failed'> {
    const subject = (job.subject ?? {}) as unknown as TriggerSubject;
    const matches = await getMatchingOutboundScenarios(
        db, job.organisationId, job.assistantId ?? null, job.triggerEvent, subject.newStatus,
    );

    // One task tool per assistant (src/config/recipe-settings.ts). The page now switches the other off, but
    // an assistant set up before that may still have Jira AND Asana on — and both would split one meeting's
    // action items between them. Run only the one switched on (or saved) most recently.
    // A retry of one hand-off ("Send the follow-up now") runs only that action, never the meeting's others.
    if (Array.isArray(subject.onlyActions) && subject.onlyActions.length) {
        for (let i = matches.length - 1; i >= 0; i--) {
            if (!subject.onlyActions.includes(matches[i].scenario.actionType ?? '')) matches.splice(i, 1);
        }
    }
    if (Array.isArray(subject.exceptActions)) {
        for (let i = matches.length - 1; i >= 0; i--) {
            if (subject.exceptActions.includes(matches[i].scenario.actionType ?? '')) matches.splice(i, 1);
        }
    }
    const taskTools = matches.filter((m) => TASK_TOOL_RECIPES.includes(m.scenario.scenarioKey));
    if (taskTools.length > 1) {
        const keep = taskTools.reduce((a, b) => (new Date(b.active.updatedAt ?? 0).getTime() > new Date(a.active.updatedAt ?? 0).getTime() ? b : a));
        for (const m of taskTools) if (m !== keep) matches.splice(matches.indexOf(m), 1);
        console.warn(`[process-scenario-jobs] job ${job.id}: more than one task tool on for assistant ${job.assistantId}; using ${keep.scenario.scenarioKey} only`);
    }

    if (matches.length === 0) {
        await db.update(scenarioJobs).set({ status: 'completed', updatedAt: new Date() }).where(eq(scenarioJobs.id, job.id));
        return 'completed';
    }

    const errors: string[] = [];
    for (const { active, scenario } of matches) {
        try {
            const mappings = (active.fieldMappings ?? {}) as Record<string, unknown>;

            // Tier 2 universal webhook — POST the mapped envelope to the user's catch URL, ONCE: a retry of
            // this job because another recipe failed must not POST the same meeting/lead to their Zap again
            // (src/utils/webhook-handoff-once.ts). A webhook that itself fails is still retried.
            if (active.webhookUrl) {
                const webhookUrl = active.webhookUrl;
                const sent = await sendWebhookOnce(webhookLedger(db, job, scenario.scenarioKey), () => fetch(webhookUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    // The meeting webhook sends one fixed meeting event; the lead webhook keeps its field map.
                    body: JSON.stringify(scenario.scenarioKey === MEETING_WEBHOOK_RECIPE
                        ? buildMeetingWebhookPayload(subject, new Date())
                        : buildWebhookPayload(subject, mappings)),
                }));
                if (sent.outcome === 'already_sent') {
                    console.log(`[process-scenario-jobs] ${scenario.scenarioKey} already POSTed for ${subject.recordType} ${subject.recordId}; not sent again`);
                    continue;
                }
                if (sent.outcome === 'busy') { errors.push(`${scenario.scenarioKey}: another run is sending it`); continue; }
                if (sent.outcome === 'sent' || sent.outcome === 'failed') {
                    const actorId = await resolveActorUserId(db, job.organisationId, active.integrationId);
                    if (actorId) {
                        await logApiCall(db, {
                            userId: actorId,
                            // active.integrationId is a workspace_integrations id; the log's column references
                            // system_connections, so it is not passed (vault.ts logApiCall).
                            integrationId: null,
                            activeScenarioId: active.id,
                            endpoint: (() => { try { return new URL(webhookUrl).host; } catch { return 'webhook'; } })(),
                            httpStatus: sent.status,
                        });
                    }
                }
                if (sent.outcome === 'failed') errors.push(`${scenario.scenarioKey}: webhook ${sent.status}`);
                if (sent.outcome === 'error') errors.push(`${scenario.scenarioKey}: ${sent.error.message}`);
                continue;
            }

            // Tier 1 native — dispatch through the shared ACTION_HANDLERS registry.
            if (!scenario.actionType) { errors.push(`${scenario.scenarioKey}: no actionType`); continue; }
            const actorId = await resolveActorUserId(db, job.organisationId, active.integrationId);
            if (actorId == null) { errors.push(`${scenario.scenarioKey}: no actor user`); continue; }

            // The follow-up email, Slack summary and Notion page reach people: once per meeting, however
            // many times it is approved or this job is retried (src/utils/meeting-handoff-once.ts).
            const once = runsOncePerMeeting(subject.recordType, scenario.actionType, subject.recordId);
            if (once) {
                const claim = await claimMeetingHandoff(db, job.organisationId, Number(subject.recordId), scenario.actionType);
                if (claim === 'done') {
                    console.log(`[process-scenario-jobs] ${scenario.scenarioKey} already done for meeting ${subject.recordId}; not sent again`);
                    continue;
                }
                if (claim === 'busy') { errors.push(`${scenario.scenarioKey}: another run is sending it`); continue; }
            }

            const payload = buildActionPayload(scenario.actionType, subject, mappings);
            let result: Awaited<ReturnType<typeof runAction>>;
            try {
                result = await runAction(db, actorId, job.organisationId, scenario.actionType, payload);
            } catch (err) {
                if (once) await finishMeetingHandoff(db, job.organisationId, Number(subject.recordId), scenario.actionType, false);
                throw err;
            }
            if (once) await finishMeetingHandoff(db, job.organisationId, Number(subject.recordId), scenario.actionType, result.statusCode < 400);
            await logApiCall(db, {
                userId: actorId,
                integrationId: null, // a workspace_integrations id — the log column references system_connections
                activeScenarioId: active.id,
                endpoint: `scenario/${scenario.scenarioKey}`,
                httpStatus: result.statusCode,
            });
            if (result.statusCode >= 400) {
                const body = (() => { try { return JSON.parse(result.body as string); } catch { return {}; } })();
                // No Gmail or Outlook connected: the follow-up is NOT sent, and retrying cannot change that
                // until a mailbox is connected. sync-action.ts has already stamped followupNotSent on the
                // meeting (the Inbox shows "Follow-up not sent" + "Send the follow-up now"), and the claim
                // was released above so that button can send it later. Counting it as an error re-queued
                // the WHOLE job for nothing (PR #695 review, 2026-11-17). The custom webhook no longer re-POSTs
                // on a retry either way (webhook-handoff-once.ts).
                if (isNoMailboxResult(result.statusCode, body)) {
                    console.log(`[process-scenario-jobs] ${scenario.scenarioKey}: no mailbox connected for meeting ${subject.recordId}; not sent, not retried`);
                    continue;
                }
                errors.push(`${scenario.scenarioKey}: ${body.error ?? result.statusCode}`);
            }
        } catch (err) {
            errors.push(`${scenario.scenarioKey}: ${(err as Error)?.message ?? 'error'}`);
        }
    }

    // Mark the fired recipes regardless of individual outcome so the UI shows activity.
    await db.update(activeScenarios).set({ lastFiredAt: new Date() })
        .where(and(eq(activeScenarios.organisationId, job.organisationId),
            job.assistantId != null ? eq(activeScenarios.assistantId, job.assistantId) : sql`true`));

    if (errors.length > 0) {
        await fail(db, job, errors.join(' | '));
        return job.attempt + 1 >= job.maxAttempts ? 'failed' : 'retried';
    }
    await db.update(scenarioJobs).set({ status: 'completed', errorMessage: null, updatedAt: new Date() }).where(eq(scenarioJobs.id, job.id));
    return 'completed';
}

/**
 * Claim and run up to BATCH due jobs. The scheduled handler below (production) and the staging wrapper
 * run-scenario-jobs.ts (staging-crons.yml — Netlify never fires scheduled functions on a branch deploy,
 * and answers a URL call to one with 403) both call this, so staging drains exactly as production does.
 */
export async function drainScenarioJobs(): Promise<{ claimed: number; completed: number; retried: number; failed: number }> {
    const db = getDb();
    const now = new Date();

    const pending = await db.select().from(scenarioJobs)
        .where(and(
            eq(scenarioJobs.status, 'queued'),
            or(isNull(scenarioJobs.nextRetryAt), lte(scenarioJobs.nextRetryAt, now)),
        ))
        .orderBy(scenarioJobs.createdAt)
        .limit(BATCH);

    let completed = 0, retried = 0, failed = 0;

    for (const job of pending) {
        // Atomic claim — only one runner may move a row out of 'queued'.
        const claimed = await db.update(scenarioJobs)
            .set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(scenarioJobs.id, job.id), eq(scenarioJobs.status, 'queued')))
            .returning({ id: scenarioJobs.id });
        if (claimed.length === 0) continue;

        try {
            const outcome = await processJob(db, job);
            if (outcome === 'completed') completed++;
            else if (outcome === 'retried') retried++;
            else failed++;
        } catch (err) {
            console.error(`[process-scenario-jobs] job ${job.id} crashed:`, err);
            await fail(db, job, (err as Error)?.message ?? 'crash');
            failed++;
        }
    }

    return { claimed: pending.length, completed, retried, failed };
}

export default withLambda(async () => {
    const result = await drainScenarioJobs();
    return { statusCode: 200, body: JSON.stringify(result) };
});
