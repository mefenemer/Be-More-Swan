// src/utils/deliberate-disconnects.ts
// Remembers which workspace-backed platforms (Threads, YouTube…) a person chose to disconnect,
// so the "Connect <platform>?" pop-up stops asking them to undo it.
//
// X, Facebook, Instagram and LinkedIn live in system_connections, whose Disconnect keeps the row
// with status 'disconnected' — the pop-up reads that (integrations.js, PR #1005). Threads and
// YouTube live in workspace_integrations, whose disconnect DELETES the row (deleteIntegration),
// leaving nothing to read, so the pop-up came back on every new tab and every assistant while the
// handle stayed in Business Information. Keeping a tombstone row there is not safe: getIntegration
// and ~28 other readers treat any row as a connection.
//
// Stored per person in user_profiles.preferences (the same scope as system_connections rows):
//   preferences.disconnectedServices = { "<organisationId>": ["threads", "youtube"] }
// A mark only matters while no row exists; once anyone reconnects, the GET drops it.

import { eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { userProfiles } from '../../db/schema';

const PREF_KEY = 'disconnectedServices';
type Marks = Record<string, string[]>;

type Db = ReturnType<typeof getDb>;

function marksOf(prefs: unknown): Marks {
    const raw = prefs && typeof prefs === 'object' ? (prefs as Record<string, unknown>)[PREF_KEY] : null;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Marks) : {};
}

/** The services this person disconnected in this workspace (pure; for the GET and tests). */
export function deliberatelyDisconnected(prefs: unknown, organisationId: number): string[] {
    const list = marksOf(prefs)[String(organisationId)];
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [];
}

/** prefs with `service` added to (on) or removed from (off) this workspace's list (pure). */
export function withDisconnectMark(prefs: unknown, organisationId: number, service: string, on: boolean): Record<string, unknown> {
    const base = prefs && typeof prefs === 'object' ? { ...(prefs as Record<string, unknown>) } : {};
    const marks = { ...marksOf(prefs) };
    const key = String(organisationId);
    const svc = service.toLowerCase();
    const current = deliberatelyDisconnected(prefs, organisationId).filter(s => s !== svc);
    const next = on ? [...current, svc] : current;
    if (next.length) marks[key] = next; else delete marks[key];
    base[PREF_KEY] = marks;
    return base;
}

async function readPrefs(db: Db, userId: number): Promise<{ exists: boolean; prefs: unknown }> {
    const [row] = await db.select({ preferences: userProfiles.preferences })
        .from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1);
    return { exists: !!row, prefs: row?.preferences ?? null };
}

async function writePrefs(db: Db, userId: number, exists: boolean, prefs: Record<string, unknown>): Promise<void> {
    if (exists) {
        await db.update(userProfiles).set({ preferences: prefs, updatedAt: new Date() }).where(eq(userProfiles.userId, userId));
    } else {
        await db.insert(userProfiles).values({ userId, preferences: prefs });
    }
}

/** Record (or clear) a deliberate disconnect. Best-effort: never fails the disconnect itself. */
export async function setDeliberateDisconnect(db: Db, userId: number, organisationId: number, service: string, on: boolean): Promise<void> {
    try {
        const { exists, prefs } = await readPrefs(db, userId);
        const had = deliberatelyDisconnected(prefs, organisationId).includes(service.toLowerCase());
        if (had === on) return;
        await writePrefs(db, userId, exists, withDisconnectMark(prefs, organisationId, service, on));
    } catch (e) {
        console.warn('[deliberate-disconnects] could not save:', (e as Error).message);
    }
}

/**
 * For the integrations GET: this person's marks in this workspace, minus any service that has a
 * live row again (someone reconnected). Those stale marks are cleared so a later automatic removal
 * (a Meta deauthorise callback) can't inherit them. Never throws.
 */
export async function loadDeliberateDisconnects(db: Db, userId: number, organisationId: number, connectedServices: Set<string>): Promise<string[]> {
    try {
        const { prefs } = await readPrefs(db, userId);
        const marks = deliberatelyDisconnected(prefs, organisationId);
        const stale = marks.filter(s => connectedServices.has(s));
        for (const s of stale) await setDeliberateDisconnect(db, userId, organisationId, s, false);
        return marks.filter(s => !connectedServices.has(s));
    } catch (e) {
        console.warn('[deliberate-disconnects] could not read:', (e as Error).message);
        return [];
    }
}
