// src/utils/client-items.ts
// Assistants' work linked to a client (db/z-client-items.sql): the Assistants tab's list of finished work, the link the
// user picks there, and the one an approved meeting makes by itself when its title names a single client.
// The words kept with a link come from the activity feed, read here, never from the page.

import { and, desc, eq, gte, inArray, isNull, lt, notLike, or } from 'drizzle-orm';
import { assistantRecords, meetingBots, meetingImports, workClientItems, workClients, workTasks } from '../../db/schema';
import { ClientWorkError, cleanId } from '../config/client-work';
import { botKey, clientNamed, itemKey, recordOf } from '../config/client-items';
import type { AssistantAccess } from './assistant-access';
import { loadTeam, recentWorkFor } from './team-activity';

type Db = any;
type Body = Record<string, unknown>;
export const WORK_DAYS = 14;
const PER_ASSISTANT = 15;
const MAX_ITEMS = 40;
const MAX_LINKED = 500;
const since = (days: number) => new Date(Date.now() - days * 86_400_000);

export interface WorkItem { key: string; assistantId: number; assistantName: string; description: string; createdAt: string; clientId: number | null }
export interface LinkedItem { key: string; clientId: number; title: string; at: string }

const mayUse = (access: AssistantAccess, id: number | null) => access === null || (id !== null && access.includes(id));

/** Linked work, newest first. `access` hides an assistant this person can't use. */
export async function loadLinkedItems(db: Db, orgId: number, access: AssistantAccess, range?: { from: Date; until: Date }): Promise<LinkedItem[]> {
    const rows = await db.select().from(workClientItems)
        // A call that hasn't been written up yet is not finished work.
        .where(and(eq(workClientItems.organisationId, orgId), notLike(workClientItems.itemKey, 'bot-%'), ...(range ? [gte(workClientItems.happenedAt, range.from), lt(workClientItems.happenedAt, range.until)] : [])))
        .orderBy(desc(workClientItems.happenedAt), desc(workClientItems.id)).limit(range ? 5000 : MAX_LINKED);
    return rows.filter((r: any) => r.clientId !== null && mayUse(access, r.aiAssistantId)).map((r: any) => ({ key: r.itemKey, clientId: r.clientId, title: r.title, at: new Date(r.happenedAt).toISOString() }));
}

/** What the assistants did in the last two weeks, each with its client. One that can't be read is left out and named. */
export async function loadWork(db: Db, orgId: number, access: AssistantAccess, deps = { loadTeam, recentWorkFor }): Promise<{ items: WorkItem[]; unread: string[] }> {
    const team = (await deps.loadTeam(db, orgId)).filter((a) => mayUse(access, a.id));
    const unread: string[] = [];
    const [lists, linked] = await Promise.all([
        Promise.all(team.map(async (a) => {
            try { return (await deps.recentWorkFor(db, orgId, a, since(WORK_DAYS), PER_ASSISTANT)).map((i) => ({ ...i, a })); }
            catch (err) { console.error('[client-items] assistant not read', a.id, err instanceof Error ? err.message : err); unread.push(a.name); return []; }
        })),
        loadLinkedItems(db, orgId, access),
    ]);
    const clientOf = new Map(linked.map((l) => [l.key, l.clientId]));
    const seen = new Set<string>();
    const items = lists.flat().sort((x, y) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime())
        // One row for one piece of work: its latest news.
        .filter((i) => { const k = itemKey(i.id); if (seen.has(k)) return false; seen.add(k); return true; })
        .slice(0, MAX_ITEMS)
        .map((i) => ({ key: itemKey(i.id), assistantId: i.a.id, assistantName: i.a.name, description: i.description, createdAt: new Date(i.createdAt).toISOString(), clientId: clientOf.get(itemKey(i.id)) ?? null }));
    return { items, unread };
}

/** A meeting's own tasks go with it: those with no client yet, or still with the client it was linked to before. */
async function moveMeetingTasks(tx: Db, orgId: number, key: string, before: number | null, clientId: number | null): Promise<void> {
    const record = recordOf(key);
    if (!record) return;
    await tx.update(workTasks).set({ clientId, updatedAt: new Date() }).where(and(
        eq(workTasks.organisationId, orgId), eq(workTasks.meetingRecordId, record), isNull(workTasks.projectId),
        before === null ? isNull(workTasks.clientId) : or(isNull(workTasks.clientId), eq(workTasks.clientId, before)),
    ));
}

