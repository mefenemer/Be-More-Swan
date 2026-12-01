// src/utils/platform-change.ts
// Which cross-post siblings a change of destinations may delete, which it must keep, and how to say
// so. Used by netlify/functions/set-post-platforms.ts; pure so it can be tested on real rows.
//
// ── Prod #116 (2026-12-01) ──────────────────────────────────────────────────────────────────────
// Post 5775: Instagram carousel + Facebook scheduled for 7 Dec, LinkedIn Document PUBLISHED on
// 18 Nov, all one crosspost group. The editor loads a group by status family (get-social-drafts), so
// the published LinkedIn row was never in it. Every destination change therefore sent a list without
// LinkedIn Document, the endpoint read that as "remove it", refused (it is not a draft) and answered
// "LinkedIn Document carousel is already scheduled, so it stays. Reschedule it first…" — for ANY
// change, including adding LinkedIn back as a feed post. Two lies in one sentence: the row was not
// scheduled, and rescheduling never makes a row removable.
//
// So a row that is SETTLED — already gone out, or already turned down — is not a destination of the
// post any more. It is never deleted, never reported as locked, and its absence from a request means
// nothing. A row that is still committed but not yet out (approved, scheduled, mid-publish, paused,
// failed) is still kept and still reported, with a sentence that says what is actually true of it.

/** Statuses whose rows may still be created or destroyed by editing the destination list. */
export const MUTABLE = ['draft', 'pending_approval', 'in_review'];

/**
 * Rows whose story is over. A published row is a matter of record; a rejected / cancelled / missed
 * one is not going out. Neither is something the editor lists as a destination, so neither may
 * block a change to the destinations that ARE still live.
 */
export const SETTLED = ['published', 'rejected', 'cancelled', 'missed', 'admin_test'];

export interface SiblingLike {
    id: number;
    platform: string | null;
    formatKey?: string | null;
    status: string;
}

/**
 * Split the siblings the request left out into those to delete and those that must stay.
 * `keyOf` is destinationKey; passed in so this file has no config imports.
 */
export function planRemovals<T extends SiblingLike>(
    siblings: T[],
    wantedKeys: Set<string>,
    keyOf: (d: { platform: string; formatKey: string | null }) => string,
): { deletable: T[]; locked: T[] } {
    const toDelete = siblings.filter(s =>
        s.platform
        && !SETTLED.includes(s.status)
        && !wantedKeys.has(keyOf({ platform: s.platform, formatKey: s.formatKey ?? null })));
    return {
        deletable: toDelete.filter(s => MUTABLE.includes(s.status)),
        locked: toDelete.filter(s => !MUTABLE.includes(s.status)),
    };
}

/**
 * Siblings that count as "this destination already exists" when deciding what to ADD. A published
 * row still counts — adding the identical destination again would post the same thing twice to the
 * same place (copy-post-to-platform is the deliberate way to do that). A rejected / cancelled one
 * does not: it is not going out, so asking for that destination again must make a new row.
 */
export function countsAsExisting(s: SiblingLike): boolean {
    return !!s.platform && (s.status === 'published' || !SETTLED.includes(s.status));
}

const join = (xs: string[]) => xs.length > 1 ? xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1] : xs[0];

/** One honest sentence about the destinations that were kept, or null when none were. */
export function lockedNote(locked: { label: string; status: string }[]): string | null {
    if (!locked.length) return null;
    const by = (pred: (s: string) => boolean) => locked.filter(l => pred(l.status)).map(l => l.label);
    const publishing = by(s => s === 'publishing');
    const failed = by(s => s === 'failed');
    const booked = by(s => s !== 'publishing' && s !== 'failed');
    const parts: string[] = [];
    if (booked.length) parts.push(`${join(booked)} ${booked.length > 1 ? 'are' : 'is'} already scheduled, so ${booked.length > 1 ? 'they were' : 'it was'} not removed.`);
    if (publishing.length) parts.push(`${join(publishing)} ${publishing.length > 1 ? 'are' : 'is'} publishing right now, so ${publishing.length > 1 ? 'they were' : 'it was'} not removed.`);
    if (failed.length) parts.push(`${join(failed)} could not publish and ${failed.length > 1 ? 'are' : 'is'} kept so you can retry or discard ${failed.length > 1 ? 'them' : 'it'}.`);
    return parts.join(' ');
}
