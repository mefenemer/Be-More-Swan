// src/utils/client-work.ts
// The Clients page's one server path (netlify/functions/client-work.ts), the tasks an approved Note Taker
// meeting adds (assistant-records.ts) and what the Business Mentor reads (mentor-snapshot.ts). Rules are in
// src/config/client-work.ts. Every read and write is scoped by organisation, and a client or project id
// from the page is checked against the workspace before it is saved.

import { and, desc, eq, gte, inArray, ne, or, sql } from 'drizzle-orm';
import { assistantRecords, mailboxMessages, mentorReviews, userOrganisations, users, workClients, workInvoices, workProjects, workTasks } from '../../db/schema';
import {
    CLIENT_WORK_FLAG, ClientWorkError, cleanId, meetingTaskDue, meetingTaskOwner, readClient, readInvoice, readProject, readTask,
    type ClientWork, type InvoiceRow, type ProjectRow, type TaskRow,
} from '../config/client-work';
import { contactIdsOf, linkClientByEmail, untagContacts } from './client-contacts';
import { isFeatureEnabled } from './feature-flags';
import { EMAIL_ASSISTANT_FLAG, listOwnMailboxes } from './mailboxes';
import type { AssistantAccess } from './assistant-access';

type Db = any;
const DAY = 86_400_000;
/** Finished tasks stay listed this long, and paid invoices this long. */
const DONE_DAYS = 14;
const PAID_DAYS = 90;
const MAX_ROWS = 1000;
const MAX_EMAILS = 8;

export const isClientWorkEnabled = (orgId: number): Promise<boolean> => isFeatureEnabled(orgId, CLIENT_WORK_FLAG);

/** Everything on the page. `access` hides tasks from meetings of an assistant this person can't use. */
export async function loadClientWork(db: Db, orgId: number, access: AssistantAccess = null, now = new Date()): Promise<ClientWork> {
    const [clients, projects, tasks, invoices] = await Promise.all([
        db.select({ id: workClients.id, name: workClients.name, contactName: workClients.contactName, email: workClients.email, notes: workClients.notes, status: workClients.status })
            .from(workClients).where(eq(workClients.organisationId, orgId)).orderBy(sql`lower(${workClients.name})`).limit(MAX_ROWS),
        db.select({ id: workProjects.id, clientId: workProjects.clientId, name: workProjects.name, status: workProjects.status, dueDate: workProjects.dueDate, feePence: workProjects.feePence, hoursSpent: workProjects.hoursSpent })
            .from(workProjects).where(eq(workProjects.organisationId, orgId)).orderBy(workProjects.id).limit(MAX_ROWS),
        db.select({
            id: workTasks.id, clientId: workTasks.clientId, projectId: workTasks.projectId, title: workTasks.title, owedBy: workTasks.owedBy, waitingOn: workTasks.waitingOn,
            priority: workTasks.priority, dueDate: workTasks.dueDate, dueNote: workTasks.dueNote, status: workTasks.status, source: workTasks.source, assistantId: assistantRecords.aiAssistantId,
        }).from(workTasks).leftJoin(assistantRecords, eq(assistantRecords.id, workTasks.meetingRecordId))
            .where(and(eq(workTasks.organisationId, orgId), or(eq(workTasks.status, 'open'), and(eq(workTasks.status, 'done'), gte(workTasks.completedAt, new Date(now.getTime() - DONE_DAYS * DAY))))))
            // Open first, so a long finished list can never push an open task past the limit.
            .orderBy(desc(workTasks.status), desc(workTasks.id)).limit(MAX_ROWS),
        db.select({ id: workInvoices.id, clientId: workInvoices.clientId, projectId: workInvoices.projectId, reference: workInvoices.reference, amountPence: workInvoices.amountPence, status: workInvoices.status, sendOn: workInvoices.sendOn, dueDate: workInvoices.dueDate })
            .from(workInvoices).where(and(eq(workInvoices.organisationId, orgId), or(ne(workInvoices.status, 'paid'), gte(workInvoices.paidAt, new Date(now.getTime() - PAID_DAYS * DAY)))))
            .orderBy(desc(workInvoices.id)).limit(MAX_ROWS),
    ]);
    return {
        clients,
        projects: projects.map((p: any): ProjectRow => ({ ...p, hoursSpent: p.hoursSpent === null ? null : Number(p.hoursSpent) })),
        tasks: tasks.filter((t: any) => t.assistantId === null || access === null || access.includes(t.assistantId))
            .map(({ assistantId: _a, ...t }: any): TaskRow => t),
        invoices: invoices as InvoiceRow[],
    };
}

