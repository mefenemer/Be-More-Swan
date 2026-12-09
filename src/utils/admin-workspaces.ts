// Admin → Workspaces list: one row per workspace with its owner, plan, members, assistants,
// last sign-in and the flags an admin should notice. Read by admin-api?resource=workspaces-summary.
//
// One query with LATERAL subqueries so the list stays a single round trip however many
// workspaces there are. Flags are worked out in plain code (workspaceFlags) so they can be tested.
import { sql } from 'drizzle-orm';
import { FREE_PLAN_TYPES } from '../config/beta-plan';
import type { SubscriptionTerms } from './admin-workspace-stripe';

export interface WorkspaceSummaryRow {
    id: number;
    name: string;
    slug: string | null;
    websiteUrl: string | null;
    createdAt: string | null;
    ownerUserId: number | null;
    ownerName: string | null;
    ownerEmail: string | null;
    planName: string | null;
    planType: string | null;
    planStatus: string | null;
    /** Stripe subscription behind the current plan, if any. Used server-side to read what is billed. */
    stripeSubscriptionId: string | null;
    /** What Stripe bills per month after discounts, in billingCurrency; null when not read. */
    billedMonthly: number | null;
    /** Currency of billedMonthly (the Stripe price's), e.g. GBP or USD. */
    billingCurrency: string | null;
    /** e.g. "LAUNCH100 100% off"; null with no discount. */
    billingDiscount: string | null;
    /** 'stripe' = read from Stripe; 'unchecked' = has a subscription Stripe did not answer for; 'none' = no live paid plan. */
    billingSource: 'stripe' | 'unchecked' | 'none';
    /** Stripe's own status for the subscription when read (active, trialing, past_due, canceled, unpaid …). */
    stripeStatus: string | null;
    /** End of a Stripe trial while trialing: nothing billed before then. */
    trialEndsAt: string | null;
    /** Pays money: a live paid plan whose Stripe subscription bills more than £0 (falls back to the plan when unchecked). */
    paying: boolean;
    members: number;
    activeAssistants: number;
    lastSignInAt: string | null;
    billingReviewRequired: boolean;
    betaAccess: boolean;
    onboardingCompleted: boolean;
    complianceAcceptedAt: string | null;
    flags: WorkspaceFlag[];
}

export type WorkspaceFlag = 'billing_review' | 'past_due' | 'beta' | 'setup_unfinished' | 'terms_not_accepted' | 'no_owner' | 'inactive';

/** Days without a sign-in before a workspace counts as inactive. */
export const INACTIVE_DAYS = 30;

