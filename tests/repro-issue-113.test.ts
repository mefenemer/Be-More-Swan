// tests/repro-issue-113.test.ts
// Prod Fix pipeline #113: "Can't multi-select and action posts in the Scheduled column" — and the
// reporter asked for every column of the Social Media Assistant's Posts tab to be checked.
//
// Before: only Review had checkboxes and a bulk bar (Remove). Scheduled, Needs attention and
// Archived had none, although the single-post rules (chat-post-action ACTIONABLE, the same rules the
// chat and the post editor follow) allow Remove on a booked or failed post, "Publish again now" on a
// failed one and "Bring back" on an archived one.
//
// The rule this test holds: a column offers exactly the bulk actions whose single-post rule applies
// to a status that column lists — never one the single-post UI would refuse (Posted gets none:
// a published post can't be removed). No network.
//
// Run:  npx tsx tests/repro-issue-113.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONABLE } from '../src/utils/chat-post-action';
import { REVIEW_QUEUE_STATUS_FAMILIES } from '../src/config/post-status';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const js = readFileSync(join(root, 'assistants.js'), 'utf8');

// The statuses each Posts-tab column lists (assistants.js _DETAIL_RQ_COLUMNS → get-social-drafts).
const COLUMN_STATUSES: Record<string, readonly string[]> = {
    review: REVIEW_QUEUE_STATUS_FAMILIES.pending_approval,
    approved: ['approved'],
    scheduled: REVIEW_QUEUE_STATUS_FAMILIES.scheduled,
    posted: ['published'],
    attention: ['failed'], // the assistant page asks for 'failed' only (see _DETAIL_RQ_COLUMNS)
    archived: REVIEW_QUEUE_STATUS_FAMILIES.archived,
};
// Bulk-able single-post actions and the endpoint each must reuse.
const BULKABLE = { remove: "'scheduled-posts'}?ids=", retry: 'retry-failed-post', restore: 'restore-post' } as const;

function bulkTable(): Record<string, string[]> {
    const start = js.indexOf('const _DETAIL_RQ_BULK_ACTIONS = {');
    assert.ok(start !== -1, 'no per-column bulk action table (_DETAIL_RQ_BULK_ACTIONS) — only Review is selectable');
    const end = js.indexOf('};', start);
    // eslint-disable-next-line no-new-func
    return new Function(`${js.slice(start, end + 2)}; return _DETAIL_RQ_BULK_ACTIONS;`)();
}

console.log('\nEvery column offers exactly the bulk actions its posts allow');
for (const [col, statuses] of Object.entries(COLUMN_STATUSES)) {
    check(`${col}`, () => {
        const table = bulkTable();
        const expected = (Object.keys(BULKABLE) as (keyof typeof BULKABLE)[])
            .filter((a) => ACTIONABLE[a].some((s) => statuses.includes(s)));
        assert.deepStrictEqual([...(table[col] || [])].sort(), [...expected].sort(), `${col} column bulk actions`);
    });
}

console.log('\nWiring');
check('cards are selectable in every column that has a bulk action, not just Review', () => {
    const fn = js.slice(js.indexOf('function _detailRqPostRenderer('), js.indexOf('/** Which kind of Review list'));
    assert.ok(fn.includes('_detailRqBulkActions(statusKey).length'), 'renderer must key off the column’s actions');
    assert.ok(!/statusKey === 'review' \?/.test(fn), 'renderer still hard-codes Review');
});
check('the bar draws a button per action, and a column with none gets no bar', () => {
    const fn = js.slice(js.indexOf('function _detailRqBulkBar('), js.indexOf('/** Make the bar say what is ticked'));
    assert.ok(fn.includes('_detailRqBulkActions(statusKey)'));
    assert.ok(fn.includes("if (!acts.length || groupKey !== 'posts') return '';"));
    for (const a of Object.keys(BULKABLE)) assert.ok(js.includes(`data-rq-bulk-act="${a}"`) || fn.includes('data-rq-bulk-act="${a}"'), `no ${a} button`);
});
check('blog queues keep Review-only Remove (their own actions live in Blog Studio)', () => {
    const fn = js.slice(js.indexOf('function _detailRqBulkActions('), js.indexOf('function _detailRqBulkBar('));
    assert.ok(fn.includes("if (_detailRqBulkIsBlog()) return statusKey === 'review' ? ['remove'] : [];"));
});
check('each bulk action reuses the single-post endpoint and confirms first', () => {
    const fn = js.slice(js.indexOf('window._detailRqRunBulk = async function('), js.indexOf('function _detailRqGroupSection('));
    assert.ok(fn.length > 0, '_detailRqRunBulk not found');
    for (const ep of Object.values(BULKABLE)) assert.ok(fn.includes(ep), `does not call ${ep}`);
    assert.ok((fn.match(/window\.confirmModal\(/g) || []).length >= 3, 'every action confirms');
    assert.ok(!fn.includes('reject-post') && !fn.includes('approve-post'), 'no rule-making path');
});
check('Retry only sends rows the column showed as failed; Restore one call per card', () => {
    const fn = js.slice(js.indexOf('window._detailRqRunBulk = async function('), js.indexOf('function _detailRqGroupSection('));
    assert.ok(fn.includes("body: JSON.stringify({ postId: id })"));
    assert.ok(fn.includes("body: JSON.stringify({ postId: Number(card.split(',')[0]) })"));
});

check('all-refused is reported as "0 of N" and still refreshes; only failed requests are an error', () => {
    const fn = js.slice(js.indexOf('window._detailRqRunBulk = async function('), js.indexOf('function _detailRqGroupSection('));
    assert.ok(fn.includes("if (!done && !partial && !refused) throw new Error('requests failed');"));
    assert.ok(!fn.includes("if (!done) throw"), 'a fully-skipped batch must not read as a failure');
    assert.ok(fn.indexOf('window.detailRqRefresh?.()') > fn.indexOf('const kept = cards.length - done;'));
    assert.ok(fn.includes('${why}'), 'restore-post / retry refusal reason is shown');
});
check('Publish again counts a card done only when every platform row re-queued', () => {
    const fn = js.slice(js.indexOf('window._detailRqRunBulk = async function('), js.indexOf('function _detailRqGroupSection('));
    assert.ok(fn.includes('if (okRows === rowIds.length) done++; else if (okRows) partial++;'));
});

console.log(`\n${passed} checks passed${process.exitCode ? ' — SOME FAILED' : ''}`);
