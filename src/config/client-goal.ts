// src/config/client-goal.ts
// The Clients page's monthly income goal: what is paid, what is invoiced and due, and what is still to find. Pure.
// src/utils/client-goal.ts saves the goal; src/utils/client-report.ts reads the invoices.
// "Paid" is the Reports tab's "Money in", so the two always agree.

import { cardHeld, ClientWorkError, poundsToPence } from './client-work';
import { paymentsOf, type ReportRows } from './client-report';

/** The goal from this month on, until a later row. 0 = removed. */
export interface GoalRow { fromMonth: string; pence: number }

/** The goal a month had, or null when there was none. */
export function goalFor(rows: readonly GoalRow[], month: string): number | null {
    const held = rows.filter((r) => r.fromMonth <= month).sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))[0];
    return held?.pence || null;
}

/** The goal as typed, in pence. Blank removes it. */
export function readGoal(v: unknown): number | null {
    const pence = poundsToPence(v);
    if (pence === 0) throw new ClientWorkError('Enter a goal above £0, or remove it.');
    return pence;
}

export interface Income {
    month: string; goalPence: number | null; paidPence: number;
    /** Sent, unpaid, and due by the end of this month (or with no due date). Always 0 for a past month. */
    duePence: number;
    /** The part of duePence past its date. */
    overduePence: number;
    /** Sent and unpaid, but due after this month. */
    laterPence: number;
    /** What the goal still needs beyond those: 0 when there is no goal. */
    toFindPence: number;
}

export function buildIncome(invoices: ReportRows['invoices'], goalPence: number | null, month: string, today: string): Income {
    // Card money already in for an unpaid invoice is in paidPence, so it isn't due as well.
    const add = (rows: ReportRows['invoices']) => rows.reduce((n, i) => n + Math.max(0, i.amountPence - cardHeld(i.cardPayments)), 0);
    const paidPence = invoices.flatMap(paymentsOf).filter((p) => p.on.startsWith(month)).reduce((n, p) => n + p.pence, 0);
    const sent = month === today.slice(0, 7) ? invoices.filter((i) => i.status === 'sent') : [];
    const later = sent.filter((i) => i.dueDate && i.dueDate.slice(0, 7) > month);
    const due = sent.filter((i) => !later.includes(i));
    const duePence = add(due);
    return {
        month, goalPence, paidPence, duePence, overduePence: add(due.filter((i) => i.dueDate && i.dueDate < today)), laterPence: add(later),
        toFindPence: Math.max(0, (goalPence ?? 0) - paidPence - duePence),
    };
}
