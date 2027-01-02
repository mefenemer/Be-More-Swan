// src/utils/client-invoice.ts
// Real invoices from the Clients page (db/z-client-invoicing.sql; rules in src/config/client-invoice.ts): the
// business's details, issuing one (number given, contents frozen), the PDF, and emailing or chasing it.
//
// An email goes only when the user presses Send on words they can read and change, and only from the business's
// own address (business-email.ts). An issued invoice is never edited or deleted here, only paid or cancelled.

import { and, desc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { workClients, workInvoices, workInvoiceSettings } from '../../db/schema';
import {
    buildIssued, emailHtml, invoiceWords, isEmail, nextReference, readInvoiceSettings, reminderWords,
    type EmailWords, type InvoiceSettings, type IssuedInvoice,
} from '../config/client-invoice';
import { cleanId, cleanText, ClientWorkError, ukToday, type CardPayment, type InvoiceRow } from '../config/client-work';
import { invoicePdf } from '../lib/invoice-pdf';
import { logServiceCost } from './ai-usage';
import { sendBusinessEmail, type BusinessEmailDeps, type BusinessEmailResult } from './business-email';
import { closePayPage, NO_PAY_LINK, type PayLink, type StripeLike } from './client-invoice-pay';
import { resolveSendRoute } from './newsletter-send';

type Db = any;
type Body = Record<string, unknown>;

const GONE = 'That invoice could not be found. It may have been deleted.';
/** Paid invoices older than the page's 90 days, and cancelled ones. */
const MAX_OLDER = 500;
/** The same invoice or reminder can't go twice within this long: a double press, or two people at once. */
export const EMAIL_GAP_MS = 60_000;
export const PDF_EMAIL_BUDGET_MS = 8000;

export const INVOICE_COLUMNS = {
    id: workInvoices.id, clientId: workInvoices.clientId, projectId: workInvoices.projectId, reference: workInvoices.reference, amountPence: workInvoices.amountPence,
    status: workInvoices.status, sendOn: workInvoices.sendOn, dueDate: workInvoices.dueDate, lines: workInvoices.lines, suppliedOn: workInvoices.suppliedOn, note: workInvoices.note,
    issued: sql<boolean>`${workInvoices.issued} IS NOT NULL`, issuedOn: sql<string | null>`${workInvoices.issued}->>'issuedOn'`,
    emailedAt: workInvoices.emailedAt, emailedTo: workInvoices.emailedTo, remindedAt: workInvoices.remindedAt, reminders: workInvoices.reminders,
    cardPayments: sql<CardPayment[]>`${workInvoices.cardPayments}`,
};

export async function loadInvoiceSettings(db: Db, orgId: number, lock = false): Promise<(InvoiceSettings & { cardPayments: boolean }) | null> {
    const q = db.select().from(workInvoiceSettings).where(eq(workInvoiceSettings.organisationId, orgId)).limit(1);
    const [row] = await (lock ? q.for('update') : q);
    if (!row) return null;
    const { organisationId: _o, updatedAt: _u, ...s } = row;
    return s;
}

export async function saveInvoiceSettings(db: Db, orgId: number, b: Body): Promise<void> {
    const v = readInvoiceSettings(b);
    await db.insert(workInvoiceSettings).values({ ...v, organisationId: orgId })
        .onConflictDoUpdate({ target: workInvoiceSettings.organisationId, set: { ...v, updatedAt: new Date() } });
}

export async function loadOlderInvoices(db: Db, orgId: number, since: Date): Promise<InvoiceRow[]> {
    return db.select(INVOICE_COLUMNS).from(workInvoices)
        .where(and(eq(workInvoices.organisationId, orgId), or(eq(workInvoices.status, 'cancelled'), and(eq(workInvoices.status, 'paid'), or(isNull(workInvoices.paidAt), lt(workInvoices.paidAt, since))))))
        .orderBy(desc(workInvoices.id)).limit(MAX_OLDER);
}

interface Full {
    id: number; status: string; reference: string | null; amountPence: number; dueDate: string | null; suppliedOn: string | null; note: string | null;
    lines: any; issued: IssuedInvoice | null; emailedAt: Date | null; remindedAt: Date | null;
    client: { name: string; contactName: string | null; address: string | null; email: string | null };
}

async function loadOne(db: Db, orgId: number, rawId: unknown, lock = false): Promise<Full> {
    const id = cleanId(rawId);
    if (!id) throw new ClientWorkError(GONE, 404);
    const q = db.select({
        id: workInvoices.id, status: workInvoices.status, reference: workInvoices.reference, amountPence: workInvoices.amountPence, dueDate: workInvoices.dueDate,
        suppliedOn: workInvoices.suppliedOn, note: workInvoices.note, lines: workInvoices.lines, issued: workInvoices.issued, emailedAt: workInvoices.emailedAt, remindedAt: workInvoices.remindedAt,
        client: { name: workClients.name, contactName: workClients.contactName, address: workClients.billingAddress, email: workClients.email },
    }).from(workInvoices).innerJoin(workClients, eq(workClients.id, workInvoices.clientId))
        .where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId))).limit(1);
    const [row] = await (lock ? q.for('update', { of: workInvoices }) : q);
    if (!row) throw new ClientWorkError(GONE, 404);
    return row;
}

