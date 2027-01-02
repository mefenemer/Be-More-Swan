// src/config/client-quote.ts
// The rules for a quote on the Clients page: who it is for, what it must say before it goes out, what the person may
// answer, and the emails that carry it. Lines, VAT and sums are an invoice's (client-invoice.ts). Pure.
// src/utils/client-quote.ts does the work.

import { isEmail, longDate, money2, readLines, totalsOf, type EmailWords, type InvoiceLine, type InvoiceSettings, type Totals } from './client-invoice';
import { addDays, cleanDate, cleanId, cleanText, ClientWorkError } from './client-work';

type Body = Record<string, unknown>;

/** changes = they asked for a change. An unanswered quote past its date is 'sent' and can't be accepted: isExpired. */
export const QUOTE_STATUSES = ['draft', 'sent', 'changes', 'accepted', 'declined', 'withdrawn'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export type QuoteAnswerKind = 'accepted' | 'changes' | 'declined';
export interface QuoteAnswer { answer: QuoteAnswerKind; by: string; note: string | null; at: string }

export interface QuoteRow {
    id: number; clientId: number | null; projectId: number | null;
    toName: string | null; toContact: string | null; toEmail: string | null; toAddress: string | null;
    title: string; reference: string | null; amountPence: number; lines: unknown; note: string | null; validUntil: string | null; status: string;
    /** It is with them as it stands. False for a draft, and while one is being changed. */
    issued: boolean; issuedOn: string | null; emailedAt: Date | null; emailedTo: string | null; remindedAt: Date | null; reminders: number;
    answer: QuoteAnswer | null; invoiceId: number | null;
    /** The day an unanswered one is due a chase. */
    chaseOn: string | null;
}

/** The quote as they get it, kept as it was. Never holds how to pay: bank details belong on the invoice. */
export interface IssuedQuote {
    number: string; title: string; issuedOn: string; validUntil: string;
    from: Omit<InvoiceSettings, 'termsDays' | 'numberPrefix' | 'nextNumber' | 'paymentDetails'>;
    to: { name: string; contactName: string | null; address: string | null };
    lines: InvoiceLine[]; totals: Totals; note: string | null; terms: string | null;
}

export const isExpired = (q: { status: string; validUntil: string | null }, today: string): boolean => (q.status === 'sent' || q.status === 'changes') && !!q.validUntil && q.validUntil < today;

// ── Business Information ▸ Quotes ─────────────────────────────────────────────────

export interface QuoteSettings { enabled: boolean; validDays: number; chaseDays: number; numberPrefix: string; nextNumber: number; terms: string | null }
export const QUOTE_DEFAULTS: QuoteSettings = { enabled: false, validDays: 30, chaseDays: 7, numberPrefix: 'QU-', nextNumber: 1, terms: null };

export function readQuoteSettings(b: Body): QuoteSettings {
    const whole = (v: unknown, fallback: number, min: number, max: number, say: string) => {
        if (v === undefined || v === null || v === '') return fallback;
        const n = Number(v);
        if (!Number.isInteger(n) || n < min || n > max) throw new ClientWorkError(say);
        return n;
    };
    return {
        enabled: b.enabled === true,
        validDays: whole(b.validDays, 30, 1, 365, 'Enter the days a quote lasts as a whole number, from 1 to 365.'),
        chaseDays: whole(b.chaseDays, 7, 1, 90, 'Enter the days before chasing as a whole number, from 1 to 90.'),
        numberPrefix: b.numberPrefix === undefined ? 'QU-' : cleanText(b.numberPrefix, 20) ?? '',
        nextNumber: whole(b.nextNumber, 1, 1, 99_999_999, 'Enter the next quote number as a whole number, such as 1.'),
        terms: cleanText(b.terms, 3000),
    };
}

// ── A quote as the form sends it ──────────────────────────────────────────────────

/** For a client, their own details are used. For anyone else, the ones typed here. */
export function readQuote(b: Body, vatRegistered: boolean) {
    const clientId = cleanId(b.clientId);
    const title = cleanText(b.title, 160);
    if (!title) throw new ClientWorkError('Say what the quote is for, such as “New website”.');
    const toName = clientId ? null : cleanText(b.toName, 160);
    if (!clientId && !toName) throw new ClientWorkError('Choose a client, or give the name of who the quote is for.');
    const toEmail = clientId ? null : cleanText(b.toEmail, 254)?.toLowerCase() ?? null;
    if (toEmail && !isEmail(toEmail)) throw new ClientWorkError('That email address doesn’t look right.');
    let lines: InvoiceLine[] | null;
    try { lines = readLines(b.lines, vatRegistered); } catch (err) {
        // The shared rules speak of invoices.
        if (err instanceof ClientWorkError) throw new ClientWorkError(err.message.replace('this invoice', 'this quote').replace('An invoice', 'A quote').replace('The invoice’s', 'The quote’s'), err.status);
        throw err;
    }
    if (!lines) throw new ClientWorkError('Add what this quote is for.');
    return {
        clientId, projectId: clientId ? cleanId(b.projectId) : null, toName, toEmail,
        toContact: clientId ? null : cleanText(b.toContact, 160), toAddress: clientId ? null : cleanText(b.toAddress, 500),
        title, lines, amountPence: totalsOf(lines).totalPence, note: cleanText(b.note, 2000), validUntil: cleanDate(b.validUntil),
    };
}

// ── Sending ───────────────────────────────────────────────────────────────────────

export interface QuoteDraft {
    title: string; lines: InvoiceLine[]; note: string | null; validUntil: string | null;
    to: { name: string; contactName: string | null; address: string | null };
}

/** The finished quote, or a refusal that says what is missing. */
export function buildIssuedQuote(d: QuoteDraft, s: InvoiceSettings | null, q: QuoteSettings, number: string, today: string): IssuedQuote {
    if (!s) throw new ClientWorkError('Add your business details first.');
    if (d.validUntil && d.validUntil < today) throw new ClientWorkError('The date this quote lasts until has passed. Open the quote and change it first.');
    if (s.vatNumber && d.lines.some((l) => l.vat === undefined)) throw new ClientWorkError('Open this quote and check the VAT on each line first.');
    const lines = s.vatNumber ? d.lines : d.lines.map(({ vat: _v, ...l }) => l);
    const { termsDays: _t, numberPrefix: _p, nextNumber: _n, paymentDetails: _b, ...from } = s;
    return { number, title: d.title, issuedOn: today, validUntil: d.validUntil ?? addDays(today, q.validDays), from, to: d.to, lines, totals: totalsOf(lines), note: d.note, terms: q.terms };
}

const hello = (contact: string | null) => `Hi${contact ? ` ${contact.split(/\s+/)[0]}` : ''},`;

export function quoteWords(q: IssuedQuote, url: string): EmailWords {
    return {
        subject: `Quote ${q.number} from ${q.from.businessName}: ${q.title}`.slice(0, 200),
        message: `${hello(q.to.contactName)}\n\nHere is your quote for ${q.title}: ${money2(q.totals.totalPence)}${q.totals.vatPence ? ' including VAT' : ''}. It’s attached, and lasts until ${longDate(q.validUntil)}.\n\nYou can read it, accept it or ask for a change here:\n${url}\n\nAny questions, just reply to this email.\n\nThank you,\n${q.from.businessName}`,
    };
}

export function quoteReminderWords(q: IssuedQuote, url: string): EmailWords {
    return {
        subject: `Following up on quote ${q.number} from ${q.from.businessName}`,
        message: `${hello(q.to.contactName)}\n\nI’m following up on the quote I sent you for ${q.title}, ${money2(q.totals.totalPence)}. It lasts until ${longDate(q.validUntil)}.\n\nYou can accept it, ask for a change or say no here:\n${url}\n\nIf you have any questions, just reply and let me know.\n\nThank you,\n${q.from.businessName}`,
    };
}

// ── Their answer ──────────────────────────────────────────────────────────────────

export function readQuoteAnswer(b: Body): Omit<QuoteAnswer, 'at'> {
    const answer = (['accepted', 'changes', 'declined'] as const).find((a) => a === b.answer);
    if (!answer) throw new ClientWorkError('Choose one of the answers.');
    const by = cleanText(b.by, 80)?.replace(/\s+/g, ' ');
    if (!by) throw new ClientWorkError('Please add your name.');
    const note = cleanText(typeof b.note === 'string' ? b.note.replace(/\r\n?/g, '\n') : '', 1000);
    if (answer === 'changes' && !note) throw new ClientWorkError('Please say what you would like changed.');
    return { answer, by, note };
}

// ── Chasing, and what the Business Mentor is told ─────────────────────────────────

/** Unanswered, still open, and not heard from for as long as the business set. */
export const quotesToChase = (quotes: readonly QuoteRow[], today: string): QuoteRow[] => quotes
    .filter((q) => q.status === 'sent' && q.issued && !isExpired(q, today) && !!q.chaseOn && q.chaseOn <= today)
    .sort((a, b) => (a.validUntil ?? '').localeCompare(b.validUntil ?? '') || a.id - b.id);

/** Counts and sums only. The quotes here are the newest the page holds. */
export function quoteFigures(quotes: readonly QuoteRow[], today: string): string {
    const sum = (rows: readonly QuoteRow[]) => `${rows.length} worth ${money2(rows.reduce((n, q) => n + q.amountPence, 0))}`;
    const of = (s: string) => quotes.filter((q) => q.status === s);
    const open = of('sent').filter((q) => !isExpired(q, today));
    return [`${sum(open)} waiting for an answer`, `${sum(of('accepted'))} accepted`, `${sum(of('declined'))} declined`, `${sum(of('sent').filter((q) => isExpired(q, today)))} ran out unanswered`, `${of('changes').length} with a change asked for`, `${of('draft').length} not sent yet`].join(', ');
}
