// src/utils/client-quote.ts
// Quotes from the Clients page (db/z-client-quotes.sql; rules in src/config/client-quote.ts): saving, sending and chasing
// one, the private page it is answered on, and what accepting it makes: the client, the project and, when the owner
// asks, the invoice.
//
// An email goes only when the user presses Send on words they can read and change, and only from the business's own
// address. What they were sent is frozen; changing it takes it back to a draft, and the page says so until it goes again.

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { notifications, userOrganisations, workClients, workInvoices, workProjects, workQuotes, workQuoteSettings } from '../../db/schema';
import { emailHtml, nextReference, type EmailWords, type InvoiceLine } from '../config/client-invoice';
import {
    buildIssuedQuote, isExpired, QUOTE_DEFAULTS, quoteReminderWords, quoteWords, readQuote, readQuoteAnswer, readQuoteSettings,
    type IssuedQuote, type QuoteAnswer, type QuoteRow, type QuoteSettings,
} from '../config/client-quote';
import { addDays, cleanId, ClientWorkError, MAX_PENCE, ukToday } from '../config/client-work';
import { quotePdf } from '../lib/invoice-pdf';
import { logServiceCost } from './ai-usage';
import { sendBusinessEmail, type BusinessEmailDeps, type BusinessEmailResult } from './business-email';
import { clientForQuote } from './client-contacts';
import { EMAIL_GAP_MS, loadInvoiceSettings, notSent, PDF_EMAIL_BUDGET_MS, readEmail, SLOW, type SendResult } from './client-invoice';
import { isClientWorkEnabled, resolveOwner, saveInvoice } from './client-work';
import { resolveSendRoute } from './newsletter-send';
import { createNotifications } from './notify';

type Db = any;
type Body = Record<string, unknown>;

const GONE = 'That quote could not be found. It may have been deleted.';
const MAX_QUOTES = 500;

// ── Business Information ▸ Quotes ─────────────────────────────────────────────────

/** The defaults, switched off, until they are saved. */
export async function loadQuoteSettings(db: Db, orgId: number, lock = false): Promise<QuoteSettings> {
    const q = db.select().from(workQuoteSettings).where(eq(workQuoteSettings.organisationId, orgId)).limit(1);
    const [row] = await (lock ? q.for('update') : q);
    if (!row) return QUOTE_DEFAULTS;
    const { organisationId: _o, updatedAt: _u, ...s } = row;
    return s;
}

export async function saveQuoteSettings(db: Db, orgId: number, b: Body): Promise<void> {
    const v = readQuoteSettings(b);
    // Turned off: what they had set up is kept for when it is turned on again.
    const set = v.enabled ? v : { enabled: false };
    await db.insert(workQuoteSettings).values({ ...v, organisationId: orgId })
        .onConflictDoUpdate({ target: workQuoteSettings.organisationId, set: { ...set, updatedAt: new Date() } });
}

// ── Reading and saving ────────────────────────────────────────────────────────────

const dayOf = (d: Date) => ukToday(new Date(d));

export async function loadQuotes(db: Db, orgId: number): Promise<QuoteRow[]> {
    const [rows, s] = await Promise.all([
        db.select({
            id: workQuotes.id, clientId: workQuotes.clientId, projectId: workQuotes.projectId, toName: workQuotes.toName, toContact: workQuotes.toContact, toEmail: workQuotes.toEmail, toAddress: workQuotes.toAddress,
            title: workQuotes.title, reference: workQuotes.reference, amountPence: workQuotes.amountPence, lines: workQuotes.lines, note: workQuotes.note, validUntil: workQuotes.validUntil, status: workQuotes.status,
            issued: sql<boolean>`${workQuotes.issued} IS NOT NULL`, issuedOn: sql<string | null>`${workQuotes.issued}->>'issuedOn'`, emailedAt: workQuotes.emailedAt, emailedTo: workQuotes.emailedTo,
            remindedAt: workQuotes.remindedAt, reminders: workQuotes.reminders, answer: workQuotes.answer, invoiceId: workQuotes.invoiceId,
        }).from(workQuotes).where(eq(workQuotes.organisationId, orgId)).orderBy(desc(workQuotes.id)).limit(MAX_QUOTES),
        loadQuoteSettings(db, orgId),
    ]);
    return rows.map((r: any): QuoteRow => {
        const heard = [r.issuedOn, r.emailedAt && dayOf(r.emailedAt), r.remindedAt && dayOf(r.remindedAt)].filter(Boolean).sort().at(-1);
        return { ...r, chaseOn: r.issued && heard ? addDays(heard, s.chaseDays) : null };
    });
}

