// src/utils/client-work.ts
// The Clients page's one server path (netlify/functions/client-work.ts), the tasks an approved Note Taker
// meeting adds (assistant-records.ts) and what the Business Mentor reads (mentor-snapshot.ts). Rules are in
// src/config/client-work.ts. Every read and write is scoped by organisation, and a client or project id
// from the page is checked against the workspace before it is saved.

import { and, desc, eq, gte, inArray, ne, or, sql } from 'drizzle-orm';
import { assistantRecords, mailboxMessages, mentorReviews, notifications, userOrganisations, users, workClients, workFiles, workInvoices, workProjects, workQuotes, workTasks } from '../../db/schema';
import {
    CLIENT_WORK_FLAG, ClientWorkError, cardHeld, cleanId, meetingTaskDue, meetingTaskOwner, readClient, readInvoice, readProject, readTask, ukToday,
    type ClientWork, type InvoiceRow, type ProjectRow, type TaskRow,
} from '../config/client-work';
import { readLines, totalsOf } from '../config/client-invoice';
import { nextDue, type Repeat } from '../config/client-repeat';
import { logHours, type HoursChange } from '../config/client-report';
import { INVOICE_COLUMNS, loadInvoiceSettings } from './client-invoice';
import { closePayPage } from './client-invoice-pay';
import { closeQuoteRequests, deleteQuote, loadQuotes } from './client-quote';
import { deleteFile, dropClientFiles } from './client-files';
import { clientOfMeeting } from './client-items';
import { clientsByEmail, contactIdsOf, linkClientByEmail, untagContacts } from './client-contacts';
import { isFeatureEnabled } from './feature-flags';
import { EMAIL_ASSISTANT_FLAG, listOwnMailboxes } from './mailboxes';
import type { AssistantAccess } from './assistant-access';

type Db = any;
const DAY = 86_400_000;
/** Finished tasks stay listed this long, and paid invoices this long. */
const DONE_DAYS = 14;
const PAID_DAYS = 90;
/** Paid invoices before this are on the Invoices tab's Older list. */
export const paidSince = (now = new Date()): Date => new Date(now.getTime() - PAID_DAYS * DAY);
const MAX_ROWS = 1000;
const MAX_EMAILS = 8;

export const isClientWorkEnabled = (orgId: number): Promise<boolean> => isFeatureEnabled(orgId, CLIENT_WORK_FLAG);

/** Everything on the page. `access` hides tasks from meetings of an assistant this person can't use. */
export async function loadClientWork(db: Db, orgId: number, access: AssistantAccess = null, now = new Date()): Promise<ClientWork> {
    const [clients, projects, tasks, invoices, quotes] = await Promise.all([
        db.select({ id: workClients.id, name: workClients.name, contactName: workClients.contactName, email: workClients.email, notes: workClients.notes, status: workClients.status, billingAddress: workClients.billingAddress })
            .from(workClients).where(eq(workClients.organisationId, orgId)).orderBy(sql`lower(${workClients.name})`).limit(MAX_ROWS),
        db.select({ id: workProjects.id, clientId: workProjects.clientId, name: workProjects.name, status: workProjects.status, dueDate: workProjects.dueDate, feePence: workProjects.feePence, hoursSpent: workProjects.hoursSpent, notes: workProjects.notes, shared: sql<boolean>`${workProjects.shareKey} IS NOT NULL` })
            .from(workProjects).where(eq(workProjects.organisationId, orgId)).orderBy(workProjects.id).limit(MAX_ROWS),
        db.select({
            id: workTasks.id, clientId: workTasks.clientId, projectId: workTasks.projectId, title: workTasks.title, owedBy: workTasks.owedBy, waitingOn: workTasks.waitingOn,
            priority: workTasks.priority, dueDate: workTasks.dueDate, dueNote: workTasks.dueNote, status: workTasks.status, source: workTasks.source, boardColumn: workTasks.boardColumn, repeat: workTasks.repeat, notes: workTasks.notes, clientView: workTasks.clientView, clientAnswer: workTasks.clientAnswer, assistantId: assistantRecords.aiAssistantId,
        }).from(workTasks).leftJoin(assistantRecords, eq(assistantRecords.id, workTasks.meetingRecordId))
            .where(and(eq(workTasks.organisationId, orgId), or(eq(workTasks.status, 'open'), and(eq(workTasks.status, 'done'), gte(workTasks.completedAt, new Date(now.getTime() - DONE_DAYS * DAY))))))
            // Open first, so a long finished list can never push an open task past the limit.
            .orderBy(desc(workTasks.status), desc(workTasks.id)).limit(MAX_ROWS),
        db.select(INVOICE_COLUMNS)
            .from(workInvoices).where(and(eq(workInvoices.organisationId, orgId), ne(workInvoices.status, 'cancelled'), or(ne(workInvoices.status, 'paid'), gte(workInvoices.paidAt, paidSince(now)))))
            .orderBy(desc(workInvoices.id)).limit(MAX_ROWS),
        loadQuotes(db, orgId),
    ]);
    return {
        clients,
        projects: projects.map((p: any): ProjectRow => ({ ...p, hoursSpent: p.hoursSpent === null ? null : Number(p.hoursSpent) })),
        tasks: tasks.filter((t: any) => t.assistantId === null || access === null || access.includes(t.assistantId))
            .map(({ assistantId: _a, ...t }: any): TaskRow => t),
        invoices: invoices as InvoiceRow[], quotes,
    };
}

