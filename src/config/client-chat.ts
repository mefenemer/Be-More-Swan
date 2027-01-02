// src/config/client-chat.ts
// Running the Clients page by chat: the Business Mentor's two cards. Pure. What it is shown is client-chat-view.ts.
//
// client_work_proposal adds, changes and deletes. The model names items by number and sends only the fields that
// change; the card is rebuilt here from the rows, so it shows what is really saved. The user's click sends the same
// items to client-work.ts (action 'apply_chat'), which builds them again from the rows as they are then
// (src/utils/client-chat.ts) and saves them through the page's own saves.
//
// client_work_open opens the page on a tab or in one of its own boxes, and changes nothing. Whatever reaches a client
// (an invoice, a reminder) or holds bank details is done in that box, never by a card.

import { columnOf, DEFAULT_COLUMNS, DONE, readColumns, type BoardColumn } from './client-board';
import { readGoal } from './client-goal';
import { money2, readLines, totalsOf, type InvoiceLine } from './client-invoice';
import { readQuote, type QuoteRow } from './client-quote';
import { CLIENT_VIEWS } from './client-share';
import { REPEAT_WORDS, type Repeat } from './client-repeat';
import {
    ClientWorkError, MAX_NOTES, pounds, readClient, readInvoice, readProject, readTask,
    type ClientRow, type ClientWork, type InvoiceRow, type ProjectRow, type TaskRow,
} from './client-work';

export const CLIENT_CARD_TYPE = 'client_work_proposal';
/** Items on one card. */
export const MAX_CARD_ITEMS = 10;
/** Notes longer than this are cut short for the model, so it may add to them but not rewrite them. Shorter on a big page, which is sent every turn. */
export const notesShown = (w: Pick<ClientWork, 'clients' | 'projects' | 'tasks'>): number => ([...w.clients, ...w.projects, ...w.tasks].filter((x) => x.notes).length > 30 ? 120 : 600);

/** A row of its own, with an id. */
export type WorkKind = 'client' | 'project' | 'task' | 'invoice' | 'quote';
/** board = the task board's columns. work = one thing an assistant did, and its client. page = a project's private page for its client. goal = the monthly income goal. */
export type ItemKind = WorkKind | 'board' | 'goal' | 'work' | 'page';
type Body = Record<string, unknown>;

/** What a card needs besides the rows. */
export interface ChatContext {
    columns: readonly BoardColumn[];
    /** VAT registered, so an invoice line needs a rate. */
    vat: boolean;
    /** Quotes are turned on in Business Information. */
    quoting?: boolean;
    /** This month's income goal. */
    goalPence?: number | null;
    work: ReadonlyArray<{ key: string; assistantId: number; description: string; clientId: number | null }>;
}
const PLAIN: ChatContext = { columns: DEFAULT_COLUMNS, vat: false, work: [] };

/** One checked item: `fields` are the changes, `body` the whole row as the page's Save would send it. */
export interface ClientItem {
    op: 'add' | 'change' | 'delete'; kind: ItemKind; id: number | null; fields: Body; body: Body;
    /** For a task: tick it off, or put it back. */
    done?: boolean;
    /** For a task: its new column on the board. */
    column?: string;
    /** For an invoice sent from here: cancel it. */
    cancel?: boolean;
    title: string; head: string; lines: Array<{ label: string; to: string; from: string | null }>;
}
export interface ClientCard {
    type: typeof CLIENT_CARD_TYPE; summary: string;
    items: Array<Pick<ClientItem, 'op' | 'kind' | 'id' | 'fields' | 'title' | 'head' | 'lines'>>;
}