interface Full {
    id: number; orgId: number; clientId: number | null; projectId: number | null; title: string; reference: string | null; lines: InvoiceLine[]; note: string | null; validUntil: string | null;
    status: string; issued: IssuedQuote | null; issuedAt: Date | null; key: string | null; emailedAt: Date | null; remindedAt: Date | null; emailedTo: string | null; reminders: number; answer: QuoteAnswer | null; invoiceId: number | null;
    to: { name: string; contactName: string | null; address: string | null; email: string | null };
}

async function loadOne(db: Db, where: unknown, lock = false): Promise<Full | null> {
    const q = db.select({
        id: workQuotes.id, orgId: workQuotes.organisationId, clientId: workQuotes.clientId, projectId: workQuotes.projectId, title: workQuotes.title, reference: workQuotes.reference, lines: workQuotes.lines, note: workQuotes.note,
        validUntil: workQuotes.validUntil, status: workQuotes.status, issued: workQuotes.issued, issuedAt: workQuotes.issuedAt, key: workQuotes.shareKey, emailedAt: workQuotes.emailedAt, remindedAt: workQuotes.remindedAt, emailedTo: workQuotes.emailedTo, reminders: workQuotes.reminders,
        answer: workQuotes.answer, invoiceId: workQuotes.invoiceId,
        own: { name: workQuotes.toName, contactName: workQuotes.toContact, address: workQuotes.toAddress, email: workQuotes.toEmail },
        client: { name: workClients.name, contactName: workClients.contactName, address: workClients.billingAddress, email: workClients.email },
    }).from(workQuotes).leftJoin(workClients, eq(workClients.id, workQuotes.clientId)).where(where).limit(1);
    const [row] = await (lock ? q.for('update', { of: workQuotes }) : q);
    if (!row) return null;
    const { own, client, ...r } = row;
    return { ...r, to: client?.name ? client : own };
}

async function mine(db: Db, orgId: number, rawId: unknown, lock = false): Promise<Full> {
    const id = cleanId(rawId);
    const q = id ? await loadOne(db, and(eq(workQuotes.id, id), eq(workQuotes.organisationId, orgId)), lock) : null;
    if (!q) throw new ClientWorkError(GONE, 404);
    return q;
}

const SENT = 'This quote has been sent. Choose “Change and send again” to change it.';

export async function saveQuote(db: Db, orgId: number, b: Body): Promise<number> {
    const id = cleanId(b.id);
    const [s, settings] = await Promise.all([loadInvoiceSettings(db, orgId), loadQuoteSettings(db, orgId)]);
    if (!id && !settings.enabled) throw new ClientWorkError('Quotes are switched off. Turn them on in Business Information ▸ Quotes.');
    const v = readQuote(b, !!s?.vatNumber);
    const values = { ...v, ...await resolveOwner(db, orgId, v.clientId, v.projectId) };
    if (!id) {
        const [row] = await db.insert(workQuotes).values({ ...values, organisationId: orgId }).returning({ id: workQuotes.id });
        return row.id;
    }
    const [row] = await db.update(workQuotes).set({ ...values, updatedAt: new Date() })
        .where(and(eq(workQuotes.id, id), eq(workQuotes.organisationId, orgId), eq(workQuotes.status, 'draft'))).returning({ id: workQuotes.id });
    if (row) return row.id;
    await mine(db, orgId, id);
    throw new ClientWorkError(SENT, 409);
}