export interface EmailToday {
    /** off = the Email Assistant isn't switched on here; none = no mailbox connected; private = support is viewing. */
    state: 'off' | 'none' | 'private' | 'ok';
    needsReconnect?: boolean;
    total?: number;
    items?: Array<{ id: number; from: string; subject: string; receivedAt: string | null; priority: string; webLink: string | null }>;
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
    const [rows, [n]] = await Promise.all([
        db.select({ id: mailboxMessages.id, fromName: mailboxMessages.fromName, fromAddress: mailboxMessages.fromAddress, subject: mailboxMessages.subject, receivedAt: mailboxMessages.receivedAt, priority: mailboxMessages.priority, webLink: mailboxMessages.webLink })
            .from(mailboxMessages).where(where).orderBy(sql`CASE WHEN ${mailboxMessages.priority} = 'now' THEN 0 ELSE 1 END`, desc(mailboxMessages.receivedAt)).limit(MAX_EMAILS),
        db.select({ n: sql<number>`count(*)::int` }).from(mailboxMessages).where(where),
    ]);
    return {
        state: 'ok', needsReconnect: live.some((b) => b.status !== 'active'), total: Number(n?.n ?? 0),
        items: rows.map((m: any) => ({
            id: m.id, from: m.fromName || m.fromAddress || 'Unknown sender', subject: m.subject || '(no subject)',
            receivedAt: m.receivedAt ? new Date(m.receivedAt).toISOString() : null, priority: m.priority,
            webLink: /^https:\/\//i.test(m.webLink ?? '') ? m.webLink : null,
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

const GONE = 'That item could not be found. It may have been deleted.';

async function ownClient(db: Db, orgId: number, clientId: number): Promise<void> {
    const [c] = await db.select({ id: workClients.id }).from(workClients).where(and(eq(workClients.id, clientId), eq(workClients.organisationId, orgId))).limit(1);
    if (!c) throw new ClientWorkError('That client could not be found.', 404);
}

/** Check the client and project belong to this workspace. A project decides its own client. */
async function resolveOwner(db: Db, orgId: number, clientId: number | null, projectId: number | null): Promise<{ clientId: number | null; projectId: number | null }> {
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
async function reachableTask(db: Db, orgId: number, id: number, access: AssistantAccess): Promise<void> {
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
        const saved = await upsert(tx, workProjects, orgId, id, { ...v, hoursSpent: v.hoursSpent === null ? null : String(v.hoursSpent) });
        if (id) {
            // A project moved to another client takes its tasks and invoices with it.
            for (const t of [workTasks, workInvoices] as any[]) {
                await tx.update(t).set({ clientId: v.clientId }).where(and(eq(t.projectId, id), eq(t.organisationId, orgId), sql`${t.clientId} IS DISTINCT FROM ${v.clientId}`));
            }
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
    return upsert(db, workTasks, orgId, id, { ...v, ...owner, ...(v.dueDate ? { dueNote: null } : {}) });
}

export async function setTaskDone(db: Db, orgId: number, b: Body, access: AssistantAccess = null): Promise<void> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    await reachableTask(db, orgId, id, access);
    const [row] = await db.update(workTasks).set({ status: b.done ? 'done' : 'open', completedAt: b.done ? new Date() : null, updatedAt: new Date() })
        .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), ne(workTasks.status, 'dropped'))).returning({ id: workTasks.id });
    if (!row) throw new ClientWorkError(GONE, 404);
}

export async function saveInvoice(db: Db, orgId: number, b: Body): Promise<number> {
    const id = cleanId(b.id);
    const v = readInvoice(b);
    const owner = await resolveOwner(db, orgId, v.clientId, v.projectId);
    // paid_at is when it was first marked paid; an edit afterwards keeps it.
    const paidAt = v.status === 'paid' ? (id ? sql`coalesce(${workInvoices.paidAt}, now())` : new Date()) : null;
    return upsert(db, workInvoices, orgId, id, { ...v, ...owner, paidAt });
}

/** The Today view's "Mark as sent" and "Mark as paid". */
export async function setInvoiceStatus(db: Db, orgId: number, b: Body): Promise<void> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    if (b.status !== 'sent' && b.status !== 'paid') throw new ClientWorkError('That option isn’t one of the choices.');
    const [row] = await db.update(workInvoices).set({ status: b.status, paidAt: b.status === 'paid' ? new Date() : null, updatedAt: new Date() })
        .where(and(eq(workInvoices.id, id), eq(workInvoices.organisationId, orgId))).returning({ id: workInvoices.id });
    if (!row) throw new ClientWorkError(GONE, 404);
}

const TABLES: Record<string, any> = { client: workClients, project: workProjects, task: workTasks, invoice: workInvoices };

/** Delete one item. Deleting a client deletes its projects, tasks and invoices; a project's tasks and invoices stay with the client. */
export async function deleteItem(db: Db, orgId: number, b: Body, access: AssistantAccess = null): Promise<void> {
    const table = Object.hasOwn(TABLES, String(b.kind)) ? TABLES[String(b.kind)] : null;
    const id = cleanId(b.id);
    if (!table || !id) throw new ClientWorkError(GONE, 404);
    if (b.kind === 'task') {
        await reachableTask(db, orgId, id, access);
        // A meeting's task is kept as 'dropped', or sending the meeting again would bring it back.
        const [kept] = await db.update(workTasks).set({ status: 'dropped', updatedAt: new Date() })
            .where(and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId), sql`${workTasks.meetingRecordId} IS NOT NULL`)).returning({ id: workTasks.id });
        if (kept) return;
    }
    await db.transaction(async (tx: Db) => {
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
        if (!items.length || !(await isClientWorkEnabled(orgId))) return 0;
        const team = await db.select({ first: users.firstName, last: users.lastName }).from(userOrganisations)
            .innerJoin(users, eq(users.id, userOrganisations.userId)).where(eq(userOrganisations.organisationId, orgId));
        const names: string[] = team.flatMap((u: any) => [u.first ?? '', `${u.first ?? ''} ${u.last ?? ''}`]);
        const added = await db.insert(workTasks).values(items.map((i) => ({
            organisationId: orgId, title: [...i.description].slice(0, 500).join(''), source: 'meeting', meetingRecordId, meetingText: i.description,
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