const LABELS: Record<WorkKind, Record<string, string>> = {
    client: { name: 'Name', contactName: 'Contact person', email: 'Email', billingAddress: 'Address', notes: 'Notes', status: 'Status' },
    project: { clientId: 'Client', name: 'Name', fee: 'Fee', hoursSpent: 'Hours spent', dueDate: 'Due', notes: 'Notes', status: 'Status' },
    task: { title: 'Task', owedBy: 'Whose', waitingOn: 'Waiting on', clientId: 'Client', projectId: 'Project', dueDate: 'Due', repeat: 'Repeats', priority: 'Priority', column: 'Column', notes: 'Notes', status: 'Status' },
    invoice: { clientId: 'Client', projectId: 'Project', lines: 'What it’s for', amount: 'Amount', reference: 'Invoice number', status: 'Status', sendOn: 'Send on', dueDate: 'Payment due', suppliedOn: 'Work done on', note: 'Note on the invoice' },
    quote: { clientId: 'Client', toName: 'For', toContact: 'Contact person', toEmail: 'Email', toAddress: 'Address', projectId: 'Adds to project', title: 'Quote', lines: 'What it’s for', validUntil: 'Lasts until', note: 'Notes on the quote' },
};
const WORDS: Record<string, string> = {
    me: 'Yours to do', them: 'Waiting on someone else', high: 'High', normal: 'Normal', low: 'Low', open: 'To do', done: 'Done',
    active: 'Active', past: 'Past client', on_hold: 'On hold', to_send: 'To send', sent: 'Sent', paid: 'Paid', cancelled: 'Cancelled',
};
const TITLE_KEY: Record<WorkKind, string> = { client: 'name', project: 'name', task: 'title', invoice: '', quote: 'title' };

const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** An invoice line as its form sends it. */
interface FormLine { description: string; quantity: number; price: string; vat?: number | 'exempt' }
const sayLines = (ls: readonly FormLine[]) => ls.map((l) => `${l.description}, ${l.quantity} × ${money2(Math.round(Number(l.price) * 100))}${l.vat === undefined ? '' : l.vat === 'exempt' ? ', no VAT' : ` + ${l.vat}% VAT`}`).join('; ');
/** Stored lines as the invoice form sends them. */
const formLines = (v: unknown): FormLine[] | null => (Array.isArray(v) && v.length ? (v as InvoiceLine[]).map((l) => ({ description: l.description, quantity: l.quantity, price: String(l.unitPence / 100), ...(l.vat === undefined ? {} : { vat: l.vat ?? 'exempt' }) })) : null);
const fromPence = (p: number | null) => (p === null ? null : String(p / 100));

/** A row as the page's form sends it. */
function bodyOf(kind: WorkKind, row: ClientRow | ProjectRow | TaskRow | InvoiceRow | QuoteRow, ctx: ChatContext): Body {
    if (kind === 'client') { const r = row as ClientRow; return { name: r.name, contactName: r.contactName, email: r.email, billingAddress: r.billingAddress ?? null, notes: r.notes, status: r.status }; }
    if (kind === 'project') { const r = row as ProjectRow; return { clientId: r.clientId, name: r.name, fee: fromPence(r.feePence), hoursSpent: r.hoursSpent, dueDate: r.dueDate, notes: r.notes ?? null, status: r.status }; }
    if (kind === 'task') { const r = row as TaskRow; return { title: r.title, owedBy: r.owedBy, waitingOn: r.waitingOn, clientId: r.clientId, projectId: r.projectId, dueDate: r.dueDate, repeat: r.repeat ?? null, priority: r.priority, column: columnOf(r, ctx.columns), notes: r.notes ?? null, status: r.status }; }
    if (kind === 'quote') { const r = row as QuoteRow; return { clientId: r.clientId, toName: r.toName, toContact: r.toContact, toEmail: r.toEmail, toAddress: r.toAddress, projectId: r.projectId, title: r.title, lines: formLines(r.lines), validUntil: r.validUntil, note: r.note }; }
    const r = row as InvoiceRow;
    return { clientId: r.clientId, projectId: r.projectId, amount: fromPence(r.amountPence), reference: r.reference, status: r.status, sendOn: r.sendOn, dueDate: r.dueDate, suppliedOn: r.suppliedOn ?? null, note: r.note ?? null, lines: formLines(r.lines) };
}

