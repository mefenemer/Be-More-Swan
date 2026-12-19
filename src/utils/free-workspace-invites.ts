// src/utils/free-workspace-invites.ts
//
// "Create a free workspace" (Admin → Workspaces). The free part is the same thing every comped
// workspace already uses: a 100%-off coupon in Stripe (billing_coupons, admin-coupons.ts). This
// adds who it is for:
//   • the coupon is single-use and made for this company;
//   • free_workspace_invites remembers the email, company and plan;
//   • the invited email may register while registration is locked (register.ts), registers
//     straight onto that plan's checkout, and verify.ts adds the code to the checkout link, so they
//     land on checkout with £0 to pay and never need to type a code.
//
// The pure parts (validation, the code, the coupon, the email wording) are tested directly in
// tests/free-workspace-invites.test.ts. The DB helpers never throw on a missing table: sign-up and
// login must keep working if the code deploys before db/z-free-workspace-invites.sql is applied.

import { and, eq, isNull, notInArray, or, sql } from 'drizzle-orm';
import { billingCoupons, freeWorkspaceInvites, plans } from '../../db/schema';
import { FREE_PLAN_TYPES } from '../config/beta-plan';
import type { CouponInput, Validated } from './coupon-rules';

type Db = ReturnType<typeof import('../../db/client').getDb>;

/** The plans a free workspace can be on — the two checkout and verify.ts route to. */
export const FREE_WORKSPACE_TIERS = ['saver', 'buster'] as const;

/** The edge lock lets /register?free=1 through; register.ts checks the email. */
export const FREE_SIGNUP_PARAM = 'free';

export interface FreeWorkspaceInput {
    email: string;
    companyName: string;
    contactFirstName: string | null;
    tierKey: string;
    /** null = free for as long as they stay; a number = free for that many months. */
    freeMonths: number | null;
    notes: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateFreeWorkspaceInput(body: Record<string, unknown>): Validated<FreeWorkspaceInput> {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, error: 'Enter the email address of the person who will run the workspace.' };

    const companyName = String(body.companyName ?? '').trim();
    if (!companyName) return { ok: false, error: 'Enter the company name.' };
    if (companyName.length > 80) return { ok: false, error: 'The company name can be at most 80 characters.' };

    const contactFirstName = String(body.contactFirstName ?? '').trim().slice(0, 60) || null;

    const tierKey = String(body.tierKey ?? '').trim();
    if (!(FREE_WORKSPACE_TIERS as readonly string[]).includes(tierKey)) return { ok: false, error: 'Choose a plan.' };

    let freeMonths: number | null = null;
    if (body.freeFor !== 'forever') {
        const m = Number(body.freeMonths);
        if (!Number.isInteger(m) || m < 1 || m > 36) {
            return { ok: false, error: 'Choose "for as long as they stay", or enter how many months it is free (1–36).' };
        }
        freeMonths = m;
    }

    const notes = String(body.notes ?? '').trim().slice(0, 500) || null;
    return { ok: true, value: { email, companyName, contactFirstName, tierKey, freeMonths, notes } };
}

/** FREE-ACME-7K2Q: readable in the Coupons list, unique by its random tail. Fits CODE_RE (≤ 30). */
export function freeWorkspaceCode(companyName: string, random = Math.random): string {
    const slug = companyName.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12) || 'WORKSPACE';
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I
    let tail = '';
    for (let i = 0; i < 4; i++) tail += alphabet[Math.floor(random() * alphabet.length)];
    return `FREE-${slug}-${tail}`;
}

/** The coupon behind the invite: 100% off, once only. The name shows on Stripe invoices (≤ 40). */
export function freeWorkspaceCoupon(v: FreeWorkspaceInput, code: string, adminEmail?: string | null): CouponInput {
    return {
        name: `Free workspace: ${v.companyName}`.slice(0, 40),
        code,
        notes: [`Free workspace for ${v.email}.`, adminEmail ? `Made by ${adminEmail}.` : '', v.notes ?? ''].filter(Boolean).join(' '),
        percentOff: 100,
        amountOffPence: null,
        duration: v.freeMonths == null ? 'forever' : 'repeating',
        durationInMonths: v.freeMonths,
        maxRedemptions: 1,
        redeemBy: null,
    };
}

/** "free for as long as you're with us" / "free for 6 months (then £29 a month)". */
export function freeForLine(freeMonths: number | null, monthlyPriceGbp: number): string {
    if (freeMonths == null) return 'free for as long as you’re with us';
    const price = `£${Number.isInteger(monthlyPriceGbp) ? monthlyPriceGbp : monthlyPriceGbp.toFixed(2)}`;
    return `free for ${freeMonths} month${freeMonths === 1 ? '' : 's'} (then ${price} a month, and you can cancel before that)`;
}

