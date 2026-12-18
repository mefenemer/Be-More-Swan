// netlify/functions/validate-promo.ts
// US-GAP-8.2.1 SC2: Validate a Stripe promotion code and return discount details
//
// POST { code: string, tier: string, billingCycle: 'monthly' | 'annual' }
// → { valid: true,  promotionCodeId, discountType, discountValue, discountedAmountGbp, discountDisplay }
// → { valid: false, error: string }

import { Handler } from '@netlify/functions';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import { withLambda } from '@netlify/aws-lambda-compat';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { masterPlans, users } from '../../db/schema';
import { annualAmountGbp } from '../../src/utils/stripe-price';
import { promoCodeIsForSomeoneElse } from '../../src/utils/coupon-rules';

const jwtSecret    = process.env.JWT_SECRET!;
const stripeSecret = process.env.STRIPE_SECRET_KEY!;

if (!stripeSecret) throw new Error('CRITICAL: STRIPE_SECRET_KEY is missing.');

const stripe    = new Stripe(stripeSecret, { apiVersion: '2026-05-27.dahlia' });

// The price the discount is previewed against is read from master_plans.monthly_price_gbp — the
// same row create-subscription.ts charges from. It used to be a hardcoded copy here, which had to
// be edited by hand on every price change or checkout previewed the discount off the old price.


function parseSession(event: any): number | null {
    const match = (event.headers.cookie || '').match(/aura_session=([^;]+)/);
    if (!match) return null;
    try { return (jwt.verify(match[1], jwtSecret) as { userId: number }).userId; } catch { return null; }
}

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const userId = parseSession(event);
    if (!userId) return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized.' }) };

    let body: { code?: string; tier?: string; billingCycle?: string };
    try { body = JSON.parse(event.body || '{}'); } catch {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON.' }) };
    }

    const { code, tier = 'saver', billingCycle = 'monthly' } = body;
    if (!code?.trim()) {
        return { statusCode: 400, body: JSON.stringify({ valid: false, error: 'Please enter a promo code.' }) };
    }

    // Look up the promotion code via Stripe API
    let promoCodes: Stripe.PromotionCode[];
    try {
        const result = await stripe.promotionCodes.list({
            code: code.trim().toUpperCase(),
            active: true,
            limit: 1,
            expand: ['data.promotion.coupon', 'data.customer'],
        });
        promoCodes = result.data;
    } catch (err: any) {
        console.error('[validate-promo] Stripe error:', err.message);
        return { statusCode: 502, body: JSON.stringify({ valid: false, error: 'Could not validate code. Please try again.' }) };
    }

    if (!promoCodes.length) {
        return {
            statusCode: 200,
            body: JSON.stringify({ valid: false, error: 'This code is not valid or has expired.' }),
        };
    }

    const promoCode = promoCodes[0];
    const coupon    = promoCode.promotion.coupon;

    // Check coupon is still redeemable (coupon is expanded above; guard the
    // string/null cases the Stripe types allow)
    if (!coupon || typeof coupon === 'string' || !coupon.valid) {
        return {
            statusCode: 200,
            body: JSON.stringify({ valid: false, error: 'This code is not valid or has expired.' }),
        };
    }

    // A code Stripe has tied to one customer (a free workspace invite) is for that email only.
    // Same words as an unknown code: say nothing about who it belongs to.
    if (promoCode.customer) {
        const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
        if (promoCodeIsForSomeoneElse(promoCode.customer as any, me?.email)) {
            return {
                statusCode: 200,
                body: JSON.stringify({ valid: false, error: 'This code is not valid or has expired.' }),
            };
        }
    }

    // Calculate the discounted amount
    const tierKey   = (tier || 'saver').toLowerCase();
    const [plan]    = await getDb().select({ monthlyPriceGbp: masterPlans.monthlyPriceGbp })
        .from(masterPlans).where(eq(masterPlans.tierKey, tierKey)).limit(1);
    if (!plan) return { statusCode: 400, body: JSON.stringify({ valid: false, error: 'Unknown plan.' }) };
    const baseGbp   = Number(plan.monthlyPriceGbp);
    const chargeGbp = billingCycle === 'annual'
        ? annualAmountGbp(baseGbp)
        : baseGbp;

    let discountedAmountGbp: number;
    let discountDisplay: string;
    let discountAmountDisplay: string;

    if (coupon.percent_off) {
        const discountFraction = coupon.percent_off / 100;
        discountedAmountGbp    = parseFloat((chargeGbp * (1 - discountFraction)).toFixed(2));
        discountDisplay        = `-${coupon.percent_off}%`;
        discountAmountDisplay  = `-£${(chargeGbp - discountedAmountGbp).toFixed(2).replace(/\.00$/, '')}`;
    } else if (coupon.amount_off) {
        // amount_off is in pence (smallest currency unit)
        const discountGbp      = coupon.amount_off / 100;
        discountedAmountGbp    = Math.max(0, parseFloat((chargeGbp - discountGbp).toFixed(2)));
        discountDisplay        = `-£${discountGbp.toFixed(2).replace(/\.00$/, '')}`;
        discountAmountDisplay  = discountDisplay;
    } else {
        return {
            statusCode: 200,
            body: JSON.stringify({ valid: false, error: 'This code is not valid or has expired.' }),
        };
    }

    return {
        statusCode: 200,
        body: JSON.stringify({
            valid:               true,
            promotionCodeId:     promoCode.id,
            couponId:            coupon.id,
            discountDisplay,
            discountAmountDisplay,
            originalAmountGbp:   chargeGbp,
            discountedAmountGbp,
            codeName:            promoCode.code,
        }),
    };
});