/** What the page's own rules make of a body, back in the form's words, so old and new compare alike. */
function checked(kind: WorkKind, body: Body, ctx: ChatContext): Body {
    if (kind === 'client') return { ...readClient(body) };
    if (kind === 'project') { const { feePence, ...v } = readProject(body); return { ...v, fee: fromPence(feePence) }; }
    if (kind === 'task') {
        const status = body.status ?? 'open';
        if (status !== 'open' && status !== 'done') throw new ClientWorkError('That option isn’t one of the choices.');
        const named = typeof body.column === 'string' ? body.column.trim().toLowerCase() : '';
        const column = named ? ctx.columns.find((c) => c.id === body.column || c.name.toLowerCase() === named)?.id : null;
        if (column === undefined) throw new ClientWorkError('That column isn’t on the board.');
        return { ...readTask(body), status, column };
    }
    if (kind === 'quote') { const { amountPence: _a, lines, ...v } = readQuote(body, ctx.vat); return { ...v, lines: formLines(lines) }; }
    const lines = body.lines ? readLines(body.lines, ctx.vat) : null;
    const { amountPence, ...v } = readInvoice(lines ? { ...body, amount: totalsOf(lines).totalPence / 100 } : body);
    return { ...v, amount: fromPence(amountPence), lines: formLines(lines) };
}

const CANT_CHANGE = 'This invoice has already been sent, so it can’t be changed. Cancel it and make a new one.';
const some = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
type Line = ClientItem['lines'][number];
const line = (label: string, to: string, from: string | null = null): Line => ({ label, to, from });

/** An invoice as its lines name it: "£900 · INV-4". */
const invoiceTitle = (i: InvoiceRow) => [pounds(i.amountPence), i.reference].filter(Boolean).join(' · ');

function deletion(kind: ItemKind, row: ClientRow & ProjectRow & TaskRow & InvoiceRow, work: ClientWork): ClientItem {
    const lines: Line[] = [];
    if (kind === 'client') {
        if (work.invoices.some((i) => i.clientId === row.id && i.issued)) throw new ClientWorkError('You have sent this client an invoice from here, and it needs keeping for your records. I can change their status to Past client instead.');
        if (work.quotes?.some((q) => q.clientId === row.id && q.status === 'accepted')) throw new ClientWorkError('This client accepted a quote, and it needs keeping for your records. I can change their status to Past client instead.');
        const has = [[work.projects, 'project'], [work.tasks, 'task'], [work.quotes ?? [], 'quote'], [work.invoices, 'invoice']] as const;
        const now = has.map(([rows, what]) => [(rows as ReadonlyArray<{ clientId: number | null }>).filter((r) => r.clientId === row.id).length, what] as const).filter(([n]) => n).map(([n, what]) => some(n, what));
        lines.push(line('Also deleted', `all their projects, tasks, quotes and invoices${now.length ? ` (${now.join(', ')} that you can see)` : ''}`));
    } else if (kind === 'project') {
        lines.push(line('Kept', 'its tasks, quotes and invoices stay with the client'));
        if (row.shared) lines.push(line('Client’s page', 'the client’s private link stops working'));
    } else if (kind === 'task' && row.repeat) lines.push(line('Repeats', 'it stops repeating', REPEAT_WORDS[row.repeat as Repeat]));
    else if (kind === 'invoice' && row.issued) throw new ClientWorkError('This invoice has been sent, so it needs keeping for your records. I can cancel it instead.');
    else if (kind === 'quote') {
        if ((row.status as string) === 'accepted') throw new ClientWorkError('That quote was accepted, so it needs keeping for your records.');
        if (['sent', 'changes'].includes(row.status as string)) throw new ClientWorkError('That quote is waiting for an answer. Withdraw it on the Quotes & invoices tab first, then it can be deleted.');
        if (row.reference) lines.push(line('Its link', 'stops working'));
    }
    const title = kind === 'invoice' ? invoiceTitle(row) : kind === 'task' || kind === 'quote' ? row.title : row.name;
    return { op: 'delete', kind, id: row.id, fields: {}, body: { kind, id: row.id }, title, head: `Delete ${kind}: ${title}`, lines };
}

