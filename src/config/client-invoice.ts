// src/config/client-invoice.ts
// The rules for a real invoice on the Clients page: its lines and VAT, its number, what it must say before it
// can go out, and the emails that carry it. Pure. src/utils/client-invoice.ts does the work.
// What a UK invoice must include: https://www.gov.uk/invoicing-and-taking-payment-from-customers/invoices-what-they-must-include

import { addDays, cleanText, ClientWorkError, MAX_PENCE, poundsToPence } from './client-work';

type Body = Record<string, unknown>;

/** null = exempt from VAT. Undefined on a line = the business wasn't VAT registered when it was written. */
export const VAT_RATES = [20, 5, 0, null] as const;
export type VatRate = (typeof VAT_RATES)[number];
export interface InvoiceLine { description: string; quantity: number; unitPence: number; vat?: VatRate }
export const MAX_LINES = 50;

export interface InvoiceSettings {
    businessName: string; legalName: string | null; address: string; email: string | null; phone: string | null;
    companyNumber: string | null; vatNumber: string | null; paymentDetails: string; termsDays: number; numberPrefix: string; nextNumber: number;
}

export interface Totals { netPence: number; vatPence: number; totalPence: number; byRate: Array<{ rate: VatRate; netPence: number; vatPence: number }> }

/** The invoice as the client gets it, kept for good once it is issued. */
export interface IssuedInvoice {
    number: string; issuedOn: string; suppliedOn: string; dueDate: string;
    from: Omit<InvoiceSettings, 'termsDays' | 'numberPrefix' | 'nextNumber'>;
    to: { name: string; contactName: string | null; address: string };
    lines: InvoiceLine[]; totals: Totals; note: string | null;
    /** The page to pay it by card, when that was on as it went out. */
    payUrl?: string;
}

/** Stripe takes a card payment of 30p up to £999,999.99. */
export const canPayByCard = (pence: number): boolean => pence >= 30 && pence <= 99_999_999;

// ── Lines and totals ──────────────────────────────────────────────────────────────

export const lineNet = (l: InvoiceLine): number => Math.round((Math.round(l.quantity * 100) * l.unitPence) / 100);

/** VAT is worked out once per rate on the lines added together, so it never drifts by a penny a line. */
export function totalsOf(lines: readonly InvoiceLine[]): Totals {
    const byRate = VAT_RATES.map((rate) => {
        const netPence = lines.filter((l) => l.vat !== undefined && l.vat === rate).reduce((n, l) => n + lineNet(l), 0);
        return { rate, netPence, vatPence: Math.round((netPence * (rate ?? 0)) / 100), used: lines.some((l) => l.vat !== undefined && l.vat === rate) };
    }).filter((r) => r.used).map(({ used: _u, ...r }) => r);
    const netPence = lines.reduce((n, l) => n + lineNet(l), 0);
    const vatPence = byRate.reduce((n, r) => n + r.vatPence, 0);
    return { netPence, vatPence, totalPence: netPence + vatPence, byRate };
}

/** The lines as the form sends them: { description, quantity, price (pounds), vat }. Null when none were sent. */
export function readLines(v: unknown, vatRegistered: boolean): InvoiceLine[] | null {
    if (v === undefined || v === null) return null;
    if (!Array.isArray(v)) throw new ClientWorkError('The invoice’s lines couldn’t be read.');
    const rows = v.filter((r): r is Body => !!r && typeof r === 'object' && !!(String(r.description ?? '').trim() || String(r.price ?? '').trim()));
    if (!rows.length) throw new ClientWorkError('Add what this invoice is for.');
    if (rows.length > MAX_LINES) throw new ClientWorkError(`An invoice holds up to ${MAX_LINES} lines.`);
    const lines = rows.map((r): InvoiceLine => {
        const description = cleanText(r.description, 500);
        if (!description) throw new ClientWorkError('Every line needs a description.');
        const quantity = r.quantity === undefined || r.quantity === null || r.quantity === '' ? 1 : Number(r.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 99_999) throw new ClientWorkError('Enter each quantity as a number, such as 1 or 7.5.');
        const unitPence = poundsToPence(r.price);
        if (unitPence === null) throw new ClientWorkError('Every line needs a price.');
        const line: InvoiceLine = { description, quantity: Math.round(quantity * 100) / 100, unitPence };
        if (!line.quantity) throw new ClientWorkError('Enter each quantity as a number, such as 1 or 7.5.');
        if (!vatRegistered) return line;
        const vat = r.vat === 'exempt' ? null : Number(r.vat ?? 20);
        if (!(VAT_RATES as readonly unknown[]).includes(vat)) throw new ClientWorkError('Choose a VAT rate for every line.');
        return { ...line, vat: vat as VatRate };
    });
    const { totalPence } = totalsOf(lines);
    if (totalPence <= 0) throw new ClientWorkError('The invoice’s total must be more than £0.');
    if (totalPence > MAX_PENCE) throw new ClientWorkError('That amount is too large.');
    return lines;
}

// ── The business's own details ────────────────────────────────────────────────────

const clip = (v: unknown, max: number, need: string): string => {
    const s = cleanText(v, max);
    if (!s) throw new ClientWorkError(need);
    return s;
};

