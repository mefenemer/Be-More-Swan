// netlify/functions/run-newsletter-sequences.ts
// On-demand HTTP trigger for the email-flow worker (process-newsletter-sequences.ts). Netlify runs scheduled
// functions ONLY on the production deploy, so on staging no email flow ever started somebody who joined a segment,
// sent a step or stopped early. This runs the SAME tick over HTTP. Mirrors run-sequence-sends.ts.
//
// AUTH: shared secret (CRON_TRIGGER_SECRET) as `Authorization: Bearer <secret>`. Fails closed when the secret is
// unset — this endpoint sends customers' emails.
//
// POST /.netlify/functions/run-newsletter-sequences  → 200 { segmentStarts, due, sent, halted, … }

import { withLambda } from '@netlify/aws-lambda-compat';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { drainNewsletterSequences } from './process-newsletter-sequences';

/** Small enough to finish inside the 26s an HTTP function gets (netlify.toml): one cut off mid-send repeats an email. */
const BATCH = 10;

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) {
        console.warn('[run-newsletter-sequences] CRON_TRIGGER_SECRET is not set — endpoint disabled.');
        return { statusCode: 503, body: JSON.stringify({ ok: false, error: 'Trigger not configured.' }) };
    }
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token !== secret) return { statusCode: 401, body: JSON.stringify({ ok: false, error: 'Unauthorized.' }) };

    const baseUrl = resolveBaseUrl((event.headers || {}) as Record<string, string | undefined>);
    if (!baseUrl) return { statusCode: 500, body: JSON.stringify({ ok: false, error: 'BASE_URL is not configured.' }) };

    try {
        return await drainNewsletterSequences(baseUrl, BATCH);
    } catch (err) {
        console.error('[run-newsletter-sequences]', err);
        return { statusCode: 500, body: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'error' }) };
    }
});
