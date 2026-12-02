// src/config/lead-try-again.ts
// "Try again later" for leads in Closed › No reply (docs/lead-try-again-later-plan.md).
// Owner decisions, 2026-12-02 (all five recommendations accepted):
//   1. available 90 days after the last email;
//   2. one second approach only (round 2), never a third;
//   3. several at once, at most 10 per click (each one drafts an email);
//   4. the reply rate counts the LEAD once, plus a "Replied after trying again: N" line in Results;
//   5. the new email mentions the first one lightly.
// Pure: the server action (lead-generation.ts try_again), the chat card (chat-lead-action.ts) and
// the board's button all read these rules. The browser keeps a copy of the numbers
// (assistant-lead-board*.js) pinned by tests/lead-try-again.test.ts.

export const TRY_AGAIN_GAP_DAYS = 90;
/** The highest round a lead may reach. Round 1 is the first approach. */
export const TRY_AGAIN_MAX_ROUND = 2;
/** Most leads one "Try again later" click (board bulk, chat) may take. */
export const TRY_AGAIN_BULK_MAX = 10;

export type TryAgainBlockCode = 'not_no_reply' | 'already_tried' | 'erased' | 'too_soon' | 'never_emailed';

export interface TryAgainInput {
    /** The lead's board group (assistant_records.board_group). Only 'no_reply' qualifies. */
    group: string | null | undefined;
    /** data.outreachRound (absent = 1). */
    round: unknown;
    erased: boolean;
    /** The last email sent to this lead (newest outbound lead_messages row), or null. */
    lastOutboundAt: Date | string | null | undefined;
    now?: Date;
}

/** When Try again later becomes available: 90 days after the last email. Null when never emailed. */
export function tryAgainAvailableFrom(lastOutboundAt: Date | string | null | undefined): Date | null {
    if (!lastOutboundAt) return null;
    const t = new Date(lastOutboundAt).getTime();
    return Number.isNaN(t) ? null : new Date(t + TRY_AGAIN_GAP_DAYS * 86_400_000);
}

/** Why a lead can't be tried again now, in plain words — or null when it can. */
export function tryAgainBlock(i: TryAgainInput): { code: TryAgainBlockCode; message: string; availableFrom?: string } | null {
    if (i.erased) return { code: 'erased', message: 'This prospect asked to be erased, so they can’t be contacted again.' };
    const round = typeof i.round === 'number' && Number.isFinite(i.round) ? i.round : 1;
    if (round >= TRY_AGAIN_MAX_ROUND) return { code: 'already_tried', message: 'You’ve already tried this lead a second time. Leads get one second approach, not more.' };
    if (i.group !== 'no_reply') return { code: 'not_no_reply', message: 'Only leads under Closed › No reply can be tried again: the follow-ups ran and nobody answered.' };
    const from = tryAgainAvailableFrom(i.lastOutboundAt);
    if (!from) return { code: 'never_emailed', message: 'There’s no sent email on this lead to follow on from.' };
    const now = (i.now ?? new Date()).getTime();
    if (now < from.getTime()) {
        const day = from.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
        return { code: 'too_soon', message: `Too soon: leads can be tried again ${TRY_AGAIN_GAP_DAYS} days after the last email, so from ${day}.`, availableFrom: from.toISOString() };
    }
    return null;
}

/**
 * The drafting instruction for a second approach. It must not pretend to be a first contact: it
 * mentions the earlier email lightly (owner decision 5), gives a fresh reason to write, and keeps
 * the first email's rules (short, no link, one easy question).
 */
export function secondApproachBlock(prev: { sentAt?: string | null; subject?: string | null; body?: string | null }): string {
    const when = prev.sentAt ? new Date(prev.sentAt) : null;
    const month = when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString('en-GB', { month: 'long', timeZone: 'Europe/London' }) : null;
    return `THIS IS A SECOND APPROACH. We emailed this lead before${month ? ` in ${month}` : ''}, followed up, and got no reply. That was at least ${TRY_AGAIN_GAP_DAYS} days ago.
- Mention the earlier email ONCE and lightly, early on (for example "I got in touch${month ? ` in ${month}` : ' a while ago'} about …"). Never apologise for writing again, never guilt them for not replying, and never say "just following up" or "circling back".
- Give a fresh, specific reason to write now. Do not repeat the first email's pitch or wording.
- Make it easy to say no: one short, low-effort question.
- Everything else about a first email still applies: under 75 words, no link, no attachment.

THE EARLIER EMAIL (for context only — do not copy it):
Subject: ${String(prev.subject ?? '').slice(0, 300)}
${String(prev.body ?? '').slice(0, 1500)}`;
}
