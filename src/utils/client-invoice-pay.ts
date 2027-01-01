// src/utils/client-invoice-pay.ts
// Paying a client's invoice by card (db/z-client-invoice-pay.sql). The link in the email and on the PDF opens our own
// page (netlify/functions/invoice-pay.ts); its button opens Stripe Checkout ON THE BUSINESS'S OWN ACCOUNT, with no
// platform fee, the same as shops and booking deposits (site-shop.ts, booking-deposits.ts).
//
// The rules that keep the money right:
//   · one open Checkout Session for an invoice: a second visit gets the same one, and two at once share Stripe's key;
//   · a payment is recorded once, under a lock, whether the webhook or the client's return gets here first;
//   · money that arrives after the invoice was marked paid or cancelled is kept on record and the owner is told.
//     It is theirs to refund in Stripe: nothing here sends money anywhere.

import { createHmac, timingSafeEqual } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type Stripe from 'stripe';
import { userOrganisations, workClients, workInvoices, workInvoiceSettings } from '../../db/schema';
import { canPayByCard, money2, type IssuedInvoice } from '../config/client-invoice';
import { cleanId, ClientWorkError, type CardPayment } from '../config/client-work';
import { createNotifications } from './notify';
import { connectAccountFor } from './site-shop';

type Db = any;
const KIND = 'client_invoice';

/** What this needs of Stripe. Tests pass their own. */
export type StripeLike = Pick<Stripe, 'checkout'>;
const stripeClient = async (): Promise<StripeLike> => (await import('./stripe')).getStripe();

// ── The link ──────────────────────────────────────────────────────────────────────

/** 32 hex characters, under the app's secret (as booking-links.ts): it can't be guessed from another invoice's. */
function sign(id: number): string {
    const key = process.env.JWT_SECRET;
    if (!key) throw new Error('JWT_SECRET is not set — cannot sign payment links.');
    return createHmac('sha256', key).update(`client-invoice-pay:${id}`).digest('hex').slice(0, 32);
}
export const payPath = (id: number): string => `/pay/${id}-${sign(id)}`;

/** The invoice a /pay/… address is for, or null when it isn't one of ours. */
export function readPayPath(path: string): number | null {
    const m = /\/pay\/(\d{1,9})-([0-9a-f]{32})\/?$/.exec(path);
    return m && timingSafeEqual(Buffer.from(sign(Number(m[1]))), Buffer.from(m[2])) ? Number(m[1]) : null;
}

/** Gives an invoice's pay link, or null when it can't be paid by card: turned off, Stripe not ready, or the amount. */
export type PayLink = (invoiceId: number, pence: number) => string | null;
export const NO_PAY_LINK: PayLink = () => null;
export async function payLinks(db: Db, orgId: number, base: string | null): Promise<PayLink> {
    if (!base) return NO_PAY_LINK;
    const [s] = await db.select({ on: workInvoiceSettings.cardPayments }).from(workInvoiceSettings).where(eq(workInvoiceSettings.organisationId, orgId)).limit(1);
    if (!s?.on || !(await connectAccountFor(db, orgId))?.chargesEnabled) return NO_PAY_LINK;
    return (id, pence) => (canPayByCard(pence) ? `${base.replace(/\/+$/, '')}${payPath(id)}` : null);
}

/** Turn card payments on or off. Links already sent stop working while it is off. */
export async function setCardPayments(db: Db, orgId: number, on: boolean): Promise<void> {
    if (on && !(await connectAccountFor(db, orgId))?.chargesEnabled) throw new ClientWorkError('Finish setting up Stripe first.');
    const [row] = await db.update(workInvoiceSettings).set({ cardPayments: on }).where(eq(workInvoiceSettings.organisationId, orgId)).returning({ id: workInvoiceSettings.organisationId });
    if (!row) throw new ClientWorkError('Add your invoice details first.');
}

// ── The page ──────────────────────────────────────────────────────────────────────

interface Payable {
    id: number; orgId: number; status: string; issued: IssuedInvoice | null; sessionId: string | null; payments: CardPayment[]; on: boolean | null;
}
async function loadPayable(db: Db, id: number): Promise<Payable | null> {
    const [row] = await db.select({
        id: workInvoices.id, orgId: workInvoices.organisationId, status: workInvoices.status, issued: workInvoices.issued,
        sessionId: workInvoices.paySessionId, payments: workInvoices.cardPayments, on: workInvoiceSettings.cardPayments,
    }).from(workInvoices).leftJoin(workInvoiceSettings, eq(workInvoiceSettings.organisationId, workInvoices.organisationId)).where(eq(workInvoices.id, id)).limit(1);
    return row ?? null;
}

export type PayState = 'due' | 'paid' | 'cancelled' | 'off' | 'checking';
export interface PayView { state: PayState; invoice: IssuedInvoice }

