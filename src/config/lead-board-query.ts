// src/config/lead-board-query.ts
// The pure half of the Leads board's server reads (docs/lead-board-plan.md §2, step 2): which
// stages and filters a request may ask for, how big a page is, and the paging cursor.
// The SQL lives in netlify/functions/lead-board.ts; everything here is unit-tested without a DB.

import { LEAD_BOARD_STAGES, type LeadBoardStage } from './lead-board-stage';

/** Rows per "Show 25 more" (owner decision 2, 2026-12-02). */
export const LEAD_BOARD_PAGE_SIZE = 25;

/**
 * Most leads one "Select all N in this group" may resolve to. Bulk actions then run through each
 * action's existing server path in chunks; past this, the user narrows the selection first.
 */
export const LEAD_BOARD_SELECT_CAP = 5000;

/** The board's visible groups, top to bottom. 'deleted' is asked for explicitly, never by default. */
export const LEAD_BOARD_VISIBLE_STAGES = LEAD_BOARD_STAGES.filter((s) => s !== 'deleted') as Exclude<LeadBoardStage, 'deleted'>[];

export const LEAD_BOARD_RATINGS = ['hot', 'warm', 'cold', 'unrated'] as const;
export type LeadBoardRating = typeof LEAD_BOARD_RATINGS[number];

/** Closed's quick filters, plus every other group a row can carry (lead-board-stage.ts). */
export const LEAD_BOARD_GROUPS = [
    'new', 'review', 'send_yourself', 'queued', 'chasing', 'no_follow_ups', 'outside_app', 'replied',
    'won', 'lost', 'disqualified', 'no_reply', 'opted_out', 'archived', 'deleted',
] as const;
export type LeadBoardGroupFilter = typeof LEAD_BOARD_GROUPS[number];

export interface LeadBoardFilter {
    /** Free text over company, contact, email, industry and website. Trimmed, max 100 chars. */
    q: string | null;
    rating: LeadBoardRating | null;
    group: LeadBoardGroupFilter | null;
    /** Only leads flagged as needing the user (e.g. reconnect the mailbox). */
    attention: boolean;
    /** Has a contact address ('yes') or not ('no'). */
    contact: 'yes' | 'no' | null;
    /** Where the lead came from (assistant_records.source). */
    source: LeadBoardSource | null;
    /** Only leads with a fresh Why now reason (data.intel.whyNow.date within WHY_NOW_FRESH_DAYS). */
    whyNow: boolean;
    /** Search the conversation emails too, not just company / contact / email / industry / website. */
    inEmails: boolean;
}

export const LEAD_BOARD_SOURCES = ['agent', 'manual', 'csv_import', 'chat', 'integration'] as const;
export type LeadBoardSource = typeof LEAD_BOARD_SOURCES[number];

export function isLeadBoardStage(v: unknown): v is LeadBoardStage {
    return typeof v === 'string' && (LEAD_BOARD_STAGES as readonly string[]).includes(v);
}

/** Read the filter from query-string-like params. Anything unknown is dropped, never an error. */
export function parseLeadBoardFilter(p: Record<string, unknown> | null | undefined): LeadBoardFilter {
    const get = (k: string) => (p && typeof p[k] === 'string' ? (p[k] as string) : '');
    const q = get('q').trim().slice(0, 100);
    const rating = get('rating');
    const group = get('group');
    const attention = get('attention');
    const contact = get('contact');
    const source = get('source');
    const on = (k: string) => get(k) === '1' || get(k) === 'true';
    return {
        q: q || null,
        rating: (LEAD_BOARD_RATINGS as readonly string[]).includes(rating) ? rating as LeadBoardRating : null,
        group: (LEAD_BOARD_GROUPS as readonly string[]).includes(group) ? group as LeadBoardGroupFilter : null,
        attention: attention === '1' || attention === 'true',
        contact: contact === 'yes' || contact === 'no' ? contact : null,
        source: (LEAD_BOARD_SOURCES as readonly string[]).includes(source) ? source as LeadBoardSource : null,
        whyNow: on('whyNow'),
        inEmails: on('inEmails'),
    };
}

/** Escape a user's text for ILIKE: `%`, `_` and `\` are literal, the match is "contains". */
export function ilikeContains(q: string): string {
    return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ── Paging cursor ────────────────────────────────────────────────────────────
// Keyset paging: the cursor is the last row's sort key. Every stage's sort is expressed as plain
// numbers, all ascending (lead-board.ts stageSortKeys), so a cursor is just a short number array
// and the "after this row" test is one row comparison. Base64url JSON: opaque to the browser,
// readable in a log.

/** How many numbers each stage's sort key has. */
export const LEAD_BOARD_SORT_KEY_LENGTH: Record<LeadBoardStage, number> = {
    new: 3,          // rating rank, newest first, id
    to_approve: 2,   // oldest first, id
    emailed: 2,      // next chase soonest (none last), id
    replied: 2,      // newest reply first, id
    won: 2,          // most recently touched first, id
    closed: 2,
    deleted: 2,
};

export function encodeLeadBoardCursor(key: number[]): string {
    return Buffer.from(JSON.stringify(key)).toString('base64url');
}

/** The cursor's numbers, or null when it is missing, malformed or the wrong length for the stage. */
export function decodeLeadBoardCursor(raw: unknown, stage: LeadBoardStage): number[] | null {
    if (typeof raw !== 'string' || !raw || raw.length > 200) return null;
    try {
        const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
        if (!Array.isArray(v) || v.length !== LEAD_BOARD_SORT_KEY_LENGTH[stage]) return null;
        if (!v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
        return v;
    } catch {
        return null;
    }
}
