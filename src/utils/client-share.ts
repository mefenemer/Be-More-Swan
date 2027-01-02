// src/utils/client-share.ts
// A client's private page for one project (db/z-client-share.sql). The owner makes the link and picks each task and
// file that is on it; the client opens it without signing in, and can open a file, approve a task or ask for a change. What the page may
// show is decided in src/config/client-share.ts. Nothing here emails the client: the owner passes the link on.

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { assistantRecords, organisations, userOrganisations, workClients, workFiles, workInvoiceSettings, workProjects, workTasks } from '../../db/schema';
import { buildClientPage, readAnswer, readShown, readViews, type ClientAnswer, type ClientPage, type SharedTask } from '../config/client-share';
import { cleanId, ClientWorkError } from '../config/client-work';
import type { AssistantAccess } from './assistant-access';
import { openFile, r2Store, type Store } from './client-files';
import { closeChangeRequests, finishTask, GONE, isClientWorkEnabled, reachableTask } from './client-work';
import { createNotifications } from './notify';

type Db = any;
const MAX_TASKS = 300;
const MAX_FILES = 300;

// ── The link ──────────────────────────────────────────────────────────────────────

/** Signed with the project's own key as well as the app's secret, so turning a link off ends it for good. */
function sign(id: number, key: string): string {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET is not set — cannot sign client links.');
    return createHmac('sha256', secret).update(`client-project:${id}:${key}`).digest('hex').slice(0, 32);
}
export const sharePath = (id: number, key: string): string => `/client/${id}-${sign(id, key)}`;

interface Shared { id: number; orgId: number; key: string; name: string; status: string; dueDate: string | null; client: { name: string; contactName: string | null } }

/** The project a /client/… address opens, or null: not ours, turned off, or the Clients page is off there. */
export async function readSharePath(db: Db, path: string, enabled: (orgId: number) => Promise<boolean> = isClientWorkEnabled): Promise<Shared | null> {
    const m = /\/client\/(\d{1,9})-([0-9a-f]{32})\/?$/.exec(path);
    if (!m) return null;
    const [p] = await db.select({
        id: workProjects.id, orgId: workProjects.organisationId, key: workProjects.shareKey, name: workProjects.name, status: workProjects.status, dueDate: workProjects.dueDate,
        client: { name: workClients.name, contactName: workClients.contactName },
    }).from(workProjects).innerJoin(workClients, eq(workClients.id, workProjects.clientId)).where(eq(workProjects.id, Number(m[1]))).limit(1);
    if (!p?.key || !timingSafeEqual(Buffer.from(sign(p.id, p.key)), Buffer.from(m[2]))) return null;
    return (await enabled(p.orgId)) ? p : null;
}

// ── The owner's side ──────────────────────────────────────────────────────────────

/** Turn the link on with these tasks and files, change which are shown, or turn it off. Gives the link while it is on. */
export async function saveShare(db: Db, orgId: number, b: Record<string, unknown>, access: AssistantAccess, base: string): Promise<{ url: string | null }> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    const views = b.on === true ? readViews(b.tasks) : [];
    const shown = b.on === true ? readShown(b.files) : [];
    for (const v of views) await reachableTask(db, orgId, v.id, access);
    return db.transaction(async (tx: Db) => {
        const [p] = await tx.select({ key: workProjects.shareKey }).from(workProjects).where(and(eq(workProjects.id, id), eq(workProjects.organisationId, orgId))).for('update');
        if (!p) throw new ClientWorkError(GONE, 404);
        const key = b.on === true ? p.key ?? randomBytes(16).toString('hex') : null;
        if (key !== p.key) await tx.update(workProjects).set({ shareKey: key, updatedAt: new Date() }).where(eq(workProjects.id, id));
        // A new link starts with nothing on it. What the client answered stays on the tasks.
        if (!key) await tx.update(workTasks).set({ clientView: null }).where(and(eq(workTasks.projectId, id), eq(workTasks.organisationId, orgId)));
        if (!key) await tx.update(workFiles).set({ clientSees: false }).where(and(eq(workFiles.projectId, id), eq(workFiles.organisationId, orgId)));
        for (const show of [true, false]) {
            const ids = shown.filter((f) => f.show === show).map((f) => f.id);
            if (ids.length) await tx.update(workFiles).set({ clientSees: show })
                .where(and(inArray(workFiles.id, ids), eq(workFiles.organisationId, orgId), eq(workFiles.projectId, id), eq(workFiles.status, 'ready')));
        }
        for (const view of ['see', 'approve', null] as const) {
            const ids = views.filter((v) => v.view === view).map((v) => v.id);
            // Only what changed, and only this project's: one moved elsewhere since the dialog opened is left alone.
            if (ids.length) await tx.update(workTasks).set({ clientView: view, updatedAt: new Date() })
                .where(and(inArray(workTasks.id, ids), eq(workTasks.organisationId, orgId), eq(workTasks.projectId, id), sql`${workTasks.clientView} IS DISTINCT FROM ${view}`));
        }
        return { url: key ? `${base.replace(/\/+$/, '')}${sharePath(id, key)}` : null };
    });
}