/** What the page shows. `back` = they have just come from Stripe, so ask it rather than wait for the webhook. */
export async function payView(db: Db, id: number, back = false, stripe?: StripeLike): Promise<PayView | null> {
    let inv = await loadPayable(db, id);
    if (!inv?.issued) return null;
    let checking = false;
    if (back && inv.status === 'sent' && inv.sessionId) {
        checking = (await settleSession(db, inv, stripe)) === 'unsure';
        inv = await loadPayable(db, id);
        if (!inv?.issued) return null;
    }
    const invoice = inv.issued;
    if (inv.status === 'paid') return { state: 'paid', invoice };
    if (inv.status !== 'sent') return { state: 'cancelled', invoice };
    if (checking) return { state: 'checking', invoice };
    const ready = inv.on && canPayByCard(invoice.totals.totalPence) && (await connectAccountFor(db, inv.orgId))?.chargesEnabled;
    return { state: ready ? 'due' : 'off', invoice };
}

/** The Checkout Session: pure, so the money rules are testable. Cards only, so it is paid or it isn't. */
export function payCheckoutParams(p: { id: number; orgId: number; invoice: IssuedInvoice; pageUrl: string }): Stripe.Checkout.SessionCreateParams {
    const metadata = { bms_kind: KIND, bms_invoice: String(p.id), bms_org: String(p.orgId) };
    const name = `Invoice ${p.invoice.number}`;
    return {
        mode: 'payment', payment_method_types: ['card'],
        line_items: [{ quantity: 1, price_data: { currency: 'gbp', unit_amount: p.invoice.totals.totalPence, product_data: { name, description: `From ${p.invoice.from.businessName}`.slice(0, 250) } } }],
        success_url: `${p.pageUrl}?back=1`, cancel_url: p.pageUrl, metadata,
        payment_intent_data: { metadata, description: `${name}, ${p.invoice.to.name}`.slice(0, 500) },
    };
}

/** The button: where to send them, or the page again when there is nothing to pay. */
export async function startPayment(db: Db, id: number, base: string, stripe?: StripeLike): Promise<{ url: string } | PayView | null> {
    const view = await payView(db, id);
    if (view?.state !== 'due') return view;
    const inv = (await loadPayable(db, id))!;
    const api = stripe ?? await stripeClient();
    const before = inv.sessionId ? await settleSession(db, inv, api) : 'none';
    if (typeof before === 'object') return before;
    if (before === 'paid') return payView(db, id);
    if (before === 'unsure') throw new Error(`[invoice-pay] the last payment page for invoice ${id} could not be checked`);
    const account = (await connectAccountFor(db, inv.orgId))!;
    const session = await api.checkout.sessions.create(
        payCheckoutParams({ id, orgId: inv.orgId, invoice: inv.issued!, pageUrl: `${base.replace(/\/+$/, '')}${payPath(id)}` }),
        // Two presses at once get one page. A new one only after the last has closed, or a refund reopened the invoice.
        { stripeAccount: account.stripeAccountId, idempotencyKey: `client-invoice-${id}-${inv.payments.length}-${inv.sessionId ?? 'first'}` },
    );
    if (!session.url) throw new Error('Stripe returned no checkout address');
    const [kept] = await db.update(workInvoices).set({ paySessionId: session.id }).where(and(eq(workInvoices.id, id), eq(workInvoices.status, 'sent'))).returning({ id: workInvoices.id });
    if (!kept) { // paid another way or cancelled while we were asking Stripe
        await api.checkout.sessions.expire(session.id, {}, { stripeAccount: account.stripeAccountId }).catch(() => {});
        return payView(db, id);
    }
    return { url: session.url };
}

/** Ask Stripe how the last payment page ended, and record it if it was paid. Open pages give their address. */
async function settleSession(db: Db, inv: Pick<Payable, 'id' | 'orgId' | 'sessionId'>, stripe?: StripeLike): Promise<{ url: string } | 'open' | 'paid' | 'closed' | 'unsure'> {
    const account = await connectAccountFor(db, inv.orgId);
    if (!account || !inv.sessionId) return 'closed';
    try {
        const s = await (stripe ?? await stripeClient()).checkout.sessions.retrieve(inv.sessionId, {}, { stripeAccount: account.stripeAccountId });
        // Already on record: an old payment, since refunded, or the webhook got here first. Either way this page is finished.
        if (s.payment_status === 'paid') return (await invoicePaid(db, account.stripeAccountId, s)) ? 'paid' : 'closed';
        if (s.status === 'open') return s.url ? { url: s.url } : 'open';
        return s.status === 'expired' ? 'closed' : 'unsure';
    } catch (err: any) {
        if (err?.code === 'resource_missing') return 'closed'; // from an account they no longer use
        console.error('[client-invoice-pay] session unreadable', { invoiceId: inv.id, message: err?.message ?? String(err) });
        return 'unsure';
    }
}

/**
 * Before an invoice is marked paid or cancelled by hand: close its payment page, so it can't be paid afterwards.
 * True when it turns out to have been paid there already (and is now recorded). Never throws.
 */
