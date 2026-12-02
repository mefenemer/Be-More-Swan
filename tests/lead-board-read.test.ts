// tests/lead-board-read.test.ts
// The Leads board's server reads — docs/lead-board-plan.md, step 2.
//
// Pinned (no database needed; the SQL itself was exercised on staging in a rolled-back
// transaction with ~90 seeded leads — see PR):
//   1. filters: unknown values are dropped, text is trimmed and capped, ILIKE wildcards are literal;
//   2. the paging cursor round-trips, and a malformed / wrong-length / non-finite one is refused;
//   3. each stage's SQL sort key has exactly the length its cursor expects;
//   4. the endpoint checks member access AND org ownership before any read, never pages 'deleted'
//      by default, and leaves bulk actions to their existing paths.
//
// Run:  npx tsx tests/lead-board-read.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
    LEAD_BOARD_PAGE_SIZE, LEAD_BOARD_SORT_KEY_LENGTH, LEAD_BOARD_VISIBLE_STAGES,
    decodeLeadBoardCursor, encodeLeadBoardCursor, ilikeContains, parseLeadBoardFilter,
} from '../src/config/lead-board-query';
import { LEAD_BOARD_STAGES } from '../src/config/lead-board-stage';
import { LEAD_BOARD_CSV_HEADERS, stageSortKeys, stepOfRow } from '../src/lib/lead-board-read';
import { leadAssistantStep, resolveLeadRecipient } from '../src/config/lead-recipient';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

console.log('Leads board reads — filters');
check('page size is 25 (owner decision 2)', () => assert.strictEqual(LEAD_BOARD_PAGE_SIZE, 25));
check('visible stages exclude deleted, in board order', () => {
    assert.deepStrictEqual(LEAD_BOARD_VISIBLE_STAGES, ['new', 'to_approve', 'emailed', 'replied', 'won', 'closed']);
});
check('unknown filter values are dropped, not errors', () => {
    assert.deepStrictEqual(parseLeadBoardFilter({ rating: 'scorching', group: 'nope', attention: 'yes', q: '   ' }),
        { q: null, rating: null, group: null, attention: false, contact: null, source: null, whyNow: false, inEmails: false });
});
check('known values pass; text trimmed and capped at 100', () => {
    const f = parseLeadBoardFilter({ rating: 'unrated', group: 'no_reply', attention: '1', q: `  ${'x'.repeat(150)}  ` });
    assert.strictEqual(f.rating, 'unrated'); assert.strictEqual(f.group, 'no_reply'); assert.strictEqual(f.attention, true);
    assert.strictEqual(f.q!.length, 100);
});
check('non-string params are ignored', () => {
    assert.deepStrictEqual(parseLeadBoardFilter({ q: 5 as unknown as string, rating: ['hot'] as unknown as string }),
        { q: null, rating: null, group: null, attention: false, contact: null, source: null, whyNow: false, inEmails: false });
});
check('ILIKE wildcards in the search are literal', () => {
    assert.strictEqual(ilikeContains('100%_off\\'), '%100\\%\\_off\\\\%');
});

check('new filters parse safely', () => {
    const f = parseLeadBoardFilter({ contact: 'yes', source: 'manual', whyNow: '1', inEmails: 'true' });
    assert.deepStrictEqual([f.contact, f.source, f.whyNow, f.inEmails], ['yes', 'manual', true, true]);
    const g = parseLeadBoardFilter({ contact: 'maybe', source: 'dropbox', whyNow: 'x' });
    assert.deepStrictEqual([g.contact, g.source, g.whyNow, g.inEmails], [null, null, false, false]);
});