export interface EmailToday {
    /** off = the Email Assistant isn't switched on here; none = no mailbox connected; private = support is viewing. */
    state: 'off' | 'none' | 'private' | 'ok';
    needsReconnect?: boolean;
    total?: number;
    items?: Array<{ id: number; from: string; subject: string; receivedAt: string | null; priority: string; mailboxId: number; clientId: number | null }>;
}

/** The signed-in person's own email that needs them (sorted Now or Today by the Email Assistant). Nobody else's. */
export async function loadEmailToday(db: Db, orgId: number, userId: number, impersonating: boolean): Promise<EmailToday> {
    if (!(await isFeatureEnabled(orgId, EMAIL_ASSISTANT_FLAG))) return { state: 'off' };
    if (impersonating) return { state: 'private' };
    const boxes = await listOwnMailboxes(db, orgId, userId);
    const live = boxes.filter((b) => b.status !== 'disconnected');
    if (!live.length) return { state: 'none' };
    const where = and(
        eq(mailboxMessages.organisationId, orgId), inArray(mailboxMessages.mailboxId, live.map((b) => b.id)),
        inArray(mailboxMessages.priority, ['now', 'today']), sql`${mailboxMessages.removedAt} IS NULL`,
    );
    const [rows, [n], byEmail] = await Promise.all([
        db.select({ id: mailboxMessages.id, fromName: mailboxMessages.fromName, fromAddress: mailboxMessages.fromAddress, subject: mailboxMessages.subject, receivedAt: mailboxMessages.receivedAt, priority: mailboxMessages.priority, mailboxId: mailboxMessages.mailboxId })
            .from(mailboxMessages).where(where).orderBy(sql`CASE WHEN ${mailboxMessages.priority} = 'now' THEN 0 ELSE 1 END`, desc(mailboxMessages.receivedAt)).limit(MAX_EMAILS),
        db.select({ n: sql<number>`count(*)::int` }).from(mailboxMessages).where(where),
        clientsByEmail(db, orgId).catch(() => new Map<string, number>()),
    ]);
    return {
        state: 'ok', needsReconnect: live.some((b) => b.status !== 'active'), total: Number(n?.n ?? 0),
        items: rows.map((m: any) => ({
            id: m.id, from: m.fromName || m.fromAddress || 'Unknown sender', subject: m.subject || '(no subject)',
            receivedAt: m.receivedAt ? new Date(m.receivedAt).toISOString() : null, priority: m.priority,
            mailboxId: m.mailboxId, clientId: byEmail.get((m.fromAddress ?? '').toLowerCase()) ?? null,
        })),
    };
}

