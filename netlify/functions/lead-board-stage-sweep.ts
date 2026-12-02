// netlify/functions/lead-board-stage-sweep.ts
// Nightly: recompute the Leads board group of every lead a DB trigger marked, across all tenants.
// docs/lead-board-plan.md §2, step 1. The rule: src/config/lead-board-stage.ts. The work:
// src/lib/lead-board-stage.ts. The marks: db/z-lead-board-stage.sql.
//
// The board refreshes ONE assistant's marks itself when it is opened (step 2), so this is the
// catch-up for workspaces nobody opened today, and the drain for the first backfill. It writes only
// the board_* cache columns and never changes what a lead IS.
//
// Scheduled in netlify.toml (production only); staging runs it through run-lead-sweeps.ts.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { drainLeadBoardStages } from '../../src/lib/lead-board-stage';

export async function sweepLeadBoardStages(budgetMs = 18_000) {
    const r = await drainLeadBoardStages(getDb(), { budgetMs });
    // `exhausted: false` = marks left for the next run (a large backfill takes several).
    console.log('[lead-board-stage-sweep]', JSON.stringify(r));
    return r;
}

export default withLambda(async () => {
    try {
        const r = await sweepLeadBoardStages();
        return { statusCode: 200, body: JSON.stringify({ ok: true, ...r }) };
    } catch (err) {
        console.error('[lead-board-stage-sweep] failed', err);
        return { statusCode: 500, body: JSON.stringify({ ok: false }) };
    }
});
