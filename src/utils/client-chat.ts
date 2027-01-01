// src/utils/client-chat.ts
// The click on the Business Mentor's Clients page card (src/config/client-chat.ts): each item is built again
// from the rows as they are now, then saved through the page's own saves. All of the card, or none of it.

import { buildClientItems, type WorkKind } from '../config/client-chat';
import type { AssistantAccess } from './assistant-access';
import { loadClientWork, saveClient, saveInvoice, saveProject, saveTask, setTaskDone } from './client-work';

type Db = any;
const SAVE: Record<WorkKind, (db: Db, orgId: number, body: Record<string, unknown>, access: AssistantAccess) => Promise<number>> = {
    client: saveClient, project: saveProject, task: saveTask, invoice: saveInvoice,
};

export async function applyClientCard(db: Db, orgId: number, body: Record<string, unknown>, access: AssistantAccess = null): Promise<void> {
    await db.transaction(async (tx: Db) => {
        const items = buildClientItems(body.items, await loadClientWork(tx, orgId, access));
        let newClientId: number | null = null;
        let newProjectId: number | null = null;
        for (const i of items) {
            const id: number = await SAVE[i.kind](tx, orgId, { ...i.body, ...(i.body.clientId === 'new' ? { clientId: newClientId } : {}), ...(i.body.projectId === 'new' ? { projectId: newProjectId } : {}), id: i.id }, access);
            if (i.kind === 'client' && i.op === 'add') newClientId = id;
            if (i.kind === 'project' && i.op === 'add') newProjectId = id;
            if (i.done !== undefined && (i.done || i.op === 'change')) await setTaskDone(tx, orgId, { id, done: i.done }, access);
        }
    });
}