/** The draft as it would go out now. The number is the one typed in, else the next one free. */
async function prepare(db: Db, orgId: number, inv: Full, s: InvoiceSettings | null, today: string, link: PayLink): Promise<{ issued: IssuedInvoice; next: number | null }> {
    const rows = await db.select({ id: workInvoices.id, reference: workInvoices.reference }).from(workInvoices)
        .where(and(eq(workInvoices.organisationId, orgId), isNotNull(workInvoices.reference)));
    const taken = new Set<string>(rows.filter((r: any) => r.id !== inv.id).map((r: any) => String(r.reference).toLowerCase()));
    if (inv.reference && taken.has(inv.reference.toLowerCase())) throw new ClientWorkError(`Another invoice already has the number ${inv.reference}. Open this one and change it, or clear it to get the next number.`);
    const auto = inv.reference || !s ? null : nextReference(s.numberPrefix, s.nextNumber, taken);
    const issued = buildIssued({ ...inv }, s, inv.reference ?? auto?.reference ?? '', today);
    const payUrl = link(inv.id, issued.totals.totalPence);
    return { issued: payUrl ? { ...issued, payUrl } : issued, next: auto?.next ?? null };
}

const mustBeDraft = (inv: Full) => {
    if (inv.issued || inv.status !== 'to_send') throw new ClientWorkError('This invoice has already been sent. Refresh the page to see it.', 409);
};

export interface InvoiceReview extends EmailWords { to: string; canEmail: boolean; number: string | null; totalPence: number; dueDate: string | null; attached: boolean }

/** What the Send and Reminder dialogs open with. */
export async function reviewInvoice(db: Db, orgId: number, b: Body, today = ukToday(), route: typeof resolveSendRoute = resolveSendRoute, link: PayLink = NO_PAY_LINK): Promise<InvoiceReview> {
    const [inv, s] = await Promise.all([loadOne(db, orgId, b.id), loadInvoiceSettings(db, orgId)]);
    const canEmail = await route(db, orgId, { recipientCount: 1, senderName: s?.businessName ?? 'Your business' }).then((r) => 'route' in r).catch(() => false);
    const to = inv.client.email ?? '';
    if (b.kind === 'reminder') {
        chaseable(inv);
        const i = inv.issued;
        const dueDate = i?.dueDate ?? inv.dueDate;
        const words = reminderWords({
            number: i?.number ?? inv.reference, amountPence: i?.totals.totalPence ?? inv.amountPence, dueDate, contactName: inv.client.contactName,
            business: i?.from.businessName ?? s?.businessName ?? '', attached: !!i, payUrl: i ? link(inv.id, i.totals.totalPence) : null,
        }, today);
        if (!i && !s) throw new ClientWorkError('Add your invoice details first.');
        return { ...words, to, canEmail, number: i?.number ?? inv.reference, totalPence: inv.amountPence, dueDate, attached: !!i };
    }
    if (inv.issued && inv.status !== 'cancelled') return { ...invoiceWords(inv.issued, link(inv.id, inv.issued.totals.totalPence)), to, canEmail, number: inv.issued.number, totalPence: inv.issued.totals.totalPence, dueDate: inv.issued.dueDate, attached: true };
    mustBeDraft(inv);
    const { issued } = await prepare(db, orgId, inv, s, today, link);
    await invoicePdf(issued, { draft: true }); // a letter it can't print is said now, not after Send
    return { ...invoiceWords(issued), to, canEmail, number: issued.number, totalPence: issued.totals.totalPence, dueDate: issued.dueDate, attached: true };
}