/** A change they asked for stops needing the owners: the quote is being changed, has gone, or they have answered again. */
export async function closeQuoteRequests(db: Db, orgId: number, ids: number[]): Promise<void> {
    if (!ids.length) return;
    const now = new Date();
    await db.update(notifications).set({ isRead: true, readAt: now, resolvedAt: now }).where(and(
        inArray(notifications.userId, db.select({ id: userOrganisations.userId }).from(userOrganisations).where(eq(userOrganisations.organisationId, orgId))),
        eq(notifications.type, 'client_quote_change'), sql`${notifications.resolvedAt} IS NULL`, inArray(sql`${notifications.metadata}->>'quoteId'`, ids.map(String)),
    ));
}

/** Back to a draft, with its number and link, to be changed and sent again. */
export async function reviseQuote(db: Db, orgId: number, b: Body): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const q = await mine(tx, orgId, b.id, true);
        if (q.status === 'draft') return;
        if (q.status === 'accepted') throw new ClientWorkError('This quote has been accepted, so it can’t be changed. Make a new one for anything extra.', 409);
        // A date that has passed is left for the next one to be worked out.
        const validUntil = q.validUntil && q.validUntil >= ukToday() ? q.validUntil : null;
        await tx.update(workQuotes).set({ status: 'draft', issued: null, issuedAt: null, validUntil, updatedAt: new Date() }).where(eq(workQuotes.id, q.id));
        await closeQuoteRequests(tx, orgId, [q.id]);
    });
}

/** They can no longer accept it. It stays on record. */
export async function withdrawQuote(db: Db, orgId: number, b: Body): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const q = await mine(tx, orgId, b.id, true);
        if (q.status !== 'sent' && q.status !== 'changes') throw new ClientWorkError(q.status === 'accepted' ? 'This quote has just been accepted. Refresh the page to see it.' : 'Only a quote that is waiting for an answer can be withdrawn.', 409);
        await tx.update(workQuotes).set({ status: 'withdrawn', updatedAt: new Date() }).where(eq(workQuotes.id, q.id));
        await closeQuoteRequests(tx, orgId, [q.id]);
    });
}

/** An accepted quote is what was agreed, so it is kept. One still out is withdrawn first, so its page says so. */
export async function deleteQuote(db: Db, orgId: number, id: number): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const q = await mine(tx, orgId, id, true);
        if (q.status === 'accepted') throw new ClientWorkError('This quote was accepted, so it needs keeping for your records.', 409);
        if (open(q)) throw new ClientWorkError('This quote is waiting for an answer. Withdraw it first, then you can delete it.', 409);
        await tx.delete(workQuotes).where(eq(workQuotes.id, q.id));
        await closeQuoteRequests(tx, orgId, [q.id]);
    });
}

// ── The link ──────────────────────────────────────────────────────────────────────

function sign(id: number, key: string): string {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET is not set — cannot sign quote links.');
    return createHmac('sha256', secret).update(`client-quote:${id}:${key}`).digest('hex').slice(0, 32);
}
export const quotePath = (id: number, key: string): string => `/quote/${id}-${sign(id, key)}`;
const urlOf = (q: { id: number }, key: string, base: string) => `${base.replace(/\/+$/, '')}${quotePath(q.id, key)}`;

/** The quote a /quote/… address opens, or null: not ours, deleted, or the Clients page is off there. */
export async function readQuotePath(db: Db, path: string, enabled: (orgId: number) => Promise<boolean> = isClientWorkEnabled): Promise<(Full & { key: string }) | null> {
    const m = /\/quote\/(\d{1,9})-([0-9a-f]{32})\/?$/.exec(path);
    const q = m ? await loadOne(db, eq(workQuotes.id, Number(m[1]))) : null;
    if (!m || !q?.key || !timingSafeEqual(Buffer.from(sign(q.id, q.key)), Buffer.from(m[2]))) return null;
    return (await enabled(q.orgId)) ? { ...q, key: q.key } : null;
}

// ── Sending ───────────────────────────────────────────────────────────────────────

