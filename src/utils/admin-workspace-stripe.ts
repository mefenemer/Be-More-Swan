// Admin → Workspaces: what Stripe says about a workspace's subscription.
//
// The plans table does not hold the renewal date (expires_at stays empty while a subscription runs),
// so the detail page showed "Renews / ends —" for every paying workspace. And a paid plan on a
// 100%-off coupon looked like a paying customer. Both answers live in Stripe; these read them.
//
// Every Stripe read is bounded by a time limit: the admin page must still open when Stripe is slow.

import type Stripe from 'stripe';
import { DISCOUNT_EXPANDS } from './billing-doc';
import { billedMonthlyFromSubscription, billedMonthlyBySubscription, type BilledMonthly } from './billed-mrr';

/** Longest the list or detail page waits for Stripe before showing what it has. */
export const STRIPE_READ_MS = 5000;

export interface SubscriptionTerms {
    status: string;
    /** Next renewal (ISO), when the subscription will renew. */
    renewsAt: string | null;
    /** When it stops (ISO): set to cancel, or already ended. */
    endsAt: string | null;
    billed: BilledMonthly;
}

const isoFromUnix = (s: unknown): string | null => (typeof s === 'number' && s > 0 ? new Date(s * 1000).toISOString() : null);

/** Pure: renewal / end date and billed amount from a Stripe subscription (discounts expanded). */
export function subscriptionTerms(sub: {
    status?: string | null;
    cancel_at?: number | null;
    cancel_at_period_end?: boolean | null;
    ended_at?: number | null;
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

/** Billed monthly amount per subscription for the list, or null if Stripe is too slow as a whole. */
export function readBilledForList(stripe: Stripe, subscriptionIds: string[], ms = STRIPE_READ_MS): Promise<Map<string, BilledMonthly> | null> {
    if (!subscriptionIds.length) return Promise.resolve(new Map());
    return withTimeout(billedMonthlyBySubscription(stripe, subscriptionIds), ms).catch(() => null);
}