/** The PDF: the issued invoice as it went out, or a draft marked as one. */
export async function loadInvoicePdf(db: Db, orgId: number, rawId: unknown, today = ukToday(), link: PayLink = NO_PAY_LINK): Promise<{ filename: string; pdf: Buffer }> {
    const inv = await loadOne(db, orgId, rawId);
    if (inv.issued) return { filename: fileName(inv.issued.number), pdf: await invoicePdf(inv.issued) };
    mustBeDraft(inv);
    const { issued } = await prepare(db, orgId, inv, await loadInvoiceSettings(db, orgId), today, link);
    return { filename: fileName(`${issued.number}-draft`), pdf: await invoicePdf(issued, { draft: true }) };
}
const fileName = (number: string) => `Invoice-${number.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

/** Give it its number, freeze it and mark it sent. One winner: a second press finds it already sent. */
async function issue(db: Db, orgId: number, b: Body, today: string, link: PayLink): Promise<{ issued: IssuedInvoice; before: Full; at: Date }> {
    return db.transaction(async (tx: Db) => {
        // The settings row is the queue: two invoices issued at once take turns at the next number.
        const s = await loadInvoiceSettings(tx, orgId, true);
        const inv = await loadOne(tx, orgId, b.id, true);
        mustBeDraft(inv);
        const { issued, next } = await prepare(tx, orgId, inv, s, today, link);
        if (Number(b.totalPence) !== issued.totals.totalPence || b.number !== issued.number) throw new ClientWorkError('This invoice has changed since you opened it. Close this and check it again.', 409);
        const at = new Date();
        await tx.update(workInvoices).set({ issued, issuedAt: at, reference: issued.number, amountPence: issued.totals.totalPence, dueDate: issued.dueDate, status: 'sent', updatedAt: at })
            .where(eq(workInvoices.id, inv.id));
        if (next !== null) await tx.update(workInvoiceSettings).set({ nextNumber: next }).where(eq(workInvoiceSettings.organisationId, orgId));
        return { issued, before: inv, at };
    });
}

export function readEmail(b: Body): { to: string; subject: string; message: string } {
    const to = cleanText(b.to, 254) ?? '';
    if (!isEmail(to)) throw new ClientWorkError('Enter the one email address this should go to.');
    const subject = cleanText(typeof b.subject === 'string' ? b.subject.replace(/[\r\n]+/g, ' ') : '', 200);
    const message = cleanText(b.message, 5000);
    if (!subject || !message) throw new ClientWorkError('The email needs a subject and a message.');
    return { to, subject, message };
}

export const notSent = (r: Exclude<BusinessEmailResult, 'sent' | 'slow'>, what: 'invoice' | 'quote' = 'invoice'): string => (r === 'no_route'
    ? `It wasn’t sent: ${what}s go only from your own email address, and none is connected. Verify a sending domain or connect your Gmail or Outlook in Email Studio ▸ Sending, or download the ${what} and send it yourself.`
    : `Your email account couldn’t send it. Nothing has gone to your client. Please try again, or download the ${what} and send it yourself.`);
export const SLOW = 'Your email account was slow to answer, so we can’t be sure it went. Check your sent mail before sending it again.';

async function deliver(db: Db, orgId: number, issued: IssuedInvoice | null, mail: ReturnType<typeof readEmail>, from: { businessName: string; email: string | null }, deps: BusinessEmailDeps): Promise<BusinessEmailResult> {
    const attachments = issued ? [{ filename: fileName(issued.number), content: (await invoicePdf(issued)).toString('base64'), contentType: 'application/pdf' }] : undefined;
    return sendBusinessEmail(db, orgId, {
        business: from.businessName, to: mail.to, replyTo: from.email, subject: mail.subject, html: emailHtml(mail.message), text: mail.message, attachments,
    }, {
        budgetMs: PDF_EMAIL_BUDGET_MS,
        // Over their own domain it costs us one Resend email (docs/cost-logging-audit.md).
        onSent: async (provider) => { if (provider === 'resend') await logServiceCost('resend-email', 1, { workspaceId: orgId, sessionId: 'client-invoice' }); },
        ...deps,
    });
}

export interface SendResult { ok: true; number: string | null; warning?: string }

/** Send it by email, or (by: 'hand') only issue it, for someone who sends the PDF themselves. */
export async function sendInvoice(db: Db, orgId: number, b: Body, deps: BusinessEmailDeps = {}, today = ukToday(), link: PayLink = NO_PAY_LINK): Promise<SendResult> {
    if (b.by === 'hand') return { ok: true, number: (await issue(db, orgId, b, today, link)).issued.number };
    const mail = readEmail(b);
    const now = await loadOne(db, orgId, b.id);
    if (now.issued && b.again === true) { // the same invoice, emailed once more
        if (now.status === 'cancelled') throw new ClientWorkError('This invoice was cancelled.');
        const at = new Date();
        const mine = and(eq(workInvoices.id, now.id), eq(workInvoices.organisationId, orgId));
        const [claimed] = await db.update(workInvoices).set({ emailedAt: at })
            .where(and(mine, or(isNull(workInvoices.emailedAt), lt(workInvoices.emailedAt, new Date(at.getTime() - EMAIL_GAP_MS))))).returning({ id: workInvoices.id });
        if (!claimed) throw new ClientWorkError('This invoice has only just been emailed.', 409);
        let again: BusinessEmailResult = 'failed';
        try { again = await deliver(db, orgId, now.issued, mail, now.issued.from, deps); }
        finally {
            if (again === 'failed' || again === 'no_route') await db.update(workInvoices).set({ emailedAt: now.emailedAt }).where(and(mine, eq(workInvoices.emailedAt, at)));
        }
        return finish(db, orgId, now.id, now.issued.number, mail.to, again);
    }
    const { issued, before, at } = await issue(db, orgId, b, today, link);
    let r: BusinessEmailResult = 'failed';
    try { r = await deliver(db, orgId, issued, mail, issued.from, deps); }
    finally {
        // It never went, so it is a draft again. The number stays with it.
        if (r === 'failed' || r === 'no_route') {
            await db.update(workInvoices).set({ issued: null, issuedAt: null, status: 'to_send', dueDate: before.dueDate, updatedAt: new Date() })
                .where(and(eq(workInvoices.id, before.id), eq(workInvoices.organisationId, orgId), eq(workInvoices.issuedAt, at), eq(workInvoices.status, 'sent')));
        }
    }
    return finish(db, orgId, before.id, issued.number, mail.to, r);
}

async function finish(db: Db, orgId: number, id: number, number: string | null, to: string, r: BusinessEmailResult): Promise<SendResult> {
    if (r === 'failed' || r === 'no_route') throw new ClientWorkError(notSent(r));
    if (r === 'slow') return { ok: true, number, warning: SLOW };
    await db.update(workInvoices).set({ emailedAt: new Date(), emailedTo: to }).where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId)));
    return { ok: true, number };
}

function chaseable(inv: Full): void {
    if (inv.status !== 'sent') throw new ClientWorkError(inv.status === 'paid' ? 'This invoice is already marked as paid.' : 'Only an invoice you have sent can be chased.');
}

/** Email a payment reminder, with the invoice attached when it was made here. */
export async function sendReminder(db: Db, orgId: number, b: Body, deps: BusinessEmailDeps = {}): Promise<SendResult> {
    const mail = readEmail(b);
    const [inv, s] = await Promise.all([loadOne(db, orgId, b.id), loadInvoiceSettings(db, orgId)]);
    chaseable(inv);
    const from = inv.issued?.from ?? s;
    if (!from) throw new ClientWorkError('Add your invoice details first.');
    const at = new Date();
    const mine = and(eq(workInvoices.id, inv.id), eq(workInvoices.organisationId, orgId));
    const [claimed] = await db.update(workInvoices).set({ remindedAt: at, reminders: sql`${workInvoices.reminders} + 1` })
        .where(and(mine, eq(workInvoices.status, 'sent'), or(isNull(workInvoices.remindedAt), lt(workInvoices.remindedAt, new Date(at.getTime() - EMAIL_GAP_MS))))).returning({ id: workInvoices.id });
    if (!claimed) throw new ClientWorkError('A reminder for this invoice has only just gone.', 409);
    let r: BusinessEmailResult = 'failed';
    try { r = await deliver(db, orgId, inv.issued, mail, from, deps); }
    finally {
        if (r === 'failed' || r === 'no_route') {
            await db.update(workInvoices).set({ remindedAt: inv.remindedAt, reminders: sql`${workInvoices.reminders} - 1` }).where(and(mine, eq(workInvoices.remindedAt, at)));
        }
    }
    if (r === 'failed' || r === 'no_route') throw new ClientWorkError(notSent(r));
    return { ok: true, number: inv.issued?.number ?? inv.reference, ...(r === 'slow' ? { warning: SLOW } : {}) };
}

/** Cancel an issued, unpaid invoice. It and its number stay on record; the client isn't told. */
export async function cancelInvoice(db: Db, orgId: number, b: Body, stripe?: StripeLike): Promise<void> {
    const inv = await loadOne(db, orgId, b.id);
    if (!inv.issued) throw new ClientWorkError('This one was never sent from here, so you can delete it instead.');
    if (await closePayPage(db, orgId, inv.id, stripe)) throw new ClientWorkError('Your client has just paid this by card, so it can’t be cancelled. Refresh the page to see it.', 409);
    const [row] = await db.update(workInvoices).set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(workInvoices.id, inv.id), eq(workInvoices.organisationId, orgId), eq(workInvoices.status, 'sent'))).returning({ id: workInvoices.id });
    if (!row) throw new ClientWorkError('Only an unpaid invoice can be cancelled.', 409);
}