export interface FeedbackToday { assistantId: number | null; date: string; summary: string; attention: string | null }

/** Feedback from the assistants: the Business Mentor's latest weekly review, short. Null when there isn't one. */
export async function loadFeedbackToday(db: Db, orgId: number): Promise<FeedbackToday | null> {
    const [r] = await db.select({ assistantId: mentorReviews.aiAssistantId, summary: mentorReviews.summary, body: mentorReviews.body, at: mentorReviews.finishedAt })
        .from(mentorReviews).where(and(eq(mentorReviews.organisationId, orgId), eq(mentorReviews.status, 'done')))
        .orderBy(desc(mentorReviews.createdAt)).limit(1);
    if (!r?.summary) return null;
    const sections = Array.isArray(r.body?.sections) ? r.body.sections as Array<{ title?: string; text?: string }> : [];
    return {
        assistantId: r.assistantId, date: r.at ? new Date(r.at).toISOString() : '', summary: r.summary,
        attention: sections.find((s) => s.title === 'What needs attention')?.text ?? null,
    };
}

// ── Saving ────────────────────────────────────────────────────────────────────────

export const GONE = 'That item could not be found. It may have been deleted.';

async function ownClient(db: Db, orgId: number, clientId: number): Promise<void> {
    const [c] = await db.select({ id: workClients.id }).from(workClients).where(and(eq(workClients.id, clientId), eq(workClients.organisationId, orgId))).limit(1);
    if (!c) throw new ClientWorkError('That client could not be found.', 404);
}

/** Check the client and project belong to this workspace. A project decides its own client. */
export async function resolveOwner(db: Db, orgId: number, clientId: number | null, projectId: number | null): Promise<{ clientId: number | null; projectId: number | null }> {
    if (projectId) {
        const [p] = await db.select({ clientId: workProjects.clientId }).from(workProjects)
            .where(and(eq(workProjects.id, projectId), eq(workProjects.organisationId, orgId))).limit(1);
        if (!p) throw new ClientWorkError('That project could not be found.', 404);
        if (clientId && clientId !== p.clientId) throw new ClientWorkError('That project belongs to a different client.');
        return { clientId: p.clientId, projectId };
    }
    if (clientId) await ownClient(db, orgId, clientId);
    return { clientId, projectId: null };
}

async function upsert(db: Db, table: any, orgId: number, id: number | null, values: Record<string, unknown>): Promise<number> {
    const [row] = id
        ? await db.update(table).set({ ...values, updatedAt: new Date() }).where(and(eq(table.id, id), eq(table.organisationId, orgId))).returning({ id: table.id })
        : await db.insert(table).values({ ...values, organisationId: orgId }).returning({ id: table.id });
    if (!row) throw new ClientWorkError(GONE, 404);
    return row.id;
}

type Body = Record<string, unknown>;

/** Refuse a task this person can't see: deleted, another workspace's, or from a meeting of an assistant they can't use. */
export async function reachableTask(db: Db, orgId: number, id: number, access: AssistantAccess): Promise<void> {
    const [t] = await db.select({ assistantId: assistantRecords.aiAssistantId }).from(workTasks)
        .leftJoin(assistantRecords, eq(assistantRecords.id, workTasks.meetingRecordId))
        .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), ne(workTasks.status, 'dropped'))).limit(1);
    if (!t || (t.assistantId !== null && access !== null && !access.includes(t.assistantId))) throw new ClientWorkError(GONE, 404);
}

export async function saveClient(db: Db, orgId: number, b: Body): Promise<number> {
    const v = readClient(b);
    return db.transaction(async (tx: Db) => {
        const id = await upsert(tx, workClients, orgId, cleanId(b.id), v);
        await linkClientByEmail(tx, orgId, id, v.email);
        return id;
    });
}

