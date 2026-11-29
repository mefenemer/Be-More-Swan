// netlify/functions/autonomous-goal-optimizer.ts
// SMART Goals — US3.3 Autonomous Optimization Mode (highest tier). Daily cron: for each
// assistant with autonomousGoalSeeking ON whose org is still on an eligible tier, if any goal
// is off_track (AC3.3.2) the LLM picks the single most impactful brief field from the allowed
// set (AUTONOMOUS_TUNABLE_FIELDS — brand voice / audience / content strategy / posting frequency)
// and rewrites it. The change is applied to onboardingContext (the store the UI + generation use),
// written to the audit log, and surfaced as a notification (AC3.3.3).
//
// Allow-list is deliberately limited to free-text brief fields — hard rules / guardrails are
// never auto-edited. Posting frequency is a free-text cadence directive, not a hard scheduler
// flip, with a realistic range nudged in the prompt. One field per run keeps the change auditable.
//
// ── Dispatcher + background worker ──────────────────────────────────────────────────────────────
// The default export below is the 04:00 UTC cron and only DISPATCHES (awaited fetch, returns 202) to
// autonomous-goal-optimizer-background, which calls runGoalOptimizer() with a 15-minute limit. A
// scheduled function is killed at ~10s — one or two model calls across every customer — so the work
// cannot run here. Staging fires the same worker via run-goal-optimizer (staging-crons.yml), because
// Netlify crons only fire on the production deploy. Mirrors autonomous-strategy-agent.ts.
//
// Every eligible assistant gets a turn, in id order, a page at a time (walkByIdCursor). A run that
// reaches RUN_BUDGET_MS stops starting new assistants and saves where it got to in platform_config
// (goal_optimizer.last_run); the next night starts there and wraps round, so nobody is starved.
//
// Cost: each change applied spends the customer's tasks (goal_adjustment, Admin → Money → Task costs),
// asked BEFORE the model call and recorded only after the change is saved, logged and notified. A run
// that changes nothing costs nothing. At the cap the assistant is skipped until the allowance resets.

import { and, asc, eq, gt, isNull, notInArray } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { aiAssistants, goals, auditLogs } from '../../db/schema';
import { createNotification } from '../../src/utils/notify';
import { getActiveTierKeyByOrg } from '../../src/utils/plan-features';
import { tierAllows, AUTONOMOUS_TUNABLE_FIELDS, funnelDiagnosticFor, isManualMetric } from '../../src/config/goal-metrics';
import { CONFIG_KEYS, getPlatformConfig, isGlobalAiDisabled, setPlatformConfig } from '../../src/utils/platform-config';
import { walkByIdCursor } from '../../src/utils/id-cursor-walk';
import { triggerGoalOptimizerRun } from '../../src/utils/trigger-goal-optimizer';
import { getTaskCosts } from '../../src/utils/task-costs';
import { hasTaskCapacity, recordCompletedWork } from '../../src/utils/work-metering';
import { gatewayGenerate } from '../../src/lib/ai-gateway';
import { withLambda } from '@netlify/aws-lambda-compat';
import { parseModelJson } from '../../src/utils/model-json';

import { liveRoleLabel } from '../../src/utils/live-role-label';
/** Assistants read per page. Small enough that a page is a cheap read, big enough to be few round trips. */
export const PAGE_SIZE = 100;
// The worker is a `-background` function: Netlify stops it at 15 minutes. Stop STARTING a new
// assistant once this much has gone, so the run ends cleanly instead of mid-write. The 3 minutes left
// cover the one in flight: a model call (24s per attempt, plus a retry or the fallback model) and
// its save, audit row, notification and charge, then the run summary.
export const RUN_BUDGET_MS = 12 * 60_000;
// Lifecycle states that must never be rewritten (or charged): the owner stopped this assistant.
export const OPTIMIZER_SKIPPED_STATES = ['paused', 'system_paused', 'archived'] as const;

type Candidate = {
    id: number; name: string; role: string | null; organisationId: number; userId: number; onboardingContext: unknown;
};

export interface GoalOptimizerResult {
    skipped?: 'ai_disabled';
    scanned: number;
    adjusted: number;
    failed: number;
    pages: number;
    truncated: boolean;
    resumeAfterId: number | null;
    durationMs: number;
}

/** What the previous run left in platform_config. Only `resumeAfterId` steers the next run. */
async function readResumePoint(): Promise<number | null> {
    try {
        const last = await getPlatformConfig(CONFIG_KEYS.GOAL_OPTIMIZER_LAST_RUN) as { resumeAfterId?: unknown } | null;
        const id = Number(last?.resumeAfterId);
        return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
        return null;
    }
}

