// src/config/client-work.ts
// The Clients page's rules: what a saved row may hold, what belongs in Today, and what the Business Mentor
// is told. Pure — no database, no clock (callers pass today's date). src/utils/client-work.ts does the work.

import { REPEATS } from './client-repeat';

export const CLIENT_WORK_FLAG = 'client_work';

export const CLIENT_STATUSES = ['active', 'past'] as const;
export const PROJECT_STATUSES = ['active', 'on_hold', 'done'] as const;
export const PRIORITIES = ['high', 'normal', 'low'] as const;
export const INVOICE_STATUSES = ['to_send', 'sent', 'paid'] as const;
/** "This week" on the Today view: the seven days after today, so a Sunday still shows what's coming. */
export const WEEK_DAYS = 7;
/** The highest amount a pence column (a 32-bit integer) can hold, rounded down to whole pounds. */
export const MAX_PENCE = 2_000_000_000;
const MAX_NAME = 160;
const MAX_TITLE = 500;
export const MAX_NOTES = 4000;

export interface ClientRow { id: number; name: string; contactName: string | null; email: string | null; notes: string | null; status: string; billingAddress?: string | null }
export interface ProjectRow { id: number; clientId: number; name: string; status: string; dueDate: string | null; feePence: number | null; hoursSpent: number | null; notes?: string | null;
    /** The client has a private link to it (client-share.ts). */
    shared?: boolean }
export interface TaskRow { id: number; clientId: number | null; projectId: number | null; title: string; owedBy: string; waitingOn: string | null; priority: string; dueDate: string | null; dueNote: string | null; status: string; source: string; boardColumn?: string | null; repeat?: string | null; clientView?: string | null; clientAnswer?: unknown; notes?: string | null }
/** A card payment for an invoice. `extra`: it came after the invoice was already paid or cancelled. */
export interface CardPayment { id: string; pence: number; at: string; refundedPence: number; extra?: boolean }
/** Card money the business still holds for an invoice. */
export const cardHeld = (payments: readonly CardPayment[]): number => payments.reduce((n, p) => n + p.pence - p.refundedPence, 0);
export interface InvoiceRow { id: number; clientId: number; projectId: number | null; reference: string | null; amountPence: number; status: string; sendOn: string | null; dueDate: string | null;
    /** Made and numbered here (client-invoice.ts): only its status can change. */
    issued?: boolean; lines?: unknown; suppliedOn?: string | null; note?: string | null; issuedOn?: string | null;
    emailedAt?: Date | null; emailedTo?: string | null; remindedAt?: Date | null; reminders?: number; cardPayments?: CardPayment[] }
export interface ClientWork { clients: ClientRow[]; projects: ProjectRow[]; tasks: TaskRow[]; invoices: InvoiceRow[] }

/** A refused save, said the way the page shows it. */
export class ClientWorkError extends Error {
    constructor(message: string, public status = 422) { super(message); }
}

// ── Reading what the page sends ─────────────────────────────────────────────────────

/** Trimmed text, or null when blank. */
export function cleanText(v: unknown, max: number): string | null {
    if (typeof v !== 'string') return null;
    const s = [...v.trim()].slice(0, max).join('').trim();
    return s || null;
}

function required(v: unknown, max: number, what: string): string {
    const s = cleanText(v, max);
    if (!s) throw new ClientWorkError(`${what} is needed.`);
    return s;
}

/** A real calendar date as YYYY-MM-DD, or null when blank. 31 February is refused, not rolled into March. */
export function cleanDate(v: unknown): string | null {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 2000) {
        const d = new Date(`${v}T00:00:00Z`);
        if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v) return v;
    }
    throw new ClientWorkError('That date isn’t valid.');
}

/** Pounds as typed ("1,250", "£99.50") to pence, or null when blank. */
export function poundsToPence(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const s = String(v).replace(/[£,\s]/g, '');
    if (!s) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new ClientWorkError('Enter the amount in pounds, such as 1250 or 99.50.');
    const pence = Math.round(Number(s) * 100);
    if (pence > MAX_PENCE) throw new ClientWorkError('That amount is too large.');
    return pence;
}

function cleanHours(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 99_999) throw new ClientWorkError('Enter the hours as a number, such as 12.5.');
    return Math.round(n * 100) / 100;
}