export function freeSignUpUrl(baseUrl: string): string {
    return `${baseUrl.replace(/\/$/, '')}/register.html?${FREE_SIGNUP_PARAM}=1`;
}

/** Merge variables for the free_workspace_invite email. */
export function freeWorkspaceEmailVars(args: {
    contactFirstName: string | null; companyName: string; email: string; planName: string;
    freeMonths: number | null; monthlyPriceGbp: number; baseUrl: string;
}) {
    return {
        user: { first_name: args.contactFirstName ?? '' },
        workspace: { name: args.companyName },
        free: {
            plan_name: args.planName,
            free_for: freeForLine(args.freeMonths, args.monthlyPriceGbp),
            email: args.email,
        },
        link: { action_url: freeSignUpUrl(args.baseUrl) },
    };
}

/** Which Stripe account this deployment uses — invites are kept per account, like coupons. */
export function stripeLivemode(key = process.env.STRIPE_SECRET_KEY): boolean {
    return !!key && !key.startsWith('sk_test_');
}

function isMissingTable(err: unknown): boolean {
    const e = err as { code?: string; cause?: { code?: string } };
    return e?.code === '42P01' || e?.cause?.code === '42P01';
}

export interface OpenInvite { id: number; tierKey: string; code: string; companyName: string; registeredUserId: number | null }

/**
 * The open (not cancelled) invite for this email, with its code — only while the code is still
 * switched on. Null when there is none, or the table does not exist yet.
 */
export async function findOpenFreeInvite(db: Db, email: string): Promise<OpenInvite | null> {
    const address = String(email || '').trim().toLowerCase();
    if (!address) return null;
    try {
        const [row] = await db.select({
            id: freeWorkspaceInvites.id, tierKey: freeWorkspaceInvites.tierKey, companyName: freeWorkspaceInvites.companyName,
            registeredUserId: freeWorkspaceInvites.registeredUserId, code: billingCoupons.code,
        }).from(freeWorkspaceInvites)
            .innerJoin(billingCoupons, eq(billingCoupons.id, freeWorkspaceInvites.couponId))
            .where(and(
                sql`lower(${freeWorkspaceInvites.email}) = ${address}`,
                eq(freeWorkspaceInvites.livemode, stripeLivemode()),
                isNull(freeWorkspaceInvites.cancelledAt),
                isNull(billingCoupons.deletedAt),
                eq(billingCoupons.isActive, true),
            )).limit(1);
        return row ?? null;
    } catch (err) {
        if (!isMissingTable(err)) console.error('[free-workspace] invite lookup failed (treated as no invite):', err);
        return null;
    }
}

/**
 * The invite this person still has to finish: open, and neither they nor their workspace has ever
 * had a real plan. The free trial does NOT count — every new account gets one at its first login,
 * invited or not, so an invitee who left checkout looked "on a plan" and lost their £0 checkout.
 * Any real plan, even an ended one, means the single-use code has been spent or is not needed.
 *
 * Only while they are in the workspace they signed up with. Checkout acts on the session's ACTIVE
 * workspace, and login picks the one joined most recently: an invitee since added to another
 * company's workspace would put the free plan there, and spend the code on it.
 * Never throws: null sends them where they would have gone anyway.
 */
export async function findUnfinishedFreeInvite(
    db: Db, user: { id: number; email: string; organisationId: number | null }, activeOrganisationId: number | null | undefined,
): Promise<OpenInvite | null> {
    if (!user.organisationId || user.organisationId !== activeOrganisationId) return null;
    const invite = await findOpenFreeInvite(db, user.email);
    if (!invite) return null;
    try {
        const [realPlan] = await db.select({ id: plans.id }).from(plans).where(and(
            or(eq(plans.userId, user.id), eq(plans.organisationId, user.organisationId)),
            notInArray(plans.planType, [...FREE_PLAN_TYPES]),
        )).limit(1);
        return realPlan ? null : invite;
    } catch (err) {
        console.error('[free-workspace] plan lookup failed (treated as no invite):', err);
        return null;
    }
}

/** Record that the invited person has created their account. Never throws. */
export async function markFreeInviteRegistered(db: Db, inviteId: number, userId: number): Promise<void> {
    try {
        await db.update(freeWorkspaceInvites)
            .set({ registeredUserId: userId, registeredAt: new Date() })
            .where(and(eq(freeWorkspaceInvites.id, inviteId), isNull(freeWorkspaceInvites.registeredUserId)));
    } catch (err) {
        console.error('[free-workspace] could not mark invite registered:', err);
    }
}

/** The checkout link for an invited user: their plan with the code already applied. */
export function freeCheckoutPath(invite: Pick<OpenInvite, 'tierKey' | 'code'>): string {
    return `/checkout.html?tier=${encodeURIComponent(invite.tierKey)}&promo=${encodeURIComponent(invite.code)}`;
}
