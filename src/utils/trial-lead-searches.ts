// src/utils/trial-lead-searches.ts
// A free trial includes TRIAL_LEAD_SEARCHES lead searches (owner decision 2026-12-30).
//
// One search counts as one task, but its paid contact lookups alone can cost us up to about £1.60
// (docs/lead-generator-completeness-plan.md §5.3), so the trial's 150 tasks did not cap what a
// card-less workspace could spend. Paid and beta plans are not affected.
//
// ── Where the count lives ────────────────────────────────────────────────────
// A zero-unit task_ledger row per started run, keyed by the run's job_id. NOT a count of
// discovery_jobs: cancelling, pausing or archiving a search DELETES its unfinished job, so a trial
// could spend, cancel and start again for ever. The ledger is append-only. Zero units because the
// task itself is still charged when the run delivers (work-metering.ts), not here.
//
// ── Two halves ───────────────────────────────────────────────────────────────
//   • trialSearchAllowance — read-only, for the buttons and the dispatcher: refuse in plain words.
//   • claimTrialSearch     — the real gate, called by the worker as a run starts. Every way of
//     starting a search ends there, so a new door that forgets the first check still cannot overspend.
//
// Both fail OPEN, like every other spend guard here: a database fault must not read as "limit reached",
// and each run's own cost caps still apply.

import { sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { TRIAL_LEAD_SEARCHES } from '../config/discovery-limits';
import { getPeriodStart } from './atomic-cap-check';
import { TRIAL_PLAN_TYPE } from './trial';

type Db = ReturnType<typeof getDb>;
type Executor = Pick<Db, 'execute'>;

export const TRIAL_SEARCH_KIND = 'trial_lead_search';

export interface TrialSearchAllowance {
    /** False on any paid or beta plan: no limit applies. */
    onTrial: boolean;
    ok: boolean;
    used: number;
    limit: number;
}

const UNLIMITED: TrialSearchAllowance = { onTrial: false, ok: true, used: 0, limit: TRIAL_LEAD_SEARCHES };

async function readAllowance(db: Executor, organisationId: number): Promise<TrialSearchAllowance> {
    // A run that failed before making a single web search spent next to nothing and gave the user
    // nothing, so it does not use one up. A run whose job row is gone was cancelled: it counts.
    const rows = await db.execute<{ on_trial: boolean; used: number }>(sql`
        SELECT
          -- A workspace has ONE plan row (plans.organisation_id is unique): paying rewrites it.
          EXISTS (SELECT 1 FROM plans WHERE organisation_id = ${organisationId}
                     AND plan_type = ${TRIAL_PLAN_TYPE} AND status = 'active') AS on_trial,
          (SELECT COUNT(*)::int FROM task_ledger l
             LEFT JOIN discovery_jobs j ON j.job_id = l.ref
            WHERE l.organisation_id = ${organisationId} AND l.kind = ${TRIAL_SEARCH_KIND}
              AND NOT (j.id IS NOT NULL AND j.status = 'failed' AND j.search_calls_made = 0)) AS used`);
    const row = (rows as unknown as Array<{ on_trial: boolean; used: number }>)[0];
    if (!row?.on_trial) return UNLIMITED;
    const used = Number(row.used);
    return { onTrial: true, ok: used < TRIAL_LEAD_SEARCHES, used, limit: TRIAL_LEAD_SEARCHES };
}

/** How many of the trial's lead searches are left. Never throws. */
export async function trialSearchAllowance(db: Db, organisationId: number): Promise<TrialSearchAllowance> {
    try {
        return await readAllowance(db, organisationId);
    } catch (err) {
        console.error('[trial-lead-searches] could not read the allowance; allowing the search', organisationId, err);
        return UNLIMITED;
    }
}

/**
 * May this run start? Records it if so. Safe to call again for the same run: a run already counted is
 * always allowed to carry on. The lock makes two searches started together take turns, so both cannot
 * have the last place. Never throws.
 */
export async function claimTrialSearch(
    db: Db,
    params: { organisationId: number; assistantId: number | null; jobId: string },
): Promise<boolean> {
    const { organisationId, assistantId, jobId } = params;
    try {
        return await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${TRIAL_SEARCH_KIND}), ${organisationId}::int)`);
            const already = await tx.execute(sql`
                SELECT 1 FROM task_ledger
                 WHERE organisation_id = ${organisationId} AND kind = ${TRIAL_SEARCH_KIND} AND ref = ${jobId} LIMIT 1`);
            if ((already as unknown as unknown[]).length > 0) return true;
            const allowance = await readAllowance(tx, organisationId);
            if (!allowance.onTrial) return true;
            if (!allowance.ok) return false;
            await tx.execute(sql`
                INSERT INTO task_ledger (organisation_id, period_start, kind, units, source, assistant_id, ref)
                VALUES (${organisationId}, ${getPeriodStart().toISOString()}, ${TRIAL_SEARCH_KIND}, 0, 'work', ${assistantId}, ${jobId})`);
            return true;
        });
    } catch (err) {
        console.error('[trial-lead-searches] could not count the search; allowing it', organisationId, err);
        return true;
    }
}

/** The one sentence shown wherever a trial's searches have run out. */
export function trialSearchLimitMessage(limit: number = TRIAL_LEAD_SEARCHES): string {
    return `Your free trial includes ${limit} lead searches and you have used them all. `
        + 'Choose a plan on the Billing page to keep searching. The leads you have found stay here.';
}
