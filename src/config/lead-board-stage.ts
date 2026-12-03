// src/config/lead-board-stage.ts
// Which group of the Leads board a lead sits in — New, To approve, Emailed, Replied, Won, Closed —
// or Deleted (the foot-of-tab section). docs/lead-board-plan.md §1, step 1.
//
// ── Not a new rule: a FOLD of two existing ones ─────────────────────────────
// The board does not decide anything the Outreach tab does not already decide. It reads:
//   • leadOutreachPhase (src/config/lead-outreach-phase.ts) — where the lead is in its outreach;
//   • isInOutreachReview (src/config/lead-recipient.ts) — whether a not-yet-sent lead is ready to
//     approve (address + draft, or a person moved it there) or still being worked up;
//   • the retention stamp (src/config/lead-retention.ts) — whether the 30-day sweep, or a delete,
//     moved it to the Deleted section.
// Change one of those and the board follows. Do not add a precedence rule here that one of them
// should own: two places deciding "is this lead sent?" is how the Outreach tab ended up with three.
//
// ── Why the answer is STORED ────────────────────────────────────────────────
// The board pages and counts on the server (a workspace can hold thousands of leads), and the
// phase is worked out from four inputs in three tables. assistant_records.board_stage is a cached
// copy of this function's answer, refreshed by src/lib/lead-board-stage.ts whenever a DB trigger
// marks the lead stale (db/z-lead-board-stage.sql). The cache never decides; this function does.
//
// Pure and import-light on purpose: unit-tested directly, and safe to stringify later if the
// browser ever needs it.

import { leadOutreachPhase, type LeadOutreachEnrolment, type LeadOutreachGroup } from './lead-outreach-phase';
import { isInOutreachReview } from './lead-recipient';
import { RETENTION_FIELD, RETENTION_DELETED_FIELD } from './lead-retention';

/** The board's groups, top to bottom, plus the Deleted section (never a group on the board). */
export const LEAD_BOARD_STAGES = ['new', 'to_approve', 'emailed', 'replied', 'won', 'closed', 'deleted'] as const;
export type LeadBoardStage = typeof LEAD_BOARD_STAGES[number];

export const LEAD_BOARD_STAGE_LABELS: Record<LeadBoardStage, string> = {
    new: 'New',
    to_approve: 'To approve',
    emailed: 'Emailed',
    replied: 'Replied',
    won: 'Won',
    closed: 'Closed',
    deleted: 'Deleted',
};

/**
 * The finer reason inside a stage. The outreach phase's own groups, plus 'new' for a pending lead
 * that is not ready to approve and 'deleted' for the retention section. Closed's quick filters
 * (No reply · Lost · Opted out) and each row's grey reason line read this.
 */
export type LeadBoardGroup = LeadOutreachGroup | 'new' | 'deleted';

export interface LeadBoardStageInput {
    approvalStatus?: string | null;
    data?: unknown;
    threadState?: string | null;
    enrolment?: LeadOutreachEnrolment | null;
    /** The thread's created_at — a second approach ignores the first approach's thread (lead-outreach-phase.ts step 5). */
    threadCreatedAt?: string | Date | null;
}

export interface LeadBoardStageResult {
    stage: LeadBoardStage;
    group: LeadBoardGroup;
    needsAttention: boolean;
}

function retentionDeleted(data: unknown): boolean {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const r = (data as Record<string, unknown>)[RETENTION_FIELD];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    const at = (r as Record<string, unknown>)[RETENTION_DELETED_FIELD];
    return typeof at === 'string' && at.trim() !== '';
}

/** The one answer to "which group of the Leads board is this lead in?". */
export function leadBoardStage(input: LeadBoardStageInput): LeadBoardStageResult {
    const i = input || {};

    // Deleted first: a moved lead is in the Deleted section whatever it was before (it keeps its
    // approval status — "rejected, then dropped" and "never reviewed, then dropped" are both here).
    if (retentionDeleted(i.data)) return { stage: 'deleted', group: 'deleted', needsAttention: false };

    const p = leadOutreachPhase({
        approvalStatus: i.approvalStatus ?? null,
        data: i.data,
        threadState: i.threadState ?? null,
        enrolment: i.enrolment ?? null,
        threadCreatedAt: i.threadCreatedAt ?? null,
    });

    switch (p.phase) {
        case 'archived':
            return { stage: 'closed', group: p.group, needsAttention: false };
        case 'finished':
            return { stage: p.group === 'won' ? 'won' : 'closed', group: p.group, needsAttention: false };
        case 'replied':
            return { stage: 'replied', group: p.group, needsAttention: p.needsAttention };
        case 'following_up':
            return { stage: 'emailed', group: p.group, needsAttention: p.needsAttention };
        case 'to_approve':
        default:
            // Approved but unsent is the user's to send — it is waiting on them, so To approve.
            if (p.group === 'send_yourself') return { stage: 'to_approve', group: p.group, needsAttention: p.needsAttention };
            // Approved and waiting under the daily cap: the app sends it, so it sits with Emailed.
            if (p.group === 'queued') return { stage: 'emailed', group: p.group, needsAttention: false };
            // Pending: ready to approve (address + draft, or a person moved it there) or still New.
            return isInOutreachReview(i.data)
                ? { stage: 'to_approve', group: 'review', needsAttention: p.needsAttention }
                : { stage: 'new', group: 'new', needsAttention: p.needsAttention };
    }
}
