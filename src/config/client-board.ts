// src/config/client-board.ts
// The task board's columns (Clients page, Tasks tab): what a workspace may set, and which column a task is in.
// Pure. src/utils/client-board.ts saves. clients.js places cards with the same rule as columnOf.

import { cleanText, ClientWorkError } from './client-work';

export interface BoardColumn { id: string; name: string }

/** Finished tasks' column. Always there and always last; it can be renamed. */
export const DONE = 'done';
/** Where a task someone else owes goes until it is moved, if the workspace has kept this column. */
export const WAITING = 'waiting';
export const DEFAULT_COLUMNS: readonly BoardColumn[] = [
    { id: 'todo', name: 'To do' }, { id: 'doing', name: 'In progress' }, { id: WAITING, name: 'Waiting on others' }, { id: DONE, name: 'Done' },
];
export const MAX_COLUMNS = 10;
export const MAX_COLUMN_NAME = 40;

/** The columns as sent by the page. A known id keeps its tasks; anything else is a new column with an id of its own. */
export function readColumns(raw: unknown, now: readonly BoardColumn[], newId: () => string): BoardColumn[] {
    if (!Array.isArray(raw)) throw new ClientWorkError('The columns could not be read.');
    if (raw.length > MAX_COLUMNS) throw new ClientWorkError(`A board can have up to ${MAX_COLUMNS} columns.`);
    const known = new Set(now.map((c) => c.id));
    const names = new Set<string>();
    const out = raw.map((c): BoardColumn => {
        const name = cleanText(c?.name, MAX_COLUMN_NAME);
        if (!name) throw new ClientWorkError('Every column needs a name.');
        if (names.has(name.toLowerCase())) throw new ClientWorkError(`There are two columns called “${name}”.`);
        names.add(name.toLowerCase());
        const id = typeof c.id === 'string' && known.delete(c.id) ? c.id : newId();
        return { id, name };
    });
    const done = out.find((c) => c.id === DONE);
    if (!done) throw new ClientWorkError('The column for finished tasks can be renamed, but not removed.');
    if (out.length < 2) throw new ClientWorkError('Keep at least one column as well as the one for finished tasks.');
    return [...out.filter((c) => c !== done), done];
}

/** The column a task is in. One whose column has gone is back where it would have started. */
export function columnOf(t: { status: string; owedBy: string; boardColumn?: string | null }, columns: readonly BoardColumn[]): string {
    const has = (id: string) => columns.some((c) => c.id === id);
    if (t.status === 'done') return DONE;
    if (t.boardColumn && t.boardColumn !== DONE && has(t.boardColumn)) return t.boardColumn;
    return t.owedBy === 'them' && has(WAITING) ? WAITING : columns[0].id;
}