/** The board's columns, as the whole list in order: a name, or { id, name } to rename one. */
function boardItem(fields: Body, ctx: ChatContext): ClientItem {
    const now = ctx.columns;
    const sent = Array.isArray(fields.columns) ? fields.columns.map((c) => (typeof c === 'string' ? { id: now.find((x) => x.name.toLowerCase() === c.trim().toLowerCase())?.id, name: c } : c)) : null;
    const columns = readColumns(sent, now, () => '').map(({ id, name }) => (id ? { id, name } : { name }) as BoardColumn);
    if (JSON.stringify(columns) === JSON.stringify(now.map(({ id, name }) => ({ id, name })))) throw new ClientWorkError('The board already has those columns.');
    const gone = now.filter((c) => !columns.some((x) => x.id === c.id));
    const list = (cs: readonly BoardColumn[]) => cs.map((c) => c.name).join(', ');
    return {
        op: 'change', kind: 'board', id: null, fields: { columns }, body: { columns }, title: 'Task board', head: 'Change the task board’s columns',
        lines: [line('Columns', list(columns), list(now)), ...(gone.length ? [line('Removed', `${list(gone)}. Any tasks there go back to the start of the board`)] : [])],
    };
}

/** The monthly income goal, from this month on. */
function goalItem(fields: Body, now: number | null): ClientItem {
    if (fields.amount === undefined) throw new ClientWorkError('It didn’t say what the goal should be.');
    const pence = readGoal(fields.amount);
    if (pence === now) throw new ClientWorkError(now ? 'That’s already the goal.' : 'There’s no income goal to remove.');
    const body = { amount: fromPence(pence) };
    return {
        op: 'change', kind: 'goal', id: null, fields: body, body, title: 'Monthly income goal', head: `${pence === null ? 'Remove' : now ? 'Change' : 'Set'} the monthly income goal`,
        lines: [line('Goal', pence === null ? 'None' : `${pounds(pence)} a month`, now ? pounds(now) : null), line('From', 'this month. Earlier months keep the goal they had')],
    };
}

const VIEW_WORDS: Record<string, string> = { see: 'Client can see', approve: 'Client can approve', hide: 'Taken off the page' };

/** A project's private page for its client: on or off, and only the tasks named here change. */
function pageItem(p: ProjectRow, fields: Body, work: ClientWork): ClientItem {
    const head = `Client’s page for ${p.name}`;
    const base = { op: 'change' as const, kind: 'page' as const, id: p.id, title: p.name, head };
    if (fields.on === false) {
        if (!p.shared) throw new ClientWorkError('That project has no client page to turn off.');
        return { ...base, fields: { on: false }, body: { id: p.id, on: false }, lines: [line('Link', 'turned off for good. A new one can be made later, starting with no tasks or files on it')] };
    }
    const tasks = (Array.isArray(fields.tasks) ? fields.tasks : []).map((x) => {
        const v = (x && typeof x === 'object' ? x : {}) as Body;
        const t = work.tasks.find((r) => r.id === Number(v.id) && r.projectId === p.id);
        if (!t) throw new ClientWorkError('A client’s page can only show tasks that are on that project.');
        if (v.view !== 'hide' && !(CLIENT_VIEWS as readonly unknown[]).includes(v.view)) throw new ClientWorkError('Say whether the client can see each task or approve it.');
        if (v.view === 'approve' && t.status === 'done' && t.clientView !== 'approve') throw new ClientWorkError('That task is finished, so there’s nothing for the client to approve. They can be shown it instead.');
        return { t, view: v.view as string };
    }).filter(({ t, view }) => (t.clientView ?? 'hide') !== view);
    if (new Set(tasks.map(({ t }) => t.id)).size !== tasks.length) throw new ClientWorkError('The same task was on the card twice.');
    if (p.shared && !tasks.length) throw new ClientWorkError('The client’s page already shows that.');
    return {
        ...base, fields: { on: true, tasks: tasks.map(({ t, view }) => ({ id: t.id, view })) },
        body: { id: p.id, on: true, tasks: tasks.map(({ t, view }) => ({ id: t.id, view: view === 'hide' ? '' : view })) },
        // Every title the client will newly see is named: some are the user's private words.
        lines: [...(p.shared ? [] : [line('Link', 'a private link is made. Nothing is sent: you copy it and pass it on')]),
            ...tasks.map(({ t, view }) => line(VIEW_WORDS[view], t.title, t.clientView ? VIEW_WORDS[t.clientView] : null))],
    };
}

/**
 * Check what the model (or the browser, on the click) asked for against the rows, in order. A client added
 * earlier on the same card is clientId "new", and a project projectId "new". Throws ClientWorkError, said as the page says it.
 */
