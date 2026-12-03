// src/lib/lead-board-stage.ts
// Keeps assistant_records.board_stage (the Leads board's group for each lead) up to date.
// docs/lead-board-plan.md §2 "What it needs underneath", step 1.
//
// DB triggers (db/z-lead-board-stage.sql) MARK a lead in lead_board_dirty whenever something its
// stage reads changes — its approval status or data, its thread, its follow-up plan. This file
// recomputes marked leads with the one rule (src/config/lead-board-stage.ts) and clears the marks.
//
// Called from:
//   • the nightly lead sweep (run-lead-sweeps.ts / lead-board-stage-sweep.ts) — drains everything;
//   • the board's own reads (step 2) — refreshes ONE assistant's marks before counting, so what the
//     user sees is never older than their last click;
//   • scripts/refresh-lead-board-stages.ts — the backfill after the SQL is applied.
//
// ── Race safety ──────────────────────────────────────────────────────────────
// A mark is deleted only if its marked_at is still the value read at the start (compared as TEXT:
// a JS Date drops the microseconds Postgres keeps, and the equality would never match). So a lead
// changed while this ran keeps its mark and is recomputed next time — never left stale.

import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { assistantRecords, leadBoardDirty, leadThreads, sequenceEnrolments } from '../../db/schema';
import { leadBoardStage } from '../config/lead-board-stage';

type Db = ReturnType<typeof getDb>;

export interface RefreshScope {
    orgId?: number;
    assistantId?: number;
    /** Marked leads handled in one pass. */
    limit?: number;
}

export interface RefreshResult {
    /** Marks read and recomputed this pass. */
    refreshed: number;
    /** Leads whose stored stage, group or attention flag actually changed. */
    changed: number;
    /** Marks cleared (fewer than refreshed when a lead changed again mid-pass). */
    cleared: number;
}

const DEFAULT_LIMIT = 500;

/** One pass: recompute up to `limit` marked leads in scope and clear their marks. */
export async function refreshLeadBoardStages(db: Db, scope: RefreshScope = {}): Promise<RefreshResult> {
    const limit = Math.max(1, Math.min(scope.limit ?? DEFAULT_LIMIT, 2000));
    const where: SQL[] = [eq(assistantRecords.recordType, 'lead')];
    if (scope.orgId != null) where.push(eq(assistantRecords.organisationId, scope.orgId));
    if (scope.assistantId != null) where.push(eq(assistantRecords.aiAssistantId, scope.assistantId));

    const marked = await db
        .select({
            id: assistantRecords.id,
            markedAt: sql<string>`${leadBoardDirty.markedAt}::text`,
            approvalStatus: assistantRecords.approvalStatus,
            data: assistantRecords.data,
            boardStage: assistantRecords.boardStage,
            boardGroup: assistantRecords.boardGroup,
            boardNeedsAttention: assistantRecords.boardNeedsAttention,
        })
        .from(leadBoardDirty)
        .innerJoin(assistantRecords, eq(assistantRecords.id, leadBoardDirty.recordId))
        .where(and(...where))
        .orderBy(asc(leadBoardDirty.markedAt))
        .limit(limit);

    if (!marked.length) return { refreshed: 0, changed: 0, cleared: 0 };
    const ids = marked.map((m) => m.id);

    // The NEWEST thread per lead is the live conversation — same choice as lead-threads.ts `board`.
    const threadRows = await db
        .select({ id: leadThreads.id, recordId: leadThreads.assistantRecordId, state: leadThreads.state, createdAt: leadThreads.createdAt })
        .from(leadThreads)
        .where(inArray(leadThreads.assistantRecordId, ids))
        .orderBy(desc(leadThreads.updatedAt), desc(leadThreads.id));
    const threadByRecord = new Map<number, { id: number; state: string; createdAt: Date | null }>();
    for (const t of threadRows) {
        if (t.recordId != null && !threadByRecord.has(t.recordId)) threadByRecord.set(t.recordId, { id: t.id, state: t.state, createdAt: t.createdAt ?? null });
    }

    const threadIds = [...threadByRecord.values()].map((t) => t.id);
    const enrolRows = !threadIds.length ? [] : await db
        .select({
            threadId: sequenceEnrolments.leadThreadId,
            state: sequenceEnrolments.state,
            haltReason: sequenceEnrolments.haltReason,
            lastError: sequenceEnrolments.lastError,
        })
        .from(sequenceEnrolments)
        .where(inArray(sequenceEnrolments.leadThreadId, threadIds));
    const enrolByThread = new Map(enrolRows.map((e) => [e.threadId, e]));

    const updates: SQL[] = [];
    for (const m of marked) {
        const thread = threadByRecord.get(m.id) ?? null;
        const e = thread ? enrolByThread.get(thread.id) ?? null : null;
        const r = leadBoardStage({
            approvalStatus: m.approvalStatus,
            data: m.data,
            threadState: thread?.state ?? null,
            enrolment: e ? { state: e.state, haltReason: e.haltReason, lastError: e.lastError } : null,
            threadCreatedAt: thread?.createdAt ?? null,
        });
        if (r.stage !== m.boardStage || r.group !== m.boardGroup || r.needsAttention !== m.boardNeedsAttention) {
            updates.push(sql`(${m.id}::int, ${r.stage}::text, ${r.group}::text, ${r.needsAttention}::boolean)`);
        }
    }

    if (updates.length) {
        // Touches ONLY the board_* columns: updated_at is left alone (lists ordered by it must not
        // reshuffle because a cache was filled), and the record trigger ignores this write.
        await db.execute(sql`
            UPDATE assistant_records AS r
               SET board_stage = v.stage, board_group = v.grp, board_needs_attention = v.att
              FROM (VALUES ${sql.join(updates, sql`, `)}) AS v(id, stage, grp, att)
             WHERE r.id = v.id`);
    }

    const marks = marked.map((m) => sql`(${m.id}::int, ${m.markedAt}::timestamptz)`);
    const cleared = await db.execute<{ record_id: number }>(sql`
        DELETE FROM lead_board_dirty AS d
         USING (VALUES ${sql.join(marks, sql`, `)}) AS v(id, m)
         WHERE d.record_id = v.id AND d.marked_at = v.m
        RETURNING d.record_id`);

    return { refreshed: marked.length, changed: updates.length, cleared: cleared.length };
}

/**
 * Pass after pass until nothing is marked in scope or the time budget is spent. A pass that clears
 * nothing (every lead changed again mid-pass) also stops it, so a hot lead cannot spin the loop.
 */
export async function drainLeadBoardStages(
    db: Db,
    scope: RefreshScope & { budgetMs?: number } = {},
): Promise<RefreshResult & { passes: number; exhausted: boolean }> {
    const started = Date.now();
    const budget = scope.budgetMs ?? 20_000;
    const total = { refreshed: 0, changed: 0, cleared: 0, passes: 0, exhausted: false };
    for (;;) {
        const r = await refreshLeadBoardStages(db, scope);
        total.passes++;
        total.refreshed += r.refreshed;
        total.changed += r.changed;
        total.cleared += r.cleared;
        if (r.refreshed === 0) { total.exhausted = true; break; }
        if (r.cleared === 0) break;
        if (Date.now() - started > budget) break;
    }
    return total;
}
