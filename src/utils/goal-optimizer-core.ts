// src/utils/goal-optimizer-core.ts
// The rules of "goals that correct themselves", free of the database, the model gateway and Netlify, so
// they can be run with fakes (tests/goal-optimizer-background.test.ts). The worker
// (netlify/functions/autonomous-goal-optimizer.ts → runGoalOptimizer) supplies the real deps.
//
// Per assistant, in this order — and the order is the contract:
//   1. the org's plan still allows it              (eligibility can lapse after a downgrade)
//   2. a goal is off track, user-reported ones aside
//   3. NOT already adjusted in the last ADJUST_COOLDOWN_MS  ← a rerun on the same night is a no-op
//   4. the org has room for goal_adjustment tasks  ← asked BEFORE the model is paid for
//   5. the model picks one allowed field and rewrites it
//   6. save + audit row in ONE transaction, only if the brief is still what the model read
//      (compare-and-swap) — so the once-a-night guard in 3 can never miss a saved change
//   7. tell the owner (retried once)
//   8. charge goal_adjustment — ONLY when 6 and 7 both landed
//
// Before every assistant the run also asks whether Admin switched AI off, and stops if so (AI off at the
// start = no walk, summary still written). One run at a time: a run lock in platform_config.
//
// The walk saves a summary even when it fails partway (`error`), with the resume point at the last
// assistant it finished, so a failed night neither vanishes nor starts again from the old point.

import { walkByIdCursor } from './id-cursor-walk';
import { AUTONOMOUS_TUNABLE_FIELDS, funnelDiagnosticFor, isManualMetric } from '../config/goal-metrics';
import { parseModelJson } from './model-json';

/**
 * One assistant is adjusted at most once in this window. The cron is daily, so 20h is "not again
 * tonight" with slack for a run that starts late. It is what makes a second run harmless: a retried
 * background invoke, a staging dispatch the 5-second hand-off timed out on, or a manual POST to
 * run-goal-optimizer would otherwise rewrite the same briefs again and charge for each one twice.
 */
export const ADJUST_COOLDOWN_MS = 20 * 60 * 60_000;

export type OptimizerAssistant = {
    id: number; name: string; role: string | null; organisationId: number; userId: number; onboardingContext: unknown;
};

export interface OptimizerDeps {
    now(): number;
    budgetMs: number;
    pageSize: number;
    /** Admin → Money → Task costs. 0 = free: no capacity check. */
    goalAdjustmentTasks: number;
    readResumePoint(): Promise<number | null>;
    /** Admin's global AI switch. Asked at the start and before every assistant: a run lasts up to 12 minutes. */
    aiDisabled(): Promise<boolean>;
    /**
     * Take the run lock atomically. False = another run holds a fresh lock: this one does nothing and
     * writes nothing, so two overlapping runs can never overwrite each other's resume point.
     */
    claimRun(runId: string): Promise<boolean>;
    /** Release the lock, only if this run still holds it. Best-effort: a stale lock expires anyway. */
    releaseRun(runId: string): Promise<void>;
    /**
     * Note on the lock row that a run was turned away (it holds no summary of its own), WITHOUT
     * extending the holder's lease. Best-effort.
     */
    noteSkipped(runId: string): Promise<void>;
    loadPage(afterId: number, limit: number): Promise<OptimizerAssistant[]>;
    tierAllows(organisationId: number): Promise<boolean>;
    offTrackGoals(a: OptimizerAssistant): Promise<Array<{ id: number; metricKey: string }>>;
    adjustedSince(assistantId: number, since: Date): Promise<boolean>;
    hasCapacity(organisationId: number, tasks: number): Promise<boolean>;
    generate(a: OptimizerAssistant, system: string, user: string): Promise<string>;
    /**
     * ONE transaction: write newCtx only if onboarding_context still equals a.onboardingContext AND the
     * assistant is still eligible (switch on, not paused/archived — a page is read minutes before its last
     * assistant is reached), and insert the audit row. 'saved' = both written; 'changed' = the brief
     * changed meanwhile; 'ineligible' = the assistant stopped being eligible (nothing written either way).
     * Throws (and writes nothing) if either fails. The audit row is what adjustedSince reads, so it
     * must never be missing for a change that was saved.
     */
    saveWithAudit(a: OptimizerAssistant, newCtx: Record<string, unknown>, change: { field: string; previousValue: string; newValue: string }): Promise<SaveOutcome>;
    /** True when the owner's notification was written. */
    notify(a: OptimizerAssistant, label: string): Promise<boolean>;
    charge(a: OptimizerAssistant, ref: string): Promise<void>;
    writeSummary(summary: GoalOptimizerResult & { at: string }): Promise<void>;
    log?(msg: string, detail?: unknown): void;
}

