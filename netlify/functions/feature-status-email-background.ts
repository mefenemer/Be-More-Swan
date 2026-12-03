// feature-status-email-background.ts — emails a feature request's submitter and voters about a status move
// (src/utils/feature-status-email.ts). 15-minute ceiling, so a popular idea's voters all get theirs.
//
//   POST { featureId, status }   Bearer CRON_TRIGGER_SECRET — started only by admin-feature-requests.ts
//
// Waits SETTLE_MS, then re-reads the card: if it has moved on since (a slip on the board, or an admin
// changed their mind), nothing is sent for the stale status. Stops starting new sends 11 minutes into sending and logs how many were left.
import type { HandlerEvent } from '@netlify/functions';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { featureRequests } from '../../db/schema';
import { isFeatureStatus } from '../../src/utils/feature-requests';
import { emailsForStatus, sendFeatureStatusEmails, SETTLE_MS } from '../../src/utils/feature-status-email';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { withLambda } from '@netlify/aws-lambda-compat';

/** Measured from when sending starts, after the SETTLE_MS wait: 2 + 11 min stays inside the 15-minute ceiling. */
const STOP_STARTING_AFTER_MS = 11 * 60 * 1000;
/** Resend's default limit is a few requests a second; this keeps well under it. */
const EMAIL_GAP_MS = 350;

export default withLambda(async (event: HandlerEvent) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) return { statusCode: 503, body: 'Trigger not configured.' };
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    if (auth.replace(/^Bearer\s+/i, '').trim() !== secret) return { statusCode: 401, body: 'Unauthorized.' };

    let body: { featureId?: number; status?: string } = {};
    try { body = JSON.parse(event.body || '{}'); } catch { /* validated below */ }
    const featureId = Number(body.featureId);
    if (!Number.isInteger(featureId) || featureId <= 0 || !isFeatureStatus(body.status) || !emailsForStatus(body.status)) {
        return { statusCode: 400, body: 'featureId and an emailing status required.' };
    }

    await new Promise((r) => setTimeout(r, SETTLE_MS));
    const db = getDb();
    const [feature] = await db.select({ id: featureRequests.id, title: featureRequests.title, status: featureRequests.status, submittedBy: featureRequests.submittedBy })
        .from(featureRequests).where(eq(featureRequests.id, featureId)).limit(1);
    if (!feature) return { statusCode: 404, body: 'Request not found.' };
    if (feature.status !== body.status) {
        console.log(`[feature-status-email] #${featureId} is now ${feature.status}, not ${body.status}: nothing sent.`);
        return { statusCode: 200, body: JSON.stringify({ skipped: 'status moved on' }) };
    }

    const base = resolveBaseUrl(event.headers) || process.env.BASE_URL || 'https://bemoreswan.com';
    const result = await sendFeatureStatusEmails(db, {
        feature: { id: feature.id, title: feature.title, submittedBy: feature.submittedBy },
        status: body.status, base, stopAfterMs: STOP_STARTING_AFTER_MS, gapMs: EMAIL_GAP_MS,
    });
    console.log(`[feature-status-email] #${featureId} → ${body.status}`, result);
    return { statusCode: 200, body: JSON.stringify(result) };
});