/** Link, move or (with no client) unlink one piece of work. */
export async function linkWork(db: Db, orgId: number, b: Body, access: AssistantAccess, deps = { loadTeam, recentWorkFor }): Promise<void> {
    const key = typeof b.key === 'string' && b.key.length <= 80 ? itemKey(b.key) : '';
    const gone = () => new ClientWorkError('That item could not be found. It may be too old to link now.', 404);
    if (!key) throw gone();
    const [old] = await db.select({ id: workClientItems.id, clientId: workClientItems.clientId, assistantId: workClientItems.aiAssistantId }).from(workClientItems)
        .where(and(eq(workClientItems.organisationId, orgId), eq(workClientItems.itemKey, key))).limit(1);
    if (old && !mayUse(access, old.assistantId)) throw gone();
    const clientId = cleanId(b.clientId);
    if (!clientId) {
        if (b.clientId !== null && b.clientId !== '') throw new ClientWorkError('That client could not be found.', 404);
        // Kept without a client, so the next approval of a meeting doesn't link it again.
        if (old?.clientId) await db.transaction(async (tx: Db) => {
            await tx.update(workClientItems).set({ clientId: null }).where(and(eq(workClientItems.id, old.id), eq(workClientItems.organisationId, orgId)));
            await moveMeetingTasks(tx, orgId, key, old.clientId, null);
        });
        return;
    }
    const [client] = await db.select({ id: workClients.id }).from(workClients).where(and(eq(workClients.id, clientId), eq(workClients.organisationId, orgId))).limit(1);
    if (!client) throw new ClientWorkError('That client could not be found.', 404);
    let values: { aiAssistantId: number; title: string; happenedAt: Date } | null = null;
    if (!old) {
        const a = (await deps.loadTeam(db, orgId)).find((x) => x.id === cleanId(b.assistantId) && mayUse(access, x.id));
        // A day longer than the list shows, so an item on a page left open overnight still links.
        const item = a && (await deps.recentWorkFor(db, orgId, a, since(WORK_DAYS + 1), 100)).find((i) => itemKey(i.id) === key);
        if (!item) throw gone();
        values = { aiAssistantId: a.id, title: item.description, happenedAt: new Date(item.createdAt) };
    }
    await db.transaction(async (tx: Db) => {
        if (values) {
            await tx.insert(workClientItems).values({ ...values, organisationId: orgId, clientId, itemKey: key })
                .onConflictDoUpdate({ target: [workClientItems.organisationId, workClientItems.itemKey], set: { clientId } });
        } else await tx.update(workClientItems).set({ clientId }).where(and(eq(workClientItems.id, old.id), eq(workClientItems.organisationId, orgId)));
        await moveMeetingTasks(tx, orgId, key, old?.clientId ?? null, clientId);
    });
}

// ── Which client a meeting is for ────────────────────────────────────────────────────────────

const linkOf = async (db: Db, orgId: number, key: string): Promise<{ clientId: number | null } | undefined> => (await db.select({ clientId: workClientItems.clientId }).from(workClientItems)
    .where(and(eq(workClientItems.organisationId, orgId), eq(workClientItems.itemKey, key))).limit(1))[0];

async function readMeetingClient(db: Db, orgId: number, recordId: number) {
    const key = `rec-${recordId}`;
    const linked = await linkOf(db, orgId, key);
    if (linked) return { key, linked: true, clientId: linked.clientId, rec: null, chosen: true };
    const [[rec], [call], clients] = await Promise.all([
        db.select({ title: assistantRecords.title, assistantId: assistantRecords.aiAssistantId, at: assistantRecords.createdAt }).from(assistantRecords)
            .where(and(eq(assistantRecords.id, recordId), eq(assistantRecords.organisationId, orgId), eq(assistantRecords.recordType, 'meeting'))).limit(1),
        db.select({ id: meetingBots.id, title: meetingBots.title }).from(meetingImports).innerJoin(meetingBots, eq(meetingBots.importId, meetingImports.id))
            .where(and(eq(meetingImports.recordId, recordId), eq(meetingImports.organisationId, orgId))).limit(1),
        db.select({ id: workClients.id, name: workClients.name }).from(workClients).where(and(eq(workClients.organisationId, orgId), eq(workClients.status, 'active'))),
    ]);
    // Chosen when the call was booked, "No client" included.
    const booked = call ? await linkOf(db, orgId, botKey(call.id)) : undefined;
    // Otherwise by name. The minutes may be titled by what was said, so the name the call was booked under counts too.
    const clientId = booked ? booked.clientId : !rec ? null : clientNamed(rec.title, clients) ?? (call?.title ? clientNamed(call.title, clients) : null);
    return { key, linked: false, clientId, rec: rec ?? null, chosen: !!booked };
}