export function buildClientItems(raw: unknown, work: ClientWork, ctx: ChatContext = PLAIN): ClientItem[] {
    const list = Array.isArray(raw) ? raw : [];
    if (!list.length) throw new ClientWorkError('It didn’t say what to change.');
    if (list.length > MAX_CARD_ITEMS) throw new ClientWorkError(`One card holds up to ${MAX_CARD_ITEMS} items. Ask for the rest after saving these.`);
    let newClient: string | null = null;
    const newProjects: Array<{ name: string; clientId: unknown }> = [];
    const seen = new Set<string>();
    const once = (key: string, what: string) => {
        if (seen.has(key)) throw new ClientWorkError(`The same ${what} was on the card twice.`);
        seen.add(key);
    };

    return list.map((entry) => {
        const e = (entry && typeof entry === 'object' ? entry : {}) as Body;
        const asked = (e.fields && typeof e.fields === 'object' ? e.fields : {}) as Body;
        if (e.kind === 'board' && e.op === 'change') { once('board', 'board'); return boardItem(asked, ctx); }
        if (e.kind === 'goal' && e.op === 'change') { once('goal', 'goal'); return goalItem(asked, ctx.goalPence ?? null); }
        if (e.kind === 'page' && e.op === 'change') {
            const p = work.projects.find((x) => x.id === Number(e.id));
            if (!p) throw new ClientWorkError('That project could not be found. It may have been deleted.', 404);
            once(`page:${p.id}`, 'client page');
            return pageItem(p, asked, work);
        }
        if (e.kind === 'work' && e.op === 'change') {
            const w = ctx.work.find((x) => x.key === asked.key);
            if (!w) throw new ClientWorkError('That piece of work could not be found. It may be too old to link now.', 404);
            once(`work:${w.key}`, 'piece of work');
            const isNew = asked.clientId === 'new';
            if (isNew && !newClient) throw new ClientWorkError('Add the client first.');
            const to = asked.clientId === null || asked.clientId === undefined ? null : work.clients.find((c) => c.id === Number(asked.clientId));
            if (to === undefined && !isNew) throw new ClientWorkError('That client could not be found.', 404);
            const clientId = isNew ? 'new' : to?.id ?? null;
            if (clientId === w.clientId) throw new ClientWorkError(clientId ? 'That work is already linked to them.' : 'That work isn’t linked to a client.');
            const from = work.clients.find((c) => c.id === w.clientId)?.name ?? null;
            return {
                op: 'change', kind: 'work', id: null, fields: { key: w.key, clientId }, body: { key: w.key, assistantId: w.assistantId, clientId }, title: w.description,
                head: `${clientId ? 'Link' : 'Unlink'} work: ${w.description}`, lines: [line('Client', isNew ? newClient! : to?.name ?? 'None', from)],
            };
        }
        const kind = e.kind as WorkKind;
        const op = e.op as ClientItem['op'];
        if (typeof kind !== 'string' || !Object.hasOwn(LABELS, kind) || !['add', 'change', 'delete'].includes(op)) throw new ClientWorkError('It didn’t say what to change.');
        const fields: Body = Object.fromEntries(Object.keys(LABELS[kind]).filter((k) => asked[k] !== undefined).map((k) => [k, asked[k]]));

        const rows = { client: work.clients, project: work.projects, task: work.tasks, invoice: work.invoices, quote: work.quotes ?? [] }[kind] as Array<{ id: number }>;
        const row = op === 'add' ? undefined : rows.find((r) => r.id === Number(e.id));
        if (op !== 'add') {
            if (!row) throw new ClientWorkError(`That ${kind} could not be found. It may have been deleted.`, 404);
            once(`${kind}:${row.id}`, kind);
        }
        if (kind === 'quote' && op !== 'delete' && !ctx.quoting) throw new ClientWorkError('Quotes are switched off. Turn them on in Business Information ▸ Quotes.');
        if (kind === 'quote' && op === 'change' && (row as unknown as QuoteRow).status !== 'draft') throw new ClientWorkError('That quote has been sent. Open it and choose “Change and send again” first.', 409);
        if (op === 'delete') return deletion(kind, row as never, work);

        const inv = kind === 'invoice' ? row as InvoiceRow | undefined : undefined;
        if (fields.status === 'cancelled' && kind === 'invoice') {
            if (!inv?.issued) throw new ClientWorkError('That invoice was never sent from here, so it can be deleted instead.');
            if (inv.status !== 'sent') throw new ClientWorkError('Only an unpaid invoice can be cancelled.');
            // It may close a card payment page at Stripe, which can't be undone with the rest of a card.
            if (list.length > 1) throw new ClientWorkError('Cancelling an invoice needs a card of its own.');
            const title = invoiceTitle(inv);
            return {
                op, kind, id: inv.id, fields: { status: 'cancelled' }, body: { id: inv.id }, cancel: true, title, head: `Cancel invoice: ${title}`,
                lines: [line('Status', 'Cancelled, for good. It stays in your records and its number isn’t used again', WORDS[inv.status]), line('Your client', 'isn’t told, so let them know if they’ve had it')],
            };
        }
        const stored = row ? bodyOf(kind, row as never, ctx) : {};
        // A quote can't be read without its lines, and its row is already in the form's words.
        const before: Body = row && kind === 'quote' ? stored : row ? { ...checked(kind, { ...stored, lines: null }, ctx), ...(inv ? { lines: stored.lines } : {}) } : {};

        if (kind !== 'invoice' && kind !== 'quote') {
            const old = typeof before.notes === 'string' ? before.notes : '';
            if (typeof asked.addNote === 'string' && asked.addNote.trim()) fields.notes = old ? `${old}\n${asked.addNote.trim()}` : asked.addNote;
            if (typeof fields.notes === 'string' && [...fields.notes].length > MAX_NOTES) throw new ClientWorkError('There isn’t room for that in the notes.');
            // It was only shown the start of them.
            if (fields.notes !== undefined && old.length > notesShown(work) && !String(fields.notes ?? '').startsWith(old)) throw new ClientWorkError('Those notes are too long for me to rewrite safely. I can add to them, or you can edit them on the page.');
        }
        if (kind === 'invoice' && !fields.lines) {
            delete fields.lines;
            if (inv && stored.lines && fields.amount !== undefined) throw new ClientWorkError('This invoice’s amount comes from its lines, so tell me what the lines should be.');
        }

        const onNewProject = fields.projectId === 'new';
        if (onNewProject) {
            if (newProjects.length !== 1) throw new ClientWorkError(newProjects.length ? 'Add one new project at a time when something belongs to it.' : 'Add the project first.');
            if (fields.clientId !== undefined && String(fields.clientId) !== String(newProjects[0].clientId)) throw new ClientWorkError('That project belongs to a different client.');
            fields.clientId = newProjects[0].clientId;
        }
        const usesNew = fields.clientId === 'new';
        if (usesNew && !newClient) throw new ClientWorkError('Add the client first.');
        const projectOf = (id: unknown) => work.projects.find((p) => p.id === Number(id));
        if ((kind === 'task' || kind === 'invoice' || kind === 'quote') && !onNewProject) {
            // A project decides its client, and a new client has only the projects on this card.
            if (fields.projectId && !projectOf(fields.projectId)) throw new ClientWorkError('That project could not be found.', 404);
            if (fields.projectId && fields.clientId === undefined) fields.clientId = projectOf(fields.projectId)!.clientId;
            else if (fields.clientId !== undefined && fields.projectId === undefined && before.projectId
                && (usesNew || projectOf(before.projectId)?.clientId !== Number(fields.clientId))) fields.projectId = null;
            if (fields.projectId && (usesNew || projectOf(fields.projectId)!.clientId !== Number(fields.clientId))) throw new ClientWorkError('That project belongs to a different client.');
        }
        if (!usesNew && fields.clientId && !work.clients.some((c) => c.id === Number(fields.clientId))) throw new ClientWorkError('That client could not be found.', 404);

        // Moving into Done is finishing it, and out of Done is opening it again.
        let column: string | undefined;
        if (kind === 'task' && fields.column) {
            column = checked('task', { title: 'x', column: fields.column }, ctx).column as string;
            if (column === DONE) { fields.status = 'done'; column = undefined; } else if (fields.status === 'done') column = undefined;
            else fields.status = 'open';
        }
        delete fields.column;
        if (kind === 'task' && fields.repeat && row && (row as TaskRow).status === 'done') throw new ClientWorkError('That task is finished. Open it again first, then make it repeat.');

        const merged = { ...before, ...fields, ...(kind === 'invoice' ? { lines: fields.lines ?? null } : {}), ...(kind === 'task' ? { column: column ?? before.column } : {}) };
        // "new" stands in for an id the page's rules would refuse; 1 only passes that check.
        const after = checked(kind, { ...merged, ...(usesNew ? { clientId: 1 } : {}), ...(onNewProject ? { projectId: 1 } : {}) }, ctx);
        if (usesNew) after.clientId = 'new';
        if (onNewProject) after.projectId = 'new';
        if (kind === 'invoice' && !fields.lines) after.lines = before.lines;

        const say = (k: string, v: unknown, added: string | null): string | null => {
            if (v === null || v === undefined || v === '') return null;
            if (k === 'clientId') return v === 'new' ? added : work.clients.find((c) => c.id === Number(v))?.name ?? null;
            if (k === 'projectId') return v === 'new' ? newProjects[0].name : projectOf(v)?.name ?? null;
            if (k === 'fee' || k === 'amount') return pounds(Math.round(Number(v) * 100));
            if (k === 'dueDate' || k === 'validUntil' || k === 'sendOn' || k === 'suppliedOn') return longDay(String(v));
            if (k === 'status' || k === 'owedBy' || k === 'priority') return WORDS[String(v)] ?? String(v);
            if (k === 'repeat') return REPEAT_WORDS[v as Repeat];
            if (k === 'column') return ctx.columns.find((c) => c.id === v)?.name ?? null;
            if (k === 'lines') return sayLines(v as FormLine[]);
            return String(v);
        };
        const same = (v: unknown) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
        const quiet = (k: string) => !row && ((k === 'status' && ['active', 'open'].includes(String(after[k]))) || (k === 'priority' && after[k] === 'normal') || (k === 'owedBy' && after[k] === 'me'));
        const changed = Object.keys(LABELS[kind]).filter((k) => (k !== 'column' || column) && same(after[k]) !== same(before[k]));
        if (!changed.length) throw new ClientWorkError(row ? `That ${kind} already says that.` : 'There was nothing to add.');
        if (inv?.issued && (changed.some((k) => k !== 'status') || after.status === 'to_send')) throw new ClientWorkError(CANT_CHANGE, 409);
        const titleKey = TITLE_KEY[kind];
        const name = titleKey ? String((row ? before : after)[titleKey])
            : [say('amount', (row ? before : after).amount, null), (row ? before : after).reference].filter(Boolean).join(' · ');
        const oldNotes = String(before.notes ?? '');
        const lines = changed.filter((k) => !quiet(k) && (row || (k !== titleKey && !(kind === 'invoice' && (k === 'amount' || k === 'reference')))))
            .map((k) => (k === 'notes' && oldNotes && String(after.notes ?? '').startsWith(`${oldNotes}\n`) ? line('Added to the notes', String(after.notes).slice(oldNotes.length + 1))
                : line(LABELS[kind][k], say(k, after[k], newClient) ?? 'None', row ? say(k, before[k], null) : null)));

        if (kind === 'quote' && changed.includes('lines')) {
            const total = (v: unknown) => money2(totalsOf(readLines(v, ctx.vat)!).totalPence);
            lines.push(line('Total', `${total(after.lines)}${ctx.vat ? ' including VAT' : ''}`, row ? money2((row as unknown as QuoteRow).amountPence) : null));
        }
        if (kind === 'client' && !row) {
            if (newClient) throw new ClientWorkError('Add one new client at a time.');
            newClient = String(after.name);
        }
        if (kind === 'project' && !row) newProjects.push({ name: String(after.name), clientId: after.clientId });
        const clean = Object.fromEntries(changed.map((k) => [k, after[k] ?? null]));
        // Sent only when they change: an invoice's lines decide its amount.
        if (kind === 'invoice' && !changed.includes('lines')) delete after.lines;
        return {
            op, kind, id: row ? row.id : null, fields: clean, body: after, title: name, head: `${row ? 'Change' : 'Add'} ${kind}: ${name}`, lines,
            ...(kind === 'task' && changed.includes('status') ? { done: after.status === 'done' } : {}),
            ...(column && changed.includes('column') ? { column } : {}),
        };
    });
}

