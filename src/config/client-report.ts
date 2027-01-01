// src/config/client-report.ts
// The Clients page's monthly report: work done, hours, money in and money owed, for each client and the whole
// business. Pure sums over saved rows, never a model's. src/utils/client-report.ts reads the rows.
// Months are UK months. Refunds come off the month the card payment arrived: Stripe's date isn't kept.

import { ClientWorkError, ukToday, type CardPayment } from './client-work';

export const REPORT_MONTHS = 12;

export interface HoursChange { on: string; hours: number }
/** The log after the total changes. One entry a day; a correction nets off. */
export function logHours(log: readonly HoursChange[], before: number | null, after: number | null, on: string): HoursChange[] {
    const diff = round2((after ?? 0) - (before ?? 0));
    if (!diff) return [...log];
    const last = log.at(-1);
    if (last?.on !== on) return [...log, { on, hours: diff }];
    const net = round2(last.hours + diff);
    return net ? [...log.slice(0, -1), { on, hours: net }] : log.slice(0, -1);
}
const round2 = (n: number) => Math.round(n * 100) / 100;

export function addMonths(month: string, n: number): string {
    const d = new Date(`${month}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 7);
}
/** This month and the eleven before it, newest first. */
export const reportMonths = (today: string): string[] => Array.from({ length: REPORT_MONTHS }, (_, i) => addMonths(today.slice(0, 7), -i));

export function readMonth(v: unknown, today: string): string {
    const months = reportMonths(today);
    if (v === undefined || v === null || v === '') return months[0];
    if (typeof v === 'string' && months.includes(v)) return v;
    throw new ClientWorkError('Choose one of the last 12 months.', 400);
}

export interface ReportRows {
    clients: Array<{ id: number; name: string; status: string }>;
    projects: Array<{ id: number; clientId: number; name: string; hoursLog: HoursChange[] }>;
    /** Finished tasks. */
    tasks: Array<{ id: number; clientId: number | null; projectId: number | null; title: string; owedBy: string; completedAt: Date | null }>;
    invoices: Array<{ id: number; clientId: number; reference: string | null; amountPence: number; status: string; dueDate: string | null; paidAt: Date | null; cardPayments: CardPayment[] }>;
    /** Assistants' work linked to a client. */
    work?: Array<{ clientId: number; title: string; at: string }>;
}

interface Payment { reference: string | null; pence: number; on: string; refundedPence: number }

/** What arrived for an invoice. Marked paid by hand counts in full; card money counts as it came, less refunds. */
export function paymentsOf(i: ReportRows['invoices'][number]): Payment[] {
    const out = i.cardPayments.map((p) => ({ reference: i.reference, pence: p.pence - p.refundedPence, on: ukToday(new Date(p.at)), refundedPence: p.refundedPence }));
    // Settled by card: the payment and paid_at were saved with the same time. Otherwise someone marked it paid.
    const byCard = i.cardPayments.some((p) => !p.extra && i.paidAt && Math.abs(new Date(p.at).getTime() - i.paidAt.getTime()) < 1000);
    if (i.status === 'paid' && i.paidAt && !byCard) out.push({ reference: i.reference, pence: i.amountPence, on: ukToday(i.paidAt), refundedPence: 0 });
    return out;
}

export interface Totals { tasks: number; received: number; hours: number; hoursLogged: boolean; inPence: number }
export interface ClientReport extends Totals {
    id: number | null; name: string; owedPence: number; overduePence: number;
    done: Array<{ title: string; project: string | null; on: string; theirs: boolean }>;
    projects: Array<{ name: string; hours: number }>;
    payments: Payment[];
    work: Array<{ title: string; on: string }>;
}
export interface MonthReport { month: string; total: Totals & { owedPence: number; overduePence: number }; before: Totals; clients: ClientReport[] }

const sum = <T>(rows: readonly T[], f: (r: T) => number) => rows.reduce((n, r) => n + f(r), 0);

export function buildReport(rows: ReportRows, month: string, today: string): MonthReport {
    const projectName = new Map(rows.projects.map((p) => [p.id, p.name]));
    const forClient = (id: number | null, name: string, m: string): ClientReport => {
        const done = rows.tasks.filter((t) => t.clientId === id && t.completedAt && ukToday(t.completedAt).startsWith(m))
            .map((t) => ({ title: t.title, project: t.projectId === null ? null : projectName.get(t.projectId) ?? null, on: ukToday(t.completedAt!), theirs: t.owedBy === 'them' }))
            .sort((a, b) => a.on.localeCompare(b.on));
        const projects = rows.projects.filter((p) => p.clientId === id).map((p) => ({ name: p.name, changes: p.hoursLog.filter((h) => h.on.startsWith(m)) }))
            .filter((p) => p.changes.length).map((p) => ({ name: p.name, hours: round2(sum(p.changes, (h) => h.hours)) }));
        const invoices = rows.invoices.filter((i) => i.clientId === id);
        const payments = invoices.flatMap(paymentsOf).filter((p) => p.on.startsWith(m)).sort((a, b) => a.on.localeCompare(b.on));
        const work = (rows.work ?? []).filter((w) => w.clientId === id).map((w) => ({ title: w.title, on: ukToday(new Date(w.at)) }))
            .filter((w) => w.on.startsWith(m)).sort((a, b) => a.on.localeCompare(b.on));
        const owed = invoices.filter((i) => i.status === 'sent');
        return {
            id, name, done, projects, payments, work,
            tasks: done.filter((t) => !t.theirs).length, received: done.filter((t) => t.theirs).length,
            hours: round2(sum(projects, (p) => p.hours)), hoursLogged: projects.length > 0, inPence: sum(payments, (p) => p.pence),
            owedPence: sum(owed, (i) => i.amountPence), overduePence: sum(owed.filter((i) => i.dueDate && i.dueDate < today), (i) => i.amountPence),
        };
    };
    const everyone = (m: string) => [...rows.clients.map((c) => forClient(c.id, c.name, m)), forClient(null, 'No client', m)];
    const totals = (list: ClientReport[]): Totals => ({
        tasks: sum(list, (c) => c.tasks), received: sum(list, (c) => c.received), hours: round2(sum(list, (c) => c.hours)),
        hoursLogged: list.some((c) => c.hoursLogged), inPence: sum(list, (c) => c.inPence),
    });
    const all = everyone(month);
    return {
        month, before: totals(everyone(addMonths(month, -1))),
        total: { ...totals(all), owedPence: sum(all, (c) => c.owedPence), overduePence: sum(all, (c) => c.overduePence) },
        // Anyone with something to show, the most money in first.
        clients: all.filter((c) => c.done.length || c.projects.length || c.payments.length || c.work.length || c.owedPence)
            .sort((a, b) => Number(a.id === null) - Number(b.id === null) || b.inPence - a.inPence || b.hours - a.hours || a.name.localeCompare(b.name)),
    };
}
