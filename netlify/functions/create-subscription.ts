import { config } from 'dotenv';
import * as path from 'path';
import Stripe from 'stripe';
import { promoCodeIsForSomeoneElse } from '../../src/utils/coupon-rules';

config({ path: path.resolve(process.cwd(), '.env') });

import { Handler } from '@netlify/functions';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq, and, ne, notInArray } from 'drizzle-orm';
import { FREE_PLAN_TYPES } from '../../src/config/beta-plan';
import { retireBetaPlanBeforePaid, afterPaidPlanStarted } from '../../src/utils/beta-ending';
import { users, masterPlans, plans, payments } from '../../db/schema';
import { createNotification } from '../../src/utils/notify';
import { requireTenant } from '../../src/utils/tenant';
import { resolveActionNotifications, PAYMENT_RESTORED_TYPES } from '../../src/utils/notification-actions';
import { ANNUAL_DISCOUNT, annualAmountGbp, resolveAnnualPriceId, resolveMonthlyPriceId } from '../../src/utils/stripe-price';
import { withLambda } from '@netlify/aws-lambda-compat';

const connectionString = process.env.NETLIFY_DATABASE_URL;
if (!connectionString) throw new Error('CRITICAL: NETLIFY_DATABASE_URL is missing.');
const stripeSecret = process.env.STRIPE_SECRET_KEY;
if (!stripeSecret) throw new Error('CRITICAL: STRIPE_SECRET_KEY is missing.');

const pgClient = postgres(connectionString);
const db = drizzle({ client: pgClient });
const stripe = new Stripe(stripeSecret, { apiVersion: '2026-05-27.dahlia' });

