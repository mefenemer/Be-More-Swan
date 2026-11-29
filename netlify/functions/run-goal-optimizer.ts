// netlify/functions/run-goal-optimizer.ts
// On-demand HTTP trigger for goals that correct themselves (autonomous-goal-optimizer). Netlify runs
// scheduled functions ONLY on the production deploy, so staging (a branch deploy of `staging`) never
// fires the 04:00 UTC cron. .github/workflows/staging-crons.yml calls this instead, and it dispatches
// the SAME background worker, so staging behaves like prod. Mirrors run-strategy-agent.ts.
//
// ⚠️ THIS DISPATCHES; IT DOES NOT WAIT. The caller gets an ack (`{dispatched:true}`), not a result.
// The outcome lands in platform_config (`goal_optimizer.last_run`).
//
// AUTH: shared secret (CRON_TRIGGER_SECRET) as `Authorization: Bearer <secret>`. Fails closed when the
// secret is unset — the worker spends model budget and, once priced, customers' tasks.
//
// POST /.netlify/functions/run-goal-optimizer → 202 { ok, dispatched }

import { withLambda } from '@netlify/aws-lambda-compat';
import { triggerGoalOptimizerRun } from '../../src/utils/trigger-goal-optimizer';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) {
        console.warn('[run-goal-optimizer] CRON_TRIGGER_SECRET is not set — endpoint disabled.');
        return { statusCode: 503, body: JSON.stringify({ ok: false, error: 'Trigger not configured.' }) };
    }
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    if (auth.replace(/^Bearer\s+/i, '').trim() !== secret) {
        return { statusCode: 401, body: JSON.stringify({ ok: false, error: 'Unauthorized.' }) };
    }

    const dispatched = await triggerGoalOptimizerRun('manual-trigger');
    return {
        statusCode: dispatched ? 202 : 502,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            ok: dispatched,
            dispatched,
            note: 'The run happens in the background. Its outcome is saved as goal_optimizer.last_run, not in this response.',
        }),
    };
});
