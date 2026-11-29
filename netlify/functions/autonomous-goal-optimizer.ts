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
// Cost: each change applied spends the customer's tasks (goal_adjustment, Admin → Money → Task costs),
// asked BEFORE the model call and recorded only after the change is saved, logged and notified. A run
// that changes nothing costs nothing. At the cap the assistant is skipped until the allowance resets.

import { Handler } from '@netlify/functions';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { aiAssistants, goals, auditLogs } from '../../db/schema';
import { createNotification } from '../../src/utils/notify';
import { getActiveTierKeyByOrg } from '../../src/utils/plan-features';
import { tierAllows, AUTONOMOUS_TUNABLE_FIELDS, funnelDiagnosticFor, isManualMetric } from '../../src/config/goal-metrics';
import { isGlobalAiDisabled } from '../../src/utils/platform-config';
import { getTaskCosts } from '../../src/utils/task-costs';
import { hasTaskCapacity, recordCompletedWork } from '../../src/utils/work-metering';
import { gatewayGenerate } from '../../src/lib/ai-gateway';
import { withLambda } from '@netlify/aws-lambda-compat';
import { parseModelJson } from '../../src/utils/model-json';

import { liveRoleLabel } from '../../src/utils/live-role-label';
const BATCH = 50;
// A scheduled function is killed at ~10s (see netlify.toml, autonomous-strategy-agent). Stop STARTING
// paid model calls once this much has gone, so a run ends cleanly instead of mid-write.
const START_BUDGET_MS = 7_000;
// Lifecycle states that must never be rewritten (or charged): the owner stopped this assistant.
export const OPTIMIZER_SKIPPED_STATES = ['paused', 'system_paused', 'archived'] as const;

export default withLambda(async () => {
    if (await isGlobalAiDisabled()) return { statusCode: 200, body: JSON.stringify({ skipped: 'ai_disabled' }) };
    const db = getDb();
    const startedAt = Date.now();

    const candidates = await db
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
        ))
        // Random, not insertion order: with every plan eligible, a fixed first 50 (and a run cut short
        // by START_BUDGET_MS) would starve everyone after them night after night.
        .orderBy(sql`random()`)
        .limit(BATCH);

    let adjusted = 0;
    const tierAllowedByOrg = new Map<number, boolean>();
    const goalAdjustmentTasks = (await getTaskCosts()).weights.goal_adjustment;
    const capacityByOrg = new Map<number, boolean>();

    for (const a of candidates) {
        if (Date.now() - startedAt > START_BUDGET_MS) break;
        // Eligibility can lapse after a downgrade — re-check the tier each run.
        let allowed = tierAllowedByOrg.get(a.organisationId);
        if (allowed === undefined) {
            allowed = tierAllows('autonomous', await getActiveTierKeyByOrg(db, a.organisationId));
            tierAllowedByOrg.set(a.organisationId, allowed);
        }
        if (!allowed) continue;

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
        if (!offTrack.length) continue;

        // The customer pays for the change, so ask before spending the model call. Free (0) = no check.
        if (goalAdjustmentTasks > 0) {
            let hasRoom = capacityByOrg.get(a.organisationId);
            if (hasRoom === undefined) {
                hasRoom = await hasTaskCapacity(db, a.organisationId, goalAdjustmentTasks);
                capacityByOrg.set(a.organisationId, hasRoom);
            }
            if (!hasRoom) continue;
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
        } catch { continue; }

        // Only accept a field on the allow-list with a real, changed value.
        if (!AUTONOMOUS_TUNABLE_FIELDS[field] || !newValue || newValue === (ctx[field] || '')) continue;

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
    }

    return { statusCode: 200, body: JSON.stringify({ candidates: candidates.length, adjusted }) };
});