/** The link of a project that has one, and the finished tasks on its page: the Clients page itself only lists recent ones. */
export async function shareLink(db: Db, orgId: number, b: Record<string, unknown>, access: AssistantAccess, base: string): Promise<{ url: string | null; done: Array<{ id: number; title: string; status: string; clientView: string }> }> {
    const id = cleanId(b.id);
    const [p] = id ? await db.select({ key: workProjects.shareKey }).from(workProjects).where(and(eq(workProjects.id, id), eq(workProjects.organisationId, orgId))).limit(1) : [];
    if (!id || !p) throw new ClientWorkError(GONE, 404);
    const done = await db.select({ id: workTasks.id, title: workTasks.title, status: workTasks.status, clientView: workTasks.clientView, assistantId: assistantRecords.aiAssistantId })
        .from(workTasks).leftJoin(assistantRecords, eq(assistantRecords.id, workTasks.meetingRecordId))
        .where(and(eq(workTasks.projectId, id), eq(workTasks.organisationId, orgId), eq(workTasks.status, 'done'), isNotNull(workTasks.clientView))).orderBy(desc(workTasks.completedAt)).limit(MAX_TASKS);
    return {
        url: p.key ? `${base.replace(/\/+$/, '')}${sharePath(id, p.key)}` : null,
        done: done.filter((t: any) => t.assistantId === null || access === null || access.includes(t.assistantId)).map(({ assistantId: _a, ...t }: any) => t),
    };
}

/** A form sends line breaks its own way. */
const words = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();

// ── The client's side ─────────────────────────────────────────────────────────────

const onPage = (p: Shared) => and(eq(workFiles.projectId, p.id), eq(workFiles.organisationId, p.orgId), eq(workFiles.status, 'ready'), eq(workFiles.clientSees, true));

export async function loadClientPage(db: Db, p: Shared): Promise<ClientPage> {
    const [[org], tasks, files] = await Promise.all([
        db.select({ name: organisations.name, trading: workInvoiceSettings.businessName }).from(organisations)
            .leftJoin(workInvoiceSettings, eq(workInvoiceSettings.organisationId, organisations.id)).where(eq(organisations.id, p.orgId)).limit(1),
        db.select({
            id: workTasks.id, title: workTasks.title, status: workTasks.status, owedBy: workTasks.owedBy, waitingOn: workTasks.waitingOn, dueDate: workTasks.dueDate,
            clientView: workTasks.clientView, clientAnswer: workTasks.clientAnswer,
        }).from(workTasks).where(and(eq(workTasks.projectId, p.id), eq(workTasks.organisationId, p.orgId), isNotNull(workTasks.clientView), inArray(workTasks.status, ['open', 'done'])))
            // Open first ('open' > 'done'), by date; then what was finished last.
            .orderBy(desc(workTasks.status), sql`${workTasks.completedAt} DESC NULLS FIRST`, sql`${workTasks.dueDate} ASC NULLS LAST`, workTasks.id).limit(MAX_TASKS),
        db.select({ id: workFiles.id, name: workFiles.name, url: workFiles.url, sizeBytes: workFiles.sizeBytes }).from(workFiles).where(onPage(p)).orderBy(desc(workFiles.id)).limit(MAX_FILES),
    ]);
    return buildClientPage({ business: org?.trading || org?.name || 'the business', name: p.name, status: p.status, dueDate: p.dueDate, client: p.client }, tasks as SharedTask[], files);
}

