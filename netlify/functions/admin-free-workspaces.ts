// netlify/functions/admin-free-workspaces.ts
//
// Admin → Workspaces → "Create a free workspace". One press:
//   1. makes a single-use, 100%-off coupon + code in Stripe and records it in billing_coupons
//      (exactly what Admin → Money → Coupons does, so it shows there too);
//   2. records who it is for in free_workspace_invites (email, company, plan);
//   3. emails the company the sign-up link (template free_workspace_invite, editable in Comms).
// The invited email can then register even while registration is locked, lands on checkout for
// that plan with the code applied, and pays £0 — no card. See src/utils/free-workspace-invites.ts.
//
//   GET                                              → { invites, tiers, livemode }
//   POST { email, companyName, contactFirstName?, tierKey, freeFor: 'forever'|'months', freeMonths?, notes? }
//   POST { action: 'preview', ...same fields }       → { to, subject, html } — nothing is made or sent
//   POST { action: 'resend', id }                    → sends the email again
//   POST { action: 'cancel', id }                    → switches the code off; the invite stops working
//
// Cookie: aura_session; role must clear `manage_coupons` (billing_admin and above) — it makes coupons.
// ⚠️ STRIPE_SECRET_KEY directly, never the sandbox toggle — same reason as admin-coupons.ts.

import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { billingCoupons, freeWorkspaceInvites, masterPlans, users } from '../../db/schema';
import { requirePermission } from '../../src/utils/rbac';
import { insertAdminAuditLog, getAdminIp } from '../../src/utils/admin-audit';
import { renderTemplate, sendTemplatedEmail } from '../../src/utils/email';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { describeCoupon, stripeCouponParams, stripePromotionCodeParams } from '../../src/utils/coupon-rules';
import {
    FREE_WORKSPACE_TIERS, freeWorkspaceCode, freeWorkspaceCoupon, freeWorkspaceEmailVars, stripeLivemode,
    validateFreeWorkspaceInput,
} from '../../src/utils/free-workspace-invites';

const TEMPLATE = 'free_workspace_invite';
const jwtSecret = process.env.JWT_SECRET;
const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: '2026-05-27.dahlia' }) : null;
const livemode = stripeLivemode(stripeKey);