/** The client a meeting's minutes are for, without saving anything: what the meeting panel shows before approval. */
export async function peekMeetingClient(db: Db, orgId: number, recordId: number): Promise<{ clientId: number | null; chosen: boolean }> {
    const { clientId, chosen } = await readMeetingClient(db, orgId, recordId);
    return { clientId, chosen };
}

/** The client an approved meeting is for: the one chosen for it, or the one its title names (and links it). One chosen as "No client", or unlinked by hand, stays so. */
export async function clientOfMeeting(db: Db, orgId: number, recordId: number): Promise<number | null> {
    const { key, linked, clientId, rec, chosen } = await readMeetingClient(db, orgId, recordId);
    if (linked || !rec) return clientId;
    if (!clientId && !chosen) return null;
    await db.insert(workClientItems).values({ organisationId: orgId, clientId, aiAssistantId: rec.assistantId, itemKey: key, title: `Wrote up a meeting: ${rec.title}.`, happenedAt: rec.at }).onConflictDoNothing();
    return clientId;
}

/** The client chosen for each call the Note Taker is booked for. Nothing chosen = not in the map; null = "No client". */
export async function clientsOfBots(db: Db, orgId: number, botIds: number[]): Promise<Map<number, number | null>> {
    if (!botIds.length) return new Map();
    const rows = await db.select({ key: workClientItems.itemKey, clientId: workClientItems.clientId }).from(workClientItems)
        .where(and(eq(workClientItems.organisationId, orgId), inArray(workClientItems.itemKey, botIds.map(botKey))));
    return new Map(rows.map((r: any) => [Number(r.key.slice(4)), r.clientId]));
}

/**
 * Choose the client for a meeting, or "No client" (null), for a call the Note Taker is booked for or for its minutes.
 * Saved only for these: an event in a connected calendar that has no Note Taker is never written down (privacy.html).
 */
export async function setMeetingClient(db: Db, orgId: number, b: Body, access: AssistantAccess): Promise<void> {
    const gone = () => new ClientWorkError('That meeting could not be found.', 404);
    const clientId = cleanId(b.clientId);
    if (!clientId && b.clientId !== null && b.clientId !== '') throw new ClientWorkError('That client could not be found.', 404);
    const recordId = cleanId(b.recordId); const botId = cleanId(b.botId);
    let item: { key: string; assistantId: number | null; title: string; at: Date } | null = null;
    if (recordId) {
        const [r] = await db.select({ title: assistantRecords.title, assistantId: assistantRecords.aiAssistantId, at: assistantRecords.createdAt }).from(assistantRecords)
            .where(and(eq(assistantRecords.id, recordId), eq(assistantRecords.organisationId, orgId), eq(assistantRecords.recordType, 'meeting'))).limit(1);
        if (r) item = { key: `rec-${recordId}`, assistantId: r.assistantId, title: `Wrote up a meeting: ${r.title}.`, at: r.at };
    } else if (botId) {
        const [r] = await db.select({ title: meetingBots.title, assistantId: meetingBots.aiAssistantId, at: meetingBots.joinAt }).from(meetingBots)
            .where(and(eq(meetingBots.id, botId), eq(meetingBots.organisationId, orgId))).limit(1);
        if (r) item = { key: botKey(botId), assistantId: r.assistantId, title: r.title || 'A call', at: r.at };
    }
    if (!item || !mayUse(access, item.assistantId)) throw gone();
    if (clientId) {
        const [client] = await db.select({ id: workClients.id }).from(workClients).where(and(eq(workClients.id, clientId), eq(workClients.organisationId, orgId))).limit(1);
        if (!client) throw new ClientWorkError('That client could not be found.', 404);
    }
    const { key, assistantId, title, at } = item;
    await db.transaction(async (tx: Db) => {
        const before = (await linkOf(tx, orgId, key))?.clientId ?? null;
        await tx.insert(workClientItems).values({ organisationId: orgId, clientId: clientId || null, aiAssistantId: assistantId, itemKey: key, title, happenedAt: new Date(at) })
            .onConflictDoUpdate({ target: [workClientItems.organisationId, workClientItems.itemKey], set: { clientId: clientId || null } });
        await moveMeetingTasks(tx, orgId, key, before, clientId || null);
    });
}

/** "Send it now" swaps the booking for a new visit to the same call: the client goes with it. */
export async function moveBotClient(db: Db, orgId: number, fromBotId: number, toBotId: number): Promise<void> {
    await db.update(workClientItems).set({ itemKey: botKey(toBotId) }).where(and(eq(workClientItems.organisationId, orgId), eq(workClientItems.itemKey, botKey(fromBotId))));
}