/** A five-minute address for an uploaded file on this page. */
export async function openSharedFile(db: Db, p: Shared, fileId: unknown, store: Store = r2Store()): Promise<string> {
    const id = cleanId(fileId);
    const [f] = id ? await db.select({ id: workFiles.id }).from(workFiles).where(and(onPage(p), eq(workFiles.id, id), isNotNull(workFiles.r2Key))).limit(1) : [];
    if (!f) throw new ClientWorkError('That file is no longer on this page.', 404);
    return openFile(db, p.orgId, f.id, store);
}

/** Keep a client's answer and tell the owners. Approving finishes the task. A second press of the button changes nothing. */
export async function answerTask(db: Db, p: Shared, b: Record<string, unknown>): Promise<void> {
    const id = cleanId(b.task);
    const v = readAnswer(b);
    const answered = await db.transaction(async (tx: Db) => {
        // Turned off or answered at the same moment: the link and the task are read again under a lock.
        const [live] = await tx.select({ key: workProjects.shareKey }).from(workProjects).where(eq(workProjects.id, p.id)).for('share');
        const [t] = id && live?.key === p.key ? await tx.select({ title: workTasks.title, status: workTasks.status, view: workTasks.clientView, last: workTasks.clientAnswer }).from(workTasks)
            .where(and(eq(workTasks.id, id), eq(workTasks.projectId, p.id), eq(workTasks.organisationId, p.orgId))).for('update') : [];
        if (!t || t.view !== 'approve' || (t.status !== 'open' && t.status !== 'done')) throw new ClientWorkError('This is no longer waiting for your approval.', 409);
        const last = t.last as ClientAnswer | null;
        if (last && last.answer === v.answer && last.note === v.note && last.by === v.by && (t.status === 'done' || v.answer === 'changes')) return null;
        if (t.status === 'done') throw new ClientWorkError('This is already finished, so there’s nothing more to approve.', 409);
        // They must be approving the words they read.
        if (words(b.title) !== words(t.title)) throw new ClientWorkError('This has been changed since you opened the page. Please read it again before you answer.', 409);
        const answer: ClientAnswer = { ...v, at: new Date().toISOString(), title: t.title };
        // updatedAt also keeps a repeating task from being taken back when the one before it is un-ticked.
        await tx.update(workTasks).set({ clientAnswer: answer, updatedAt: new Date() }).where(eq(workTasks.id, id!));
        if (last?.answer === 'changes') await closeChangeRequests(tx, p.orgId, [id!]);
        if (v.answer === 'approved') await finishTask(tx, p.orgId, id!);
        return answer;
    });
    if (answered) await tellOwners(db, p, id!, answered).catch((err) => console.error('[client-share] owners not told', err));
}

async function tellOwners(db: Db, p: Shared, taskId: number, a: ClientAnswer): Promise<void> {
    const people = await db.select({ id: userOrganisations.userId }).from(userOrganisations)
        .where(and(eq(userOrganisations.organisationId, p.orgId), inArray(userOrganisations.role, ['owner', 'admin'])));
    const approved = a.answer === 'approved';
    // Two types: what needs doing and what is only news go to different tabs, by type.
    await createNotifications(db, approved ? 'client_project_answer' : 'client_change_requested', [...new Set<number>(people.map((u: any) => u.id))], {
        category: approved ? 'state_change' : 'suggested_action',
        context: { answer: {
            client: p.client.name, project: p.name, task: a.title,
            detail: [`${a.by} answered from the project’s client page.`, a.note ? `They wrote: ${a.note}` : '', approved ? 'The task is ticked off.' : 'The task is still open.'].filter(Boolean).join(' '),
        } },
        metadata: { organisationId: p.orgId, projectId: p.id, taskId },
    });
}