export interface GoalOptimizerResult {
    scanned: number;
    adjusted: number;
    /** Threw before anything was saved. */
    failed: number;
    /** Brief saved and audited, but the owner's notification did not land, so it was NOT charged. Logged. */
    savedUncharged: number;
    /** Already adjusted inside ADJUST_COOLDOWN_MS. */
    skippedRecent: number;
    /** The brief changed while the model was writing (an owner edit or a concurrent run). */
    conflicts: number;
    /** Switched off, paused or archived by the owner after its page was read: not written, not charged. */
    becameIneligible: number;
    pages: number;
    truncated: boolean;
    resumeAfterId: number | null;
    durationMs: number;
    /** Set when the walk itself failed partway (e.g. a page read). */
    error?: string;
    /** Set when Admin had AI switched off at the start, or switched it off during the run. */
    haltReason?: 'ai_disabled';
}

type Outcome = 'skipped' | 'recent' | 'conflict' | 'ineligible' | 'adjusted' | 'saved_uncharged';
export type SaveOutcome = 'saved' | 'changed' | 'ineligible';

/** Another run held the lock: nothing was done and nothing was written. */
export interface GoalOptimizerSkipped { skipped: 'already_running' }

export async function runGoalOptimizerCore(deps: OptimizerDeps): Promise<GoalOptimizerResult | GoalOptimizerSkipped> {
    const runId = `${deps.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const log = deps.log ?? ((msg: string, detail?: unknown) => console.error(msg, detail ?? ''));
    if (!(await deps.claimRun(runId))) {
        // A warning, not an error: an overlapping trigger is expected now and then, not a failure.
        (deps.log ?? ((msg: string, detail?: unknown) => console.warn(msg, detail ?? '')))(
            '[goal-optimizer] another run holds the lock — this one does nothing', { runId });
        // The caller still answered 202, so leave a trace where an operator looks: the lock row.
        try { await deps.noteSkipped(runId); } catch (err) { log('[goal-optimizer] could not note the skipped run', String(err)); }
        return { skipped: 'already_running' };
    }
    try {
        return await runLocked(deps);
    } finally {
        try { await deps.releaseRun(runId); }
        catch (err) { log('[goal-optimizer] could not release the run lock (it frees itself when stale)', { runId, err: String(err) }); }
    }
}

async function runLocked(deps: OptimizerDeps): Promise<GoalOptimizerResult> {
    const startedAt = deps.now();
    const log = deps.log ?? ((msg: string, detail?: unknown) => console.error(msg, detail ?? ''));
    const counts = { adjusted: 0, failed: 0, savedUncharged: 0, skippedRecent: 0, conflicts: 0, becameIneligible: 0 };
    const tierAllowedByOrg = new Map<number, boolean>();
    const capacityByOrg = new Map<number, boolean>();

    const optimizeOne = async (a: OptimizerAssistant): Promise<Outcome> => {
        // 1. Eligibility can lapse after a downgrade — re-check the tier each run.
        let allowed = tierAllowedByOrg.get(a.organisationId);
        if (allowed === undefined) {
            allowed = await deps.tierAllows(a.organisationId);
            tierAllowedByOrg.set(a.organisationId, allowed);
        }
        if (!allowed) return 'skipped';

        // 2. ⚠️ USER-REPORTED GOALS ARE NOT A TRIGGER. This feature's entire premise is that an
        // off_track status means the CONTENT strategy is underperforming, so it rewrites the brand
        // voice / audience / strategy / cadence to recover. A manual metric breaks that premise
        // twice over: its value is a step function (one entry a month), so it oscillates between
        // on_track and off_track and would churn the brief on a schedule; and nothing this assistant
        // writes is what moves revenue anyway, so the rewrite would be an unattributable guess
        // applied to the one thing the user hand-authored. Take the first metric that is genuinely
        // ours to influence.
        const offTrack = (await deps.offTrackGoals(a)).filter(g => !isManualMetric(g.metricKey));
        if (!offTrack.length) return 'skipped';

        // 3. Not twice in one night, however many times the worker is started.
        if (await deps.adjustedSince(a.id, new Date(deps.now() - ADJUST_COOLDOWN_MS))) return 'recent';

        // 4. The customer pays for the change, so ask before spending the model call. Free (0) = no check.
        if (deps.goalAdjustmentTasks > 0) {
            let hasRoom = capacityByOrg.get(a.organisationId);
            if (hasRoom === undefined) {
                hasRoom = await deps.hasCapacity(a.organisationId, deps.goalAdjustmentTasks);
                capacityByOrg.set(a.organisationId, hasRoom);
            }
            if (!hasRoom) return 'skipped';
        }

        // 5. The brief fields the UI + generation read/write live in onboardingContext (NOT
        // configuration.inputs) — see assemble-blueprint.ts / _detailCollect. Read & write there
        // so autonomous changes actually take effect and show on the detail page.
        const ctx = (a.onboardingContext as Record<string, any>) || {};
        const fieldList = Object.entries(AUTONOMOUS_TUNABLE_FIELDS)
            .map(([key, label]) => `- ${key} (${label}): ${ctx[key] ? String(ctx[key]) : '(unset)'}`)
            .join('\n');
        // US-02 — bias the rewrite toward the funnel stage where the off-track metric is leaking.
        const funnel = funnelDiagnosticFor(offTrack[0].metricKey);
        const system = `An AI ${a.role || 'assistant'} is off-track on its growth goal. From the brief fields below, pick the `
            + `SINGLE field whose improvement would most help recover the goal, and rewrite it. `
            + (funnel ? `The goal is a ${funnel.stage} metric, so favour changes that pull these levers: ${funnel.focus.join('; ')}. ` : '')
            + `Respond ONLY with JSON: `
            + `{"field":"<one of: ${Object.keys(AUTONOMOUS_TUNABLE_FIELDS).join(', ')}>","value":"<rewritten text>"}. `
            + `If you choose posting_frequency, keep the cadence realistic — between "2 times a week" and "twice a day".`;

        let field = '';
        let newValue = '';
        try {
            const parsed = parseModelJson<{ field?: string; value?: string }>(await deps.generate(a, system, `Brief fields:\n${fieldList}`));
            if (parsed) {
                field = String(parsed.field || '');
                newValue = String(parsed.value || '').trim();
            }
        } catch { return 'skipped'; }

        // Only accept a field on the allow-list with a real, changed value.
        if (!AUTONOMOUS_TUNABLE_FIELDS[field] || !newValue || newValue === (ctx[field] || '')) return 'skipped';

        // 6. Compare-and-swap: never overwrite an edit made while the model was writing, and never let
        // two concurrent runs both write (and both charge) the same assistant. AC3.3.3's audit row goes
        // in the same transaction: if it fails, the change is rolled back (and counted as failed).
        const previousValue: string = ctx[field] || '';
        const label = AUTONOMOUS_TUNABLE_FIELDS[field];
        const saved = await deps.saveWithAudit(a, { ...ctx, [field]: newValue }, { field, previousValue, newValue });
        if (saved === 'changed') return 'conflict';
        if (saved === 'ineligible') return 'ineligible';

        // 7. AC3.3.3 — tell the owner. The brief is already changed, so try twice.
        let told = false;
        for (let attempt = 0; attempt < 2 && !told; attempt++) {
            try { told = await deps.notify(a, label); } catch { told = false; }
        }
        if (!told) log('[goal-optimizer] brief saved but the owner was NOT notified', { assistantId: a.id, field });

        // 8. Delivered only when the change is saved, logged and the owner told. Otherwise not charged.
        if (!told) return 'saved_uncharged';
        await deps.charge(a, `goal:${offTrack[0].id}:${field}`);
        // One org's later assistants must see this spend before they start another paid change.
        capacityByOrg.delete(a.organisationId);
        return 'adjusted';
    };

    let haltReason: 'ai_disabled' | undefined;
    let lastFinished: number | null = null;
    let handled = 0;
    const previousResume = await deps.readResumePoint();
    let walk: { scanned: number; pages: number; truncated: boolean; resumeAfterId: number | null };
    let error: string | undefined;
    if (await deps.aiDisabled()) {
        // AI off at the start: no walk, but still write the summary — it is the only record of the run,
        // and a stale one reads as "the cron stopped dispatching". Keep the resume point.
        haltReason = 'ai_disabled';
        walk = { scanned: 0, pages: 0, truncated: false, resumeAfterId: previousResume };
    } else try {
        walk = await walkByIdCursor<OptimizerAssistant>({
            startAfterId: previousResume,
            pageSize: deps.pageSize,
            loadPage: deps.loadPage,
            // One assistant's bad data must not end the night for everyone after it.
            handle: async (a) => {
                try {
                    const outcome = await optimizeOne(a);
                    if (outcome === 'adjusted') counts.adjusted++;
                    else if (outcome === 'recent') counts.skippedRecent++;
                    else if (outcome === 'conflict') counts.conflicts++;
                    else if (outcome === 'ineligible') counts.becameIneligible++;
                    else if (outcome === 'saved_uncharged') counts.savedUncharged++;
                } catch (err) {
                    counts.failed++;
                    log('[goal-optimizer] assistant failed', { assistantId: a.id, err: err instanceof Error ? err.message : String(err) });
                }
                lastFinished = a.id;
                handled++;
            },
            shouldStop: async () => {
                if (deps.now() - startedAt > deps.budgetMs) return true;
                // Admin's kill switch must stop a run already going, not just the next one.
                if (await deps.aiDisabled()) { haltReason = 'ai_disabled'; return true; }
                return false;
            },
        });
    } catch (err) {
        // The walk itself broke (a page read). Keep what was done: resume after the last assistant
        // finished, or where this run started if it finished none.
        error = err instanceof Error ? err.message : String(err);
        walk = { scanned: handled, pages: 0, truncated: true, resumeAfterId: lastFinished ?? previousResume };
        log('[goal-optimizer] run failed partway', { error, resumeAfterId: walk.resumeAfterId });
    }

    const result: GoalOptimizerResult = {
        ...walk,
        ...counts,
        durationMs: deps.now() - startedAt,
        ...(error ? { error } : {}),
        ...(haltReason ? { haltReason } : {}),
    };
    // Best-effort: the changes are already saved. This row is the resume point and the only record of
    // the run, since nobody reads a background function's response.
    try {
        await deps.writeSummary({ at: new Date(deps.now()).toISOString(), ...result });
    } catch (err) {
        log('[goal-optimizer] could not record the run summary', String(err));
    }
    return result;
}
