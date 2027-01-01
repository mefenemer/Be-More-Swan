// src/utils/client-board.ts
// The task board on the Clients page: its columns, and moving a task between them. Rules: src/config/client-board.ts.

import { randomUUID } from 'node:crypto';
import { and, eq, ne, notInArray } from 'drizzle-orm';
import { workBoards, workTasks } from '../../db/schema';
import { DEFAULT_COLUMNS, DONE, readColumns, type BoardColumn } from '../config/client-board';
import { cleanId, ClientWorkError } from '../config/client-work';
import type { AssistantAccess } from './assistant-access';
import { GONE, reachableTask } from './client-work';

type Db = any;

export async function loadBoard(db: Db, orgId: number): Promise<BoardColumn[]> {
    const [row] = await db.select({ columns: workBoards.columns }).from(workBoards).where(eq(workBoards.organisationId, orgId)).limit(1);
    return row ? row.columns as BoardColumn[] : [...DEFAULT_COLUMNS];
}

/** Save the columns. Tasks in a removed column go back to where the board would place them. */
export async function saveBoard(db: Db, orgId: number, b: Record<string, unknown>): Promise<void> {
    const columns = readColumns(b.columns, await loadBoard(db, orgId), () => randomUUID().slice(0, 12));
    await db.transaction(async (tx: Db) => {
        await tx.insert(workBoards).values({ organisationId: orgId, columns }).onConflictDoUpdate({ target: workBoards.organisationId, set: { columns, updatedAt: new Date() } });
        await tx.update(workTasks).set({ boardColumn: null }).where(and(eq(workTasks.organisationId, orgId), notInArray(workTasks.boardColumn, columns.map((c) => c.id))));
    });
}

/** Move a task to a column. Into Done finishes it; out of Done opens it again. */
export async function moveTask(db: Db, orgId: number, b: Record<string, unknown>, access: AssistantAccess = null): Promise<void> {
    const id = cleanId(b.id);
    if (!id) throw new ClientWorkError(GONE, 404);
    await reachableTask(db, orgId, id, access);
    const to = (await loadBoard(db, orgId)).find((c) => c.id === b.column)?.id;
    if (!to) throw new ClientWorkError('That column is no longer on the board.', 409);
    const mine = and(eq(workTasks.id, id), eq(workTasks.organisationId, orgId));
    const now = new Date();
    // Already finished: its date stays as it was.
    if (to === DONE) await db.update(workTasks).set({ status: 'done', completedAt: now, updatedAt: now }).where(and(mine, eq(workTasks.status, 'open')));
    else await db.update(workTasks).set({ status: 'open', completedAt: null, boardColumn: to, updatedAt: now }).where(and(mine, ne(workTasks.status, 'dropped')));
}