/** The model's card, rebuilt from the rows; null when it isn't one; { error } when it can't be saved as asked. */
export function clientCardFrom(ui: unknown, work: ClientWork, ctx: ChatContext = PLAIN): ClientCard | { error: string } | null {
    const u = ui as Body | null;
    if (!u || typeof u !== 'object' || u.type !== CLIENT_CARD_TYPE) return null;
    try {
        const items = buildClientItems(u.items, work, ctx);
        return {
            type: CLIENT_CARD_TYPE, summary: typeof u.summary === 'string' ? u.summary.trim().slice(0, 300) : '',
            items: items.map(({ op, kind, id, fields, title, head, lines }) => ({ op, kind, id, fields, title, head, lines })),
        };
    } catch (err) {
        if (err instanceof ClientWorkError) return { error: err.message };
        throw err;
    }
}

// ── Opening the page ──────────────────────────────────────────────────────────────

export const CLIENT_OPEN_TYPE = 'client_work_open';
/** Each place, its words on the button, and the kind of row it needs. clients.js openAt does the opening. */
export const OPEN_PLACES: Record<string, { label: string; row?: WorkKind }> = {
    today: { label: 'Open Today' }, tasks: { label: 'Open Tasks' }, clients: { label: 'Open Clients' }, projects: { label: 'Open Projects' }, invoices: { label: 'Open Invoices' },
    assistants: { label: 'Open Assistants' }, reports: { label: 'Open Reports' }, advice: { label: 'Open Advice' },
    client: { label: 'Open this client', row: 'client' }, project: { label: 'Open this project', row: 'project' }, task: { label: 'Open this task', row: 'task' }, invoice: { label: 'Open this invoice', row: 'invoice' },
    send_invoice: { label: 'Review and send', row: 'invoice' }, send_reminder: { label: 'Review the reminder', row: 'invoice' },
    quote: { label: 'Open this quote', row: 'quote' }, send_quote: { label: 'Review and send', row: 'quote' }, send_quote_reminder: { label: 'Review the follow-up', row: 'quote' },
    client_page: { label: 'Open the client’s page settings', row: 'project' }, invoice_details: { label: 'Open invoice details' },
};
export interface OpenCard { type: typeof CLIENT_OPEN_TYPE; summary: string; place: string; id: number | null; title: string | null; label: string }

