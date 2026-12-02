// netlify/functions/run-lead-sends.ts
// On-demand HTTP trigger for the background first-email sender (process-lead-sends.ts, Leads board
// Phase 1b). Netlify runs scheduled functions ONLY on the production deploy, so staging drives the
// queue through this endpoint (.github/workflows/staging-crons.yml). Same drain, same gates.
//
// AUTH: shared secret (CRON_TRIGGER_SECRET) as `Authorization: Bearer <secret>`. Fails closed when
// the secret is unset — this endpoint sends email from tenants' mailboxes.
//
// POST /.netlify/functions/run-lead-sends  → 200 { ok, orgs, claimed, sent, skipped, waiting, paused, finished }

import { withLambda } from '@netlify/aws-lambda-compat';
import { drainLeadSends } from './process-lead-sends';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) {
        console.warn('[run-lead-sends] CRON_TRIGGER_SECRET is not set — endpoint disabled.');
        return { statusCode: 503, body: JSON.stringify({ ok: false, error: 'Trigger not configured.' }) };
    }
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token !== secret) return { statusCode: 401, body: JSON.stringify({ ok: false, error: 'Unauthorized.' }) };

    try {
        const result = await drainLeadSends();
        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, ...result }),
        };
    } catch (err) {
        console.error('[run-lead-sends]', err);
        return { statusCode: 500, body: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'error' }) };
    }
});
