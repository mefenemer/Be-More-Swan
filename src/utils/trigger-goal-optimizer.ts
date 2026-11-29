// src/utils/trigger-goal-optimizer.ts
// Kick off the goal optimizer's background worker ("goals that correct themselves").
//
// ── Why the run is a background function at all ──────────────────────────────
// The nightly run makes one model call per off-track assistant, and since PR #950 every plan is
// eligible. A scheduled Netlify function is killed at ~10s — room for one or two model calls across
// ALL customers — so the work moved to autonomous-goal-optimizer-background (15-minute budget).
//
// Both entry points (the 04:00 UTC cron and the staging HTTP trigger run-goal-optimizer) dispatch
// through here, so there is one definition of how the worker is invoked and authorised.
//
// Modelled on trigger-strategy-agent.ts, including the awaited-fetch rule below.

import { resolveBaseUrl } from './base-url';

/** How long to wait for the background invoke to be ACCEPTED (not to finish). */
const DISPATCH_TIMEOUT_MS = 5_000;

export const GOAL_OPTIMIZER_WORKER_PATH = '/.netlify/functions/autonomous-goal-optimizer-background';

/**
 * Fire the background run. Resolves true when the platform accepted the work.
 *
 * ⚠️ The fetch IS awaited on purpose. An un-awaited fetch can be frozen along with the lambda
 * before the request leaves the sandbox, so the worker would never be invoked at all — the failure
 * mode recorded in [[background-trigger-must-be-awaited]]. Awaiting a `-background` invoke is cheap:
 * the platform answers 202 as soon as it accepts the job, not when the job finishes.
 */
export async function triggerGoalOptimizerRun(reason: string): Promise<boolean> {
    const secret = process.env.CRON_TRIGGER_SECRET;
    const baseUrl = resolveBaseUrl();
    if (!secret || !baseUrl) {
        console.error('[trigger-goal-optimizer] NOT dispatched — '
            + (!secret ? 'CRON_TRIGGER_SECRET unset' : 'base URL unresolved')
            + '; no goals will be corrected this run.');
        return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
    try {
        const res = await fetch(`${baseUrl}${GOAL_OPTIMIZER_WORKER_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
            body: JSON.stringify({ reason }),
            signal: controller.signal,
        });
        // 202 is the success case for a background invoke. Anything else means the work was not
        // accepted, and saying so beats a silent no-op that looks exactly like "nothing off track".
        if (res.status !== 202 && !res.ok) {
            console.error('[trigger-goal-optimizer] worker refused the dispatch', { status: res.status });
            return false;
        }
        return true;
    } catch (err) {
        console.error('[trigger-goal-optimizer] dispatch failed — no goals corrected this run:',
            err instanceof Error ? err.message : err);
        return false;
    } finally {
        clearTimeout(timer);
    }
}