export async function saveProject(db: Db, orgId: number, b: Body): Promise<number> {
    const id = cleanId(b.id);
    const v = readProject(b);
    await ownClient(db, orgId, v.clientId);
    return db.transaction(async (tx: Db) => {
        // What changed, and when, for the monthly report. A new project's hours may be from earlier months, so they aren't logged.
        const [old] = id ? await tx.select({ clientId: workProjects.clientId, hours: workProjects.hoursSpent, log: workProjects.hoursLog }).from(workProjects)
            .where(and(eq(workProjects.id, id), eq(workProjects.organisationId, orgId))).for('update') : [];
        const hoursLog = old ? { hoursLog: logHours(old.log as HoursChange[], old.hours === null ? null : Number(old.hours), v.hoursSpent, ukToday()) } : {};
        // Another client's project now: the first client's link stops, and nothing is on the new one's page until it is chosen.
        const unshare = old && old.clientId !== v.clientId;
        const saved = await upsert(tx, workProjects, orgId, id, { ...v, ...hoursLog, ...(unshare ? { shareKey: null } : {}), hoursSpent: v.hoursSpent === null ? null : String(v.hoursSpent) });
        if (id) {
            // A project moved to another client takes its tasks, files and invoices with it.
            // An invoice already sent stays with the client it went to, and leaves the project instead.
            const moved = (t: any) => and(eq(t.projectId, id), eq(t.organisationId, orgId), sql`${t.clientId} IS DISTINCT FROM ${v.clientId}`);
            await tx.update(workInvoices).set({ projectId: null }).where(and(moved(workInvoices), sql`${workInvoices.issued} IS NOT NULL`));
            // So does any quote: it is an offer to that client.
            await tx.update(workQuotes).set({ projectId: null }).where(moved(workQuotes));
            if (unshare) await tx.update(workTasks).set({ clientView: null, clientAnswer: null }).where(and(eq(workTasks.projectId, id), eq(workTasks.organisationId, orgId)));
            if (unshare) await tx.update(workFiles).set({ clientSees: false }).where(and(eq(workFiles.projectId, id), eq(workFiles.organisationId, orgId)));
            for (const t of [workTasks, workInvoices, workFiles] as any[]) await tx.update(t).set({ clientId: v.clientId }).where(moved(t));
        }
        return saved;
    });
}

export async function saveTask(db: Db, orgId: number, b: Body, access: AssistantAccess = null): Promise<number> {
    const id = cleanId(b.id);
    if (id) await reachableTask(db, orgId, id, access);
    const v = readTask(b);
    const owner = await resolveOwner(db, orgId, v.clientId, v.projectId);
    // A date the user sets replaces the meeting's own words ("by Friday").
    const [old] = id ? await db.select({ dueDate: workTasks.dueDate, status: workTasks.status, projectId: workTasks.projectId }).from(workTasks).where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId))).limit(1) : [];
    // A finished task has already handed its repeat on to the next one.
    if (old?.status === 'done') delete v.repeat;
    // The day they chose, kept while the date is: 28 February may stand for the 31st.
    const repeatDay = v.dueDate && v.dueDate !== old?.dueDate ? { repeatDay: Number(v.dueDate.slice(8)) } : {};
    // Shown to one project's client, it isn't shown to the next one's.
    const unshare = old && old.projectId !== owner.projectId ? { clientView: null, clientAnswer: null } : {};
    return upsert(db, workTasks, orgId, id, { ...v, ...owner, ...repeatDay, ...unshare, ...(v.dueDate ? { dueNote: null } : {}) });
}

export async function setTaskDone(db: Db, orgId: number, b: Body, access: AssistantAccess = null): Promise<void> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    await reachableTask(db, orgId, id, access);
    await (b.done ? finishTask : reopenTask)(db, orgId, id);
}

