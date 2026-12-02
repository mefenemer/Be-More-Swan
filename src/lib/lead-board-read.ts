// src/lib/lead-board-read.ts
// The Leads board's database reads (docs/lead-board-plan.md §2, step 2), used by
// netlify/functions/lead-board.ts. Kept apart from the handler so tests can drive them on a
// transaction with seeded leads. Every function is scoped to ONE org + assistant; the handler does
// the auth and the ownership check before calling any of them.

import { sql, type SQL } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { drainLeadBoardStages, refreshLeadBoardStages } from './lead-board-stage';
import { LEAD_RECIPIENT_SQL_PATHS, leadAssistantStep } from '../config/lead-recipient';
import { csvCell } from '../utils/shop-orders';
import { WHY_NOW_FRESH_DAYS } from '../config/lead-why-now';
import type { LeadBoardStage } from '../config/lead-board-stage';
import {
    LEAD_BOARD_PAGE_SIZE, LEAD_BOARD_SELECT_CAP, LEAD_BOARD_VISIBLE_STAGES,
    encodeLeadBoardCursor, ilikeContains,
    type LeadBoardFilter,
} from '../config/lead-board-query';

type Db = ReturnType<typeof getDb>;
type RowRecord = Record<string, unknown>;

/** Naive UTC timestamp → ISO string, formatted in SQL so no driver or local-timezone shift applies. */
const iso = (col: SQL) => sql`to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const epoch = (col: SQL) => sql`extract(epoch from ${col})::float8`;

/**
 * The rating, lower-cased and trimmed. The chat path stores the model's rating as written ("Hot"),
 * and the other readers (chat-orchestrator.ts) lower-case it; a case-sensitive match would sort a
 * "Hot" lead with the unrated ones and hide it from the Hot filter.
 */
const ratingSql = sql`lower(btrim(coalesce(r.status, '')))`;

const recipientSql = sql.raw(
    `COALESCE(${LEAD_RECIPIENT_SQL_PATHS.map((p) => `NULLIF(BTRIM(r.data #>> '${p}'), '')`).join(', ')})`,
);

/**
 * Each stage's order as plain numbers, ALL ascending, so the keyset test is one row comparison.
 * Must match LEAD_BOARD_SORT_KEY_LENGTH (src/config/lead-board-query.ts) and the plan's §2 rule 2.
 */
export function stageSortKeys(stage: LeadBoardStage): SQL[] {
    switch (stage) {
        case 'new': // Hot → Warm → Cold → unrated, newest first inside each (owner decision 3)
            return [
                sql`(CASE ${ratingSql} WHEN 'hot' THEN 0 WHEN 'warm' THEN 1 WHEN 'cold' THEN 2 ELSE 3 END)::float8`,
                sql`-${epoch(sql`r.created_at`)}`,
                sql`(-r.id)::float8`,
            ];
        case 'to_approve': // oldest first; never by updated_at, so editing an email does not move it (Fix #38)
            return [epoch(sql`r.created_at`), sql`r.id::float8`];
        case 'emailed': // next chase soonest; leads with no chase running go last
            return [sql`COALESCE(CASE WHEN e.state = 'active' THEN ${epoch(sql`e.next_send_at`)} END, 1e12)`, sql`r.id::float8`];
        case 'replied': // newest reply first
            return [sql`-COALESCE(${epoch(sql`th.last_inbound_at`)}, ${epoch(sql`r.updated_at`)})`, sql`(-r.id)::float8`];
        default: // won, closed, deleted: most recently touched first
            return [sql`-${epoch(sql`r.updated_at`)}`, sql`(-r.id)::float8`];
    }
}

/**
 * Just enough of a lead's data for leadAssistantStep (src/config/lead-recipient.ts) — the rule the
 * All leads table, its bulk "next step" and the chat use to decide whether research is still due.
 * Read as a few short columns instead of the whole `data` (which carries drafts and research), then
 * rebuilt into the shape the rule reads by stepInputFromColumns. Truthiness matches the rule's `!d.x`.
 */
export const stepColumns = sql`r.approval_status AS step_approval,
    r.data->>'erasedAt' AS step_erased,
    r.data->'dealOutcome'->>'outcome' AS step_outcome,
    r.data->>'outreachSentAt' AS step_sent,
    (r.data->'intel' IS NOT NULL AND r.data->'intel' NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)) AS step_has_intel,
    ${recipientSql} AS step_recipient,
    r.data->>'outreachStage' AS step_stage,
    (NULLIF(BTRIM(r.data #>> '{outreachDraft,body}'), '') IS NOT NULL) AS step_has_draft`;

/** The minimal data object that gives leadAssistantStep the same answer as the full record. */
export function stepInputFromColumns(r: RowRecord): { approvalStatus: string; data: Record<string, unknown> } {
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const data: Record<string, unknown> = {};
    if (str(r.step_erased) !== undefined) data.erasedAt = r.step_erased;
    if (r.step_outcome) data.dealOutcome = { outcome: r.step_outcome };
    if (str(r.step_sent) !== undefined) data.outreachSentAt = r.step_sent;
    if (r.step_has_intel === true) data.intel = true;
    if (str(r.step_recipient)) data.contactEmail = r.step_recipient;
    if (str(r.step_stage) !== undefined) data.outreachStage = r.step_stage;
    if (r.step_has_draft === true) data.outreachDraft = { body: 'x' };
    return { approvalStatus: String(r.step_approval ?? ''), data };
}

export function stepOfRow(r: RowRecord) {
    const i = stepInputFromColumns(r);
    return leadAssistantStep(i.approvalStatus, i.data).step;
}

/** The WHERE for one assistant's leads under the user's search/filters (stage added by callers). */
function baseWhere(orgId: number, assistantId: number, f: LeadBoardFilter): SQL {
    const parts: SQL[] = [
        sql`r.organisation_id = ${orgId}`,
        sql`r.ai_assistant_id = ${assistantId}`,
        sql`r.record_type = 'lead'`,
    ];
    if (f.q) {
        const like = ilikeContains(f.q);
        // "Also search emails": the conversation's messages too (the old Conversations tab searched
        // excerpts). Opt-in, because it reads lead_messages for every lead in scope.
        const inEmails = f.inEmails
            ? sql` OR EXISTS (SELECT 1 FROM lead_threads t JOIN lead_messages m ON m.lead_thread_id = t.id
                    WHERE t.assistant_record_id = r.id AND t.organisation_id = r.organisation_id
                      AND (m.body ILIKE ${like} OR m.subject ILIKE ${like}))`
            : sql``;
        parts.push(sql`(r.title ILIKE ${like}
            OR (r.data->>'contactName') ILIKE ${like}
            OR ${recipientSql} ILIKE ${like}
            OR (r.data->>'industry') ILIKE ${like}
            OR (r.data->>'domain') ILIKE ${like}${inEmails})`);
    }
    if (f.contact === 'yes') parts.push(sql`${recipientSql} IS NOT NULL`);
    if (f.contact === 'no') parts.push(sql`${recipientSql} IS NULL`);
    if (f.source) parts.push(sql`r.source = ${f.source}`);
    if (f.whyNow) {
        // data.intel.whyNow.date is YYYY-MM-DD (src/config/lead-why-now.ts); anything else never matches.
        // CASE makes the checks run before the cast; pg_input_is_valid (Postgres 16+, both DBs on 17)
        // drops an impossible date like 2026-02-30, so a bad value never matches and never 500s.
        parts.push(sql`(CASE WHEN (r.data #>> '{intel,whyNow,date}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                AND pg_input_is_valid(r.data #>> '{intel,whyNow,date}', 'date')
            THEN (r.data #>> '{intel,whyNow,date}')::date >= current_date - ${WHY_NOW_FRESH_DAYS}::int
            ELSE false END)`);
    }
    if (f.rating === 'unrated') parts.push(sql`${ratingSql} NOT IN ('hot','warm','cold')`);
    else if (f.rating) parts.push(sql`${ratingSql} = ${f.rating}`);
    if (f.group) parts.push(sql`r.board_group = ${f.group}`);
    if (f.attention) parts.push(sql`r.board_needs_attention`);
    return sql.join(parts, sql` AND `);
}

/** Re-mark leads with no stage, then recompute this assistant's marked leads. */
export async function freshenLeadBoard(db: Db, orgId: number, assistantId: number) {
    await db.execute(sql`
        INSERT INTO lead_board_dirty (record_id)
        SELECT id FROM assistant_records
         WHERE organisation_id = ${orgId} AND ai_assistant_id = ${assistantId}
           AND record_type = 'lead' AND board_stage IS NULL
        ON CONFLICT (record_id) DO NOTHING`);
    // Drain, not one pass: an assistant with more than one pass of stale leads (an environment where
    // the step 1 backfill has not run yet) would otherwise show counts and a first page that quietly
    // leave the rest out. The budget keeps the request well inside the function timeout; anything
    // still left is caught by the next read or the nightly sweep.
    return drainLeadBoardStages(db, { orgId, assistantId, limit: 1000, budgetMs: 4000 });
}


/** Try again later's two row fields. The last-email lookup runs for No reply rows only. */
const tryAgainCols = sql`CASE WHEN r.board_group = 'no_reply' THEN ${iso(sql`(
        SELECT max(m.occurred_at) FROM lead_messages m JOIN lead_threads t2 ON t2.id = m.lead_thread_id
         WHERE t2.assistant_record_id = r.id AND t2.organisation_id = r.organisation_id AND m.direction = 'outbound')`)} END AS last_email_at,
    CASE WHEN jsonb_typeof(r.data->'outreachRound') = 'number' THEN (r.data->>'outreachRound')::int END AS outreach_round`;

function shapeRow(r: RowRecord, searchName: string | null) {
    const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    return {
        id: Number(r.id),
        title: String(r.title ?? ''),
        stage: r.board_stage as LeadBoardStage,
        group: str(r.board_group),
        needsAttention: !!r.board_needs_attention,
        rating: ['hot', 'warm', 'cold'].includes(String(r.status ?? '').trim().toLowerCase()) ? String(r.status).trim().toLowerCase() : null,
        score: num(r.score),
        contactName: str(r.contact_name),
        contactEmail: str(r.contact_email),
        industry: str(r.industry),
        domain: str(r.domain),
        source: str(r.source),
        searchName,
        nextChaseAt: str(r.next_chase_at),
        // The live conversation (newest thread), for the panel's conversation and Stop follow-ups.
        threadId: r.thread_id == null ? null : Number(r.thread_id),
        // Why it is in Deleted (LeadRetention.REASON_LABELS), for the Deleted group's rows.
        retentionReason: str(r.retention_reason),
        lastReplyAt: str(r.last_reply_at),
        // Try again later (src/config/lead-try-again.ts): the last email, for No reply leads only, and
        // the approach this lead is on (2 = already tried again).
        lastEmailAt: str(r.last_email_at),
        round: num(r.outreach_round) ?? 1,
        // What the assistant can do next on this lead (research / move), by the All leads rule.
        assistantStep: stepOfRow(r),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
    };
}


export async function loadLeadBoardPage(
    db: Db, orgId: number, assistantId: number, stage: LeadBoardStage, filter: LeadBoardFilter, cursor: number[] | null,
) {
    if (!cursor) await freshenLeadBoard(db, orgId, assistantId);

    const keys = stageSortKeys(stage);
    const keyCols = sql.join(keys.map((k, i) => sql`${k} AS ${sql.raw(`k${i}`)}`), sql`, `);
    const keyNames = sql.raw(keys.map((_, i) => `s.k${i}`).join(', '));
    const after = cursor
        ? sql`WHERE (${keyNames}) > (${sql.join(cursor.map((n) => sql`${n}::float8`), sql`, `)})`
        : sql``;

    const rows = await db.execute<RowRecord>(sql`
        SELECT * FROM (
            SELECT r.id, r.title, r.status, r.source, r.board_stage, r.board_group, r.board_needs_attention,
                   CASE WHEN jsonb_typeof(r.data->'score') = 'number' THEN (r.data->>'score')::numeric END AS score,
                   r.data->>'contactName' AS contact_name,
                   ${recipientSql} AS contact_email,
                   r.data->>'industry' AS industry,
                   r.data->>'domain' AS domain,
                   CASE WHEN e.state = 'active' THEN ${iso(sql`e.next_send_at`)} END AS next_chase_at,
                   ${iso(sql`th.last_inbound_at`)} AS last_reply_at,
                   th.id AS thread_id,
                   r.data #>> '{retention,reason}' AS retention_reason,
                   ${tryAgainCols},
                   ${iso(sql`r.created_at`)} AS created_at,
                   ${iso(sql`r.updated_at`)} AS updated_at,
                   ${stepColumns},
                   ${keyCols}
              FROM assistant_records r
              LEFT JOIN LATERAL (
                  SELECT t.id, t.last_inbound_at FROM lead_threads t
                   WHERE t.assistant_record_id = r.id
                   ORDER BY t.updated_at DESC, t.id DESC LIMIT 1
              ) th ON true
              LEFT JOIN sequence_enrolments e ON e.lead_thread_id = th.id
             WHERE ${baseWhere(orgId, assistantId, filter)} AND r.board_stage = ${stage}
        ) s
        ${after}
        ORDER BY ${keyNames}
        LIMIT ${LEAD_BOARD_PAGE_SIZE + 1}`);

    const page = rows.slice(0, LEAD_BOARD_PAGE_SIZE);
    const last = page[page.length - 1];
    const nextCursor = rows.length > LEAD_BOARD_PAGE_SIZE && last
        ? encodeLeadBoardCursor(keys.map((_, i) => Number(last[`k${i}`])))
        : null;

    // "Found by your search …": the search that promoted each lead on THIS page only.
    const ids = page.map((r) => Number(r.id));
    const searchById = new Map<number, string>();
    if (ids.length) {
        const found = await db.execute<{ record_id: number; name: string | null }>(sql`
            SELECT DISTINCT ON (dl.assistant_record_id) dl.assistant_record_id AS record_id, c.name
              FROM discovered_leads dl JOIN discovery_campaigns c ON c.id = dl.campaign_id
             WHERE dl.organisation_id = ${orgId}
               AND dl.assistant_record_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
             ORDER BY dl.assistant_record_id, dl.id DESC`);
        for (const f of found) if (f.name) searchById.set(Number(f.record_id), f.name);
    }

    let total: number | undefined;
    if (!cursor) {
        const [c] = await db.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM assistant_records r
             WHERE ${baseWhere(orgId, assistantId, filter)} AND r.board_stage = ${stage}`);
        total = Number(c?.n ?? 0);
    }

    return {
        stage,
        rows: page.map((r) => shapeRow(r, searchById.get(Number(r.id)) ?? null)),
        nextCursor,
        ...(total !== undefined ? { total } : {}),
    };
}

export async function loadLeadBoardCounts(db: Db, orgId: number, assistantId: number, filter: LeadBoardFilter) {
    const refreshed = await freshenLeadBoard(db, orgId, assistantId);
    const byStage = await db.execute<{ stage: string; n: number }>(sql`
        SELECT r.board_stage AS stage, count(*)::int AS n FROM assistant_records r
         WHERE ${baseWhere(orgId, assistantId, filter)} GROUP BY r.board_stage`);
    const byClosedGroup = await db.execute<{ grp: string; n: number }>(sql`
        SELECT r.board_group AS grp, count(*)::int AS n FROM assistant_records r
         WHERE ${baseWhere(orgId, assistantId, { ...filter, group: null })} AND r.board_stage = 'closed'
         GROUP BY r.board_group`);
    // "Needs you" ignores search and filters: it is what is waiting, not what matches.
    const [needs] = await db.execute<{ to_approve: number; replied: number; attention: number }>(sql`
        SELECT count(*) FILTER (WHERE r.board_stage = 'to_approve')::int AS to_approve,
               count(*) FILTER (WHERE r.board_stage = 'replied')::int AS replied,
               count(*) FILTER (WHERE r.board_needs_attention AND r.board_stage NOT IN ('closed','deleted'))::int AS attention
          FROM assistant_records r
         WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'`);

    const stages: Record<string, number> = Object.fromEntries(LEAD_BOARD_VISIBLE_STAGES.map((s) => [s, 0]));
    let deleted = 0;
    for (const r of byStage) {
        if (r.stage === 'deleted') deleted = Number(r.n);
        else if (r.stage && r.stage in stages) stages[r.stage] = Number(r.n);
    }
    const closedGroups: Record<string, number> = {};
    for (const r of byClosedGroup) if (r.grp) closedGroups[r.grp] = Number(r.n);
    return {
        stages, closedGroups, deleted,
        needsYou: { toApprove: Number(needs?.to_approve ?? 0), replied: Number(needs?.replied ?? 0), attention: Number(needs?.attention ?? 0) },
        refreshed: refreshed.refreshed,
    };
}

/** "Select all N in this group": the exact lead ids, capped at LEAD_BOARD_SELECT_CAP. */
export async function selectLeadBoardIds(
    db: Db, orgId: number, assistantId: number, stages: LeadBoardStage[], filter: LeadBoardFilter,
) {
    await freshenLeadBoard(db, orgId, assistantId);
    const inStages = sql.join(stages.map((s) => sql`${s}`), sql`, `);
    const rows = await db.execute<{ id: number }>(sql`
        SELECT r.id FROM assistant_records r
         WHERE ${baseWhere(orgId, assistantId, filter)} AND r.board_stage IN (${inStages})
         ORDER BY r.id
         LIMIT ${LEAD_BOARD_SELECT_CAP + 1}`);
    const capped = rows.length > LEAD_BOARD_SELECT_CAP;
    const ids = rows.slice(0, LEAD_BOARD_SELECT_CAP).map((r) => Number(r.id));
    let total = ids.length;
    if (capped) {
        const [c] = await db.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM assistant_records r
             WHERE ${baseWhere(orgId, assistantId, filter)} AND r.board_stage IN (${inStages})`);
        total = Number(c?.n ?? ids.length);
    }
    return { ids, total, capped };
}

/**
 * Of these leads, the ones the assistant may take `step` on now — the same filter the All leads
 * bulk "next step" applies (leadAssistantStep), so a bulk "Find contact details" never pays to
 * research a lead that was researched already. Scoped to the org + assistant; ids elsewhere drop.
 */
export async function eligibleLeadBoardIds(
    db: Db, orgId: number, assistantId: number, ids: number[], step: 'research' | 'move_to_outreach' | 'restore',
) {
    const out: number[] = [];
    for (let i = 0; i < ids.length; i += 500) {
        const slice = ids.slice(i, i + 500);
        if (step === 'restore') {
            // Only leads turned down BEFORE anything was sent (Closed › Not a fit via Archive) come back;
            // a lost / disqualified / no-reply lead keeps its outcome (change it on the lead instead).
            const rows = await db.execute<{ id: number }>(sql`
                SELECT r.id FROM assistant_records r
                 WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'
                   AND r.board_group = 'archived' AND r.board_stage = 'closed'
                   AND NULLIF(r.data->>'outreachSentAt', '') IS NULL
                   AND r.data->'dealOutcome'->>'outcome' IS NULL
                   AND NOT EXISTS (SELECT 1 FROM lead_threads t
                                    WHERE t.assistant_record_id = r.id AND t.organisation_id = r.organisation_id)
                   AND r.id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})`);
            for (const r of rows) out.push(Number(r.id));
            continue;
        }
        const rows = await db.execute<RowRecord>(sql`
            SELECT r.id, ${stepColumns} FROM assistant_records r
             WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'
               AND r.id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})`);
        for (const r of rows) if (stepOfRow(r) === step) out.push(Number(r.id));
    }
    const order = new Map(ids.map((id, i) => [id, i]));
    out.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    return { ids: out, checked: ids.length };
}

/**
 * The live conversation (newest thread, as the board and lead-threads.ts `board` choose it) for each
 * of these leads — for bulk "Stop follow-ups" over a selection not loaded on screen.
 */
export async function threadIdsFor(db: Db, orgId: number, assistantId: number, ids: number[]) {
    const out: Record<number, number> = {};
    for (let i = 0; i < ids.length; i += 500) {
        const slice = ids.slice(i, i + 500);
        const rows = await db.execute<{ record_id: number; thread_id: number }>(sql`
            SELECT DISTINCT ON (t.assistant_record_id) t.assistant_record_id AS record_id, t.id AS thread_id
              FROM lead_threads t
             WHERE t.organisation_id = ${orgId} AND t.ai_assistant_id = ${assistantId}
               AND t.assistant_record_id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})
             ORDER BY t.assistant_record_id, t.updated_at DESC, t.id DESC`);
        for (const r of rows) out[Number(r.record_id)] = Number(r.thread_id);
    }
    return out;
}

export const LEAD_BOARD_CSV_HEADERS = ['Company', 'Contact name', 'Email', 'Phone', 'Website', 'Industry', 'Rating', 'Score', 'Stage', 'Added'] as const;
const STAGE_WORD: Record<string, string> = { new: 'New', to_approve: 'To approve', emailed: 'Emailed', replied: 'Replied', won: 'Won', closed: 'Closed', deleted: 'Deleted' };

/** The selected leads as CSV (formula-safe cells), scoped to the org + assistant. */
export async function exportLeadBoardCsv(db: Db, orgId: number, assistantId: number, ids: number[]) {
    const lines = [LEAD_BOARD_CSV_HEADERS.map(csvCell).join(',')];
    for (let i = 0; i < ids.length; i += 500) {
        const slice = ids.slice(i, i + 500);
        const rows = await db.execute<RowRecord>(sql`
            SELECT r.title, r.data->>'contactName' AS contact_name, ${recipientSql} AS contact_email,
                   r.data->>'phone' AS phone, COALESCE(r.data->>'website', r.data->>'domain') AS website,
                   r.data->>'industry' AS industry, lower(btrim(coalesce(r.status, ''))) AS rating,
                   CASE WHEN jsonb_typeof(r.data->'score') = 'number' THEN (r.data->>'score')::numeric END AS score,
                   r.board_stage, to_char(r.created_at, 'YYYY-MM-DD') AS added
              FROM assistant_records r
             WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'
               AND r.id IN (${sql.join(slice.map((id) => sql`${id}`), sql`, `)})
             ORDER BY r.id`);
        for (const r of rows) {
            lines.push([
                r.title, r.contact_name, r.contact_email, r.phone, r.website, r.industry,
                ['hot', 'warm', 'cold'].includes(String(r.rating)) ? String(r.rating) : '',
                r.score ?? '', STAGE_WORD[String(r.board_stage)] || '', r.added,
            ].map(csvCell).join(','));
        }
    }
    return lines.join('\r\n');
}

/**
 * ONE lead as a board row, whatever its stage — for opening a lead's panel from a link (a reply
 * notification names a thread, not a page of the board). Scoped to the org + assistant; null if the
 * lead is not theirs or not a lead.
 */
export async function loadLeadBoardRow(db: Db, orgId: number, assistantId: number, id: number) {
    await refreshLeadBoardStages(db, { orgId, assistantId, limit: 50 });
    const rows = await db.execute<RowRecord>(sql`
        SELECT r.id, r.title, r.status, r.source, r.board_stage, r.board_group, r.board_needs_attention,
               CASE WHEN jsonb_typeof(r.data->'score') = 'number' THEN (r.data->>'score')::numeric END AS score,
               r.data->>'contactName' AS contact_name,
               ${recipientSql} AS contact_email,
               r.data->>'industry' AS industry,
               r.data->>'domain' AS domain,
               CASE WHEN e.state = 'active' THEN ${iso(sql`e.next_send_at`)} END AS next_chase_at,
               ${iso(sql`th.last_inbound_at`)} AS last_reply_at,
               th.id AS thread_id,
               r.data #>> '{retention,reason}' AS retention_reason,
               ${tryAgainCols},
               ${iso(sql`r.created_at`)} AS created_at,
               ${iso(sql`r.updated_at`)} AS updated_at,
               ${stepColumns}
          FROM assistant_records r
          LEFT JOIN LATERAL (
              SELECT t.id, t.last_inbound_at FROM lead_threads t
               WHERE t.assistant_record_id = r.id
               ORDER BY t.updated_at DESC, t.id DESC LIMIT 1
          ) th ON true
          LEFT JOIN sequence_enrolments e ON e.lead_thread_id = th.id
         WHERE r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId}
           AND r.record_type = 'lead' AND r.id = ${id} AND r.board_stage IS NOT NULL
         LIMIT 1`);
    if (!rows[0]) return null;
    // Same "Found by your search …" line the row has on a page of the board.
    const found = await db.execute<{ name: string | null }>(sql`
        SELECT c.name FROM discovered_leads dl JOIN discovery_campaigns c ON c.id = dl.campaign_id
         WHERE dl.organisation_id = ${orgId} AND dl.assistant_record_id = ${id}
         ORDER BY dl.id DESC LIMIT 1`);
    return shapeRow(rows[0], found[0]?.name || null);
}
