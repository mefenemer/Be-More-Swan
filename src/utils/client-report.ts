// src/utils/client-report.ts
// Reads what the Clients page's monthly report adds up (rules: src/config/client-report.ts), and what each assistant
// finished that month, from the same source as the dashboard's "Recent work".

import { and, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { assistantRecords, workClients, workInvoices, workProjects, workTasks } from '../../db/schema';
import { ukToday, type CardPayment } from '../config/client-work';
import { addMonths, buildReport, readMonth, reportMonths, type HoursChange, type MonthReport } from '../config/client-report';
import { buildIncome, goalFor, type Income } from '../config/client-goal';
import type { AssistantAccess } from './assistant-access';
import { loadGoals } from './client-goal';
import { loadLinkedItems } from './client-items';
import { loadTeam, recentWorkFor } from './team-activity';

type Db = any;
/** The newest items read for each assistant. A month that reaches past them shows its count as "at least". */
const MAX_WORK = 300;
const SHOWN = 5;

export interface AssistantReport { id: number; name: string; count: number; atLeast: boolean; latest: string[]; failed?: boolean }

export async function loadAssistantWork(db: Db, orgId: number, month: string, access: AssistantAccess, deps = { loadTeam, recentWorkFor }): Promise<AssistantReport[]> {
    const team = (await deps.loadTeam(db, orgId)).filter((a) => access === null || access.includes(a.id));
    // A day early, then by UK month: British Summer Time starts an hour before the UTC day does.
    const cutoff = new Date(Date.parse(`${month}-01T00:00:00Z`) - 86_400_000);
    const rows = await Promise.all(team.map(async (a): Promise<AssistantReport> => {
        try {
            const items = await deps.recentWorkFor(db, orgId, a, cutoff, MAX_WORK);
            const done = items.filter((i) => i.status === 'success' && ukToday(new Date(i.createdAt)).startsWith(month));
            return { id: a.id, name: a.name, count: done.length, atLeast: items.length >= MAX_WORK, latest: done.slice(0, SHOWN).map((i) => i.description) };
        } catch (err) {
            console.error('[client-report] assistant not read', a.id, err instanceof Error ? err.message : err);
            return { id: a.id, name: a.name, count: 0, atLeast: false, latest: [], failed: true };
        }
    }));
    return rows.filter((r) => r.count || r.atLeast || r.failed).sort((a, b) => b.count - a.count);
}

/** A day either side of these months' UTC dates: UK months are picked out afterwards. */
const around = (first: string, last: string) => ({
    from: new Date(Date.parse(`${first}-01T00:00:00Z`) - 86_400_000), until: new Date(Date.parse(`${addMonths(last, 1)}-01T00:00:00Z`) + 86_400_000),
});

/** Invoices owed now, paid in that time, or with card money, which carries its own dates. */
const loadPayments = (db: Db, orgId: number, { from, until }: { from: Date; until: Date }) =>
    db.select({ id: workInvoices.id, clientId: workInvoices.clientId, reference: workInvoices.reference, amountPence: workInvoices.amountPence, status: workInvoices.status, dueDate: workInvoices.dueDate, paidAt: workInvoices.paidAt, cardPayments: sql<CardPayment[]>`${workInvoices.cardPayments}` })
        .from(workInvoices).where(and(eq(workInvoices.organisationId, orgId), inArray(workInvoices.status, ['sent', 'paid', 'cancelled']),
            or(eq(workInvoices.status, 'sent'), and(gte(workInvoices.paidAt, from), lt(workInvoices.paidAt, until)), sql`jsonb_array_length(${workInvoices.cardPayments}) > 0`)));

/** This month against the income goal, for the Today tab. */
export async function loadIncome(db: Db, orgId: number, today = ukToday()): Promise<Income> {
    const month = today.slice(0, 7);
    const [invoices, goals] = await Promise.all([loadPayments(db, orgId, around(month, month)), loadGoals(db, orgId)]);
    return buildIncome(invoices, goalFor(goals, month), month, today);
}

/** `access` hides tasks from meetings of an assistant this person can't use, as on the rest of the page. */
export async function loadReport(db: Db, orgId: number, access: AssistantAccess, rawMonth: unknown, today = ukToday()): Promise<MonthReport & { months: string[]; income: Income }> {
    const month = readMonth(rawMonth, today);
    const { from, until } = around(addMonths(month, -1), month);
    const [clients, projects, tasks, invoices, work, goals] = await Promise.all([
        db.select({ id: workClients.id, name: workClients.name, status: workClients.status }).from(workClients).where(eq(workClients.organisationId, orgId)),
        db.select({ id: workProjects.id, clientId: workProjects.clientId, name: workProjects.name, hoursLog: workProjects.hoursLog }).from(workProjects).where(eq(workProjects.organisationId, orgId)),
        db.select({ id: workTasks.id, clientId: workTasks.clientId, projectId: workTasks.projectId, title: workTasks.title, owedBy: workTasks.owedBy, completedAt: workTasks.completedAt, assistantId: assistantRecords.aiAssistantId })
            .from(workTasks).leftJoin(assistantRecords, eq(assistantRecords.id, workTasks.meetingRecordId))
            .where(and(eq(workTasks.organisationId, orgId), eq(workTasks.status, 'done'), gte(workTasks.completedAt, from), lt(workTasks.completedAt, until))),
        loadPayments(db, orgId, { from, until }),
        loadLinkedItems(db, orgId, access, { from, until }),
        loadGoals(db, orgId),
    ]);
    const report = buildReport({
        clients, invoices, work, projects: projects.map((p: any) => ({ ...p, hoursLog: (p.hoursLog ?? []) as HoursChange[] })),
        tasks: tasks.filter((t: any) => t.assistantId === null || access === null || access.includes(t.assistantId)),
    }, month, today);
    return { ...report, months: reportMonths(today), income: buildIncome(invoices, goalFor(goals, month), month, today) };
}