/** A client's change request stops needing the owners: the task is finished or gone, or the client has answered again. */
export async function closeChangeRequests(db: Db, orgId: number, taskIds: number[]): Promise<void> {
    if (!taskIds.length) return;
    const now = new Date();
    await db.update(notifications).set({ isRead: true, readAt: now, resolvedAt: now }).where(and(
        inArray(notifications.userId, db.select({ id: userOrganisations.userId }).from(userOrganisations).where(eq(userOrganisations.organisationId, orgId))),
        eq(notifications.type, 'client_change_requested'), sql`${notifications.resolvedAt} IS NULL`, inArray(sql`${notifications.metadata}->>'taskId'`, taskIds.map(String)),
    ));
}

/** Finish an open task. A repeating one makes the next, once, and hands its repeat on to it. */
export async function finishTask(db: Db, orgId: number, id: number, today = ukToday()): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const now = new Date();
        const [t] = await tx.update(workTasks).set({ status: 'done', completedAt: now, updatedAt: now })
            .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), eq(workTasks.status, 'open'))).returning();
        // Whatever its answer says now: a task moved to another project loses the answer, not the request.
        if (t) await closeChangeRequests(tx, orgId, [id]);
        if (!t?.repeat || !t.dueDate) return;
        const repeatDay = t.repeatDay ?? Number(t.dueDate.slice(8));
        await tx.update(workTasks).set({ repeat: null }).where(eq(workTasks.id, id));
        // It stays tied to its meeting, so the same people can see it, but is not one of the meeting's own items.
        await tx.insert(workTasks).values({
            organisationId: orgId, clientId: t.clientId, projectId: t.projectId, title: t.title, owedBy: t.owedBy, waitingOn: t.waitingOn, priority: t.priority,
            dueDate: nextDue(t.dueDate, t.repeat as Repeat, today, repeatDay), repeat: t.repeat, repeatDay, repeatOf: t.id, clientView: t.clientView, notes: t.notes,
            source: t.source, meetingRecordId: t.meetingRecordId, createdAt: now, updatedAt: now,
        });
    });
}

/** Open a finished task again. The one that followed it goes, unless it has been changed or finished since. */
export async function reopenTask(db: Db, orgId: number, id: number, values: Record<string, unknown> = {}): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const [was] = await tx.select({ status: workTasks.status }).from(workTasks).where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId))).for('update');
        const [next] = was?.status === 'done' ? await tx.delete(workTasks).where(and(
            eq(workTasks.organisationId, orgId), eq(workTasks.repeatOf, id), eq(workTasks.status, 'open'), eq(workTasks.updatedAt, workTasks.createdAt),
        )).returning({ repeat: workTasks.repeat }) : [];
        await tx.update(workTasks).set({ ...values, status: 'open', completedAt: null, updatedAt: new Date(), ...(next ? { repeat: next.repeat } : {}) })
            .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), ne(workTasks.status, 'dropped')));
    });
}

export async function saveInvoice(db: Db, orgId: number, b: Body): Promise<number> {
    const id = cleanId(b.id);
    const lines = b.lines === undefined || b.lines === null ? null : readLines(b.lines, !!(await loadInvoiceSettings(db, orgId))?.vatNumber);
    const v = readInvoice(lines ? { ...b, amount: totalsOf(lines).totalPence / 100 } : b);
    const owner = await resolveOwner(db, orgId, v.clientId, v.projectId);
    if (id) {
        const [old] = await db.select({ ...INVOICE_COLUMNS }).from(workInvoices).where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId))).limit(1);
        if (!old) throw new ClientWorkError(GONE, 404);
        if (old.issued) {
            // Sent from here: what the client has can't change, only whether it is paid.
            const same = !lines && owner.clientId === old.clientId && owner.projectId === old.projectId && v.amountPence === old.amountPence && v.reference === old.reference && v.dueDate === old.dueDate && v.sendOn === old.sendOn;
            if (!same || v.status === 'to_send') throw new ClientWorkError('This invoice has already been sent, so it can’t be changed. Cancel it and make a new one.', 409);
            await setInvoiceStatus(db, orgId, { id, status: v.status });
            return id;
        }
        if (!lines && old.lines && v.amountPence !== old.amountPence) throw new ClientWorkError('This invoice’s amount comes from its lines. Open it on the Invoices tab to change them.');
    }
    // paid_at is when it was first marked paid; an edit afterwards keeps it.
    const paidAt = v.status === 'paid' ? (id ? sql`coalesce(${workInvoices.paidAt}, now())` : new Date()) : null;
    const values = { ...v, ...owner, paidAt, ...(lines ? { lines } : {}) };
    if (!id) return upsert(db, workInvoices, orgId, null, values);
    // Issued in the meantime (client-invoice.ts): leave it as the client got it.
    const [row] = await db.update(workInvoices).set({ ...values, updatedAt: new Date() })
        .where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId), sql`${workInvoices.issued} IS NULL`)).returning({ id: workInvoices.id });
    if (!row) throw new ClientWorkError('This invoice has just been sent, so it can’t be changed.', 409);
    return row.id;
}

