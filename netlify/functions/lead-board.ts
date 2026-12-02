// netlify/functions/lead-board.ts
// The Leads board's server reads — docs/lead-board-plan.md §2, step 2. Nothing calls this yet; the
// board UI (step 3) does.
//
//   GET  ?assistantId&stage=<stage>[&cursor][&q][&rating][&group][&attention=1]
//        → { stage, rows, nextCursor, total? }        25 rows of ONE group, keyset-paged.
//                                                     `total` only on the first page (no cursor).
//   GET  ?assistantId&counts=1[&q][&rating][&group][&attention=1]
//        → { stages: {new,…,closed}, closedGroups: {no_reply,…}, needsYou: {toApprove, replied, attention}, deleted }
//   GET  ?assistantId&row=<id>  → { row }                   ONE lead as a board row (opening a lead from a link)
//   POST { assistantId, action: 'eligible', ids: [...], step: 'research'|'move_to_outreach' }
//        → { ids, checked }                              the leads the assistant may take that step on
//                                                     now (leadAssistantStep, the All leads rule).
//   POST { assistantId, action: 'threads', ids: [...] } → { threads: { recordId: threadId } }   (bulk Stop follow-ups)
//   POST { assistantId, action: 'export', ids: [...] }  → { csv }                                (Export CSV of a selection)
//   POST { assistantId, action: 'select', stages: [...], q?, rating?, group?, attention? }
//        → { ids, total, capped }                     "Select all N in this group": the exact leads,
//                                                     so the board can run each bulk action through
//                                                     its EXISTING server path in chunks.
//
// ── Why bulk actions are not done here ───────────────────────────────────────
// Every bulk action already has a server path that carries rules this file must not copy: delete
// banks the rejection reason and offers the domain exclusion, approve-and-send runs the do-not-contact
// and named-inbox gates (src/components/lead-bulk-send.js), outcomes halt the follow-ups. A second
// "by filter" implementation of each would be a second place to keep them right. So this endpoint
// only resolves WHICH leads a selection means; the actions stay where they are. Approve & send over
// 50 becomes a background job in Phase 1b (owner decision 6), not here.
//
// ── Freshness ────────────────────────────────────────────────────────────────
// board_stage is a cache (src/lib/lead-board-stage.ts). The counts call and every FIRST page bring
// this assistant's marked leads up to date before reading, and re-mark any lead with no stage at
// all (a mark that failed — the trigger only warns). Later pages do not refresh, so "Show 25 more"
// pages over the same order the first page saw.
//
// Auth: aura_session + requireTenant; the assistant must be in the caller's org AND one the
// member may open (assistant-access.ts — invited members see only the assistants they were given).

import { and, eq } from 'drizzle-orm';
import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { aiAssistants } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { canAccessAssistant } from '../../src/utils/assistant-access';
import { eligibleLeadBoardIds, exportLeadBoardCsv, loadLeadBoardCounts, loadLeadBoardPage, loadLeadBoardRow, selectLeadBoardIds, threadIdsFor } from '../../src/lib/lead-board-read';
import { LEAD_BOARD_SELECT_CAP, decodeLeadBoardCursor, isLeadBoardStage, parseLeadBoardFilter } from '../../src/config/lead-board-query';

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export default withLambda(async (event) => {
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const orgId = ctx.organisationId;

    const params = event.httpMethod === 'POST'
        ? (() => { try { return JSON.parse(event.body || '{}'); } catch { return null; } })()
        : (event.queryStringParameters || {});
    if (!params || typeof params !== 'object') return json(400, { error: 'Invalid JSON.' });

    const assistantId = Number(params.assistantId);
    if (!Number.isInteger(assistantId)) return json(400, { error: 'assistantId is required.' });
    if (!canAccessAssistant(ctx.assistantAccess, assistantId)) return json(404, { error: 'Assistant not found.' });
    const [owned] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
    if (!owned) return json(404, { error: 'Assistant not found.' });

    // POST params arrive as JSON values, GET ones as strings; the parser reads strings.
    const asStrings = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v]));
    const filter = parseLeadBoardFilter(asStrings);

    try {
        if (event.httpMethod === 'POST') {
            if (params.action === 'threads' || params.action === 'export') {
                const ids = Array.isArray(params.ids) ? params.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
                if (!ids.length) return json(400, { error: 'Say which leads.' });
                if (ids.length > LEAD_BOARD_SELECT_CAP) return json(400, { error: 'Too many leads at once.' });
                if (params.action === 'threads') return json(200, { threads: await threadIdsFor(db, orgId, assistantId, ids) });
                return json(200, { csv: await exportLeadBoardCsv(db, orgId, assistantId, ids) });
            }
            if (params.action === 'eligible') {
                // Which of these leads the assistant may research / move now (the All leads rule).
                const step = params.step === 'move_to_outreach' ? 'move_to_outreach' : params.step === 'research' ? 'research' : params.step === 'restore' ? 'restore' : null;
                const ids = Array.isArray(params.ids) ? params.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
                if (!step || !ids.length) return json(400, { error: 'Say which leads and which step.' });
                if (ids.length > LEAD_BOARD_SELECT_CAP) return json(400, { error: 'Too many leads at once.' });
                return json(200, await eligibleLeadBoardIds(db, orgId, assistantId, ids, step));
            }
            if (params.action !== 'select') return json(400, { error: 'Unknown action.' });
            const stages = Array.isArray(params.stages) ? params.stages.filter(isLeadBoardStage) : [];
            if (!stages.length) return json(400, { error: 'Choose at least one stage.' });
            return json(200, await selectLeadBoardIds(db, orgId, assistantId, stages, filter));
        }
        if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });

        if (params.counts) return json(200, await loadLeadBoardCounts(db, orgId, assistantId, filter));
        if (params.row) {
            const rowId = Number(params.row);
            if (!Number.isInteger(rowId) || rowId <= 0) return json(400, { error: 'Bad lead id.' });
            const row = await loadLeadBoardRow(db, orgId, assistantId, rowId);
            return row ? json(200, { row }) : json(404, { error: 'Lead not found.' });
        }

        const stage = params.stage;
        if (!isLeadBoardStage(stage)) return json(400, { error: 'Unknown stage.' });
        const cursor = params.cursor ? decodeLeadBoardCursor(params.cursor, stage) : null;
        if (params.cursor && !cursor) return json(400, { error: 'Bad cursor.' });
        return json(200, await loadLeadBoardPage(db, orgId, assistantId, stage, filter, cursor));
    } catch (err) {
        console.error('[lead-board]', err);
        return json(500, { error: 'Could not load the board.' });
    }
});