console.log('Leads board reads — paging cursor');
check('round-trips for every stage', () => {
    for (const s of LEAD_BOARD_STAGES) {
        const key = Array.from({ length: LEAD_BOARD_SORT_KEY_LENGTH[s] }, (_, i) => (i + 1) * -1764662400.123456);
        assert.deepStrictEqual(decodeLeadBoardCursor(encodeLeadBoardCursor(key), s), key);
    }
});
check('refuses malformed, wrong-length, non-finite and oversized cursors', () => {
    assert.strictEqual(decodeLeadBoardCursor('not base64 json', 'new'), null);
    assert.strictEqual(decodeLeadBoardCursor(encodeLeadBoardCursor([1, 2]), 'new'), null);         // new needs 3
    assert.strictEqual(decodeLeadBoardCursor(Buffer.from('[1,"2"]').toString('base64url'), 'won'), null);
    assert.strictEqual(decodeLeadBoardCursor(Buffer.from('[1,null]').toString('base64url'), 'won'), null);
    assert.strictEqual(decodeLeadBoardCursor('A'.repeat(201), 'won'), null);
    assert.strictEqual(decodeLeadBoardCursor(undefined, 'won'), null);
});
check('each stage’s SQL sort key matches its cursor length', () => {
    for (const s of LEAD_BOARD_STAGES) assert.strictEqual(stageSortKeys(s).length, LEAD_BOARD_SORT_KEY_LENGTH[s], s);
});

console.log('Leads board reads — research eligibility (same answer as the All leads rule)');
// What the SQL in stepColumns extracts, written in JS, so the rebuilt input can be checked against
// leadAssistantStep on the FULL record for every case the rule distinguishes.
function columnsOf(approval: string, d: Record<string, unknown>) {
    const intel = d.intel;
    const draftBody = (d.outreachDraft as Record<string, unknown> | undefined)?.body;
    const s = (v: unknown) => (v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v));
    return {
        step_approval: approval,
        step_erased: s(d.erasedAt),
        step_outcome: d.dealOutcome && typeof d.dealOutcome === 'object' ? s((d.dealOutcome as Record<string, unknown>).outcome) : null,
        step_sent: s(d.outreachSentAt),
        step_has_intel: !(intel === undefined || intel === null || intel === false || intel === 0 || intel === ''),
        step_recipient: resolveLeadRecipient(d),
        step_stage: s(d.outreachStage),
        step_has_draft: typeof draftBody === 'string' && draftBody.trim() !== '',
    };
}
const R = { contactEmail: 'a@example.com' };
const D = { outreachDraft: { body: 'Hi' } };
const cases: [string, string, Record<string, unknown>][] = [
    ['nothing yet', 'pending_approval', {}],
    ['address but no research', 'pending_approval', { ...R }],
    ['research is an empty object (still counts)', 'pending_approval', { intel: {} }],
    ['research null', 'pending_approval', { intel: null, ...R }],
    ['researched, no address', 'pending_approval', { intel: { a: 1 } }],
    ['researched, address, no draft', 'pending_approval', { intel: { a: 1 }, ...R }],
    ['researched, address + draft (in review)', 'pending_approval', { intel: { a: 1 }, ...R, ...D }],
    ['researched, held in triage', 'pending_approval', { intel: { a: 1 }, ...R, ...D, outreachStage: 'triage' }],
    ['researched, moved to review by hand', 'pending_approval', { intel: { a: 1 }, ...R, outreachStage: 'review' }],
    ['erased', 'pending_approval', { erasedAt: '2026-11-01' }],
    ['outcome won', 'pending_approval', { dealOutcome: { outcome: 'won' } }],
    ['rejected', 'rejected', {}],
    ['sent', 'pending_approval', { outreachSentAt: '2026-12-01' }],
    ['approved', 'approved', {}],
    ['address only in the draft', 'pending_approval', { intel: { a: 1 }, outreachDraft: { to: 'b@example.com', body: 'Hi' } }],
];
for (const [name, approval, data] of cases) {
    check(`step matches the full-record rule: ${name}`, () => {
        assert.strictEqual(stepOfRow(columnsOf(approval, data)), leadAssistantStep(approval, data).step);
    });
}