export async function closePayPage(db: Db, orgId: number, id: number, stripe?: StripeLike): Promise<boolean> {
    try {
        const inv = await loadPayable(db, id);
        if (!inv?.sessionId || inv.orgId !== orgId) return false;
        const api = stripe ?? await stripeClient();
        const s = await settleSession(db, inv, api);
        if (typeof s === 'object' || s === 'open') {
            const account = (await connectAccountFor(db, orgId))!;
            await api.checkout.sessions.expire(inv.sessionId, {}, { stripeAccount: account.stripeAccountId });
        }
        return s === 'paid';
    } catch (err) {
        console.error('[client-invoice-pay] payment page not closed', { invoiceId: id, message: err instanceof Error ? err.message : String(err) });
        return false;
    }
}

// ── The money arriving ────────────────────────────────────────────────────────────

const ours = (m: Stripe.Metadata | null | undefined) => (m?.bms_kind === KIND ? cleanId(Number(m.bms_invoice)) : null);

/** Change an invoice's payments under a lock, if this account is the one its workspace connected. */
async function withPayments<T>(db: Db, accountId: string, id: number, fn: (tx: Db, inv: { id: number; orgId: number; status: string; payments: CardPayment[]; issued: IssuedInvoice | null; client: string }) => Promise<T | null>): Promise<T | null> {
    return db.transaction(async (tx: Db) => {
        const [inv] = await tx.select({
            id: workInvoices.id, orgId: workInvoices.organisationId, status: workInvoices.status, payments: workInvoices.cardPayments, issued: workInvoices.issued, client: workClients.name,
        }).from(workInvoices).innerJoin(workClients, eq(workClients.id, workInvoices.clientId)).where(eq(workInvoices.id, id)).limit(1).for('update', { of: workInvoices });
        if (!inv) return null;
        if ((await connectAccountFor(tx, inv.orgId))?.stripeAccountId !== accountId) {
            console.error('[client-invoice-pay] payment on an account this workspace did not connect', { invoiceId: id, accountId });
            return null;
        }
        return fn(tx, inv);
    });
}

/** A card payment arrived (the webhook, or the client coming back). False for a repeat or anything not ours. */
export async function invoicePaid(db: Db, accountId: string, session: Stripe.Checkout.Session): Promise<boolean> {
    const id = ours(session.metadata);
    const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    const pence = session.amount_total ?? 0;
    if (!id || !intent || session.payment_status !== 'paid' || session.currency !== 'gbp' || pence <= 0) return false;
    const r = await withPayments(db, accountId, id, async (tx, inv) => {
        if (inv.payments.some((p) => p.id === intent)) return null;
        // It settles the invoice only if it was still owed, and all of it came.
        const settles = inv.status === 'sent' && pence >= (inv.issued?.totals.totalPence ?? Infinity);
        const now = new Date();
        const payment: CardPayment = { id: intent, pence, at: now.toISOString(), refundedPence: 0, ...(settles ? {} : { extra: true }) };
        await tx.update(workInvoices).set({ cardPayments: [...inv.payments, payment], ...(settles ? { status: 'paid', paidAt: now } : {}), updatedAt: now }).where(eq(workInvoices.id, id));
        return { ...inv, settles };
    });
    if (!r) return false;
    await tellOwners(db, r, pence).catch((err) => console.error('[client-invoice-pay] owners not told', err));
    return true;
}

async function tellOwners(db: Db, inv: { id: number; orgId: number; status: string; issued: IssuedInvoice | null; client: string; settles: boolean }, pence: number): Promise<void> {
    const people = await db.select({ id: userOrganisations.userId }).from(userOrganisations)
        .where(and(eq(userOrganisations.organisationId, inv.orgId), inArray(userOrganisations.role, ['owner', 'admin'])));
    const next = inv.settles ? 'It’s marked as paid. The money is in your Stripe account.'
        : `This invoice was already ${inv.status === 'cancelled' ? 'cancelled' : 'marked as paid'}, so check whether to refund it in Stripe.`;
    await createNotifications(db, 'client_invoice_paid', [...new Set<number>(people.map((p: any) => p.id))], {
        category: 'state_change', context: { invoice: { client: inv.client, number: inv.issued?.number ?? '', amount: money2(pence), next } },
        metadata: { organisationId: inv.orgId, invoiceId: inv.id },
    });
}

/** A refund made in their Stripe dashboard. The invoice stays paid, and says so. False when it isn't one of these. */
export async function invoiceRefunded(db: Db, accountId: string, charge: Stripe.Charge): Promise<boolean> {
    const id = ours(charge.metadata);
    const intent = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    if (!id || !intent) return false;
    return !!(await withPayments(db, accountId, id, async (tx, inv) => {
        if (!inv.payments.some((p) => p.id === intent)) return null;
        // Events can arrive out of order: a refund total never goes down.
        const cardPayments = inv.payments.map((p) => (p.id === intent ? { ...p, refundedPence: Math.min(p.pence, Math.max(p.refundedPence, charge.amount_refunded ?? 0)) } : p));
        await tx.update(workInvoices).set({ cardPayments, updatedAt: new Date() }).where(eq(workInvoices.id, id));
        return true;
    }));
}