const json = (statusCode: number, body: unknown) => ({
    statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function stripeMessage(err: unknown): string {
    const e = err as { message?: string };
    return `Stripe refused the request: ${String(e?.message || 'unknown error').slice(0, 200)}`;
}

function isMissingTable(err: unknown): boolean {
    const e = err as { code?: string; cause?: { code?: string } };
    return e?.code === '42P01' || e?.cause?.code === '42P01';
}

export default withLambda(async (event) => {
    if (((event.headers['x-environment'] || event.headers['X-Environment'] || '') + '').trim().toLowerCase() === 'sandbox') {
        return json(400, { error: 'Free workspaces are not available in Sandbox mode.' });
    }
    if (!jwtSecret) return json(500, { error: 'Server misconfigured.' });

    const cookieMatch = (event.headers.cookie || '').match(/aura_session=([^;]+)/);
    if (!cookieMatch) return json(401, { error: 'Not authenticated.' });
    let adminId: number;
    try {
        const tok = jwt.verify(cookieMatch[1], jwtSecret) as { userId: number; scope?: string };
        if (tok.scope === 'impersonate') return json(403, { error: 'Action blocked during impersonation session.' });
        adminId = tok.userId;
    } catch {
        return json(401, { error: 'Invalid session.' });
    }
    const db = getDb();
    const [admin] = await db.select({ role: users.role, email: users.email }).from(users).where(eq(users.id, adminId)).limit(1);
    const denied = requirePermission(admin?.role, 'manage_coupons');
    if (denied) return denied;

    const ip = getAdminIp(event.headers as Record<string, string | undefined>);
    const ua = event.headers['user-agent'] || undefined;
    const baseUrl = resolveBaseUrl((event.headers || {}) as Record<string, string | undefined>) || 'https://bemoreswan.com';

    const tierRows = await db.select({ tierKey: masterPlans.tierKey, name: masterPlans.name, monthlyPriceGbp: masterPlans.monthlyPriceGbp })
        .from(masterPlans).where(sql`${masterPlans.tierKey} IN ('saver', 'buster')`);
    const tiers = FREE_WORKSPACE_TIERS
        .map((k) => tierRows.find((t) => t.tierKey === k))
        .filter((t): t is NonNullable<typeof t> => !!t)
        .map((t) => ({ tierKey: t.tierKey!, name: t.name, monthlyPriceGbp: Number(t.monthlyPriceGbp) }));
    const tierOf = (key: string) => tiers.find((t) => t.tierKey === key) ?? null;

    // ── List ────────────────────────────────────────────────────────────────────────────────
    if (event.httpMethod === 'GET') {
        let rows;
        try {
            rows = await db.select({
                id: freeWorkspaceInvites.id, email: freeWorkspaceInvites.email, companyName: freeWorkspaceInvites.companyName,
                contactFirstName: freeWorkspaceInvites.contactFirstName, tierKey: freeWorkspaceInvites.tierKey,
                createdAt: freeWorkspaceInvites.createdAt, lastSentAt: freeWorkspaceInvites.lastSentAt,
                registeredAt: freeWorkspaceInvites.registeredAt, cancelledAt: freeWorkspaceInvites.cancelledAt,
                code: billingCoupons.code, stripeCouponId: billingCoupons.stripeCouponId,
                percentOff: billingCoupons.percentOff, duration: billingCoupons.duration, durationInMonths: billingCoupons.durationInMonths,
            }).from(freeWorkspaceInvites)
                .innerJoin(billingCoupons, eq(billingCoupons.id, freeWorkspaceInvites.couponId))
                .where(eq(freeWorkspaceInvites.livemode, livemode))
                .orderBy(desc(freeWorkspaceInvites.createdAt));
        } catch (err) {
            if (isMissingTable(err)) return json(200, { invites: [], tiers, livemode, notReady: true });
            throw err;
        }
        // Whether the code has been used (they reached checkout and are on the plan) lives in Stripe.
        const redeemed = new Map<string, number>();
        if (stripe) {
            try { for await (const c of stripe.coupons.list({ limit: 100 })) redeemed.set(c.id, c.times_redeemed); }
            catch (err) { console.error('[admin-free-workspaces] coupons.list failed', err); }
        }
        return json(200, {
            livemode, tiers,
            invites: rows.map((r) => {
                const used = (redeemed.get(r.stripeCouponId) ?? 0) > 0;
                return {
                    id: r.id, email: r.email, companyName: r.companyName, contactFirstName: r.contactFirstName,
                    plan: tierOf(r.tierKey)?.name ?? r.tierKey, code: r.code,
                    summary: describeCoupon({ percentOff: r.percentOff, amountOffPence: null, duration: r.duration, durationInMonths: r.durationInMonths }),
                    createdAt: r.createdAt, lastSentAt: r.lastSentAt, registeredAt: r.registeredAt, cancelledAt: r.cancelledAt,
                    status: r.cancelledAt ? 'cancelled' : used ? 'on_plan' : r.registeredAt ? 'signed_up' : 'invited',
                };
            }),
        });
    }

    if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed.' });
    let body: Record<string, unknown> = {};
    if (event.body) {
        try { body = JSON.parse(event.body); } catch { return json(400, { error: 'Invalid JSON.' }); }
    }

    // ── Resend / cancel an existing invite ──────────────────────────────────────────────────
    if (body.action === 'resend' || body.action === 'cancel') {
        const id = Number(body.id);
        if (!Number.isInteger(id)) return json(400, { error: 'id is required.' });
        const [inv] = await db.select().from(freeWorkspaceInvites)
            .where(and(eq(freeWorkspaceInvites.id, id), eq(freeWorkspaceInvites.livemode, livemode))).limit(1);
        if (!inv) return json(404, { error: 'Invite not found.' });
        if (inv.cancelledAt) return json(409, { error: 'This invite was cancelled.' });
        const [coupon] = await db.select().from(billingCoupons).where(eq(billingCoupons.id, inv.couponId)).limit(1);

        if (body.action === 'resend') {
            const tier = tierOf(inv.tierKey);
            if (!tier) return json(400, { error: 'That plan no longer exists — cancel this invite and make a new one.' });
            const sent = await sendTemplatedEmail({
                triggerKey: TEMPLATE, to: inv.email,
                vars: freeWorkspaceEmailVars({
                    contactFirstName: inv.contactFirstName, companyName: inv.companyName, email: inv.email, planName: tier.name,
                    freeMonths: coupon?.duration === 'repeating' ? coupon.durationInMonths : null, monthlyPriceGbp: tier.monthlyPriceGbp, baseUrl,
                }),
            });
            if (!sent) return json(502, { error: 'The email did not send — the template may be switched off in Comms.' });
            await db.update(freeWorkspaceInvites).set({ lastSentAt: new Date() }).where(eq(freeWorkspaceInvites.id, id));
            await insertAdminAuditLog({ adminId, action: 'free_workspace_resend', targetType: 'free_workspace_invite', targetId: id, newState: { to: inv.email }, ipAddress: ip, userAgent: ua });
            return json(200, { ok: true });
        }

        // Cancel: switch the code off in Stripe first, so nobody can use it whatever happens next.
        // A workspace already on the plan keeps its discount (Stripe's rule) — say so in the UI.
        if (coupon && stripe) {
            try { await stripe.promotionCodes.update(coupon.stripePromotionCodeId, { active: false }); }
            catch (err) {
                const e = err as { code?: string };
                if (e?.code !== 'resource_missing') return json(502, { error: stripeMessage(err) });
            }
        }
        const now = new Date();
        if (coupon) await db.update(billingCoupons).set({ isActive: false, updatedAt: now }).where(eq(billingCoupons.id, coupon.id));
        await db.update(freeWorkspaceInvites).set({ cancelledAt: now }).where(eq(freeWorkspaceInvites.id, id));
        await insertAdminAuditLog({ adminId, action: 'free_workspace_cancel', targetType: 'free_workspace_invite', targetId: id, previousState: { email: inv.email, code: coupon?.code ?? null }, ipAddress: ip, userAgent: ua });
        return json(200, { ok: true });
    }

    // ── Preview or create ───────────────────────────────────────────────────────────────────
    const v = validateFreeWorkspaceInput(body);
    if (!v.ok) return json(400, { error: v.error });
    const input = v.value;
    const tier = tierOf(input.tierKey);
    if (!tier) return json(400, { error: 'That plan is not set up — check the plans in Master Data.' });
    const vars = freeWorkspaceEmailVars({
        contactFirstName: input.contactFirstName, companyName: input.companyName, email: input.email, planName: tier.name,
        freeMonths: input.freeMonths, monthlyPriceGbp: tier.monthlyPriceGbp, baseUrl,
    });

    if (body.action === 'preview') {
        const rendered = await renderTemplate(TEMPLATE, vars);
        if (!rendered) return json(500, { error: 'The email template is missing.' });
        return json(200, { to: input.email, subject: rendered.subject, html: rendered.html });
    }
    if (body.action !== undefined) return json(400, { error: 'Unknown action.' });

    // An existing account would never see the sign-up link work: register.ts sends it a login
    // link instead, and the plan gate would not carry the code. Give the admin the real route.
    const [existing] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${input.email}`).limit(1);
    if (existing) {
        return json(409, { error: 'That email already has a Be More Swan account. Make a 100%-off code in Money → Coupons and send it to them, or change their plan from their user record.' });
    }
    try {
        const [open] = await db.select({ id: freeWorkspaceInvites.id }).from(freeWorkspaceInvites)
            .where(and(sql`lower(${freeWorkspaceInvites.email}) = ${input.email}`, eq(freeWorkspaceInvites.livemode, livemode), isNull(freeWorkspaceInvites.cancelledAt))).limit(1);
        if (open) return json(409, { error: 'That email already has a free workspace invite. Resend it from the list, or cancel it first.' });
    } catch (err) {
        if (isMissingTable(err)) return json(503, { error: 'Free workspaces are not set up yet: db/z-free-workspace-invites.sql has not been applied to this database.' });
        throw err;
    }
    if (!stripe) return json(503, { error: 'Stripe is not configured on this deployment.' });

    // The code: a few tries in case the random tail clashes with an existing one.
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
        const c = freeWorkspaceCode(input.companyName);
        const [clash] = await db.select({ id: billingCoupons.id }).from(billingCoupons)
            .where(and(isNull(billingCoupons.deletedAt), eq(billingCoupons.livemode, livemode), sql`upper(${billingCoupons.code}) = ${c}`)).limit(1);
        if (!clash) code = c;
    }
    if (!code) return json(500, { error: 'Could not make a unique code — try again.' });

    const c = freeWorkspaceCoupon(input, code, admin?.email);
    // Same two Stripe calls as admin-coupons.ts, with the same rollback.
    let coupon: Stripe.Coupon;
    try { coupon = await stripe.coupons.create(stripeCouponParams(c)); }
    catch (err) { return json(502, { error: stripeMessage(err) }); }
    // The code is tied to the invited email IN STRIPE: a promotion code restricted to one customer
    // works for nobody else, on our checkout or Stripe's hosted page. create-subscription.ts finds
    // the customer by email, so the invitee's checkout uses this same customer. Reuse one that
    // already has this email rather than make a second.
    let customerId: string;
    let madeCustomer = false;
    try {
        const found = await stripe.customers.list({ email: input.email, limit: 1 });
        if (found.data[0]) customerId = found.data[0].id;
        else {
            const made = await stripe.customers.create({
                email: input.email, name: input.companyName, metadata: { bmsFreeWorkspaceInvite: 'true' },
            });
            customerId = made.id;
            madeCustomer = true;
        }
    } catch (err) {
        await stripe.coupons.del(coupon.id).catch((e) => console.error('[admin-free-workspaces] rollback of coupon failed', coupon.id, e));
        return json(502, { error: stripeMessage(err) });
    }
    let promo: Stripe.PromotionCode;
    try { promo = await stripe.promotionCodes.create({ ...stripePromotionCodeParams(c, coupon.id), customer: customerId }); }
    catch (err) {
        await stripe.coupons.del(coupon.id).catch((e) => console.error('[admin-free-workspaces] rollback of coupon failed', coupon.id, e));
        if (madeCustomer) await stripe.customers.del(customerId).catch((e) => console.error('[admin-free-workspaces] rollback of customer failed', customerId, e));
        return json(502, { error: stripeMessage(err) });
    }

    const [couponRow] = await db.insert(billingCoupons).values({
        name: c.name, code: c.code, notes: c.notes, percentOff: '100', amountOffPence: null,
        duration: c.duration, durationInMonths: c.durationInMonths, maxRedemptions: 1, redeemBy: null,
        stripeCouponId: coupon.id, stripePromotionCodeId: promo.id, livemode, createdBy: adminId,
    }).returning();
    const [invite] = await db.insert(freeWorkspaceInvites).values({
        email: input.email, companyName: input.companyName, contactFirstName: input.contactFirstName,
        tierKey: input.tierKey, couponId: couponRow.id, livemode, createdBy: adminId,
    }).returning();

    await insertAdminAuditLog({
        adminId, action: 'free_workspace_invite', targetType: 'free_workspace_invite', targetId: invite.id,
        newState: { email: input.email, company: input.companyName, plan: input.tierKey, code, summary: describeCoupon(c), stripeCouponId: coupon.id, livemode },
        ipAddress: ip, userAgent: ua,
    });

    // The invite exists either way; a failed send is reported so the admin can press Resend.
    const sent = await sendTemplatedEmail({ triggerKey: TEMPLATE, to: input.email, vars }).catch((err) => {
        console.error('[admin-free-workspaces] invite email failed', err);
        return null;
    });
    if (sent) await db.update(freeWorkspaceInvites).set({ lastSentAt: new Date() }).where(eq(freeWorkspaceInvites.id, invite.id));
    return json(201, { ok: true, id: invite.id, code, emailSent: !!sent });
});