const fileName = (number: string) => `Quote-${number.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

/** The draft as it would go out now, with the number it has or the next one free. */
async function prepare(db: Db, orgId: number, q: Full, settings: QuoteSettings, today: string): Promise<{ issued: IssuedQuote; next: number | null }> {
    let auto: { reference: string; next: number } | null = null;
    if (!q.reference) {
        const rows = await db.select({ reference: workQuotes.reference }).from(workQuotes).where(and(eq(workQuotes.organisationId, orgId), isNotNull(workQuotes.reference)));
        auto = nextReference(settings.numberPrefix, settings.nextNumber, new Set<string>(rows.map((r: any) => String(r.reference).toLowerCase())));
    }
    const { email: _e, ...to } = q.to;
    return { issued: buildIssuedQuote({ ...q, to }, await loadInvoiceSettings(db, orgId), settings, q.reference ?? auto!.reference, today), next: auto?.next ?? null };
}

export interface QuoteReview extends EmailWords { to: string; canEmail: boolean; number: string; totalPence: number; validUntil: string; url: string | null }

/** Stands in for the link in a first send's words, until the quote is issued and has one. */
export const LINK_HERE = '[the link to your quote]';

function chaseable(q: Full, today: string): IssuedQuote {
    if (!q.issued || !q.key || q.status !== 'sent') throw new ClientWorkError('Only a quote that is waiting for an answer can be chased.');
    if (isExpired(q, today)) throw new ClientWorkError('This quote has run out. Choose “Change and send again” to give it a new date.');
    return q.issued;
}

/** What the Send and Reminder dialogs open with. */
export async function reviewQuote(db: Db, orgId: number, b: Body, base: string, today = ukToday(), route: typeof resolveSendRoute = resolveSendRoute): Promise<QuoteReview> {
    const [q, settings] = await Promise.all([mine(db, orgId, b.id), loadQuoteSettings(db, orgId)]);
    const reminder = b.kind === 'reminder';
    const issued = reminder ? chaseable(q, today) : q.issued ?? (await prepare(db, orgId, q, settings, today)).issued;
    const url = q.issued && q.key ? urlOf(q, q.key, base) : null;
    if (!q.issued) await quotePdf(issued, { draft: true }); // a letter it can't print is said now, not after Send
    const canEmail = await route(db, orgId, { recipientCount: 1, senderName: issued.from.businessName }).then((r) => 'route' in r).catch(() => false);
    return { ...(reminder ? quoteReminderWords : quoteWords)(issued, url ?? LINK_HERE), to: q.to.email ?? '', canEmail, number: issued.number, totalPence: issued.totals.totalPence, validUntil: issued.validUntil, url };
}

/** The quote's link, for the owner to pass on. */
export async function quoteLink(db: Db, orgId: number, b: Body, base: string): Promise<{ url: string | null }> {
    const q = await mine(db, orgId, b.id);
    return { url: q.key && q.status !== 'draft' ? urlOf(q, q.key, base) : null };
}

export async function loadQuotePdf(db: Db, orgId: number, rawId: unknown, base: string | null, today = ukToday()): Promise<{ filename: string; pdf: Buffer }> {
    const q = await mine(db, orgId, rawId);
    if (q.issued) return { filename: fileName(q.issued.number), pdf: await quotePdf(q.issued, { url: open(q) && base ? urlOf(q, q.key!, base) : undefined }) };
    const { issued } = await prepare(db, orgId, q, await loadQuoteSettings(db, orgId), today);
    return { filename: fileName(`${issued.number}-draft`), pdf: await quotePdf(issued, { draft: true }) };
}
const open = (q: Full) => q.status === 'sent' || q.status === 'changes';

/** Give it its number and link, freeze it and mark it sent. One winner: a second press finds it already sent. */
async function issue(db: Db, orgId: number, b: Body, today: string): Promise<{ issued: IssuedQuote; before: Full; key: string; at: Date }> {
    return db.transaction(async (tx: Db) => {
        // The settings row is the queue: two quotes sent at once take turns at the next number.
        const settings = await loadQuoteSettings(tx, orgId, true);
        if (!settings.enabled) throw new ClientWorkError('Quotes are switched off. Turn them on in Business Information ▸ Quotes.');
        const q = await mine(tx, orgId, b.id, true);
        if (q.status !== 'draft') throw new ClientWorkError('This quote has already been sent. Refresh the page to see it.', 409);
        const { issued, next } = await prepare(tx, orgId, q, settings, today);
        if (Number(b.totalPence) !== issued.totals.totalPence || b.number !== issued.number || b.validUntil !== issued.validUntil) throw new ClientWorkError('This quote has changed since you opened it. Close this and check it again.', 409);
        const at = new Date(); const key = q.key ?? randomBytes(16).toString('hex');
        await tx.update(workQuotes).set({ issued, issuedAt: at, shareKey: key, reference: issued.number, amountPence: issued.totals.totalPence, validUntil: issued.validUntil, status: 'sent', answer: null, answeredAt: null, emailedAt: null, emailedTo: null, remindedAt: null, reminders: 0, updatedAt: at })
            .where(eq(workQuotes.id, q.id));
        if (next !== null) await tx.update(workQuoteSettings).set({ nextNumber: next }).where(eq(workQuoteSettings.organisationId, orgId));
        return { issued, before: q, key, at };
    });
}

async function deliver(db: Db, orgId: number, q: IssuedQuote, url: string, mail: ReturnType<typeof readEmail>, deps: BusinessEmailDeps): Promise<BusinessEmailResult> {
    return sendBusinessEmail(db, orgId, {
        business: q.from.businessName, to: mail.to, replyTo: q.from.email, subject: mail.subject, html: emailHtml(mail.message), text: mail.message,
        attachments: [{ filename: fileName(q.number), content: (await quotePdf(q, { url })).toString('base64'), contentType: 'application/pdf' }],
    }, {
        budgetMs: PDF_EMAIL_BUDGET_MS,
        onSent: async (provider) => { if (provider === 'resend') await logServiceCost('resend-email', 1, { workspaceId: orgId, sessionId: 'client-quote' }); },
        ...deps,
    });
}

/** Send it by email, or (by: 'hand') only issue it, for someone who passes on the link or the PDF themselves. */
export async function sendQuote(db: Db, orgId: number, b: Body, base: string, deps: BusinessEmailDeps = {}, today = ukToday()): Promise<SendResult> {
    if (b.by === 'hand') return { ok: true, number: (await issue(db, orgId, b, today)).issued.number };
    const mail = readEmail(b);
    if (b.again === true) return resend(db, orgId, b, mail, base, deps, today, false);
    const { issued, before, key, at } = await issue(db, orgId, b, today);
    const url = urlOf(before, key, base);
    // The link they can answer on always goes, even when its stand-in was taken out of the words.
    const message = mail.message.includes(LINK_HERE) ? mail.message.replaceAll(LINK_HERE, url) : mail.message.includes(url) ? mail.message : `${mail.message}\n\nYour quote: ${url}`;
    let r: BusinessEmailResult = 'failed';
    const here = and(eq(workQuotes.id, before.id), eq(workQuotes.issuedAt, at));
    try { r = await deliver(db, orgId, issued, url, { ...mail, message }, deps); }
    finally {
        // It never went, so it is a draft again, with its number and what was emailed before.
        if (r === 'failed' || r === 'no_route') {
            await db.update(workQuotes).set({ issued: null, issuedAt: null, status: 'draft', validUntil: before.validUntil, answer: before.answer, emailedAt: before.emailedAt, emailedTo: before.emailedTo, remindedAt: before.remindedAt, reminders: before.reminders, updatedAt: new Date() }).where(and(here, eq(workQuotes.status, 'sent')));
        }
    }
    if (r === 'failed' || r === 'no_route') throw new ClientWorkError(notSent(r, 'quote'));
    if (r === 'slow') return { ok: true, number: issued.number, warning: SLOW };
    await db.update(workQuotes).set({ emailedAt: new Date(), emailedTo: mail.to }).where(here);
    return { ok: true, number: issued.number };
}

export const sendQuoteReminder = (db: Db, orgId: number, b: Body, base: string, deps: BusinessEmailDeps = {}, today = ukToday()): Promise<SendResult> => resend(db, orgId, b, readEmail(b), base, deps, today, true);

/** The same quote once more, or a reminder about it. */
async function resend(db: Db, orgId: number, b: Body, mail: ReturnType<typeof readEmail>, base: string, deps: BusinessEmailDeps, today: string, reminder: boolean): Promise<SendResult> {
    const q = await mine(db, orgId, b.id);
    const issued = chaseable(q, today);
    const at = new Date(); const col = reminder ? workQuotes.remindedAt : workQuotes.emailedAt; const was = reminder ? q.remindedAt : q.emailedAt;
    const stamp = (d: Date | null, n: number) => (reminder ? { remindedAt: d, reminders: sql`${workQuotes.reminders} + ${n}::int` } : { emailedAt: d });
    const [claimed] = await db.update(workQuotes).set(stamp(at, 1))
        .where(and(eq(workQuotes.id, q.id), eq(workQuotes.status, 'sent'), eq(workQuotes.issuedAt, q.issuedAt!), or(isNull(col), lt(col, new Date(at.getTime() - EMAIL_GAP_MS))))).returning({ id: workQuotes.id });
    if (!claimed) throw new ClientWorkError('This has only just been emailed, or the quote has changed. Refresh the page to see it.', 409);
    let r: BusinessEmailResult = 'failed';
    try { r = await deliver(db, orgId, issued, urlOf(q, q.key!, base), mail, deps); }
    finally {
        if (r === 'failed' || r === 'no_route') await db.update(workQuotes).set(stamp(was, -1)).where(and(eq(workQuotes.id, q.id), eq(col, at)));
    }
    if (r === 'failed' || r === 'no_route') throw new ClientWorkError(notSent(r, 'quote'));
    if (!reminder && r === 'sent') await db.update(workQuotes).set({ emailedTo: mail.to }).where(eq(workQuotes.id, q.id));
    return { ok: true, number: issued.number, ...(r === 'slow' ? { warning: SLOW } : {}) };
}

// ── Their answer ──────────────────────────────────────────────────────────────────

/** Says which sending of the quote a page showed, so nobody accepts one that has changed since. */
export const versionOf = (q: { issuedAt: Date | null }): string => String(q.issuedAt?.getTime() ?? '');

/** Keep their answer and tell the owners. Accepting makes the client and the project. A second press changes nothing. */
export async function answerQuote(db: Db, shown: Full & { key: string }, b: Body, today = ukToday()): Promise<void> {
    const v = readQuoteAnswer(b);
    const told = await db.transaction(async (tx: Db) => {
        const q = await loadOne(tx, eq(workQuotes.id, shown.id), true);
        if (!q || q.key !== shown.key) throw new ClientWorkError('This quote is no longer available.', 404);
        if (q.answer?.answer === v.answer && q.answer.by === v.by && q.answer.note === v.note && q.status === v.answer) return null;
        if (!q.issued || !open(q)) throw new ClientWorkError(q.status === 'draft' ? 'This quote is being changed, so it can’t be answered yet.' : 'This quote has already been closed.', 409);
        if (b.version !== versionOf(q)) throw new ClientWorkError('This quote has changed since you opened the page. Please read it again before you answer.', 409);
        if (v.answer === 'accepted' && isExpired(q, today)) throw new ClientWorkError('This quote has run out. Ask for a change below to get an up-to-date one.', 409);
        const now = new Date();
        const { newClient = false, ...made } = v.answer === 'accepted' ? await accept(tx, q) : {};
        await tx.update(workQuotes).set({ status: v.answer, answer: { ...v, at: now.toISOString() }, answeredAt: now, updatedAt: now, ...made }).where(eq(workQuotes.id, q.id));
        await closeQuoteRequests(tx, q.orgId, [q.id]);
        return { q, newClient };
    });
    if (told) await tellOwners(db, told.q, v, told.newClient).catch((err) => console.error('[client-quote] owners not told', err));
}

/** The client (new, or the one they already are) and the work: a project with this fee, or this fee added to the one it was for. */
async function accept(tx: Db, q: Full): Promise<{ clientId: number; projectId: number; newClient?: boolean }> {
    const { id: clientId, made: newClient } = q.clientId ? { id: q.clientId, made: false } : await clientForQuote(tx, q.orgId, q.issued!.to, q.to.email);
    await tx.update(workClients).set({ status: 'active' }).where(and(eq(workClients.id, clientId), eq(workClients.organisationId, q.orgId), eq(workClients.status, 'past')));
    // A project's fee is before VAT, like the hourly figure worked out from it.
    const fee = q.issued!.totals.netPence;
    const [p] = q.projectId ? await tx.select({ id: workProjects.id, fee: workProjects.feePence }).from(workProjects)
        .where(and(eq(workProjects.id, q.projectId), eq(workProjects.organisationId, q.orgId), eq(workProjects.clientId, clientId))).for('update') : [];
    if (p) {
        await tx.update(workProjects).set({ feePence: Math.min((p.fee ?? 0) + fee, MAX_PENCE), status: 'active', updatedAt: new Date() }).where(eq(workProjects.id, p.id));
        return { clientId, projectId: p.id, newClient };
    }
    const [made] = await tx.insert(workProjects).values({ organisationId: q.orgId, clientId, name: q.issued!.title, feePence: fee }).returning({ id: workProjects.id });
    return { clientId, projectId: made.id, newClient };
}

async function tellOwners(db: Db, q: Full, v: Omit<QuoteAnswer, 'at'>, newClient: boolean): Promise<void> {
    const people = await db.select({ id: userOrganisations.userId }).from(userOrganisations)
        .where(and(eq(userOrganisations.organisationId, q.orgId), inArray(userOrganisations.role, ['owner', 'admin'])));
    const change = v.answer === 'changes';
    await createNotifications(db, change ? 'client_quote_change' : 'client_quote_answer', [...new Set<number>(people.map((u: any) => u.id))], {
        category: change ? 'suggested_action' : 'state_change',
        context: { quote: {
            client: q.to.name, number: q.issued!.number, title: q.issued!.title, said: v.answer === 'accepted' ? 'accepted' : 'declined',
            detail: [`${v.by} answered from the quote’s page.`, v.note ? `They wrote: ${v.note}` : '',
                v.answer === 'accepted' ? `${newClient ? 'They’re now on your Clients page' : 'The work is on your Clients page'}, ready to invoice when you are.` : change ? 'Change it and send it again when you’re ready.' : ''].filter(Boolean).join(' '),
        } },
        metadata: { organisationId: q.orgId, quoteId: q.id },
    });
}

// ── Into an invoice ───────────────────────────────────────────────────────────────

/** A draft invoice with the accepted quote's lines, once. Nothing is sent. */
export async function invoiceFromQuote(db: Db, orgId: number, b: Body): Promise<number> {
    return db.transaction(async (tx: Db) => {
        const q = await mine(tx, orgId, b.id, true);
        if (q.invoiceId) return q.invoiceId;
        if (q.status !== 'accepted' || !q.issued || !q.clientId) throw new ClientWorkError('Only an accepted quote can be made into an invoice.');
        const lines = q.issued.lines.map((l) => ({ description: l.description, quantity: l.quantity, price: l.unitPence / 100, ...(l.vat === undefined ? {} : { vat: l.vat ?? 'exempt' }) }));
        const invoiceId = await saveInvoice(tx, orgId, { clientId: q.clientId, projectId: q.projectId, lines, note: `Quote ${q.issued.number}` });
        // Quoted without VAT and registered since: no rate is guessed on top of the agreed price. Sending asks for it.
        if (q.issued.lines.some((l) => l.vat === undefined)) await tx.update(workInvoices).set({ lines: q.issued.lines, amountPence: q.issued.totals.totalPence }).where(eq(workInvoices.id, invoiceId));
        await tx.update(workQuotes).set({ invoiceId, updatedAt: new Date() }).where(eq(workQuotes.id, q.id));
        return invoiceId;
    });
}
