// src/config/client-share.ts
// The client's private page for one project: which tasks and files are on it, under which heading, and what an answer may hold.
// Pure. src/utils/client-share.ts reads and saves; netlify/functions/client-project.ts draws the page.
//
// ⚠️ ClientPage is everything the client can learn. Never add a fee, hours, notes, a priority, an invoice, or who a
// task is waiting on: those are the business's own.

import { cleanText, ClientWorkError } from './client-work';

export const CLIENT_VIEWS = ['see', 'approve'] as const;
export type ClientView = typeof CLIENT_VIEWS[number];
export interface ClientAnswer { answer: 'approved' | 'changes'; by: string; note: string | null; at: string;
    /** The task's words when they answered: it can be renamed afterwards. */
    title: string }

export interface SharedTask { id: number; title: string; status: string; owedBy: string; waitingOn: string | null; dueDate: string | null; clientView: string | null; clientAnswer: ClientAnswer | null }
export interface PageTask { id: number; title: string; dueDate: string | null; answer: ClientAnswer | null }
export interface PageFile { id: number; name: string; url: string | null; sizeBytes: number | null }
export interface ClientPage {
    business: string; project: string; client: string; status: string; dueDate: string | null;
    approve: PageTask[]; needed: PageTask[]; doing: PageTask[]; done: PageTask[];
    files: PageFile[];
}

const norm = (s: string | null) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Is a task the business waits for waiting on this client, rather than on a printer or another supplier? */
export function waitsOnClient(waitingOn: string | null, client: { name: string; contactName: string | null }): boolean {
    const who = norm(waitingOn);
    const contact = norm(client.contactName);
    return !who || who === norm(client.name) || (!!contact && (who === contact || who === contact.split(' ')[0]));
}

export function buildClientPage(p: { business: string; name: string; status: string; dueDate: string | null; client: { name: string; contactName: string | null } }, tasks: readonly SharedTask[], files: readonly PageFile[] = []): ClientPage {
    const page: ClientPage = { business: p.business, project: p.name, client: p.client.name, status: p.status, dueDate: p.dueDate, approve: [], needed: [], doing: [], done: [], files: files.map(({ id, name, url, sizeBytes }) => ({ id, name, url, sizeBytes })) };
    for (const t of tasks) {
        if (!CLIENT_VIEWS.includes(t.clientView as ClientView)) continue;
        const row = { id: t.id, title: t.title, dueDate: t.dueDate, answer: t.clientAnswer };
        if (t.status === 'done') page.done.push(row);
        else if (t.status !== 'open') continue;
        else if (t.clientView === 'approve') page.approve.push(row);
        else if (t.owedBy === 'them' && waitsOnClient(t.waitingOn, p.client)) page.needed.push(row);
        // Waiting on somebody else is still work in progress to the client. Who it is isn't said.
        else page.doing.push(row);
    }
    return page;
}

/** What they sent: a name always, and what to change when that is the answer. */
export function readAnswer(b: Record<string, unknown>): Pick<ClientAnswer, 'answer' | 'by' | 'note'> {
    const answer = b.answer === 'approved' || b.answer === 'changes' ? b.answer : null;
    if (!answer) throw new ClientWorkError('Choose whether to approve this or ask for a change.');
    const by = cleanText(b.by, 80);
    if (!by) throw new ClientWorkError('Please add your name.');
    const note = cleanText(b.note, 1000);
    if (answer === 'changes' && !note) throw new ClientWorkError('Please say what you’d like changed.');
    return { answer, by, note };
}

/** The page's choice for each task, as the owner's dialog sends it: [{ id, view }], view blank for not shown. */
export function readViews(v: unknown): Array<{ id: number; view: ClientView | null }> {
    if (!Array.isArray(v) || v.length > 1000) throw new ClientWorkError('The tasks could not be read.');
    return v.map((t) => {
        const id = Number(t?.id);
        if (!Number.isInteger(id) || id <= 0 || !(t.view === '' || t.view === null || CLIENT_VIEWS.includes(t.view))) throw new ClientWorkError('The tasks could not be read.');
        return { id, view: t.view || null };
    });
}

/** And for each file: [{ id, show }]. */
export function readShown(v: unknown): Array<{ id: number; show: boolean }> {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 5000) throw new ClientWorkError('The files could not be read.');
    return v.map((f) => {
        const id = Number(f?.id);
        if (!Number.isInteger(id) || id <= 0 || typeof f.show !== 'boolean') throw new ClientWorkError('The files could not be read.');
        return { id, show: f.show };
    });
}
