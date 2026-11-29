// netlify/functions/autonomous-goal-optimizer-background.ts
// The goal optimizer's actual worker ("goals that correct themselves"). Dispatched (awaited) by
// autonomous-goal-optimizer.ts on the 04:00 UTC cron, and by run-goal-optimizer.ts on staging.
//
// ── Why this file exists ─────────────────────────────────────────────────────
// The run makes one model call per off-track assistant, and since PR #950 every plan is eligible.
// A scheduled Netlify function is killed at ~10s — enough for one or two model calls across ALL
// customers. The `-background` suffix buys 15 minutes; runGoalOptimizer stops starting new
// assistants at RUN_BUDGET_MS and the next night resumes where it stopped.
//
// ── Nothing here answers to a user ───────────────────────────────────────────
// A background invoke returns 202 immediately and the caller is gone by the time this finishes. The
// run's outcome is persisted to platform_config (`goal_optimizer.last_run`); the response body is
// never read. Do not add a meaningful response here expecting someone to read it.
//
// AUTH: the same shared secret as every other cron worker. Fails closed when unset — an open version
// would let anyone spend the platform's model budget AND the customers' tasks.
//
// POST /.netlify/functions/autonomous-goal-optimizer-background { reason? }

import { withLambda } from '@netlify/aws-lambda-compat';
import { runGoalOptimizer } from './autonomous-goal-optimizer';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) {
        console.warn('[goal-optimizer-background] CRON_TRIGGER_SECRET is not set — worker disabled.');
        return { statusCode: 503, body: JSON.stringify({ ok: false, error: 'Worker not configured.' }) };
    }
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    if (auth.replace(/^Bearer\s+/i, '').trim() !== secret) {
        return { statusCode: 401, body: JSON.stringify({ ok: false, error: 'Unauthorized.' }) };
    }

    try {
        const result = await runGoalOptimizer();
        // Logged rather than returned: see the header note — nobody is listening for this body.
        console.log('[goal-optimizer-background] run complete', JSON.stringify(result));
        return { statusCode: 200, body: JSON.stringify(result) };
    } catch (err) {
        // 200, not 500: a failed background invoke may be retried, and nobody reads this body anyway.
        // A failure partway through a walk is already caught inside the run and saved to
        // goal_optimizer.last_run; this only catches set-up failures (settings, task costs).
        console.error('[goal-optimizer-background] run failed', err);
        return { statusCode: 200, body: JSON.stringify({ error: 'Goal optimizer run failed.' }) };
    }
});
