// src/utils/feature-status-email.ts
// Email the person who suggested an idea, and everyone who voted for it, when its card moves on the Feature
// requests board (owner 2026-12-03). Before this a move only reached the bell (broadcastFeatureStatusChange
// in feature-requests.ts), so "we'll let you know when it's ready" was a promise the inbox never kept.
//
// Three ways an email starts, all sent by feature-status-email-background.ts:
//   • an admin moves the card (admin-feature-requests.ts PATCH): the moves in EMAIL_TRIGGER only. Internal
//     steps (Under Review, Brief Ready, Open, back to Pending Review) and the dropdown's Duplicate stay in the
//     bell. A slip on the board must not email every voter, so the job waits SETTLE_MS and sends only if the
//     card is still at that status.
//   • an admin presses Merge (admin-feature-requests.ts ?action=merge): 'merged', to the merged card's
//     submitter and voters, naming the request it joined. Its voters are captured BEFORE they move.
//   • the Feature pipeline releases it (feature-proof.ts runFeatureLiveCheck, on the live-check tick):
//     'released', the same email as a board move to Released, without the wait.
//
// Each person hears each piece of news once (db/z-feature-status-email-sends.sql): the row is claimed before
// the send, so Released → Open → Released does not email "it's ready" twice. Until that SQL runs, emails still
// go, without the guard. Each person is gated on their own email setting. Best-effort: a failed email is
// counted and logged, never retried.

import { eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { users, featureRequestVotes } from '../../db/schema';
import { renderTemplate, sendTemplatedEmail } from './email';
import { isEmailAllowedForUser } from './notification-email-gate';
import type { FeatureStatus } from './feature-requests';

type Db = ReturnType<typeof getDb>;

/** The statuses that email, and the template each one sends. */
export const EMAIL_TRIGGER: Partial<Record<FeatureStatus, string>> = {
    planned: 'feature_status_planned',
    in_progress: 'feature_status_in_progress',
    on_hold: 'feature_status_on_hold',
    released: 'feature_status_released',
    declined: 'feature_status_declined',
    // Not Duplicate: choosing it in the status dropdown combines nothing (votes stay put, nothing links the
    // other request), so an email saying "we've combined them" would be untrue. The Merge button does combine
    // them, and sends MERGED_TRIGGER instead.
};

/** The Merge button's email: the request it joined is named in it. */
export const MERGED_TRIGGER = 'feature_merged';

/** What one email is about: a status from EMAIL_TRIGGER, or the Merge button's 'merged'. */
export type FeatureEmailKind = FeatureStatus | 'merged';

/** How long a board move must stick before anyone is emailed: time to undo a slip on the board. */
export const SETTLE_MS = 2 * 60 * 1000;

export const emailsForStatus = (s: string): boolean => Object.prototype.hasOwnProperty.call(EMAIL_TRIGGER, s);

const triggerFor = (kind: FeatureEmailKind): string | undefined => kind === 'merged' ? MERGED_TRIGGER : EMAIL_TRIGGER[kind];

export interface FeatureEmailRecipient { id: number; email: string; firstName: string | null; suggested: boolean }

/** The submitter first, then voters; each person once. */
export function mergeRecipients(
    submittedBy: number | null,
    voterIds: number[],
    people: Array<{ id: number; email: string | null; firstName: string | null }>,
): FeatureEmailRecipient[] {
    const byId = new Map(people.map((p) => [p.id, p]));
    const order = [...new Set([...(submittedBy != null ? [submittedBy] : []), ...voterIds])];
    const out: FeatureEmailRecipient[] = [];
    for (const id of order) {
        const p = byId.get(id);
        if (!p?.email) continue;
        out.push({ id, email: p.email, firstName: p.firstName, suggested: id === submittedBy });
    }
    return out;
}

/** The card's submitter and its CURRENT voters (a merged card's voters have moved: pass them as voterIds). */
export async function featureEmailRecipients(db: Db, featureId: number, submittedBy: number | null, voterIds?: number[]): Promise<FeatureEmailRecipient[]> {
    const voters = voterIds ?? (await db.select({ userId: featureRequestVotes.userId })
        .from(featureRequestVotes).where(eq(featureRequestVotes.featureId, featureId))).map((v) => v.userId);
    const ids = [...new Set([...(submittedBy != null ? [submittedBy] : []), ...voters])];
    if (!ids.length) return [];
    const people = await db.select({ id: users.id, email: users.email, firstName: users.firstName })
        .from(users).where(inArray(users.id, ids));
    return mergeRecipients(submittedBy, voters, people);
}

/** The merge variables for one person's email. `intoTitle` only for 'merged'. */
export function featureStatusVars(feature: { title: string; intoTitle?: string | null }, r: Pick<FeatureEmailRecipient, 'firstName' | 'suggested'>, base: string) {
    const clip = (t: string | null | undefined, fallback: string) => (t || '').trim().slice(0, 120) || fallback;
    return {
        user: { first_name: r.firstName || '' },
        feature: {
            title: clip(feature.title, 'your idea'),
            your_part: r.suggested ? 'you suggested' : 'you voted for',
            into_title: clip(feature.intoTitle, 'another request'),
        },
        link: { action_url: `${base}/workspace.html?help=features` },
    };
}

/** Which email setting covers it: the release has its own, every other piece of news shares one. */
export const prefTypeFor = (kind: FeatureEmailKind): string => kind === 'released' ? 'feature_released' : 'feature_status_change';

// ── Once each (db/z-feature-status-email-sends.sql) ─────────────────────────────────────────────────────

export async function featureEmailSendsReady(db: Db): Promise<boolean> {
    try {
        const r = await db.execute<{ ok: boolean }>(sql`SELECT to_regclass('public.feature_status_email_sends') IS NOT NULL AS ok`);
        return Boolean((r as unknown as Array<{ ok: boolean }>)[0]?.ok);
    } catch { return false; }
}

/** The once-each key: the status, or 'merged:<id>' so a card later merged somewhere else is told about that too. */
export const sendKey = (kind: FeatureEmailKind, intoId?: number | null): string => kind === 'merged' ? `merged:${intoId ?? 0}` : kind;

/** Claim this person's row for this news. false = they were already told, so send nothing. */
export async function claimFeatureEmail(db: Db, featureId: number, key: string, userId: number): Promise<boolean> {
    const rows = await db.execute(sql`
        INSERT INTO feature_status_email_sends (feature_id, kind, user_id) VALUES (${featureId}, ${key}, ${userId})
        ON CONFLICT DO NOTHING RETURNING user_id`) as unknown as unknown[];
    return rows.length > 0;
}

/** Give a claim back when its email did not go, so a later move can still tell them. Never throws. */
export async function releaseFeatureEmail(db: Db, featureId: number, key: string, userId: number): Promise<void> {
    try {
        await db.execute(sql`DELETE FROM feature_status_email_sends WHERE feature_id = ${featureId} AND kind = ${key} AND user_id = ${userId}`);
    } catch (e: any) {
        console.error(`[feature-status-email] could not release #${featureId} ${key} for user ${userId}:`, e?.message || e);
    }
}

export interface SendFeatureEmailsResult { recipients: number; emailed: number; skipped: number; alreadyTold: number; failed: number; left: number }

export async function sendFeatureStatusEmails(
    db: Db,
    opts: {
        feature: { id: number; title: string; submittedBy: number | null; intoTitle?: string | null; intoId?: number | null };
        kind: FeatureEmailKind;
        base: string;
        /** A merged card's voters, read before they moved to the other request. Omit to read the card's own. */
        voterIds?: number[];
        /** Stop starting new sends after this many ms (the background function's ceiling). */
        stopAfterMs?: number;
        gapMs?: number;
    },
): Promise<SendFeatureEmailsResult> {
    const trigger = triggerFor(opts.kind);
    const result: SendFeatureEmailsResult = { recipients: 0, emailed: 0, skipped: 0, alreadyTold: 0, failed: 0, left: 0 };
    if (!trigger) return result;
    const started = Date.now();
    const recipients = await featureEmailRecipients(db, opts.feature.id, opts.feature.submittedBy, opts.voterIds);
    result.recipients = recipients.length;
    // Switched off in Manage Emails (the rollback): nobody is sent anything, and that is not a failure.
    const tpl = await renderTemplate(trigger, {});
    if (!tpl || !tpl.isActive) { result.skipped = recipients.length; return result; }
    const once = await featureEmailSendsReady(db);
    const key = sendKey(opts.kind, opts.feature.intoId);
    for (let i = 0; i < recipients.length; i++) {
        if (opts.stopAfterMs != null && Date.now() - started > opts.stopAfterMs) { result.left = recipients.length - i; break; }
        const r = recipients[i];
        let claimed = false;
        try {
            if (!(await isEmailAllowedForUser(r.id, prefTypeFor(opts.kind)))) { result.skipped++; continue; }
            if (once) {
                if (!(await claimFeatureEmail(db, opts.feature.id, key, r.id))) { result.alreadyTold++; continue; }
                claimed = true;
            }
            const sent = await sendTemplatedEmail({ triggerKey: trigger, to: r.email, vars: featureStatusVars(opts.feature, r, opts.base) });
            if (sent) result.emailed++;
            else { result.failed++; if (claimed) await releaseFeatureEmail(db, opts.feature.id, key, r.id); }
        } catch (e: any) {
            result.failed++;
            if (claimed) await releaseFeatureEmail(db, opts.feature.id, key, r.id);
            console.error(`[feature-status-email] #${opts.feature.id} ${opts.kind} → user ${r.id} failed:`, e?.message || e);
        }
        if (opts.gapMs) await new Promise((res) => setTimeout(res, opts.gapMs));
    }
    return result;
}

// ── Starting the background job ─────────────────────────────────────────────────────────────────────────

export type FeatureEmailJob =
    /** A board move: waits SETTLE_MS, then sends only if the card is still at `status`. `voters: false` =
     *  the request is private and was not public before (votersMayHear): its submitter only (FR#93). */
    | { featureId: number; status: FeatureStatus; settle: true; voters?: boolean }
    /** The pipeline released it: no wait; `expectTitle` stops a job sent to the wrong site's database. */
    | { featureId: number; status: 'released'; settle: false; expectTitle: string }
    /** The Merge button: the merged card's people, read before its votes moved, and the request it joined. */
    | { featureId: number; kind: 'merged'; intoId: number; userIds: number[] };

/** Hand one email job to feature-status-email-background.ts on `base`. Best-effort: logs, never throws. */
export async function startFeatureEmails(base: string | null, job: FeatureEmailJob, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const secret = process.env.CRON_TRIGGER_SECRET;
    if (!secret || !base) { console.warn('[feature-status-email] not started: no CRON_TRIGGER_SECRET or site address.'); return false; }
    try {
        const res = await fetchImpl(`${base.replace(/\/$/, '')}/.netlify/functions/feature-status-email-background`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
            body: JSON.stringify(job),
            signal: AbortSignal.timeout(8_000),
        });
        if (res.status === 202 || res.ok) return true;
        console.warn(`[feature-status-email] refused to start (HTTP ${res.status}).`);
    } catch (err) {
        console.warn('[feature-status-email] could not start:', err instanceof Error ? err.message : err);
    }
    return false;
}
