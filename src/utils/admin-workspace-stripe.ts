// Admin → Workspaces: what Stripe says about a workspace's subscription.
//
// The plans table does not hold the renewal date (expires_at stays empty while a subscription runs),
// so the detail page showed "Renews / ends —" for every paying workspace. And a paid plan on a
// 100%-off coupon looked like a paying customer. Both answers live in Stripe; these read them.
//
// Every Stripe read is bounded by a time limit: the admin page must still open when Stripe is slow.

import type Stripe from 'stripe';
import { DISCOUNT_EXPANDS } from './billing-doc';
import { billedMonthlyFromSubscription, type BilledMonthly } from './billed-mrr';

/** Longest the list or detail page waits for Stripe before showing what it has. */
export const STRIPE_READ_MS = 5000;

export interface SubscriptionTerms {
    status: string;
    /** Next renewal (ISO), when the subscription will renew. */
    renewsAt: string | null;
    /** When it stops (ISO): set to cancel, or already ended. */
    endsAt: string | null;
    /** End of a Stripe trial (ISO) while status is 'trialing': nothing is billed before it. */
    trialEndsAt: string | null;
    billed: BilledMonthly;
}

const isoFromUnix = (s: unknown): string | null => (typeof s === 'number' && s > 0 ? new Date(s * 1000).toISOString() : null);

/** Pure: renewal / end date and billed amount from a Stripe subscription (discounts expanded). */
export function subscriptionTerms(sub: {
    status?: string | null;
    cancel_at?: number | null;
    cancel_at_period_end?: boolean | null;
    ended_at?: number | null;
    trial_end?: number | null;
    items?: { data?: Array<{ current_period_end?: number | null } & Record<string, any>> };
    discounts?: unknown[] | null;
}): SubscriptionTerms {
    const periodEnd = isoFromUnix(sub.items?.data?.[0]?.current_period_end);
    const status = String(sub.status ?? '');
    const ended = status === 'canceled' || status === 'incomplete_expired';
    const endsAt = ended
        ? (isoFromUnix(sub.ended_at) ?? isoFromUnix(sub.cancel_at) ?? periodEnd)
        : (isoFromUnix(sub.cancel_at) ?? (sub.cancel_at_period_end ? periodEnd : null));
    return {
        status,
        renewsAt: ended || endsAt ? null : periodEnd,
        endsAt,
        trialEndsAt: status === 'trialing' ? isoFromUnix(sub.trial_end) : null,
        billed: billedMonthlyFromSubscription(sub as any),
    };
}

/** Resolves to null instead of waiting past `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
        p.finally(() => clearTimeout(timer)),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
}

/** One subscription's terms, or null if Stripe fails or is too slow. */
export async function readSubscriptionTerms(stripe: Stripe, subscriptionId: string, ms = STRIPE_READ_MS): Promise<SubscriptionTerms | null> {
    try {
        const sub = await withTimeout(stripe.subscriptions.retrieve(subscriptionId, { expand: DISCOUNT_EXPANDS }), ms);
        return sub ? subscriptionTerms(sub as any) : null;
    } catch (err) {
        console.warn('[admin-workspaces] could not read subscription', subscriptionId, (err as Error)?.message);
        return null;
    }
}

/** Subscriptions read at once for the list: well inside Stripe's rate limit. */
const LIST_CONCURRENCY = 8;

/**
 * Terms for every subscription on the list, each read with its own time limit, so one slow or
 * rate-limited read leaves only that row unchecked. The whole list also stops at `ms`: reads not
 * started by then are skipped, so a long list never waits 5 s per batch. A subscription Stripe did
 * not answer for is absent from the map; one it answered for is present whatever its status.
 */
export async function readTermsForList(stripe: Stripe, subscriptionIds: string[], ms = STRIPE_READ_MS): Promise<Map<string, SubscriptionTerms>> {
    const ids = [...new Set(subscriptionIds)];
    const out = new Map<string, SubscriptionTerms>();
    const deadline = Date.now() + ms;
    let next = 0;
    const worker = async () => {
        while (next < ids.length) {
            const left = deadline - Date.now();
            if (left <= 0) return;
            const id = ids[next++];
            const t = await readSubscriptionTerms(stripe, id, left);
            if (t) out.set(id, t);
        }
    };
    await Promise.all(Array.from({ length: Math.min(LIST_CONCURRENCY, ids.length) }, worker));
    return out;
}