/** An allowed value, the default when left out, or a refusal. */
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
    if (v === undefined || v === null || v === '') return fallback;
    if ((allowed as readonly unknown[]).includes(v)) return v as T;
    throw new ClientWorkError('That option isn’t one of the choices.');
}

/** A row id, or null when blank. */
export function cleanId(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && n <= 2_147_483_647) return n;
    throw new ClientWorkError('That item could not be found.', 404);
}

type Body = Record<string, unknown>;

export function readClient(b: Body) {
    const email = cleanText(b.email, 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ClientWorkError('That email address doesn’t look right.');
    return {
        name: required(b.name, MAX_NAME, 'The client’s name'), contactName: cleanText(b.contactName, MAX_NAME), email,
        notes: cleanText(b.notes, MAX_NOTES), status: oneOf(b.status, CLIENT_STATUSES, 'active'),
        // Left alone when it wasn't sent: a client made from a contact, or changed by chat.
        ...(b.billingAddress === undefined ? {} : { billingAddress: cleanText(b.billingAddress, 500) }),
    };
}

export function readProject(b: Body) {
    const clientId = cleanId(b.clientId);
    if (!clientId) throw new ClientWorkError('Choose a client for this project.');
    return {
        clientId, name: required(b.name, MAX_NAME, 'The project’s name'), status: oneOf(b.status, PROJECT_STATUSES, 'active'),
        dueDate: cleanDate(b.dueDate), feePence: poundsToPence(b.fee), hoursSpent: cleanHours(b.hoursSpent),
        // Left alone when they weren't sent: a project changed by chat.
        ...(b.notes === undefined ? {} : { notes: cleanText(b.notes, MAX_NOTES) }),
    };
}

export function readTask(b: Body) {
    const owedBy = oneOf(b.owedBy, ['me', 'them'] as const, 'me');
    const dueDate = cleanDate(b.dueDate);
    const repeat = b.repeat === null || b.repeat === '' ? null : b.repeat === undefined ? undefined : oneOf(b.repeat, REPEATS, 'week');
    if (repeat && !dueDate) throw new ClientWorkError('A repeating task needs a due date, so the next one can be worked out.');
    return {
        clientId: cleanId(b.clientId), projectId: cleanId(b.projectId), title: required(b.title, MAX_TITLE, 'The task'),
        owedBy, waitingOn: owedBy === 'them' ? cleanText(b.waitingOn, MAX_NAME) : null,
        priority: oneOf(b.priority, PRIORITIES, 'normal'), dueDate,
        // Left alone when they weren't sent.
        ...(repeat === undefined ? {} : { repeat }), ...(b.notes === undefined ? {} : { notes: cleanText(b.notes, MAX_NOTES) }),
    };
}

export function readInvoice(b: Body) {
    const clientId = cleanId(b.clientId);
    if (!clientId) throw new ClientWorkError('Choose a client for this invoice.');
    const amountPence = poundsToPence(b.amount);
    if (!amountPence) throw new ClientWorkError('Enter the invoice amount.');
    return {
        clientId, projectId: cleanId(b.projectId), reference: cleanText(b.reference, 80), amountPence,
        status: oneOf(b.status, INVOICE_STATUSES, 'to_send'), sendOn: cleanDate(b.sendOn), dueDate: cleanDate(b.dueDate),
        ...(b.suppliedOn === undefined ? {} : { suppliedOn: cleanDate(b.suppliedOn) }), ...(b.note === undefined ? {} : { note: cleanText(b.note, 1000) }),
    };
}

// ── Today ─────────────────────────────────────────────────────────────────────────

export function addDays(day: string, n: number): string {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** Today's date in the UK, as YYYY-MM-DD. */
export const ukToday = (now = new Date()): string => now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

const RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };

/** High priority first, then the nearest date (undated last), then the oldest. */
export function byPriority(a: TaskRow, b: TaskRow): number {
    return (RANK[a.priority] ?? 1) - (RANK[b.priority] ?? 1)
        || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.id - b.id;
}

export interface TodayView {
    date: string;
    /** The business's own tasks: past their date, due today, due in the next seven days. */
    overdue: TaskRow[]; today: TaskRow[]; week: TaskRow[];
    /** Everything owed to the business, whatever its date. */
    waiting: TaskRow[];
    /** Invoices ready to send (send date blank or reached), and sent ones past their due date. */
    toSend: InvoiceRow[]; toChase: InvoiceRow[];
}

export function buildToday(w: Pick<ClientWork, 'tasks' | 'invoices'>, date: string): TodayView {
    const open = w.tasks.filter((t) => t.status === 'open');
    const mine = open.filter((t) => t.owedBy === 'me' && t.dueDate).sort(byPriority);
    const end = addDays(date, WEEK_DAYS);
    const byDue = (a: InvoiceRow, b: InvoiceRow) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.id - b.id;
    return {
        date,
        overdue: mine.filter((t) => t.dueDate! < date),
        today: mine.filter((t) => t.dueDate === date),
        week: mine.filter((t) => t.dueDate! > date && t.dueDate! <= end),
        waiting: open.filter((t) => t.owedBy === 'them').sort(byPriority),
        toSend: w.invoices.filter((i) => i.status === 'to_send' && (!i.sendOn || i.sendOn <= date)).sort(byDue),
        toChase: w.invoices.filter((i) => i.status === 'sent' && !!i.dueDate && i.dueDate < date).sort(byDue),
    };
}

export interface DayTask { id: number; title: string; dueDate: string | null; client: string | null; project: string | null; priority: string; fromMeeting: boolean }
/** The Dashboard's Tasks list: the person's own dated work from buildToday, for a client or not. */
export interface DayTasks { date: string; overdue: DayTask[]; today: DayTask[]; week: DayTask[]; undated: number }

export function dayTasks(w: ClientWork, date: string): DayTasks {
    const t = buildToday(w, date);
    const client = new Map(w.clients.map((c) => [c.id, c.name]));
    const project = new Map(w.projects.map((p) => [p.id, p.name]));
    const row = (x: TaskRow): DayTask => ({
        id: x.id, title: x.title, dueDate: x.dueDate, priority: x.priority, fromMeeting: x.source === 'meeting',
        client: x.clientId === null ? null : client.get(x.clientId) ?? null, project: x.projectId === null ? null : project.get(x.projectId) ?? null,
    });
    return {
        date, overdue: t.overdue.map(row), today: t.today.map(row), week: t.week.map(row),
        undated: w.tasks.filter((x) => x.status === 'open' && x.owedBy === 'me' && !x.dueDate).length,
    };
}

// ── The menu Calendar ─────────────────────────────────────────────────────────────

export interface DatedWork { kind: 'task' | 'project' | 'invoice'; id: number; date: string; label: string; title: string; client: string | null; late: boolean }

/** Everything unfinished with a date from first to last: tasks, projects, and invoices to send or be paid. */
export function datedWork(w: ClientWork, first: string, last: string, today: string): DatedWork[] {
    const name = new Map(w.clients.map((c) => [c.id, c.name]));
    const out: DatedWork[] = [];
    const add = (kind: DatedWork['kind'], id: number, date: string | null, label: string, title: string, clientId: number | null) => {
        if (date && date >= first && date <= last) out.push({ kind, id, date, label, title, client: clientId === null ? null : name.get(clientId) ?? null, late: date < today });
    };
    for (const t of w.tasks) if (t.status === 'open') add('task', t.id, t.dueDate, t.owedBy === 'them' ? 'Waiting on someone' : 'Task due', t.title, t.clientId);
    for (const p of w.projects) if (p.status !== 'done') add('project', p.id, p.dueDate, 'Project due', p.name, p.clientId);
    for (const i of w.invoices) {
        const title = [pounds(i.amountPence), i.reference].filter(Boolean).join(' · ');
        if (i.status === 'to_send') add('invoice', i.id, i.sendOn, 'Invoice to send', title, i.clientId);
        else if (i.status === 'sent') add('invoice', i.id, i.dueDate, 'Invoice payment due', title, i.clientId);
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ── Tasks from an approved meeting ─────────────────────────────────────────────────────

/**
 * Whose is a meeting's action item? One with no owner, or owned by someone in the workspace, is the
 * business's own; anyone else's is something it is waiting for. The user can change it on the page.
 */
export function meetingTaskOwner(assignee: string | null, teamNames: readonly string[]): { owedBy: 'me' | 'them'; waitingOn: string | null } {
    const who = (assignee ?? '').trim();
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!who || norm(who) === 'unassigned' || teamNames.some((n) => n.trim() && norm(n) === norm(who))) return { owedBy: 'me', waitingOn: null };
    return { owedBy: 'them', waitingOn: cleanText(who, MAX_NAME) };
}

/** A meeting's deadline: a real date goes in the date, anything else ("by Friday") is kept as said, never guessed. */
export function meetingTaskDue(raw: string | null): { dueDate: string | null; dueNote: string | null } {
    const s = cleanText(raw, 200);
    if (!s) return { dueDate: null, dueNote: null };
    try { return { dueDate: cleanDate(s), dueNote: null }; } catch { return { dueDate: null, dueNote: s }; }
}

// ── What the Business Mentor reads ───────────────────────────────────────────────────

export const pounds = (pence: number): string => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Most clients listed to the Mentor; the rest are counted. */
export const MENTOR_MAX_CLIENTS = 25;

/** Is there enough recorded about an ACTIVE client for the weekly review to say something? */
export function hasClientWork(w: ClientWork | null | undefined): boolean {
    if (!w) return false;
    const active = new Set(w.clients.filter((c) => c.status === 'active').map((c) => c.id));
    const theirs = (x: { clientId: number | null }) => x.clientId !== null && active.has(x.clientId);
    return w.projects.some((p) => theirs(p) && (p.feePence !== null || p.hoursSpent !== null)) || w.invoices.some(theirs)
        || w.tasks.some((t) => theirs(t) && t.status === 'open');
}

/**
 * The Mentor's lines: one per active client, with names, figures and counts. Never a contact's name, an
 * email address, the notes, or a task's words.
 */
export function renderClientWorkForMentor(w: ClientWork | null | undefined, date: string): string[] {
    if (w === undefined) return [];
    const head = 'CLIENTS AND PROJECTS (from the user\'s Clients page; fees and hours are the figures they typed in):';
    if (w === null) return ['', head, '- Can\'t be read just now. Say so if asked; never assume there are none.'];
    const active = w.clients.filter((c) => c.status === 'active');
    if (!active.length) return ['', head, '- No active clients added yet. They add them on the Clients page in the side menu.'];
    const line = (s: string) => s.replace(/[\r\n<>]+/g, ' ').trim();
    const out = ['', head];
    for (const c of active.slice(0, MENTOR_MAX_CLIENTS)) {
        const projects = w.projects.filter((p) => p.clientId === c.id);
        const t = buildToday({ tasks: w.tasks.filter((x) => x.clientId === c.id), invoices: w.invoices.filter((i) => i.clientId === c.id) }, date);
        const owed = w.invoices.filter((i) => i.clientId === c.id && i.status === 'sent');
        const bits = projects.map((p) => {
            const rate = p.feePence !== null && p.hoursSpent ? `, ${pounds(Math.round(p.feePence / p.hoursSpent))} an hour so far` : '';
            return `${line(p.name)} (${p.status.replace('_', ' ')}${p.dueDate ? `, due ${p.dueDate}` : ''}; fee ${p.feePence === null ? 'not recorded' : pounds(p.feePence)}; hours ${p.hoursSpent === null ? 'not recorded' : p.hoursSpent}${rate})`;
        });
        const facts = [
            t.overdue.length ? `${t.overdue.length} overdue task${t.overdue.length === 1 ? '' : 's'}` : '',
            t.waiting.length ? `waiting on ${t.waiting.length} thing${t.waiting.length === 1 ? '' : 's'}` : '',
            t.toSend.length ? `${pounds(t.toSend.reduce((s, i) => s + i.amountPence, 0))} ready to invoice` : '',
            owed.length ? `${pounds(owed.reduce((s, i) => s + i.amountPence, 0))} invoiced and unpaid` : '',
            t.toChase.length ? `${pounds(t.toChase.reduce((s, i) => s + i.amountPence, 0))} of it overdue` : '',
        ].filter(Boolean);
        out.push(`- ${line(c.name)}: ${bits.length ? bits.join('; ') : 'no projects recorded'}${facts.length ? `. ${facts.join(', ')}` : ''}`);
    }
    if (active.length > MENTOR_MAX_CLIENTS) out.push(`- …and ${active.length - MENTOR_MAX_CLIENTS} more active clients not listed here.`);
    out.push(
        'Look across the clients as one business: which work pays best for its hours, where money is waiting, what is stuck, and what depends too much on one client.',
        'Compare hourly figures only between projects with both a fee and hours, and call an unfinished project\'s figure "so far": it falls as more hours are added. "Not recorded" is unknown, never zero. Unless a card for the Clients page is described below, you can\'t change anything on it; say what to change there. Its Advice tab writes suggestions for each project and the whole business.',
    );
    return out;
}
