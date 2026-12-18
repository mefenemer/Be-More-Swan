// src/utils/platform-review-request.ts
// An admin emails a workspace owner asking for a review of Be More Swan. One path for both buttons:
// Admin → Customers → Beta testers (admin-beta.ts) and Admin → Workspaces → a workspace
// (admin-platform-reviews.ts, action 'request_review').
//
// The email's main buttons go STRAIGHT to Trustpilot and G2 — no sign-in in between (owner,
// 2026-12-18). Both buttons go to everyone alike, whoever they are: choosing a site per customer by
// how happy they seem is review gating, which both sites and UK law forbid. A smaller link still
// opens the in-app form, which is the only place a review becomes quotable on our own pages.
//
// Which email (freeAccessFor): beta testers get the beta wording, workspaces an admin gave free access
// get the "free access from Be More Swan" wording — both ask them to say so (DMCC Act 2024) — and
// everyone else gets the customer wording, which offers nothing.

import { and, eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { organisations, platformReviewAsks, platformReviews, userOrganisations, users } from '../../db/schema';
import { sendTemplatedEmail } from './email';
import { CONFIG_KEYS, getPlatformConfig } from './platform-config';
import { cleanDestinations, freeAccessDetail, recordRequest, type Destinations, type FreeAccess } from './platform-reviews';

type Db = ReturnType<typeof getDb>;

export const REVIEW_REQUEST_TRIGGERS = {
    beta: 'platform_review_request',
    free: 'platform_review_request_free',
    customer: 'platform_review_request_customer',
} as const;

/** Pure: which email. Anyone we gave free access to must be asked to disclose it. */
export const triggerFor = (f: FreeAccess) =>
    f === 'beta' ? REVIEW_REQUEST_TRIGGERS.beta : f === 'comped' ? REVIEW_REQUEST_TRIGGERS.free : REVIEW_REQUEST_TRIGGERS.customer;

export type ReviewRequestResult =
    | { ok: true; to: string; triggerKey: string }
    | { ok: false; status: number; error: string };

/** Pure: both links are needed, because the email shows both buttons to everyone. */
export function missingDestinations(d: Destinations): string | null {
    const missing = [!d.trustpilot && 'Trustpilot', !d.g2 && 'G2'].filter(Boolean);
    return missing.length ? `Add the ${missing.join(' and ')} review link${missing.length > 1 ? 's' : ''} in Admin → Reviews first.` : null;
}

/** Pure: the email's merge values. The rating is never an input. */
export function reviewRequestVars(o: { firstName: string | null; workspaceName: string | null; baseUrl: string; destinations: Destinations }) {
    return {
        user: { first_name: o.firstName || undefined },
        workspace: { name: o.workspaceName || undefined },
        review: { trustpilot_url: o.destinations.trustpilot || '', g2_url: o.destinations.g2 || '' },
        link: { action_url: `${o.baseUrl}/workspace.html?review=1` },
    };
}

/** The workspace's owner (the first owner row, as admin-workspace-detail.ts orders them). */
export async function workspaceOwner(db: Db, organisationId: number) {
    const [row] = await db.select({
        userId: users.id, email: users.email, firstName: users.firstName, orgName: organisations.name,
    }).from(userOrganisations)
        .innerJoin(users, eq(users.id, userOrganisations.userId))
        .innerJoin(organisations, eq(organisations.id, userOrganisations.organisationId))
        .where(and(eq(userOrganisations.organisationId, organisationId), eq(userOrganisations.role, 'owner')))
        .orderBy(userOrganisations.joinedAt)
        .limit(1);
    return row ?? null;
}

export async function sendReviewRequest(db: Db, o: {
    organisationId: number; ownerUserId: number | null; ownerEmail: string | null; ownerFirstName: string | null;
    workspaceName: string | null; adminId: number; baseUrl: string;
}): Promise<ReviewRequestResult> {
    if (!o.ownerUserId || !o.ownerEmail) return { ok: false, status: 400, error: 'This workspace has no owner to ask.' };
    const [[done], [ask]] = await Promise.all([
        db.select({ id: platformReviews.id }).from(platformReviews).where(eq(platformReviews.userId, o.ownerUserId)).limit(1),
        db.select().from(platformReviewAsks).where(eq(platformReviewAsks.userId, o.ownerUserId)).limit(1),
    ]);
    if (done) return { ok: false, status: 409, error: 'They have already left a review.' };
    if (ask?.optedOutAt) return { ok: false, status: 409, error: 'They asked not to be asked for a review.' };

    const dest = cleanDestinations(await getPlatformConfig(CONFIG_KEYS.REVIEW_DESTINATIONS).catch(() => null));
    const destinations = dest.ok ? dest.value : {};
    const missing = missingDestinations(destinations);
    if (missing) return { ok: false, status: 409, error: missing };

    // Under-disclosing is the risk, so a Stripe we could not read stops the send (freeAccessDetail).
    const free = await freeAccessDetail(db, o.organisationId);
    if (free.noStripeKey) return { ok: false, status: 500, error: 'No Stripe key is set here, so a free coupon cannot be checked and nothing was sent.' };
    if (free.stripeUnchecked) return { ok: false, status: 503, error: 'Could not check Stripe for a free coupon just now, so nothing was sent. Try again in a minute.' };
    const triggerKey = triggerFor(free.access);
    const sent = await sendTemplatedEmail({
        triggerKey, to: o.ownerEmail,
        vars: reviewRequestVars({ firstName: o.ownerFirstName, workspaceName: o.workspaceName, baseUrl: o.baseUrl, destinations }),
    });
    if (!sent) return { ok: false, status: 502, error: 'The email did not send — the template may be switched off in Comms.' };
    await recordRequest(db, o.ownerUserId, o.adminId);
    return { ok: true, to: o.ownerEmail, triggerKey };
}
