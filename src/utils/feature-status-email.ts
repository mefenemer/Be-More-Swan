// src/utils/feature-status-email.ts
// Email the person who suggested an idea, and everyone who voted for it, when an admin moves its card on
// the Feature requests board (owner 2026-12-03). Before this a move only reached the bell
// (broadcastFeatureStatusChange in feature-requests.ts), so "we'll let you know when it's ready" was a
// promise the inbox never kept.
//
// Only moves a customer cares about email (EMAIL_TRIGGER below). Internal steps (Under Review, Brief
// Ready, Open, back to Pending Review) and Duplicate still show in the bell only.
//
// A slip on the board (a card dragged into Closed by mistake) must not email every voter at once, so the
// background job waits SETTLE_MS and sends only if the card is still at that status.
//
// A popular idea can have many voters, so the sending runs in feature-status-email-background.ts, with a
// gap between emails for Resend's rate limit. Each person is gated on their own email setting for that
// kind of update. Best-effort: a failed email is counted and logged, never retried.

import { eq, inArray } from 'drizzle-orm';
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
    // other request), so an email saying "we've combined them" would be untrue. Review on #1048.
};

/** How long a move must stick before anyone is emailed: time to undo a slip on the board. */
export const SETTLE_MS = 2 * 60 * 1000;

export const emailsForStatus = (s: string): boolean => Object.prototype.hasOwnProperty.call(EMAIL_TRIGGER, s);

export interface FeatureEmailRecipient { id: number; email: string; firstName: string | null; suggested: boolean }

/** The submitter first, then voters; each person once. Exported for tests via the pure half below. */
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

export async function featureEmailRecipients(db: Db, featureId: number, submittedBy: number | null): Promise<FeatureEmailRecipient[]> {
    const votes = await db.select({ userId: featureRequestVotes.userId })
        .from(featureRequestVotes).where(eq(featureRequestVotes.featureId, featureId));
    const ids = [...new Set([...(submittedBy != null ? [submittedBy] : []), ...votes.map((v) => v.userId)])];
    if (!ids.length) return [];
    const people = await db.select({ id: users.id, email: users.email, firstName: users.firstName })
        .from(users).where(inArray(users.id, ids));
    return mergeRecipients(submittedBy, votes.map((v) => v.userId), people);
}

/** The merge variables for one person's email. */
export function featureStatusVars(feature: { title: string }, r: Pick<FeatureEmailRecipient, 'firstName' | 'suggested'>, base: string) {
    return {
        user: { first_name: r.firstName || '' },
        feature: {
            title: (feature.title || '').trim().slice(0, 120) || 'your idea',
            your_part: r.suggested ? 'you suggested' : 'you voted for',
        },
        link: { action_url: `${base}/workspace.html?help=features` },
    };
}

/** Which email setting covers this status: the release has its own, every other move shares one. */
export const prefTypeFor = (status: FeatureStatus): string => status === 'released' ? 'feature_released' : 'feature_status_change';

export interface SendFeatureEmailsResult { recipients: number; emailed: number; skipped: number; failed: number; left: number }

export async function sendFeatureStatusEmails(
    db: Db,
    opts: {
        feature: { id: number; title: string; submittedBy: number | null };
        status: FeatureStatus;
        base: string;
        /** Stop starting new sends after this many ms (the background function's ceiling). */
        stopAfterMs?: number;
        gapMs?: number;
    },
): Promise<SendFeatureEmailsResult> {
    const trigger = EMAIL_TRIGGER[opts.status];
    const result: SendFeatureEmailsResult = { recipients: 0, emailed: 0, skipped: 0, failed: 0, left: 0 };
    if (!trigger) return result;
    const started = Date.now();
    const recipients = await featureEmailRecipients(db, opts.feature.id, opts.feature.submittedBy);
    result.recipients = recipients.length;
    // Switched off in Manage Emails (the rollback): nobody is sent anything, and that is not a failure.
    const tpl = await renderTemplate(trigger, {});
    if (!tpl || !tpl.isActive) { result.skipped = recipients.length; return result; }
    for (let i = 0; i < recipients.length; i++) {
        if (opts.stopAfterMs != null && Date.now() - started > opts.stopAfterMs) { result.left = recipients.length - i; break; }
        const r = recipients[i];
        try {
            if (!(await isEmailAllowedForUser(r.id, prefTypeFor(opts.status)))) { result.skipped++; continue; }
            const sent = await sendTemplatedEmail({ triggerKey: trigger, to: r.email, vars: featureStatusVars(opts.feature, r, opts.base) });
            if (sent) result.emailed++; else result.failed++;
        } catch (e: any) {
            result.failed++;
            console.error(`[feature-status-email] #${opts.feature.id} → user ${r.id} failed:`, e?.message || e);
        }
        if (opts.gapMs) await new Promise((res) => setTimeout(res, opts.gapMs));
    }
    return result;
}
