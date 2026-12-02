// tests/lead-board-stage.test.ts
// The Leads board's group for each lead — docs/lead-board-plan.md, step 1.
//
// Pinned:
//   1. the rule (src/config/lead-board-stage.ts) — every outreach phase/group lands in exactly the
//      board stage the plan's mapping table says, and New ↔ To approve follows isInOutreachReview;
//   2. the stage vocabulary is the SAME in the rule, the SQL check constraint and the Drizzle mirror;
//   3. the SQL marks leads from all three tables that feed the stage, never aborts a lead write, and
//      runs as the function owner (RLS / grants can't break lead writes);
//   4. the refresher clears a mark only if it is unchanged (compared as text, not a JS Date), writes
//      only the board_* columns, and runs in the nightly sweep and the staging runner.
//
// Run:  npx tsx tests/lead-board-stage.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { LEAD_BOARD_STAGES, leadBoardStage } from '../src/config/lead-board-stage';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const ready = { contactEmail: 'owner@example.com', outreachDraft: { body: 'Hi there' } };
const sentAt = '2026-12-01T10:00:00Z';

console.log('Leads board stage — the rule');

check('pending, no address or draft → New', () => {
    assert.deepStrictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: {} }),
        { stage: 'new', group: 'new', needsAttention: false });
});
check('pending with address + draft → To approve (review)', () => {
    assert.deepStrictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: ready }),
        { stage: 'to_approve', group: 'review', needsAttention: false });
});
check('a person moved it to review → To approve even without a draft', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: { outreachStage: 'review' } }).stage, 'to_approve');
});
check('a person held it in triage → New even with a perfect draft', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: { ...ready, outreachStage: 'triage' } }).stage, 'new');
});
check('approved but unsent → To approve (send it yourself)', () => {
    assert.deepStrictEqual(leadBoardStage({ approvalStatus: 'approved', data: ready }),
        { stage: 'to_approve', group: 'send_yourself', needsAttention: false });
});
check('sent with follow-ups running → Emailed (chasing)', () => {
    const r = leadBoardStage({ approvalStatus: 'scheduled', data: ready, threadState: 'open', enrolment: { state: 'active' } });
    assert.deepStrictEqual(r, { stage: 'emailed', group: 'chasing', needsAttention: false });
});
check('sent, no follow-ups → Emailed (no_follow_ups)', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: ready, threadState: 'open', enrolment: null }).group, 'no_follow_ups');
});
check('hand-marked sent, no thread → Emailed (outside_app)', () => {
    const r = leadBoardStage({ approvalStatus: 'approved', data: { ...ready, outreachSentAt: sentAt } });
    assert.deepStrictEqual([r.stage, r.group], ['emailed', 'outside_app']);
});
check('mailbox disconnected mid-plan → Emailed, flagged', () => {
    const r = leadBoardStage({ approvalStatus: 'scheduled', data: ready, threadState: 'open',
        enrolment: { state: 'halted', haltReason: 'not_connected' } });
    assert.deepStrictEqual(r, { stage: 'emailed', group: 'chasing', needsAttention: true });
});
check('they replied → Replied', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: ready, threadState: 'replied' }).stage, 'replied');
});
check('deal won → Won', () => {
    assert.deepStrictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: { dealOutcome: { outcome: 'won' } }, threadState: 'replied' }),
        { stage: 'won', group: 'won', needsAttention: false });
});
for (const [name, input, group] of [
    ['deal lost', { approvalStatus: 'scheduled', data: { dealOutcome: { outcome: 'lost' } } }, 'lost'],
    ['other outcome', { approvalStatus: 'scheduled', data: { dealOutcome: { outcome: 'bad_fit' } } }, 'disqualified'],
    ['opted out by reply', { approvalStatus: 'scheduled', data: ready, threadState: 'closed' }, 'opted_out'],
    ['plan ran with no reply', { approvalStatus: 'scheduled', data: ready, threadState: 'open', enrolment: { state: 'completed' } }, 'no_reply'],
    ['stalled thread', { approvalStatus: 'scheduled', data: ready, threadState: 'stalled' }, 'no_reply'],
    ['suppressed', { approvalStatus: 'scheduled', data: ready, threadState: 'open', enrolment: { state: 'halted', haltReason: 'suppressed' } }, 'opted_out'],
    ['rejected', { approvalStatus: 'rejected', data: ready }, 'archived'],
] as const) {
    check(`${name} → Closed (${group})`, () => {
        const r = leadBoardStage(input as Parameters<typeof leadBoardStage>[0]);
        assert.deepStrictEqual([r.stage, r.group], ['closed', group]);
    });
}
check('retention-moved lead → Deleted, whatever it was before', () => {
    const r = leadBoardStage({ approvalStatus: 'rejected', data: { ...ready, retention: { deletedAt: sentAt } }, threadState: 'replied' });
    assert.deepStrictEqual(r, { stage: 'deleted', group: 'deleted', needsAttention: false });
});
check('blank retention stamp does not count as deleted', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: { retention: { deletedAt: '  ' } } }).stage, 'new');
});
check('garbage input never throws', () => {
    assert.strictEqual(leadBoardStage({ data: null }).stage, 'new');
    assert.strictEqual(leadBoardStage({ data: [1, 2] }).stage, 'new');
    assert.strictEqual(leadBoardStage(undefined as never).stage, 'new');
});

console.log('Leads board stage — one vocabulary everywhere');