console.log('Leads board reads — the endpoint');
const fn = readFileSync('netlify/functions/lead-board.ts', 'utf8');
const lib = readFileSync('src/lib/lead-board-read.ts', 'utf8');
check('member access and org ownership are checked before any read', () => {
    const access = fn.indexOf('canAccessAssistant(ctx.assistantAccess, assistantId)');
    const owner = fn.indexOf('eq(aiAssistants.organisationId, orgId)');
    const firstRead = Math.min(...['selectLeadBoardIds(', 'loadLeadBoardCounts(', 'loadLeadBoardPage('].map((m) => fn.indexOf(m, fn.indexOf('export default'))));
    assert.ok(access !== -1 && owner !== -1 && firstRead !== -1);
    assert.ok(access < firstRead && owner < firstRead, 'checks come first');
});
check('every read is scoped to the org and assistant', () => {
    const base = lib.slice(lib.indexOf('function baseWhere'), lib.indexOf('export async function freshenLeadBoard'));
    assert.ok(base.includes('r.organisation_id = ${orgId}') && base.includes('r.ai_assistant_id = ${assistantId}') && base.includes("r.record_type = 'lead'"));
    const needs = lib.slice(lib.indexOf('"Needs you" ignores'), lib.indexOf('const stages: Record'));
    assert.ok(needs.includes('r.organisation_id = ${orgId}') && needs.includes('r.ai_assistant_id = ${assistantId}'));
});
check('POST only resolves ids (select, eligible) — it performs no bulk action', () => {
    assert.ok(fn.includes("params.action !== 'select'") && fn.includes("params.action === 'eligible'"));
    assert.ok(!/\b(UPDATE|DELETE)\s+(FROM\s+)?assistant_records\b/i.test(fn + lib), 'no writes to leads here');
});
check('rating is matched case-insensitively in sort, filter and row', () => {
    const k = lib.slice(lib.indexOf("case 'new'"), lib.indexOf("case 'to_approve'"));
    assert.ok(k.includes('CASE ${ratingSql}'), 'sort');
    assert.ok(lib.includes("const ratingSql = sql`lower(btrim(coalesce(r.status, '')))`"), 'definition');
    const base = lib.slice(lib.indexOf('function baseWhere'), lib.indexOf('export async function freshenLeadBoard'));
    assert.ok(!base.includes('r.status'), 'filter uses ratingSql only');
    assert.ok(lib.includes(".trim().toLowerCase())"), 'row');
});
check('freshen drains with a time budget, not a single capped pass', () => {
    const at = lib.indexOf('export async function freshenLeadBoard');
    const f = lib.slice(at, lib.indexOf('\n}\n', at));
    assert.ok(/drainLeadBoardStages\(db, \{ orgId, assistantId, limit: 1000, budgetMs: \d+ \}\)/.test(f), f);
});
check('To approve never orders by updated_at (Fix #38)', () => {
    const k = lib.slice(lib.indexOf("case 'to_approve'"), lib.indexOf("case 'emailed'"));
    const code = k.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');   // ignore the comment
    assert.ok(code.includes('r.created_at') && !code.includes('updated_at'), code);
});

check('rows carry the live thread; threads + export are scoped and capped', () => {
    assert.ok(lib.includes('th.id AS thread_id') && lib.includes('threadId: r.thread_id == null ? null : Number(r.thread_id)'));
    const t = lib.slice(lib.indexOf('export async function threadIdsFor'), lib.indexOf('export const LEAD_BOARD_CSV_HEADERS'));
    assert.ok(t.includes('t.organisation_id = ${orgId} AND t.ai_assistant_id = ${assistantId}') && t.includes('ORDER BY t.assistant_record_id, t.updated_at DESC, t.id DESC'));
    const e = lib.slice(lib.indexOf('export async function exportLeadBoardCsv'));
    assert.ok(e.includes("r.organisation_id = ${orgId} AND r.ai_assistant_id = ${assistantId} AND r.record_type = 'lead'"));
    assert.ok(e.includes('.map(csvCell)'), 'formula-safe cells');
    assert.ok(fn.includes("if (params.action === 'threads' || params.action === 'export')") && fn.includes('ids.length > LEAD_BOARD_SELECT_CAP'));
});
check('CSV headers are plain and stable', () => {
    assert.deepStrictEqual([...LEAD_BOARD_CSV_HEADERS], ['Company', 'Contact name', 'Email', 'Phone', 'Website', 'Industry', 'Rating', 'Score', 'Stage', 'Added']);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