/** The Today view's "Mark as sent" and "Mark as paid". */
export async function setInvoiceStatus(db: Db, orgId: number, b: Body): Promise<void> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    if (b.status !== 'sent' && b.status !== 'paid') throw new ClientWorkError('That option isn’t one of the choices.');
    // Marked paid by hand: its card page closes first. If it was paid there, that has just been recorded.
    if (b.status === 'paid' && await closePayPage(db, orgId, id)) return;
    await db.transaction(async (tx: Db) => {
        const [inv] = await tx.select({ status: workInvoices.status, payments: workInvoices.cardPayments }).from(workInvoices)
            .where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId), ne(workInvoices.status, 'cancelled'))).limit(1).for('update');
        if (!inv) throw new ClientWorkError(GONE, 404);
        if (inv.status === 'paid' && b.status === 'sent' && cardHeld(inv.payments) > 0) throw new ClientWorkError('This was paid by card. Refund it in your Stripe account first, then mark it as not paid.', 409);
        await tx.update(workInvoices).set({ status: b.status, paidAt: b.status === 'paid' ? new Date() : null, updatedAt: new Date() }).where(eq(workInvoices.id, id));
    });
}

const TABLES: Record<string, any> = { client: workClients, project: workProjects, task: workTasks, invoice: workInvoices };

