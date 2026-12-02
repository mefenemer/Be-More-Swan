// scripts/refresh-lead-board-stages.ts
// Backfill / catch-up for the Leads board's stored stage (docs/lead-board-plan.md, step 1).
//
// db/z-lead-board-stage.sql marks every existing lead in lead_board_dirty; the nightly sweep drains
// them 18 seconds at a time. Run this once after applying the SQL to drain them all now, instead of
// over several nights. Safe to re-run: it only ever recomputes a cached copy of
// src/config/lead-board-stage.ts and writes the board_* columns.
//
//   npx tsx scripts/refresh-lead-board-stages.ts                                  (staging: NETLIFY_DATABASE_URL)
//   npx tsx scripts/refresh-lead-board-stages.ts --url-var=DATABASE_URL_PROD      (prod)
//   …add --assistant=<id> to limit it to one Lead Generator.
//
// ⚠️ --url-var takes a VARIABLE NAME, never a connection string. There is no fallback to any other
// variable: no flag = NETLIFY_DATABASE_URL (staging), and the target host is printed before work.

import { config } from 'dotenv';
import * as path from 'path';

config({ path: path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const urlVar = flag('url-var') ?? 'NETLIFY_DATABASE_URL';
const assistantId = Number(flag('assistant')) || undefined;

(async () => {
    const raw = process.env[urlVar];
    if (!raw) { console.error(`${urlVar} is not set.`); process.exit(1); }
    let host = 'unparseable';
    try { host = new URL(raw).host; } catch { /* printed as unparseable */ }
    process.env.NETLIFY_DATABASE_URL = raw;
    console.log(`Target: ${host}  [${urlVar}]${assistantId ? `  assistant ${assistantId}` : ''}`);

    // Imported after the env is set: db/client reads NETLIFY_DATABASE_URL on first use.
    const { getDb } = await import('../db/client');
    const { drainLeadBoardStages } = await import('../src/lib/lead-board-stage');
    const db = getDb();

    let rounds = 0;
    const total = { refreshed: 0, changed: 0, cleared: 0 };
    for (;;) {
        const r = await drainLeadBoardStages(db, { assistantId, budgetMs: 60_000 });
        rounds++;
        total.refreshed += r.refreshed; total.changed += r.changed; total.cleared += r.cleared;
        console.log(`  round ${rounds}: refreshed ${r.refreshed}, changed ${r.changed}, cleared ${r.cleared}`);
        if (r.exhausted || r.cleared === 0) break;
    }
    console.log(`Done: refreshed ${total.refreshed}, changed ${total.changed}, cleared ${total.cleared}.`);
    process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
