// src/utils/connection-recovery.ts
// The inverse of the connection-failure blast radius.
//
// ── Why this exists ─────────────────────────────────────────────────────────────────────────────
// When an OAuth token could not be refreshed, three things happened at once
// (refresh-social-tokens.ts / refresh-meta-tokens.ts / publish-instagram.ts):
//
//   1. system_connections.status  → 'token_refresh_failed' | 'token_expired'
//   2. scheduled_posts.status     → 'paused'   (every 'scheduled' post on that connection)
//   3. ai_assistants.lifecycle    → 'system_paused'  (every 'working' assistant in scope)
//
// and the user was emailed "your scheduled posts have been paused and will resume once you
// reconnect". Only (1) was ever undone. Reconnecting set the connection active again and cleared
// the notification, and that was the whole of it: nothing in the codebase ever wrote
// scheduled_posts.status back to 'scheduled', and nothing ever lifted an assistant out of
// system_paused. Three writers set 'paused'; there were zero readers reversing it.
//
// So every connection breakage stranded its posts permanently. The posts stayed invisible to the
// publisher (which requires status='scheduled'), the assistant stayed halted, and the only symptom
// was silence — while the email had already promised the user it would fix itself.
//
// Call this from every path that brings a connection back to life. It is best-effort by design:
// a reconnect must never 500 because the cleanup half failed.

import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, auditLogs, scheduledPosts, systemConnections } from '../../db/schema';
import { DEAD_CONNECTION_STATUSES } from '../config/connection-status';
import { transitionAssistantStatus } from './assistant-lifecycle';
import { checkResumeCapacity } from './assistant-capacity';
import { CONNECTION_RESTORED_TYPES, resolveActionNotifications } from './notification-actions';
import { resolveLiveSocialPlatforms, WORKSPACE_BACKED_PLATFORMS } from './live-social-connections';
import { SOCIAL_PLATFORMS } from '../config/platform-formats';

type Db = ReturnType<typeof getDb>;

/**
 * Reasons `systemPauseWorkingAssistants` is called with when a credential dies, minus the
 * `:serviceName` suffix. An assistant is only resumed when its most recent system-pause carries
 * one of these for the connection being restored — so an assistant halted for an unrelated
 * reason (budget, quota, a different dead platform) is left exactly where it is.
 */
export const CONNECTION_PAUSE_REASON_PREFIXES = ['token_refresh_failed:', 'token_expired:'] as const;

/** The reason string a credential failure on `serviceName` writes into the lifecycle audit row. */
export function connectionPauseReasons(serviceName: string): string[] {
    return CONNECTION_PAUSE_REASON_PREFIXES.map((p) => `${p}${serviceName}`);
}

/**
 * The "Reconnect X →" link in a credential-failure email.
 *
 * `?reconnect=<service>` was invented by these emails and read by nothing — no handler existed
 * anywhere in the frontend, so the link dropped the user on the workspace Dashboard to find
 * Connections for themselves, in the one moment they were least inclined to hunt for it.
 * workspace.html now handles the param; `assistantId` rides along so it can open the right
 * assistant's Connections tab rather than guessing.
 */
export function reconnectUrl(serviceName: string, assistantId?: number | null): string {
    const base = process.env.BASE_URL || 'https://bemoreswan.com';
    const assistant = assistantId ? `&assistantId=${assistantId}` : '';
    return `${base}/workspace.html?reconnect=${encodeURIComponent(serviceName)}${assistant}`;
}

export interface RestoreResult {
    postsResumed: number;
    assistantsResumed: number;
    notificationsCleared: number;
}

const EMPTY: RestoreResult = { postsResumed: 0, assistantsResumed: 0, notificationsCleared: 0 };