export function clientOpenFrom(ui: unknown, work: ClientWork): OpenCard | { error: string } | null {
    const u = ui as Body | null;
    if (!u || typeof u !== 'object' || u.type !== CLIENT_OPEN_TYPE) return null;
    const place = Object.hasOwn(OPEN_PLACES, String(u.place)) ? OPEN_PLACES[String(u.place)] : null;
    if (!place) return { error: 'I couldn’t tell which part of the page to open.' };
    let title: string | null = null;
    if (place.row) {
        const rows = { client: work.clients, project: work.projects, task: work.tasks, invoice: work.invoices, quote: work.quotes ?? [] }[place.row] as unknown as Array<ClientRow & TaskRow & InvoiceRow>;
        const row = rows.find((r) => r.id === Number(u.id));
        if (!row) return { error: `That ${place.row} could not be found.` };
        if (u.place === 'send_invoice' && row.status !== 'to_send') return { error: 'That invoice has already been sent.' };
        if (u.place === 'send_reminder' && row.status !== 'sent') return { error: 'A reminder is only for an invoice that is sent and unpaid.' };
        if (u.place === 'send_quote' && (row.status as string) !== 'draft') return { error: 'That quote has already been sent.' };
        if (u.place === 'send_quote_reminder' && row.status !== 'sent') return { error: 'A follow-up is only for a quote that is waiting for an answer.' };
        title = place.row === 'invoice' ? [invoiceTitle(row), work.clients.find((c) => c.id === row.clientId)?.name].filter(Boolean).join(' · ')  : place.row === 'task' || place.row === 'quote' ? row.title : row.name;
    }
    return { type: CLIENT_OPEN_TYPE, summary: typeof u.summary === 'string' ? u.summary.trim().slice(0, 300) : '', place: String(u.place), id: place.row ? Number(u.id) : null, title, label: place.label };
}
