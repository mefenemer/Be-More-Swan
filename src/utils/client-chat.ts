// src/utils/client-chat.ts
// The Clients page in the Business Mentor's chat: what a turn is shown (src/config/client-chat-view.ts), and the click
// on its card (src/config/client-chat.ts). On the click each item is built again from the rows as they are now, then
// saved through the page's own saves. All of the card, or none of it.

import { buildClientItems, type ChatContext, type WorkKind } from '../config/client-chat';
import type { ClientPageView } from '../config/client-chat-view';
import { goalFor } from '../config/client-goal';
import { addMonths } from '../config/client-report';
import { ukToday } from '../config/client-work';
import type { AssistantAccess } from './assistant-access';
import { loadBoard, moveTask, saveBoard } from './client-board';
import { loadGoals, saveGoal } from './client-goal';
import { cancelInvoice, loadInvoiceSettings } from './client-invoice';
import { linkWork, loadWork } from './client-items';
import { loadReport } from './client-report';
import { saveShare } from './client-share';
import { deleteItem, loadClientWork, loadEmailToday, saveClient, saveInvoice, saveProject, saveTask, setTaskDone } from './client-work';
import { loadMentorJobs } from './mentor-jobs';
import { loadQuoteSettings, saveQuote } from './client-quote';
import { connectAccountFor } from './site-shop';

type Db = any;
const SAVE: Record<WorkKind, (db: Db, orgId: number, body: Record<string, unknown>, access: AssistantAccess) => Promise<number>> = {
    client: saveClient, project: saveProject, task: saveTask, invoice: saveInvoice, quote: saveQuote,
};

/** The page for one chat turn, for the person chatting. An extra that can't be read is left out, never the rows. */
export async function loadClientPageForChat(db: Db, orgId: number, userId: number, access: AssistantAccess, today = ukToday()): Promise<ClientPageView> {
    const extra = <T>(what: string, p: Promise<T>, none: T) => p.catch((err): T => { console.error(`[client-chat] ${what} unreadable (non-fatal)`, err instanceof Error ? err.message : err); return none; });
    const month = today.slice(0, 7);
    const [rows, columns, settings, goals, quotes] = await Promise.all([loadClientWork(db, orgId, access), loadBoard(db, orgId), loadInvoiceSettings(db, orgId), loadGoals(db, orgId), loadQuoteSettings(db, orgId)]);
    const base = { rows, columns, goalPence: goalFor(goals, month), vat: !!settings?.vatNumber, quoting: quotes.enabled };
    // Nothing on the page yet, so there is nothing to report on or link.
    if (!rows.clients.length) return { ...base, work: [], invoicing: { ready: !!settings, card: false }, reports: [], advice: null, emails: null };
    const [made, reports, jobs, email, stripe] = await Promise.all([
        extra('assistants\' work', loadWork(db, orgId, access), { items: [], unread: [] }),
        extra('reports', Promise.all([month, addMonths(month, -1)].map((m) => loadReport(db, orgId, access, m, today))), null),
        extra('advice', loadMentorJobs(db, orgId, 'client_advice', 5), []),
        extra('email', loadEmailToday(db, orgId, userId, false), { state: 'off' as const }),
        extra('card payments', connectAccountFor(db, orgId), null),
    ]);
    const advice = (jobs ?? []).find((j) => j.status === 'done');
    return {
        ...base, work: made.items, reports, invoicing: { ready: !!settings, card: !!settings?.cardPayments && !!stripe?.chargesEnabled },
        advice: advice?.result ? { ...(advice.result as any), date: advice.finishedAt } : null, emails: email.state === 'ok' ? email.total ?? 0 : null,
    };
}

export async function applyClientCard(db: Db, orgId: number, body: Record<string, unknown>, access: AssistantAccess = null, deps = { loadWork, linkWork, cancelInvoice }): Promise<void> {
    const sent = Array.isArray(body.items) ? body.items : [];
    const build = async (d: Db) => {
        // Read only when something on the card needs it: it asks every assistant.
        const needsWork = sent.some((i) => i?.kind === 'work');
        const goalPence = goalFor(await loadGoals(d, orgId), ukToday().slice(0, 7));
        const [rows, columns, settings, work] = [await loadClientWork(d, orgId, access), await loadBoard(d, orgId), await loadInvoiceSettings(d, orgId), needsWork ? (await deps.loadWork(d, orgId, access)).items : []];
        const quoting = (await loadQuoteSettings(d, orgId)).enabled;
        return buildClientItems(body.items, rows, { columns, quoting, vat: !!settings?.vatNumber, goalPence, work } satisfies ChatContext);
    };
    // On its own, outside the card's transaction: it may find the client has just paid, and that must be kept.
    if (sent.length === 1 && sent[0]?.fields?.status === 'cancelled') {
        const [i] = await build(db);
        if (i.cancel) return deps.cancelInvoice(db, orgId, { id: i.id });
    }
    await db.transaction(async (tx: Db) => {
        const items = await build(tx);
        let newClientId: number | null = null;
        let newProjectId: number | null = null;
        for (const i of items) {
            const own = { ...i.body, ...(i.body.clientId === 'new' ? { clientId: newClientId } : {}), ...(i.body.projectId === 'new' ? { projectId: newProjectId } : {}) };
            if (i.op === 'delete') { await deleteItem(tx, orgId, own, access); continue; }
            if (i.kind === 'board') { await saveBoard(tx, orgId, own); continue; }
            if (i.kind === 'goal') { await saveGoal(tx, orgId, own); continue; }
            if (i.kind === 'work') { await deps.linkWork(tx, orgId, own, access); continue; }
            // The link itself is shown on the page, so its address isn't needed here.
            if (i.kind === 'page') { await saveShare(tx, orgId, own, access, ''); continue; }
            const id: number = await SAVE[i.kind](tx, orgId, { ...own, id: i.id }, access);
            if (i.kind === 'client' && i.op === 'add') newClientId = id;
            if (i.kind === 'project' && i.op === 'add') newProjectId = id;
            // A new column also opens a finished task again.
            if (i.column) await moveTask(tx, orgId, { id, column: i.column }, access);
            else if (i.done !== undefined && (i.done || i.op === 'change')) await setTaskDone(tx, orgId, { id, done: i.done }, access);
        }
    });
}