const asIso = (v: unknown): string | null => {
    if (v == null) return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function workspaceFlags(
    w: Pick<WorkspaceSummaryRow, 'billingReviewRequired' | 'planStatus' | 'betaAccess' | 'onboardingCompleted' | 'complianceAcceptedAt' | 'ownerUserId' | 'lastSignInAt' | 'createdAt'>,
    now: Date = new Date(),
): WorkspaceFlag[] {
    const flags: WorkspaceFlag[] = [];
    if (w.billingReviewRequired) flags.push('billing_review');
    if (w.planStatus === 'past_due') flags.push('past_due');
    if (w.betaAccess) flags.push('beta');
    if (!w.onboardingCompleted) flags.push('setup_unfinished');
    if (!w.complianceAcceptedAt) flags.push('terms_not_accepted');
    if (w.ownerUserId == null) flags.push('no_owner');
    // A workspace younger than the window can't have been inactive for it yet.
    const cutoff = now.getTime() - INACTIVE_DAYS * 86_400_000;
    const last = w.lastSignInAt ? new Date(w.lastSignInAt).getTime() : null;
    const created = w.createdAt ? new Date(w.createdAt).getTime() : null;
    if ((last == null || last < cutoff) && (created == null || created < cutoff)) flags.push('inactive');
    return flags;
}

export function mapWorkspaceSummaryRow(r: Record<string, unknown>, now: Date = new Date()): WorkspaceSummaryRow {
    const first = (r.owner_first_name as string | null) ?? '';
    const last = (r.owner_last_name as string | null) ?? '';
    const ownerName = `${first} ${last}`.trim() || null;
    const base = {
        id: Number(r.id),
        name: String(r.name ?? ''),
        slug: (r.slug as string | null) ?? null,
        websiteUrl: (r.website_url as string | null) ?? null,
        createdAt: asIso(r.created_at),
        ownerUserId: r.owner_user_id == null ? null : Number(r.owner_user_id),
        ownerName,
        ownerEmail: (r.owner_email as string | null) ?? null,
        planName: (r.plan_name as string | null) ?? null,
        planType: (r.plan_type as string | null) ?? null,
        planStatus: (r.plan_status as string | null) ?? null,
        stripeSubscriptionId: (r.stripe_subscription_id as string | null) ?? null,
        billedMonthly: null,
        billingCurrency: null,
        billingDiscount: null,
        billingSource: 'none' as const,
        stripeStatus: null,
        trialEndsAt: null,
        paying: false,
        members: Number(r.members ?? 0),
        activeAssistants: Number(r.active_assistants ?? 0),
        lastSignInAt: asIso(r.last_sign_in_at),
        billingReviewRequired: r.billing_review_required === true,
        betaAccess: r.beta_access === true,
        onboardingCompleted: r.onboarding_completed === true,
        complianceAcceptedAt: asIso(r.compliance_accepted_at),
    };
    return { ...base, flags: workspaceFlags(base, now) };
}

const LIVE_STATUSES = ['active', 'past_due', 'cancelling', 'downgrading'];

/** A live plan that is not a free, card-less one (beta / trial). */
export function onPaidPlan(w: Pick<WorkspaceSummaryRow, 'planStatus' | 'planType'>): boolean {
    return LIVE_STATUSES.includes(w.planStatus ?? '') && !(FREE_PLAN_TYPES as readonly string[]).includes(w.planType ?? '');
}

/** Stripe statuses that are being charged now. 'trialing' is not: nothing is billed until the trial ends. */
const STRIPE_CHARGING = ['active', 'past_due'];

/**
 * Works out who actually pays. A paid plan on a 100%-off coupon used to count as "Paying"
 * (Kudzu, Be More Swan's own workspace: £0.00 first payments). `terms` holds what Stripe said per
 * subscription (readTermsForList); null means Stripe was not reachable at all.
 * - Stripe did not answer for it → the plan decides, marked 'unchecked'.
 * - Stripe answered and it is canceled / unpaid / incomplete while our plan says live → NOT paying,
 *   with stripeStatus shown, because that mismatch is what an admin most needs to see.
 * - Trialing → not paying yet (trialEndsAt shown).
 * - Active / past_due → paying when it bills more than £0 after discounts.
 */
export function applyStripeBilling(rows: WorkspaceSummaryRow[], terms: Map<string, SubscriptionTerms> | null): WorkspaceSummaryRow[] {
    return rows.map((w) => {
        const none = { billedMonthly: null, billingCurrency: null, billingDiscount: null, stripeStatus: null, trialEndsAt: null };
        if (!onPaidPlan(w) || !w.stripeSubscriptionId) return { ...w, ...none, billingSource: 'none', paying: false };
        const t = terms?.get(w.stripeSubscriptionId);
        if (!t) return { ...w, ...none, billingSource: 'unchecked', paying: true };
        return {
            ...w,
            billedMonthly: t.billed.monthly,
            billingCurrency: t.billed.currency,
            billingDiscount: t.billed.discount,
            stripeStatus: t.status,
            trialEndsAt: t.trialEndsAt,
            billingSource: 'stripe',
            paying: STRIPE_CHARGING.includes(t.status) && t.billed.monthly > 0,
        };
    });
}

// The plan shown is the workspace's current one: a live status first (active, past_due,
// cancelling, downgrading), then the newest. The owner is the earliest-joined 'owner' member.
export const WORKSPACE_SUMMARY_SQL = sql`
    SELECT
        o.id, o.name, o.slug, o.website_url, o.created_at,
        o.billing_review_required, o.beta_access, o.onboarding_completed, o.compliance_accepted_at,
        own.user_id    AS owner_user_id,
        own.first_name AS owner_first_name,
        own.last_name  AS owner_last_name,
        own.email      AS owner_email,
        p.plan_name, p.plan_type, p.status AS plan_status, p.stripe_subscription_id,
        (SELECT COUNT(*)::int FROM user_organisations uo WHERE uo.organisation_id = o.id) AS members,
        (SELECT COUNT(*)::int FROM ai_assistants a
            WHERE a.organisation_id = o.id AND a.is_active AND a.archived_at IS NULL) AS active_assistants,
        -- Any current member's latest sign-in, wherever it landed: a magic-link sign-in is saved
        -- against the user's active workspace only, so a member of two workspaces would otherwise
        -- leave the second one looking unused. Uses login_events (user_id, created_at).
        (SELECT MAX(le.created_at) FROM user_organisations uo
            JOIN login_events le ON le.user_id = uo.user_id
            WHERE uo.organisation_id = o.id) AS last_sign_in_at
    FROM organisations o
    LEFT JOIN LATERAL (
        SELECT uo.user_id, u.first_name, u.last_name, u.email
        FROM user_organisations uo
        JOIN users u ON u.id = uo.user_id
        WHERE uo.organisation_id = o.id AND uo.role = 'owner'
        ORDER BY uo.joined_at ASC
        LIMIT 1
    ) own ON TRUE
    LEFT JOIN LATERAL (
        SELECT pl.plan_name, pl.plan_type, pl.status, pl.stripe_subscription_id
        FROM plans pl
        WHERE pl.organisation_id = o.id
        ORDER BY (pl.status IN ('active', 'past_due', 'cancelling', 'downgrading')) DESC, pl.created_at DESC
        LIMIT 1
    ) p ON TRUE
    ORDER BY o.created_at DESC NULLS LAST, o.id DESC
`;