export function readInvoiceSettings(b: Body): InvoiceSettings {
    const email = cleanText(b.email, 254);
    if (email && !isEmail(email)) throw new ClientWorkError('That email address doesn’t look right.');
    const whole = (v: unknown, fallback: number, min: number, max: number, say: string) => {
        if (v === undefined || v === null || v === '') return fallback;
        const n = Number(v);
        if (!Number.isInteger(n) || n < min || n > max) throw new ClientWorkError(say);
        return n;
    };
    return {
        businessName: clip(b.businessName, 160, 'Your business name is needed.'), legalName: cleanText(b.legalName, 160),
        address: clip(b.address, 500, 'Your address is needed: every invoice must show one.'), email, phone: cleanText(b.phone, 40),
        companyNumber: cleanText(b.companyNumber, 20), vatNumber: cleanText(b.vatNumber, 20)?.toUpperCase() ?? null,
        paymentDetails: clip(b.paymentDetails, 600, 'Say how clients should pay you.'),
        termsDays: whole(b.termsDays, 30, 0, 365, 'Enter the days to pay as a whole number, up to 365.'),
        numberPrefix: b.numberPrefix === undefined ? 'INV-' : cleanText(b.numberPrefix, 20) ?? '',
        nextNumber: whole(b.nextNumber, 1, 1, 99_999_999, 'Enter the next invoice number as a whole number, such as 1.'),
    };
}

/** The first number from `next` on that no invoice here already has. */
export function nextReference(prefix: string, next: number, taken: ReadonlySet<string>): { reference: string; next: number } {
    let n = next;
    const say = (i: number) => `${prefix}${String(i).padStart(3, '0')}`;
    while (taken.has(say(n).toLowerCase())) n += 1;
    return { reference: say(n), next: n + 1 };
}

// ── Issuing ───────────────────────────────────────────────────────────────────────

export interface Draft {
    lines: InvoiceLine[] | null; dueDate: string | null; suppliedOn: string | null; note: string | null;
    client: { name: string; contactName: string | null; address: string | null };
}

/** The finished invoice, or a refusal that says what is missing. */
export function buildIssued(d: Draft, s: InvoiceSettings | null, number: string, today: string): IssuedInvoice {
    if (!s) throw new ClientWorkError('Add your invoice details first.');
    if (!d.lines?.length) throw new ClientWorkError('Open this invoice and add what it’s for first.');
    if (!d.client.address) throw new ClientWorkError(`Add ${d.client.name}’s address first: every invoice must show it.`);
    if (d.dueDate && d.dueDate < today) throw new ClientWorkError('The payment due date has passed. Open the invoice and change it first.');
    if (s.vatNumber && d.lines.some((l) => l.vat === undefined)) throw new ClientWorkError('Open this invoice and check the VAT on each line first.');
    // No longer VAT registered: VAT must not be charged.
    const lines = s.vatNumber ? d.lines : d.lines.map(({ vat: _v, ...l }) => l);
    const { termsDays, numberPrefix: _p, nextNumber: _n, ...from } = s;
    return {
        number, issuedOn: today, suppliedOn: d.suppliedOn ?? today, dueDate: d.dueDate ?? addDays(today, termsDays),
        from, to: { name: d.client.name, contactName: d.client.contactName, address: d.client.address }, lines, totals: totalsOf(lines), note: d.note,
    };
}

// ── Words ─────────────────────────────────────────────────────────────────────────

export const isEmail = (s: string): boolean => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s);
export const money2 = (pence: number): string => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const longDate = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export interface EmailWords { subject: string; message: string }
const hello = (contact: string | null) => `Hi${contact ? ` ${contact.split(/\s+/)[0]}` : ''},`;

const payLine = (url: string | null | undefined) => (url ? `\n\nYou can pay by card here:\n${url}` : '');

export function invoiceWords(i: IssuedInvoice, payUrl: string | null = i.payUrl ?? null): EmailWords {
    return {
        subject: `Invoice ${i.number} from ${i.from.businessName}`,
        message: `${hello(i.to.contactName)}\n\nPlease find attached invoice ${i.number} for ${money2(i.totals.totalPence)}, due by ${longDate(i.dueDate)}. How to pay is on the invoice.${payLine(payUrl)}\n\nAny questions, just reply to this email.\n\nThank you,\n${i.from.businessName}`,
    };
}

/** A reminder, for an issued invoice or one only kept track of here (no PDF, perhaps no number). */
export function reminderWords(i: { number: string | null; amountPence: number; dueDate: string | null; contactName: string | null; business: string; attached: boolean; payUrl?: string | null }, today: string): EmailWords {
    const which = i.number ? `invoice ${i.number}` : 'our invoice';
    const due = !i.dueDate ? 'is still unpaid' : i.dueDate < today ? `was due on ${longDate(i.dueDate)} and is still unpaid` : `is due on ${longDate(i.dueDate)}`;
    return {
        subject: i.number ? `Reminder: invoice ${i.number} from ${i.business}` : `Invoice reminder from ${i.business}`,
        message: `${hello(i.contactName)}\n\nA quick reminder that ${which} for ${money2(i.amountPence)} ${due}.${i.attached ? ' I’ve attached it again, with how to pay.' : ''}${payLine(i.payUrl)}\n\nIf you’ve already paid, thank you, and please ignore this. If anything is holding it up, just reply and let me know.\n\nThank you,\n${i.business}`,
    };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The owner's own words as a plain email. A web address becomes a link. */
export const emailHtml = (message: string): string => `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f1e1b">${message.trim().split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/https:\/\/(?:(?!&quot;|&lt;|&gt;)[^\s])*(?!&quot;|&lt;|&gt;)[^\s.,;:!?)]/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>')}</p>`).join('')}</div>`;