/**
 * Undo the side-effects a credential failure inflicted on one connection's dependents.
 *
 * Call AFTER the connection row itself is back to status='active' — the assistant-resume guard
 * reads current connection statuses to decide whether anything is still broken.
 *
 * @param connectionId    the system_connections row that was just restored
 * @param organisationId  its org
 * @param assistantId     its assistant when the connection is assistant-scoped, else null/undefined
 *                        for an org-pool connection (which serves every assistant in the org)
 * @param serviceName     'x' | 'linkedin' | 'instagram' | 'facebook' | …
 * @param userId          whose open "reconnect" action items to clear (optional)
 */
export async function restoreConnectionDependents(
    db: Db,
    opts: {
        connectionId: number;
        organisationId: number;
        assistantId?: number | null;
        serviceName: string;
        userId?: number | null;
    },
): Promise<RestoreResult> {
    const { connectionId, organisationId, assistantId, serviceName, userId } = opts;

    try {
        const postsResumed = await resumePausedPosts(db, connectionId);
        const assistantsResumed = await resumeSystemPausedAssistants(db, {
            organisationId, assistantId, serviceName, resumeReason: `connection_restored:${serviceName}`,
        });
        const notificationsCleared = userId
            ? await resolveActionNotifications(db, userId, [
                ...CONNECTION_RESTORED_TYPES,
                // refresh-social-tokens stamps a COMPUTED type (`${serviceName}_token_refresh_failed`)
                // so a reconnect clears one platform's prompt without touching another's. The computed
                // values were never added to the resolve list, so the card it raised stayed open
                // forever — see notification-actions.ts.
                `${serviceName}_token_refresh_failed`,
            ])
            : 0;

        if (postsResumed || assistantsResumed) {
            console.log(
                `[connection-recovery] conn ${connectionId} (${serviceName}) restored: ` +
                `${postsResumed} post(s) resumed, ${assistantsResumed} assistant(s) resumed`,
            );
        }

        return { postsResumed, assistantsResumed, notificationsCleared };
    } catch (err) {
        // Never break the reconnect itself. A failure here leaves the user exactly where they were
        // before this module existed, which is recoverable by hand; a thrown error loses the OAuth
        // callback and with it the freshly-minted token.
        console.error(`[connection-recovery] conn ${connectionId} (${serviceName}) restore failed:`, err);
        return EMPTY;
    }
}

/**
 * Put this connection's paused posts back in the publish queue.
 *
 * Only FUTURE slots. A paused post whose publish_date has already gone by is a missed slot, not a
 * recoverable one — resuming it would either fire stale content the moment the queue next runs or
 * land straight in the missed-post sweeper. Those are left paused deliberately.
 *
 * Scoping by connection_id is unambiguous: the only writers that put a scheduled_post into
 * 'paused' are the three credential-failure paths, all of which scope by this same connection.
 * (Billing suspension pauses `plans`, not posts, and quota/credit pauses use their own
 * `paused_quota` / `paused_credits` statuses.)
 */
async function resumePausedPosts(db: Db, connectionId: number): Promise<number> {
    const resumed = await db.update(scheduledPosts)
        .set({ status: 'scheduled', updatedAt: new Date() })
        .where(and(
            eq(scheduledPosts.connectionId, connectionId),
            eq(scheduledPosts.status, 'paused'),
            gt(scheduledPosts.publishDate, new Date()),
        ))
        .returning({ id: scheduledPosts.id });

    return resumed.length;
}

/**
 * Lift assistants back out of `system_paused` — but only the ones this connection put there, and
 * only when nothing else is still broken.
 *
 * Two guards, both necessary:
 *   • the assistant's most recent system-pause must name THIS service, so an assistant halted for
 *     an unrelated reason is not silently reactivated by a lucky reconnect elsewhere;
 *   • no other connection in scope may still be dead, so reconnecting X while Instagram is also
 *     down does not resume an assistant that is about to fail on its next Instagram post.
 *
 * Restores to 'working' because that is the only state `systemPauseWorkingAssistants` takes them
 * from (system_paused → working is a legal transition).
 */