/** Delete one item. Deleting a client deletes its projects, tasks, files and invoices; a project's tasks, files and invoices stay with the client. A client's quotes go with it; a project's stay. */
const KEEP_QUOTED = 'This client accepted a quote, and it needs keeping for your records. Change their status to Past client instead.';
export async function deleteItem(db: Db, orgId: number, b: Body, access: AssistantAccess = null): Promise<void> {
    const table = Object.hasOwn(TABLES, String(b.kind)) ? TABLES[String(b.kind)] : null;
    const id = cleanId(b.id);
    if (b.kind === 'file' && id) { await deleteFile(db, orgId, id); return; }
    if (b.kind === 'quote' && id) { await deleteQuote(db, orgId, id); return; }
    if (!table || !id) throw new ClientWorkError(GONE, 404);
    if (b.kind === 'task') {
        await reachableTask(db, orgId, id, access);
        await closeChangeRequests(db, orgId, [id]);
        // A meeting's task is kept as 'dropped', or sending the meeting again would bring it back.
        const [kept] = await db.update(workTasks).set({ status: 'dropped', updatedAt: new Date() })
            .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), sql`${workTasks.meetingRecordId} IS NOT NULL`)).returning({ id: workTasks.id });
        if (kept) return;
    }
    await db.transaction(async (tx: Db) => {
        // A sent invoice is a business record: it is cancelled, never deleted, and its client is kept with it.
        if (b.kind === 'client' || b.kind === 'invoice') {
            // Locked first, so one being issued at this moment is seen.
            const sent = (await tx.select({ issued: INVOICE_COLUMNS.issued }).from(workInvoices)
                .where(and(eq(b.kind === 'client' ? workInvoices.clientId : workInvoices.id, id), eq(workInvoices.organisationId, orgId))).for('update')).some((i: any) => i.issued);
            if (sent) throw new ClientWorkError(b.kind === 'client' ? 'You have sent this client an invoice from here, and it needs keeping for your records. Change their status to Past client instead.' : 'This invoice has been sent, so it needs keeping for your records. Cancel it instead.', 409);
        }
        if (b.kind === 'client' && (await tx.select({ status: workQuotes.status }).from(workQuotes)
            .where(and(eq(workQuotes.clientId, id), eq(workQuotes.organisationId, orgId))).for('update')).some((q: any) => q.status === 'accepted')) throw new ClientWorkError(KEEP_QUOTED, 409);
        if (b.kind === 'client') await dropClientFiles(tx, orgId, id);
        // Its tasks go with it, so nothing they asked for is left to open.
        if (b.kind === 'client') await closeChangeRequests(tx, orgId, (await tx.select({ id: workTasks.id }).from(workTasks)
            .where(and(eq(workTasks.clientId, id), eq(workTasks.organisationId, orgId)))).map((t: any) => t.id));
        if (b.kind === 'client') await closeQuoteRequests(tx, orgId, (await tx.select({ id: workQuotes.id }).from(workQuotes)
            .where(and(eq(workQuotes.clientId, id), eq(workQuotes.organisationId, orgId)))).map((q: any) => q.id));
        // Its contacts stay in the Audience, without the Client tag.
        if (b.kind === 'client') await untagContacts(tx, orgId, await contactIdsOf(tx, orgId, id));
        const [row] = await tx.delete(table).where(and(eq(table.id, id), eq(table.organisationId, orgId))).returning({ id: table.id });
        if (!row) throw new ClientWorkError(GONE, 404);
    });
}

// ── From an approved meeting ───────────────────────────────────────────────────────────

/** Add an approved meeting's action items to the task list, once each. Never throws: approval must not fail on it. */
export async function addMeetingTasks(db: Db, orgId: number, meetingRecordId: number, items: ReadonlyArray<{ description: string; assignee?: string | null; dueDate?: string | null }>): Promise<number> {
    try {
        if (!(await isClientWorkEnabled(orgId))) return 0;
        // First, so a meeting with no action items is linked too. A failed look-up adds the tasks without a client.
        const clientId = await clientOfMeeting(db, orgId, meetingRecordId).catch((err) => { console.error('[client-work] meeting not linked to a client (non-fatal)', err instanceof Error ? err.message : err); return null; });
        if (!items.length) return 0;
        const team = await db.select({ first: users.firstName, last: users.lastName }).from(userOrganisations)
            .innerJoin(users, eq(users.id, userOrganisations.userId)).where(eq(userOrganisations.organisationId, orgId));
        const names: string[] = team.flatMap((u: any) => [u.first ?? '', `${u.first ?? ''} ${u.last ?? ''}`]);
        const added = await db.insert(workTasks).values(items.map((i) => ({
            organisationId: orgId, title: [...i.description].slice(0, 500).join(''), source: 'meeting', clientId, meetingRecordId, meetingText: i.description,
            ...meetingTaskOwner(i.assignee ?? null, names), ...meetingTaskDue(i.dueDate ?? null),
        }))).onConflictDoNothing().returning({ id: workTasks.id });
        return added.length;
    } catch (err) {
        console.error('[client-work] meeting tasks not added (non-fatal)', err instanceof Error ? err.message : err);
        return 0;
    }
}

/** For the Mentor: undefined = switched off here (it is told nothing), null = couldn't be read. */
export async function loadClientWorkForMentor(db: Db, orgId: number): Promise<ClientWork | null | undefined> {
    if (!(await isClientWorkEnabled(orgId).catch(() => false))) return undefined;
    try { return await loadClientWork(db, orgId); }
    catch (err) { console.error('[client-work] unreadable for the Mentor (non-fatal)', err instanceof Error ? err.message : err); return null; }
}
