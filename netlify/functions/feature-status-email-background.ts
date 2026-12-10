// feature-status-email-background.ts — emails a feature request's submitter and voters (src/utils/feature-status-email.ts).
// 15-minute ceiling, so a popular idea's voters all get theirs.
//
//   POST <FeatureEmailJob>   Bearer CRON_TRIGGER_SECRET — started by admin-feature-requests.ts (board move, Merge)
//                            and check-fixes-live.ts (the Feature pipeline released it)
//
// Before sending it re-reads the card and sends nothing if the news no longer holds:
//   • board move: waits SETTLE_MS first, then the card must still be at that status (a slip undone in time);
//   • pipeline release: the card must be Released and carry the title the job named (a wrong-site job stops);
//   • Merge: the card must be Duplicate and merged into the request the job named.
// Stops starting new sends 11 minutes into sending (2 + 11 stays inside the 15-minute ceiling).
import type { HandlerEvent } from '@netlify/functions';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { featureRequests } from '../../db/schema';
import { isFeatureStatus, isPublicStatus } from '../../src/utils/feature-requests';
import { emailsForStatus, sendFeatureStatusEmails, SETTLE_MS, type FeatureEmailKind } from '../../src/utils/feature-status-email';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { withLambda } from '@netlify/aws-lambda-compat';

const STOP_STARTING_AFTER_MS = 11 * 60 * 1000;
/** Resend's default limit is a few requests a second; this keeps well under it. */
const EMAIL_GAP_MS = 350;
const MAX_MERGED_PEOPLE = 5000;

export default withLambda(async (event: HandlerEvent) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret) return { statusCode: 503, body: 'Trigger not configured.' };
    const auth = event.headers['authorization'] || event.headers['Authorization'] || '';
    if (auth.replace(/^Bearer\s+/i, '').trim() !== secret) return { statusCode: 401, body: 'Unauthorized.' };

    let body: { featureId?: number; status?: string; settle?: boolean; expectTitle?: string; kind?: string; intoId?: number; userIds?: unknown; voters?: boolean } = {};
    try { body = JSON.parse(event.body || '{}'); } catch { /* validated below */ }
    const featureId = Number(body.featureId);
    if (!Number.isInteger(featureId) || featureId <= 0) return { statusCode: 400, body: 'featureId required.' };

    const merged = body.kind === 'merged';
    const intoId = Number(body.intoId);
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, MAX_MERGED_PEOPLE) : [];
    if (merged) {
        if (!Number.isInteger(intoId) || intoId <= 0 || intoId === featureId) return { statusCode: 400, body: 'intoId required.' };
    } else if (!isFeatureStatus(body.status) || !emailsForStatus(body.status)) {
        return { statusCode: 400, body: 'an emailing status required.' };
    }

    if (!merged && body.settle !== false) await new Promise((r) => setTimeout(r, SETTLE_MS));
    const db = getDb();
    const card = async (id: number) => (await db.select({ id: featureRequests.id, title: featureRequests.title, status: featureRequests.status, submittedBy: featureRequests.submittedBy, mergedIntoId: featureRequests.mergedIntoId })
        .from(featureRequests).where(eq(featureRequests.id, id)).limit(1))[0];
    const feature = await card(featureId);
    if (!feature) return { statusCode: 404, body: 'Request not found.' };

    const skip = (why: string) => {
        console.log(`[feature-status-email] #${featureId}: ${why}, nothing sent.`);
        return { statusCode: 200, body: JSON.stringify({ skipped: why }) };
    };
    let kind: FeatureEmailKind;
    let intoTitle: string | null = null;
    if (merged) {
        if (feature.status !== 'duplicate' || feature.mergedIntoId !== intoId) return skip(`not merged into #${intoId}`);
        const into = await card(intoId);
        if (!into) return skip(`#${intoId} not found`);
        // Joined a request that isn't public (only Planned and later are): don't show its title (FR#93).
        intoTitle = isPublicStatus(into.status) ? into.title : null;
        kind = 'merged';
    } else {
        if (feature.status !== body.status) return skip(`now ${feature.status}, not ${body.status}`);
        if (body.settle === false && body.expectTitle !== feature.title) return skip('title does not match the job');
        kind = body.status as FeatureEmailKind;
    }

    const base = resolveBaseUrl(event.headers) || process.env.BASE_URL || 'https://bemoreswan.com';
    const result = await sendFeatureStatusEmails(db, {
        feature: { id: feature.id, title: feature.title, submittedBy: feature.submittedBy, intoTitle, intoId: merged ? intoId : null },
        // A private request's voters never hear its title (votersMayHear in admin-feature-requests.ts): submitter only.
        kind, base, voterIds: merged ? userIds : (body.voters === false ? [] : undefined),
        stopAfterMs: STOP_STARTING_AFTER_MS, gapMs: EMAIL_GAP_MS,
    });
    console.log(`[feature-status-email] #${featureId} ${kind}`, result);
    return { statusCode: 200, body: JSON.stringify(result) };
});