async function resumeSystemPausedAssistants(
    db: Db,
    opts: { organisationId: number; assistantId?: number | null; serviceName: string; resumeReason: string; requireLiveConnection?: boolean },
): Promise<number> {
    const { organisationId, assistantId, serviceName, resumeReason } = opts;

    // Guard 2 — anything else still dead in scope blocks the resume. An assistant-scoped
    // connection is blocked by its own assistant's connections plus the org pool (assistant_id
    // NULL); an org-pool connection is blocked by anything dead in the org, since it serves all.
    const stillBroken = await db.select({ id: systemConnections.id })
        .from(systemConnections)
        .where(and(
            eq(systemConnections.organisationId, organisationId),
            inArray(systemConnections.status, DEAD_CONNECTION_STATUSES),
            assistantId
                ? or(isNull(systemConnections.assistantId), eq(systemConnections.assistantId, assistantId))
                : undefined,
        ))
        .limit(1);

    if (stillBroken.length) {
        console.log(
            `[connection-recovery] org ${organisationId}: another connection is still dead — ` +
            `leaving assistants system_paused`,
        );
        return 0;
    }

    // After a DISCONNECT the platform is gone rather than back, so an assistant is only worth
    // restarting when something it can post to is still live. Resuming one with nothing connected
    // would leave it "working" with nowhere to draft for (and kick-off refuses that state anyway).
    if (opts.requireLiveConnection) {
        // A SOCIAL account it may use: an ads connection or an API key is no place to post. Scoped like
        // guard 2, so another assistant's own account doesn't count. Threads/YouTube tokens live in
        // workspace_integrations, which is org-wide.
        const [sysLive] = await db.select({ id: systemConnections.id })
            .from(systemConnections)
            .where(and(
                eq(systemConnections.organisationId, organisationId),
                eq(systemConnections.isActive, true),
                eq(systemConnections.status, 'active'),
                inArray(systemConnections.serviceName, SOCIAL_PLATFORMS),
                assistantId
                    ? or(isNull(systemConnections.assistantId), eq(systemConnections.assistantId, assistantId))
                    : undefined,
            ))
            .limit(1);
        const workspaceLive = sysLive ? [] : (await resolveLiveSocialPlatforms(db, organisationId))
            .filter((p) => WORKSPACE_BACKED_PLATFORMS.has(p));
        if (!sysLive && !workspaceLive.length) {
            console.log(`[connection-recovery] org ${organisationId}: no social account left — leaving assistants system_paused`);
            return 0;
        }
    }

    const conds = [
        eq(aiAssistants.organisationId, organisationId),
        eq(aiAssistants.lifecycleStatus, 'system_paused'),
    ];
    if (assistantId) conds.push(eq(aiAssistants.id, assistantId));

    const candidates = await db.select({ id: aiAssistants.id, userId: aiAssistants.userId }).from(aiAssistants).where(and(...conds));

    const wanted = new Set(connectionPauseReasons(serviceName));
    let resumed = 0;

    for (const a of candidates) {
        // Guard 1 — why was this one paused? transitionAssistantStatus records the reason on the
        // lifecycle audit row; the most recent one is the pause that is currently in force.
        const [lastPause] = await db.select({ newState: auditLogs.newState })
            .from(auditLogs)
            .where(and(
                eq(auditLogs.actionType, 'assistant_lifecycle_system_paused'),
                eq(auditLogs.resourceType, 'ai_assistants'),
                eq(auditLogs.resourceId, String(a.id)),
            ))
            .orderBy(desc(auditLogs.createdAt))
            .limit(1);

        const reason = (lastPause?.newState as { reason?: string } | null)?.reason;

        // No recorded reason → leave it alone. Rows predating the reason argument exist, and a
        // silent auto-resume of an assistant we cannot explain is worse than a manual click.
        if (!reason || !wanted.has(reason)) continue;

        // system_paused frees the seat, so the org may have filled it while this one was down.
        // Leave it paused rather than run past the plan limit; kicking it off by hand gives the
        // user the refusal and what to pause instead.
        const capacity = await checkResumeCapacity(db, a.userId, organisationId, a.id, 'system_paused');
        if (capacity) {
            console.log(`[connection-recovery] assistant ${a.id}: plan seat taken — leaving system_paused`);
            continue;
        }

        const res = await transitionAssistantStatus(db, a.id, 'working', { reason: resumeReason });
        if (res.ok && !res.noop) resumed++;
    }

    return resumed;
}