/**
 * The worker. Called only by autonomous-goal-optimizer-background (15-minute limit) — never from a
 * scheduled or synchronous function, which would be killed after one or two model calls.
 */
export async function runGoalOptimizer(): Promise<GoalOptimizerResult> {
    const startedAt = Date.now();
    if (await isGlobalAiDisabled()) {
        return { skipped: 'ai_disabled', scanned: 0, adjusted: 0, failed: 0, pages: 0, truncated: false, resumeAfterId: null, durationMs: 0 };
    }
    const db = getDb();

    const loadPage = (afterId: number, limit: number): Promise<Candidate[]> => db
        .select({
            id: aiAssistants.id, name: aiAssistants.name, role: liveRoleLabel,
            organisationId: aiAssistants.organisationId, userId: aiAssistants.userId, onboardingContext: aiAssistants.onboardingContext,
        })
        .from(aiAssistants)
        // Archiving leaves the switch on for the 14-day grace period; an archived or paused assistant
        // must not be rewritten, and now that a change costs the customer tasks, must not be charged.
        .where(and(
            eq(aiAssistants.autonomousGoalSeeking, true),
            eq(aiAssistants.isActive, true),
            isNull(aiAssistants.archivedAt),
            notInArray(aiAssistants.lifecycleStatus, [...OPTIMIZER_SKIPPED_STATES]),
            gt(aiAssistants.id, afterId),
        ))
        // Cursor on id: every eligible assistant gets a turn, a page at a time (walkByIdCursor).
        .orderBy(asc(aiAssistants.id))
        .limit(limit) as Promise<Candidate[]>;

    let adjusted = 0;
    let failed = 0;
    const tierAllowedByOrg = new Map<number, boolean>();
    const goalAdjustmentTasks = (await getTaskCosts()).weights.goal_adjustment;
    const capacityByOrg = new Map<number, boolean>();

    const handle = async (a: Candidate): Promise<void> => {
        // Eligibility can lapse after a downgrade — re-check the tier each run.
        let allowed = tierAllowedByOrg.get(a.organisationId);
        if (allowed === undefined) {
            allowed = tierAllows('autonomous', await getActiveTierKeyByOrg(db, a.organisationId));
            tierAllowedByOrg.set(a.organisationId, allowed);
        }
        if (!allowed) return;

        // ⚠️ USER-REPORTED GOALS ARE NOT A TRIGGER. This function's entire premise is that an
        // off_track status means the CONTENT strategy is underperforming, so it rewrites the brand
        // voice / audience / strategy / cadence to recover. A manual metric breaks that premise
        // twice over: its value is a step function (one entry a month), so it oscillates between
        // on_track and off_track and would churn the brief on a schedule; and nothing this assistant
        // writes is what moves revenue anyway, so the rewrite would be an unattributable guess
        // applied to the one thing the user hand-authored. Fetch a few and take the first metric
        // that is genuinely ours to influence.
        const offTrackRows = await db
            .select({ id: goals.id, metricKey: goals.metricKey })
            .from(goals)
            .where(and(
                eq(goals.assistantId, a.id),
                eq(goals.organisationId, a.organisationId),
                eq(goals.status, 'off_track'),
                eq(goals.isActive, true),
            ))
            .limit(10);
        const offTrack = offTrackRows.filter(g => !isManualMetric(g.metricKey));
        if (!offTrack.length) return;

        // The customer pays for the change, so ask before spending the model call. Free (0) = no check.
        if (goalAdjustmentTasks > 0) {
            let hasRoom = capacityByOrg.get(a.organisationId);
            if (hasRoom === undefined) {
                hasRoom = await hasTaskCapacity(db, a.organisationId, goalAdjustmentTasks);
                capacityByOrg.set(a.organisationId, hasRoom);
            }
            if (!hasRoom) return;
        }

        // The brief fields the UI + generation read/write live in onboardingContext (NOT
        // configuration.inputs) — see assemble-blueprint.ts / _detailCollect. Read & write there
        // so autonomous changes actually take effect and show on the detail page.
        const ctx = (a.onboardingContext as Record<string, any>) || {};

        // Ask the LLM to pick the single most impactful allowed field and rewrite it.
        const fieldList = Object.entries(AUTONOMOUS_TUNABLE_FIELDS)
            .map(([key, label]) => `- ${key} (${label}): ${ctx[key] ? String(ctx[key]) : '(unset)'}`)
            .join('\n');

        // US-02 — bias the rewrite toward the funnel stage where the off-track metric is leaking.
        const funnel = funnelDiagnosticFor(offTrack[0].metricKey);
        let field = '';
        let newValue = '';
        try {
            const { text } = await gatewayGenerate({
                system: `An AI ${a.role || 'assistant'} is off-track on its growth goal. From the brief fields below, pick the `
                    + `SINGLE field whose improvement would most help recover the goal, and rewrite it. `
                    + (funnel ? `The goal is a ${funnel.stage} metric, so favour changes that pull these levers: ${funnel.focus.join('; ')}. ` : '')
                    + `Respond ONLY with JSON: `
                    + `{"field":"<one of: ${Object.keys(AUTONOMOUS_TUNABLE_FIELDS).join(', ')}>","value":"<rewritten text>"}. `
                    + `If you choose posting_frequency, keep the cadence realistic — between "2 times a week" and "twice a day".`,
                messages: [{ role: 'user', content: `Brief fields:\n${fieldList}` }],
                maxTokens: 300,
                usage: { workspaceId: a.organisationId, assistantId: a.id },
            });
            const parsed = parseModelJson<{ field?: string; value?: string }>(text);
            if (parsed) {
                field = String(parsed.field || '');
                newValue = String(parsed.value || '').trim();
            }
        } catch { return; }

        // Only accept a field on the allow-list with a real, changed value.
        if (!AUTONOMOUS_TUNABLE_FIELDS[field] || !newValue || newValue === (ctx[field] || '')) return;

        const previousValue: string = ctx[field] || '';
        const label = AUTONOMOUS_TUNABLE_FIELDS[field];
        const newCtx = { ...ctx, [field]: newValue };
        await db.update(aiAssistants).set({ onboardingContext: newCtx, updatedAt: new Date() }).where(eq(aiAssistants.id, a.id));

        // AC3.3.3 — audit trail + user notification.
        await db.insert(auditLogs).values({
            userId: a.userId,
            actionType: 'AUTONOMOUS_OPTIMIZE',
            resourceType: 'ai_assistants',
            resourceId: String(a.id),
            previousState: { [field]: previousValue },
            newState: { [field]: newValue },
        }).catch(() => {});
        await createNotification(db, 'goal_autonomous_adjustment', {
            userId: a.userId,
            context: { assistant: { name: a.name }, goal: { label } },
        });
        // Delivered: the brief changed, the audit row and notification are out. Never throws.
        await recordCompletedWork(db, a.organisationId, 'goal_adjustment', { ref: `goal:${offTrack[0].id}:${field}`, assistantId: a.id });
        // One org's later assistants must see this spend before they start another paid change.
        capacityByOrg.delete(a.organisationId);
        adjusted++;
    };

    const walk = await walkByIdCursor<Candidate>({
        startAfterId: await readResumePoint(),
        pageSize: PAGE_SIZE,
        loadPage,
        // One assistant's bad data must not end the night for everyone after it. Nothing is charged
        // on a throw: recordCompletedWork is the last step of handle().
        handle: async (a) => {
            try { await handle(a); } catch (err) {
                failed++;
                console.error('[goal-optimizer] assistant failed', a.id, err instanceof Error ? err.message : err);
            }
        },
        shouldStop: () => Date.now() - startedAt > RUN_BUDGET_MS,
    });

    const result: GoalOptimizerResult = { ...walk, adjusted, failed, durationMs: Date.now() - startedAt };
    // Best-effort: the changes are already saved. This row is the resume point and the only record of
    // the run, since nobody reads a background function's response.
    try {
        await setPlatformConfig(CONFIG_KEYS.GOAL_OPTIMIZER_LAST_RUN, { at: new Date().toISOString(), ...result });
    } catch (err) {
        console.error('[goal-optimizer] could not record the run summary', err);
    }
    return result;
}

/**
 * The scheduled entry point (04:00 UTC) — a DISPATCHER, not the worker.
 *
 * ⚠️ A scheduled function is killed at ~10s. This hands off to the `-background` worker (15-minute
 * limit) and returns immediately. The fetch IS awaited: an un-awaited background invoke can be frozen
 * with the lambda before the request leaves the sandbox, so the worker would never run. Awaiting a
 * `-background` invoke is cheap — the platform answers 202 as soon as it accepts the work.
 */
export default withLambda(async () => {
    const dispatched = await triggerGoalOptimizerRun('daily-cron');
    return {
        statusCode: dispatched ? 202 : 500,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dispatched }),
    };
});
