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
// The per-assistant rules live in src/utils/goal-optimizer-core.ts (tested with fakes): at most one
// change per assistant in 20 hours, so a retried or repeated run is a no-op; the save is a
// compare-and-swap on the brief the model read, in one transaction with the audit row; the owner is
// told (retried once); the charge comes last and only when all of that landed. Admin's AI switch is
// asked before every assistant, so switching AI off stops a run already going.
//
// Cost: each change applied spends the customer's tasks (goal_adjustment, Admin → Money → Task costs),
// asked BEFORE the model call and recorded only after the change is saved, logged and notified. A run
// that changes nothing costs nothing. At the cap the assistant is skipped until the allowance resets.

import { and, asc, eq, gt, gte, isNull, notInArray, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { aiAssistants, goals, auditLogs } from '../../db/schema';
import { createNotification } from '../../src/utils/notify';
import { getActiveTierKeyByOrg } from '../../src/utils/plan-features';
import { tierAllows } from '../../src/config/goal-metrics';
import { CONFIG_KEYS, getPlatformConfig, isGlobalAiDisabled, setPlatformConfig } from '../../src/utils/platform-config';
import { runGoalOptimizerCore, type GoalOptimizerResult, type GoalOptimizerSkipped, type OptimizerAssistant, type SaveOutcome } from '../../src/utils/goal-optimizer-core';
import { triggerGoalOptimizerRun } from '../../src/utils/trigger-goal-optimizer';
import { getTaskCosts } from '../../src/utils/task-costs';
import { hasTaskCapacity, recordCompletedWork } from '../../src/utils/work-metering';
import { gatewayGenerate } from '../../src/lib/ai-gateway';
import { withLambda } from '@netlify/aws-lambda-compat';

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
/** A stale lock (a killed run) frees itself after this; the worker's hard limit is 15 minutes. */
const LOCK_STALE_MINUTES = 16;

/**
 * Who may be rewritten (and charged): the owner's switch is on and the assistant is live. Used by the
 * page read AND again inside the save, because a page is read minutes before its last assistant is reached.
 */
const stillEligible = () => and(
    eq(aiAssistants.autonomousGoalSeeking, true),
    eq(aiAssistants.isActive, true),
    isNull(aiAssistants.archivedAt),
    notInArray(aiAssistants.lifecycleStatus, [...OPTIMIZER_SKIPPED_STATES]),
);

/** Every applied change writes one audit row with this action; the once-a-night guard reads it back. */
const AUDIT_ACTION = 'AUTONOMOUS_OPTIMIZE';

export type { GoalOptimizerResult, GoalOptimizerSkipped } from '../../src/utils/goal-optimizer-core';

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
 *
 * The rules (order, the once-a-night guard, charge-last) live in runGoalOptimizerCore so they can be
 * tested with fakes; this function only supplies the real database, model gateway and settings.
 */
export async function runGoalOptimizer(): Promise<GoalOptimizerResult | GoalOptimizerSkipped> {
    const db = getDb();

    return runGoalOptimizerCore({
        now: () => Date.now(),
        budgetMs: RUN_BUDGET_MS,
        pageSize: PAGE_SIZE,
        goalAdjustmentTasks: (await getTaskCosts()).weights.goal_adjustment,
        readResumePoint,
        // Cached for 30s by platform-config, so asking before every assistant costs nothing.
        aiDisabled: isGlobalAiDisabled,

        // Atomic: the INSERT … ON CONFLICT only takes the row when it is free (released) or stale (older
        // than the worker's 15-minute hard limit, so a killed run cannot hold it forever). Both times are
        // the database's own now(), so a naive timestamp column cannot skew the comparison.
        claimRun: async (runId) => {
            const rows = await db.execute(sql`
                INSERT INTO platform_config (key, value, updated_at)
                VALUES (${CONFIG_KEYS.GOAL_OPTIMIZER_LOCK}, ${JSON.stringify({ runId })}::jsonb, now())
                ON CONFLICT (key) DO UPDATE
                   -- Carry the last turned-away run over, so the trace outlives the next claim.
                   SET value = EXCLUDED.value || jsonb_strip_nulls(jsonb_build_object(
                           'lastSkippedAt', platform_config.value->'lastSkippedAt',
                           'lastSkippedRunId', platform_config.value->'lastSkippedRunId')),
                       updated_at = now()
                 WHERE platform_config.value ? 'releasedAt'
                    OR platform_config.updated_at < now() - make_interval(mins => ${LOCK_STALE_MINUTES})
                RETURNING key`);
            // postgres-js returns an iterable RowList (see admin-api.ts); RETURNING gives a row only when taken.
            return [...(rows as unknown as Iterable<unknown>)].length > 0;
        },
        releaseRun: async (runId) => {
            await db.execute(sql`
                UPDATE platform_config
                   SET value = value || jsonb_build_object('releasedAt', now()::text)
                 WHERE key = ${CONFIG_KEYS.GOAL_OPTIMIZER_LOCK} AND value->>'runId' = ${runId}`);
        },

        // Adds lastSkipped to the holder's row but leaves updated_at alone, so the lease is not extended.
        noteSkipped: async (runId) => {
            await db.execute(sql`
                UPDATE platform_config
                   SET value = value || jsonb_build_object('lastSkippedAt', now()::text, 'lastSkippedRunId', ${runId}::text)
                 WHERE key = ${CONFIG_KEYS.GOAL_OPTIMIZER_LOCK}`);
        },

        loadPage: (afterId, limit) => db
            .select({
                id: aiAssistants.id, name: aiAssistants.name, role: liveRoleLabel,
                organisationId: aiAssistants.organisationId, userId: aiAssistants.userId, onboardingContext: aiAssistants.onboardingContext,
            })
            .from(aiAssistants)
            // Archiving leaves the switch on for the 14-day grace period; an archived or paused assistant
            // must not be rewritten, and now that a change costs the customer tasks, must not be charged.
            .where(and(stillEligible(), gt(aiAssistants.id, afterId)))
            // Cursor on id: every eligible assistant gets a turn, a page at a time (walkByIdCursor).
            .orderBy(asc(aiAssistants.id))
            .limit(limit) as Promise<OptimizerAssistant[]>,

        tierAllows: async (orgId) => tierAllows('autonomous', await getActiveTierKeyByOrg(db, orgId)),

        offTrackGoals: (a) => db
            .select({ id: goals.id, metricKey: goals.metricKey })
            .from(goals)
            .where(and(
                eq(goals.assistantId, a.id),
                eq(goals.organisationId, a.organisationId),
                eq(goals.status, 'off_track'),
                eq(goals.isActive, true),
            ))
            .limit(10),

        // The once-a-night guard reads the audit row every applied change writes (same transaction as the
        // change). Indexed by audit_logs_autonomous_optimize_idx (db/z-audit-logs-goal-optimizer-index.sql).
        adjustedSince: async (assistantId, since) => {
            const [row] = await db
                .select({ id: auditLogs.id })
                .from(auditLogs)
                .where(and(
                    eq(auditLogs.actionType, AUDIT_ACTION),
                    eq(auditLogs.resourceType, 'ai_assistants'),
                    eq(auditLogs.resourceId, String(assistantId)),
                    gte(auditLogs.createdAt, since),
                ))
                .limit(1);
            return !!row;
        },

        hasCapacity: (orgId, tasks) => hasTaskCapacity(db, orgId, tasks),

        generate: async (a, system, user) => (await gatewayGenerate({
            system,
            messages: [{ role: 'user', content: user }],
            maxTokens: 300,
            usage: { workspaceId: a.organisationId, assistantId: a.id },
        })).text,

        // Compare-and-swap + audit row in ONE transaction — see saveGoalChange below.
        saveWithAudit: (a, newCtx, change) => saveGoalChange(db, a, newCtx, change),

        // createNotification never throws; false = not written (including an admin-disabled template,
        // in which case the owner is not told and so is not charged).
        notify: (a, label) => createNotification(db, 'goal_autonomous_adjustment', {
            userId: a.userId,
            context: { assistant: { name: a.name }, goal: { label } },
        }),

        // Delivered: the brief changed, the audit row and notification are out. Never throws.
        charge: (a, ref) => recordCompletedWork(db, a.organisationId, 'goal_adjustment', { ref, assistantId: a.id }),

        writeSummary: (summary) => setPlatformConfig(CONFIG_KEYS.GOAL_OPTIMIZER_LAST_RUN, summary),
    });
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

/**
 * Compare-and-swap on the brief the model read, and the audit row, in ONE transaction: an owner edit
 * or a second run in the meantime wins (nothing written), and a saved change always has the audit row
 * that adjustedSince reads, so the once-a-night guard cannot miss it. Exported (with a db parameter)
 * so the SQL itself can be run against a real Postgres, not just source-scanned.
 */
export function saveGoalChange(
    db: Pick<ReturnType<typeof getDb>, 'transaction'>,
    a: OptimizerAssistant,
    newCtx: Record<string, unknown>,
    { field, previousValue, newValue }: { field: string; previousValue: string; newValue: string },
): Promise<SaveOutcome> {
    return db.transaction(async (tx) => {
        const before = a.onboardingContext == null ? null : JSON.stringify(a.onboardingContext);
        const rows = await tx.update(aiAssistants)
            .set({ onboardingContext: newCtx, updatedAt: new Date() })
            .where(and(
                eq(aiAssistants.id, a.id),
                sql`${aiAssistants.onboardingContext} IS NOT DISTINCT FROM ${before}::jsonb`,
                // Re-checked at write time: the owner may have switched it off, paused or archived the
                // assistant in the minutes since its page was read. Then nothing is written or charged.
                stillEligible(),
            ))
            .returning({ id: aiAssistants.id });
        if (!rows.length) {
            // Nothing written. Say why, so the summary tells an owner edit from an owner switch-off.
            const [still] = await tx.select({ id: aiAssistants.id }).from(aiAssistants)
                .where(and(eq(aiAssistants.id, a.id), stillEligible())).limit(1);
            return still ? 'changed' : 'ineligible';
        }
        await tx.insert(auditLogs).values({
            userId: a.userId,
            actionType: AUDIT_ACTION,
            resourceType: 'ai_assistants',
            resourceId: String(a.id),
            previousState: { [field]: previousValue },
            newState: { [field]: newValue },
        });
        return 'saved';
    });
}