export interface ReleaseResult {
    postsCancelled: number;
    assistantsResumed: number;
    notificationsCleared: number;
}

/**
 * The user DISCONNECTED this connection on purpose (Assistant Settings ▸ Connections, or a move to
 * another workspace). Undo what an earlier credential failure on it left behind, because nothing
 * else ever will: restoreConnectionDependents only runs on a RECONNECT.
 *
 * Issue #115 (prod, 2026-12-01): X's token died on 2026-11-11, which paused 4 X posts and put the
 * Social Media Assistant into system_paused ("Attention Required"). Three weeks later the owner
 * disconnected X deliberately — and the assistant stayed stopped, the posts stayed "paused waiting
 * for a reconnection", for a platform the user had just said they no longer use.
 *
 *   • paused posts on this connection → cancelled. They were waiting for a reconnect that is now
 *     not coming; 'paused' only ever means "credential failure" (see resumePausedPosts).
 *   • the assistant comes back to 'working' under the same two guards as a reconnect (its last
 *     system-pause named THIS service; no other connection in scope is dead), plus one more: some
 *     other platform must still be live, or there is nothing for it to post to.
 *   • the open "reconnect X" prompts are resolved — the user has answered them.
 *
 * Call AFTER the row is marked disconnected. Best-effort: the disconnect itself must never fail
 * because this half did.
 */
export async function releaseDisconnectedConnectionDependents(
    db: Db,
    opts: {
        connectionId: number;
        organisationId: number | null | undefined;
        assistantId?: number | null;
        serviceName: string;
        userId?: number | null;
        /** scheduled_posts.rejection_reason for the cancelled posts; a move passes 'connection_moved'. */
        rejectionReason?: string;
    },
): Promise<ReleaseResult> {
    const { connectionId, organisationId, assistantId, serviceName, userId } = opts;
    const none: ReleaseResult = { postsCancelled: 0, assistantsResumed: 0, notificationsCleared: 0 };
    if (!organisationId || !serviceName) return none;

    try {
        const cancelled = await db.update(scheduledPosts)
            .set({ status: 'cancelled', cancelledAt: new Date(), rejectionReason: opts.rejectionReason ?? 'oauth_revoked', updatedAt: new Date() })
            .where(and(
                eq(scheduledPosts.connectionId, connectionId),
                eq(scheduledPosts.status, 'paused'),
            ))
            .returning({ id: scheduledPosts.id });

        const assistantsResumed = await resumeSystemPausedAssistants(db, {
            organisationId, assistantId, serviceName,
            resumeReason: `connection_removed:${serviceName}`,
            requireLiveConnection: true,
        });

        const notificationsCleared = userId
            // Only THIS platform's prompt: the reconnect list also holds other platforms' cards
            // (e.g. instagram_token_refresh_failed), and one still broken must keep explaining the pause.
            ? await resolveActionNotifications(db, userId, [`${serviceName}_token_refresh_failed`])
            : 0;

        if (cancelled.length || assistantsResumed) {
            console.log(
                `[connection-recovery] conn ${connectionId} (${serviceName}) disconnected: ` +
                `${cancelled.length} paused post(s) cancelled, ${assistantsResumed} assistant(s) resumed`,
            );
        }
        return { postsCancelled: cancelled.length, assistantsResumed, notificationsCleared };
    } catch (err) {
        console.error(`[connection-recovery] conn ${connectionId} (${serviceName}) release failed:`, err);
        return none;
    }
}