export default withLambda(async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

  try {
    // 1. AUTH + resolve the active organisation (verifies membership; never trusts the claim alone).
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { userId: currentUserId, organisationId: orgId } = ctx;

    const [user] = await db.select().from(users).where(eq(users.id, currentUserId)).limit(1);
    if (!user || user.status !== 'active') {
      return { statusCode: 403, body: JSON.stringify({ error: 'Account not active.' }) };
    }

    // Double-charge guard: if this org already has an active plan, do NOT create another
    // Stripe subscription (confirming its card would charge the customer a second time while
    // the webhook's plan insert would collide on plans_one_active_per_org_unique). Report
    // no-payment-due so the frontend routes the already-subscribed user to their dashboard,
    // matching the £0 already-provisioned response shape.
    // A free plan (beta or the 14-day trial) does not count: a paid plan replaces it (beta-ending.ts).
    const [activePlan] = await db
      .select({ id: plans.id, planName: plans.planName })
      .from(plans)
      .where(and(eq(plans.organisationId, orgId), eq(plans.status, 'active'), notInArray(plans.planType, [...FREE_PLAN_TYPES])))
      .limit(1);
    if (activePlan) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          data: { requiresPayment: false, alreadySubscribed: true, planName: activePlan.planName },
        }),
      };
    }

    const { tier, billingCycle: rawCycle, promotionCodeId } = JSON.parse(event.body || '{}');
    if (!tier) return { statusCode: 400, body: JSON.stringify({ error: 'Missing tier.' }) };

    const billingCycle: 'monthly' | 'annual' = rawCycle === 'annual' ? 'annual' : 'monthly';


    // 2. LOOK UP MASTER PLAN
    const tierKey = tier.toLowerCase();
    const [masterPlan] = await db.select().from(masterPlans)
      .where(eq(masterPlans.tierKey, tierKey))
      .limit(1);
    if (!masterPlan) return { statusCode: 400, body: JSON.stringify({ error: 'Invalid plan tier.' }) };

    // Compute charge amount based on billing cycle
    const monthlyGbp    = Number(masterPlan.monthlyPriceGbp);
    // Annual: exactly the yearly figure pricing.html advertises (stripe-price.ts annualAmountGbp).
    const baseChargeGbp = billingCycle === 'annual' ? annualAmountGbp(monthlyGbp) : monthlyGbp;

    // SC3: Apply promotion code discount if provided (validated by validate-promo.ts)
    let chargeGbp        = baseChargeGbp;
    let discountAmountGbp: number | null = null;
    let promoForSomeoneElse = false;
    // The Stripe customer a tied code belongs to (a free workspace invite). Stripe checks the code
    // against this exact customer, so the subscription must be made on it, not on whichever
    // customer with this email happens to be newest.
    let promoCustomer: Stripe.Customer | null = null;
    if (promotionCodeId) {
        try {
            const promoCode = await stripe.promotionCodes.retrieve(promotionCodeId, { expand: ['promotion.coupon', 'customer'] });
            // A code tied to one customer (a free workspace invite) is for that email only. Stripe
            // would refuse it below too; this says so before a subscription is made.
            if (promoCodeIsForSomeoneElse(promoCode.customer as any, user.email)) promoForSomeoneElse = true;
            else if (promoCode.customer && typeof promoCode.customer !== 'string') promoCustomer = promoCode.customer as Stripe.Customer;
            const coupon    = promoCode.promotion.coupon;
            if (coupon && typeof coupon !== 'string' && coupon.valid) {
                if (coupon.percent_off) {
                    discountAmountGbp = parseFloat((baseChargeGbp * coupon.percent_off / 100).toFixed(2));
                } else if (coupon.amount_off) {
                    discountAmountGbp = coupon.amount_off / 100;
                }
                if (discountAmountGbp !== null) {
                    chargeGbp = Math.max(0, parseFloat((baseChargeGbp - discountAmountGbp).toFixed(2)));
                }
            }
        } catch (promoErr: any) {
            console.warn('[create-subscription] Could not retrieve promo code — ignoring:', promoErr.message);
        }
        if (promoForSomeoneElse) {
            return { statusCode: 400, body: JSON.stringify({ error: 'This code is not valid or has expired.' }) };
        }
    }

    const billingCycleLabel = billingCycle === 'annual'
        ? `Annual subscription (${Math.round((1 - ANNUAL_DISCOUNT) * 100)}% off)`
        : 'Monthly subscription';

    // 3. RESOLVE STRIPE CUSTOMER — reuse an existing one for this user so repeated
    // checkout inits (page reloads, re-applying a promo) don't spawn duplicate Stripe
    // customers. customers.list by email is immediately consistent (unlike the search
    // index), so a customer created moments ago is found on the very next call.
    const customerName = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
    let customer: Stripe.Customer;
    const existingCustomers = promoCustomer ? null : await stripe.customers.list({ email: user.email, limit: 1 });
    const reuse = promoCustomer ?? existingCustomers?.data[0] ?? null;
    if (reuse) {
      customer = reuse;
      // Ensure our linking metadata is present (customers created elsewhere may lack it).
      if (customer.metadata?.auraUserId !== user.id.toString()) {
        customer = await stripe.customers.update(customer.id, {
          metadata: { ...customer.metadata, auraUserId: user.id.toString() },
        });
      }
    } else {
      customer = await stripe.customers.create({
        email: user.email,
        name: customerName,
        metadata: { auraUserId: user.id.toString() },
      });
    }

    // Cancel abandoned incomplete subscriptions from earlier inits in THIS checkout.
    // Each promo re-apply / reload creates a fresh default_incomplete subscription;
    // only the one the user actually confirms should survive. Clean them up now
    // instead of waiting ~23h for Stripe to auto-expire them. Only 'incomplete' subs
    // are touched, so active / past_due subscriptions are never affected.
    try {
      const staleSubs = await stripe.subscriptions.list({
        customer: customer.id,
        status: 'incomplete',
        limit: 100,
      });
      for (const stale of staleSubs.data) {
        await stripe.subscriptions.cancel(stale.id);
      }
    } catch (cleanupErr: any) {
      console.warn('[create-subscription] Could not cancel stale incomplete subscriptions:', cleanupErr?.message);
    }

    // 4. CREATE THE SUBSCRIPTION — single source of truth for the charge.
    // ── Single-subscription pattern ─────────────────────────────────────────────
    // We create ONE subscription in `default_incomplete` state and hand its first
    // invoice's PaymentIntent to the browser to confirm. Confirming that PI both
    // takes the first payment AND activates the subscription, so the customer is
    // charged exactly once.
    //
    // Previously this endpoint created a standalone PaymentIntent and then BOTH the
    // webhook (payment_intent.succeeded) and confirm-payment.ts each called
    // subscriptions.create — every subscription with a saved card immediately
    // invoices, so the first period was charged two or three times. Creating the
    // subscription up front (and having the webhook/confirm-payment reuse it rather
    // than create new ones) eliminates that double-charge.
    // Resolve the Stripe Price for this subscription. BOTH cycles derive their amount from
    // master_plans.monthly_price_gbp — the single source the Admin → Plans tab updates — so this
    // path can never drift from the Plans tab (no hardcoded price IDs). A stable lookup_key that
    // encodes the amount means repeated checkout inits (reloads, promo re-applies) reuse the same
    // Price, and a price change is picked up transparently: a new amount → new lookup_key → new Price.
    let stripePriceId: string;
    if (billingCycle === 'annual') {
      // Annual plans bill the yearly sum once a year, on the plan's OWN product (stripe-price.ts) so
      // reconciliation can tell which plan an annual subscriber is on.
      stripePriceId = await resolveAnnualPriceId(stripe, masterPlan);
    } else {
      // Monthly: resolve via the shared helper — derives the amount from master_plans and reuses a
      // stable Price by lookup_key (the single source shared with billing-upgrade).
      stripePriceId = await resolveMonthlyPriceId(stripe, masterPlan);
    }
    const subscriptionItem: Stripe.SubscriptionCreateParams.Item = { price: stripePriceId };

    const subscription = await stripe.subscriptions.create({
      customer: customer.id,
      items: [subscriptionItem],
      payment_behavior: 'default_incomplete',
      payment_settings: { save_default_payment_method: 'on_subscription' },
      proration_behavior: 'none',
      // dahlia: the client secret for confirming the incomplete subscription comes
      // from the latest invoice's confirmation_secret.
      expand: ['latest_invoice.confirmation_secret'],
      // SC3: apply a validated promotion code as a real Stripe discount on the invoice
      ...(promotionCodeId ? { discounts: [{ promotion_code: promotionCodeId }] } : {}),
      metadata: {
        userId:         user.id.toString(),
        organisationId: orgId.toString(),
        tier:           tierKey,
        masterPlanId:   masterPlan.id.toString(),
        billingCycle,
      },
    });

    const latestInvoice = subscription.latest_invoice as Stripe.Invoice;
    const clientSecret = latestInvoice?.confirmation_secret?.client_secret ?? null;

    // ── £0 case (100%-off promo) ────────────────────────────────────────────────
    // When a fully-discounting promo makes the first invoice £0, Stripe finalises
    // and pays it automatically — so there is no PaymentIntent, no confirmation
    // secret for the browser to confirm, and no payment_intent.succeeded webhook
    // will ever fire. Provision the plan HERE, server-side, and tell the frontend
    // no card step is needed. (invoice.paid for the initial subscription_create
    // invoice is deliberately skipped by the webhook, so there is no double-write.)
    if (!clientSecret) {
      const amountDue = typeof latestInvoice?.amount_due === 'number' ? latestInvoice.amount_due : null;
      if (amountDue !== 0) {
        // No secret AND a non-zero amount is a genuine Stripe failure, not a £0 checkout.
        throw new Error('Stripe did not return a client secret for the subscription invoice.');
      }

      // If an active plan already exists for this org, treat as already-provisioned.
      const [existingPlan] = await db
        .select({ id: plans.id })
        .from(plans)
        .where(and(eq(plans.organisationId, orgId), eq(plans.status, 'active'), notInArray(plans.planType, [...FREE_PLAN_TYPES])))
        .limit(1);

      // Track whether THIS subscription became the org's active plan. A £0 subscription
      // goes straight to `active` (not `incomplete`), so the stale-sub cleanup above won't
      // reap it; if we don't attach it to a plan we must cancel it here, or a concurrent /
      // repeat £0 submit leaves duplicate active £0 subscriptions on the customer.
      let attachedSubscription = false;

      if (!existingPlan) {
        try {
          await retireBetaPlanBeforePaid(db, orgId);
          const [newPlan] = await db.insert(plans).values({
            userId:               user.id,
            organisationId:       orgId,
            masterPlanId:         masterPlan.id,
            planName:             masterPlan.name,
            planType:             'subscription',
            status:               'active',
            stripeCustomerId:     customer.id,
            stripeSubscriptionId: subscription.id,
          }).returning();

          await db.insert(payments).values({
            userId:            user.id,
            organisationId:    orgId,
            planId:            newPlan.id,
            masterPlanId:      masterPlan.id,
            amount:            '0.00',
            currency:          'GBP',
            status:            'completed',
            externalPaymentId: subscription.id,
            description:       `${masterPlan.name} — first payment (100% promo)`,
          });

          await afterPaidPlanStarted(db, orgId);
          await createNotification(db, 'subscription_active_setup', { userId: user.id, isRead: false });

          await resolveActionNotifications(db, user.id, PAYMENT_RESTORED_TYPES);
          attachedSubscription = true;
        } catch (provErr: any) {
          // Unique constraint = a concurrent path already created the active plan; that's fine.
          if (provErr?.code !== '23505' && !provErr?.message?.includes('plans_one_active_per_org_unique')) {
            throw provErr;
          }
        }
      }

      // Already provisioned (existing plan or a concurrent submit won the race): this £0
      // subscription is redundant — cancel it so the customer isn't left with duplicates.
      if (!attachedSubscription) {
        try {
          await stripe.subscriptions.cancel(subscription.id);
        } catch (cancelErr: any) {
          console.warn('[create-subscription] Could not cancel redundant £0 subscription:', cancelErr?.message);
        }
      }

      return {
        statusCode: 200,
        body: JSON.stringify({
          data: {
            requiresPayment:   false,
            planName:          masterPlan.name,
            amountGbp:         '0.00',
            originalAmountGbp: baseChargeGbp.toString(),
            discountAmountGbp: discountAmountGbp !== null ? discountAmountGbp.toString() : null,
            tier:              tierKey,
            billingCycle,
            billingCycleLabel,
          },
        }),
      };
    }

    // Stamp our metadata onto the invoice's PaymentIntent so the existing
    // payment_intent.succeeded webhook handler can create the plan/payment/invoice
    // records exactly as before — and so it (and confirm-payment.ts) reuse THIS
    // subscription instead of creating another. The PaymentIntent id is the prefix
    // of its client secret (pi_xxx_secret_yyy).
    //
    // This stamp is LOAD-BEARING, not best-effort. Both consumers key off it and both bail
    // without it: the webhook returns early on the missing stripeCustomerId
    // (stripe-webhook.ts payment_intent.succeeded) and confirm-payment.ts rejects the PI as
    // not belonging to the user because metadata.userId is absent. Swallowing a failure here
    // therefore hands the browser a confirmable client secret that takes the customer's money
    // and provisions nothing — a paid customer with no plan row at all. Retry once for a
    // transient Stripe error, then fail the checkout and cancel the subscription so no
    // payment can be taken against a stamp we could never complete.
    const paymentIntentId = clientSecret.split('_secret_')[0];
    const piMetadata = {
      userId:               user.id.toString(),
      organisationId:       orgId.toString(),
      tier:                 tierKey,
      masterPlanId:         masterPlan.id.toString(),
      stripePriceId,
      stripeCustomerId:     customer.id,
      billingCycle,
      stripeSubscriptionId: subscription.id,
    };
    let stamped = false;
    for (let attempt = 1; attempt <= 2 && !stamped; attempt++) {
      try {
        await stripe.paymentIntents.update(paymentIntentId, { metadata: piMetadata });
        stamped = true;
      } catch (metaErr: any) {
        console.error(
          `[create-subscription] PaymentIntent metadata stamp attempt ${attempt}/2 failed:`,
          metaErr?.message,
        );
        if (attempt === 1) await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!stamped) {
      // Cancel rather than leave an incomplete subscription the customer could still confirm.
      try {
        await stripe.subscriptions.cancel(subscription.id);
      } catch (cancelErr: any) {
        console.error('[create-subscription] Could not cancel unstamped subscription:', cancelErr?.message);
      }
      return {
        statusCode: 502,
        body: JSON.stringify({
          error: 'Could not initialise checkout with Stripe. No payment has been taken — please try again.',
        }),
      };
    }

    return {
      statusCode: 200,
      body: JSON.stringify({
        data: {
          requiresPayment:     true,
          clientSecret,
          publishableKey:      process.env.STRIPE_PUBLISHABLE_KEY,
          planName:            masterPlan.name,
          amountGbp:           chargeGbp.toString(),
          originalAmountGbp:   baseChargeGbp.toString(),
          discountAmountGbp:   discountAmountGbp !== null ? discountAmountGbp.toString() : null,
          tier:                tierKey,
          billingCycle,
          billingCycleLabel,
        },
      }),
    };
  } catch (error: any) {
    console.error('create-subscription error:', error);
    const detail = error?.message || String(error);
    return { statusCode: 500, body: JSON.stringify({ error: 'Failed to initialise checkout.', detail }) };
  }
});