const sqlText = readFileSync('db/z-lead-board-stage.sql', 'utf8');
const schemaText = readFileSync('db/schema.ts', 'utf8');
const inList = (src: string, marker: string) => {
    const at = src.indexOf(marker);
    assert.ok(at !== -1, `marker not found: ${marker}`);
    const m = src.slice(at, at + 400).match(/IN \(([^)]*)\)/);
    assert.ok(m, `no IN (...) after ${marker}`);
    return m![1].split(',').map((s) => s.trim().replace(/'/g, '')).sort();
};
check('SQL check constraint lists exactly LEAD_BOARD_STAGES', () => {
    assert.deepStrictEqual(inList(sqlText, 'assistant_records_board_stage_check'), [...LEAD_BOARD_STAGES].sort());
});
check('Drizzle mirror lists exactly LEAD_BOARD_STAGES', () => {
    assert.deepStrictEqual(inList(schemaText, '"assistant_records_board_stage_check"'), [...LEAD_BOARD_STAGES].sort());
});

console.log('Leads board stage — the triggers');

check('a trigger on each table the stage reads', () => {
    for (const t of ['ON assistant_records', 'ON lead_threads', 'ON sequence_enrolments']) {
        assert.ok(new RegExp(`CREATE TRIGGER \\w+\\s+AFTER [A-Z ]+${t}\\b`).test(sqlText), `no trigger ${t}`);
    }
});
check('the record trigger watches approval_status and data', () => {
    const fn = sqlText.slice(sqlText.indexOf('FUNCTION lead_board_mark_record'), sqlText.indexOf('lead_board_mark_record_trg'));
    assert.ok(fn.includes('NEW.approval_status IS DISTINCT FROM OLD.approval_status'));
    assert.ok(fn.includes('NEW.data IS DISTINCT FROM OLD.data'));
});
check('the enrolment trigger watches state, halt_reason and last_error', () => {
    const fn = sqlText.slice(sqlText.indexOf('FUNCTION lead_board_mark_enrolment'), sqlText.indexOf('lead_board_mark_enrolment_trg'));
    for (const c of ['state', 'halt_reason', 'last_error']) assert.ok(fn.includes(`NEW.${c} IS NOT DISTINCT FROM OLD.${c}`), c);
});
check('marking never aborts a lead write and runs as the owner', () => {
    const fn = sqlText.slice(sqlText.indexOf('FUNCTION lead_board_mark(rec_id'), sqlText.indexOf('FUNCTION lead_board_mark_record'));
    assert.ok(fn.includes('SECURITY DEFINER'), 'SECURITY DEFINER');
    assert.ok(fn.includes('SET search_path = public'), 'search_path pinned');
    assert.ok(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/.test(fn), 'swallows with a warning');
});
check('the enrolment trigger looks up the thread only inside a guarded helper', () => {
    const fn = sqlText.slice(sqlText.indexOf('FUNCTION lead_board_mark_enrolment'), sqlText.indexOf('lead_board_mark_enrolment_trg'));
    assert.ok(!fn.includes('FROM lead_threads'), 'no unguarded lookup in the trigger');
    assert.ok(fn.includes('lead_board_mark_by_thread(r.lead_thread_id)'));
    const helper = sqlText.slice(sqlText.indexOf('FUNCTION lead_board_mark_by_thread'), sqlText.indexOf('FUNCTION lead_board_mark_record'));
    assert.ok(helper.includes('SECURITY DEFINER') && /EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/.test(helper));
});
check('a boardStage failure never 500s the shared lead runner', () => {
    const runner = readFileSync('netlify/functions/run-lead-sweeps.ts', 'utf8');
    assert.ok(runner.includes("if (name !== 'boardStage') failed = true;"));
});
check('the SQL backfills existing leads and is wrapped in a transaction', () => {
    assert.ok(/INSERT INTO lead_board_dirty \(record_id\)\s+SELECT id FROM assistant_records WHERE record_type = 'lead'/.test(sqlText));
    assert.ok(sqlText.includes('BEGIN;') && sqlText.trim().endsWith('COMMIT;'));
});

console.log('Leads board stage — the refresher');

const lib = readFileSync('src/lib/lead-board-stage.ts', 'utf8');
check('clears a mark only if marked_at is unchanged, compared as text', () => {
    assert.ok(lib.includes('${leadBoardDirty.markedAt}::text'), 'reads marked_at as text');
    assert.ok(lib.includes('d.marked_at = v.m'), 'deletes on equality');
    assert.ok(lib.includes('::timestamptz)'), 'compares as timestamptz');
});
check('writes only the board_* columns (never updated_at, data or approval)', () => {
    const upd = lib.slice(lib.indexOf('UPDATE assistant_records'), lib.indexOf('WHERE r.id = v.id'));
    assert.ok(upd.length > 0);
    assert.ok(!/updated_at|approval_status|\bdata\b/.test(upd.replace(/board_\w+/g, '')), upd);
});
check('uses the newest thread per lead, like lead-threads.ts board', () => {
    assert.ok(lib.includes('orderBy(desc(leadThreads.updatedAt), desc(leadThreads.id))'));
});
check('runs nightly on prod and in the staging lead runner', () => {
    const toml = readFileSync('netlify.toml', 'utf8');
    assert.ok(/\[functions\.lead-board-stage-sweep\]\s+schedule = "/.test(toml), 'prod schedule');
    const runner = readFileSync('netlify/functions/run-lead-sweeps.ts', 'utf8');
    assert.ok(runner.includes("['boardStage', () => sweepLeadBoardStages("), 'staging runner');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
