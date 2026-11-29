// src/utils/id-cursor-walk.ts
// Walk a table in id order, one page at a time, with a resume point and a stop signal.
//
// Written for the goal optimizer's background worker (autonomous-goal-optimizer.ts), which must see
// EVERY eligible assistant each night — not a fixed first 50, and not a random 50 either. Kept free
// of the database so the paging rules can be tested with fakes (tests/goal-optimizer-background.test.ts).
//
// ── Resume + wrap-around ─────────────────────────────────────────────────────────────────────────
// A run that runs out of time reports `resumeAfterId` (the last row it finished). The next run
// passes that in as `startAfterId`: it walks from there to the end of the table, then wraps to the
// start and walks up to and including `startAfterId`, so every row gets one turn per run and the
// rows at the end of the table are never starved by a run that always stops partway.

export interface IdCursorWalkResult {
    /** Rows handed to `handle`. */
    scanned: number;
    /** Pages read (an empty last page counts). */
    pages: number;
    /** True when `shouldStop` ended the walk before every row had its turn. */
    truncated: boolean;
    /** Where the next run should start: the last row handled when truncated, else null (start fresh). */
    resumeAfterId: number | null;
}

export async function walkByIdCursor<T extends { id: number }>(opts: {
    /** Last row the previous run finished, or 0 / null to start at the beginning. */
    startAfterId?: number | null;
    pageSize: number;
    /** Rows with id > afterId, ascending by id, at most `limit`. */
    loadPage: (afterId: number, limit: number) => Promise<T[]>;
    handle: (row: T) => Promise<void>;
    /** Asked before each row; true ends the walk (the row is NOT handled). May be async. */
    shouldStop: () => boolean | Promise<boolean>;
}): Promise<IdCursorWalkResult> {
    const start = opts.startAfterId && opts.startAfterId > 0 ? opts.startAfterId : 0;
    let scanned = 0;
    let pages = 0;
    let lastHandled: number | null = null;

    // Pass 1: (start, end]. Pass 2 (only when resuming): (0, start].
    const passes: Array<{ from: number; upTo: number }> = [{ from: start, upTo: Infinity }];
    if (start > 0) passes.push({ from: 0, upTo: start });

    for (const pass of passes) {
        let cursor = pass.from;
        for (;;) {
            const page = await opts.loadPage(cursor, opts.pageSize);
            pages++;
            for (const row of page) {
                if (row.id > pass.upTo) return { scanned, pages, truncated: false, resumeAfterId: null };
                if (await opts.shouldStop()) {
                    // Nothing handled yet this run: keep the old resume point rather than resetting it.
                    return { scanned, pages, truncated: true, resumeAfterId: lastHandled ?? (start || null) };
                }
                await opts.handle(row);
                lastHandled = row.id;
                scanned++;
            }
            if (page.length < opts.pageSize) break;
            cursor = page[page.length - 1].id;
        }
    }
    return { scanned, pages, truncated: false, resumeAfterId: null };
}
