// tests/admin-kanban-boards.test.ts
// The Fix pipeline and Feature requests boards (src/components/admin-board.js + admin.html). Pins the
// column mapping from statuses (run against the real functions pulled out of admin.html), the drag
// rules (only human decisions accept a drop), and the toolbar/view-state contract.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const html = read('admin.html');
const board = read('src/components/admin-board.js');
const between = (a: string, b: string) => {
    const i = html.indexOf(a); const j = html.indexOf(b, i);
    assert.ok(i > 0 && j > i, `markers ${a} … ${b}`);
    return html.slice(i, j);
};

// Pull the two column mappings out of admin.html and run them.
const ctx: any = {};
vm.createContext(ctx);
vm.runInContext(`${between('const IR_REVIEW_MERGE', 'const IR_SOURCE_LABEL')}; this.irColumnOf = irColumnOf;`, ctx);
vm.runInContext(`${between('const FR_COLUMN_OF_STATUS', 'const FR_PRIORITY_RANK')}; this.frColumnOf = frColumnOf; this.FR_STATUS_FOR_COLUMN = FR_STATUS_FOR_COLUMN;`, ctx);

console.log('admin-kanban-boards');

check('Fix pipeline: statuses and dev fields land in the right column', () => {
    const c = ctx.irColumnOf;
    assert.strictEqual(c({ status: 'reported' }), 'new');
    assert.strictEqual(c({ status: 'more_info_required' }), 'new');
    assert.strictEqual(c({ status: 'on_hold' }), 'waiting');        // shown as Waiting on Others; Backlog removed 2026-11-13
    assert.strictEqual(c({ status: 'investigating' }), 'fixing');
    assert.strictEqual(c({ status: 'fix_in_progress', devHandoffStatus: 'in_progress' }), 'fixing');
    assert.strictEqual(c({ status: 'reported', devHandoffStatus: 'queued' }), 'fixing');
    assert.strictEqual(c({ status: 'fix_in_progress', devHandoffStatus: 'completed', devMergeStatus: 'ready' }), 'review');
    assert.strictEqual(c({ status: 'merge', devMergeStatus: 'merged', devSqlStatus: 'pending' }), 'review');
    assert.strictEqual(c({ status: 'merge', devMergeStatus: 'merged' }), 'golive');
    assert.strictEqual(c({ status: 'fixed_ready_to_test', devMergeStatus: 'merged' }), 'live');
    assert.strictEqual(c({ status: 'closed', devMergeStatus: 'merged' }), 'closed');
    assert.strictEqual(c({ status: 'roadmap' }), 'closed');
});

check('Feature requests: ten statuses fold into seven columns, and each column has a status to drop to', () => {
    const c = ctx.frColumnOf;
    assert.deepStrictEqual(
        ['pending_review', 'under_review', 'open', 'planned', 'brief_ready', 'in_progress', 'on_hold', 'released', 'declined', 'duplicate'].map((s) => c({ status: s })),
        ['backlog', 'review', 'backlog', 'planned', 'building', 'building', 'onhold', 'released', 'closed', 'closed']);
    for (const col of ['backlog', 'review', 'onhold', 'planned', 'building', 'released', 'closed']) {
        const st = ctx.FR_STATUS_FOR_COLUMN[col];
        assert.ok(st, col);
        assert.strictEqual(c({ status: st }), col, `${col} → ${st} lands back in ${col}`);
    }
});

check('Fix pipeline drops: only Waiting on others and close; Claude moves the rest (2026-11-13)', () => {
    const rules = between('canDrop: (i, to) => {', 'onDrop: async (i, to) => {');
    assert.ok(rules.includes("if (to === 'review') return 'Moves here by itself"));
    assert.ok(rules.includes("if (to === 'golive') return 'Moves here by itself"));
    assert.ok(rules.includes("if (to === 'live') return 'Moves here by itself"));
    assert.ok(rules.includes("if (to === 'fixing') return 'Claude moves a ticket here"));
    assert.ok(rules.includes("if (to === 'waiting') return ['new', 'fixing'].includes(from)"));
    const drop = between("onDrop: async (i, to) => {", 'onOpen: (i) => openIssuePanel(i.id)');
    assert.ok(!drop.includes('action=handoff') && drop.includes('window.confirmModal') && drop.includes("'on_hold'"));
});

check('Feature requests: Released and Declined ask first (they notify voters)', () => {
    const drop = between("onDrop: async (it, to) => {", 'onOpen: (it) =>');
    assert.ok(drop.includes("if (to === 'released' || to === 'closed')") && drop.includes('window.confirmModal'));
    assert.ok(drop.includes('await frSetStatus(it.id, status, { asked: true })'));
});

check('both pages default to the board and remember the choice; List keeps the old views', () => {
    assert.ok(html.includes('<script src="/src/components/admin-board.js"></script>'));
    assert.ok(html.includes(`localStorage.getItem('admin-board:fix:mode') || 'board'`));
    assert.ok(html.includes(`localStorage.getItem('admin-board:features:pane') || 'board'`));
    assert.ok(html.includes('<div id="ir-list-wrap">') && html.includes('id="fr-pane-moderation" class="hidden"'));
    assert.ok(html.includes("if (_irMode === 'board') return loadIssueBoard();"));
});

check('board component: search, filters, group, sort, quick view, folding, safe storage, escaped output', () => {
    for (const marker of ['data-ab="q"', "sel('filter'", "sel('group'", "sel('sort'", 'data-ab="quick"', 'data-ab="fold"', 'data-ab="reset"']) {
        assert.ok(board.includes(marker), marker);
    }
    assert.ok(board.includes('const esc = (v) =>'), 'the component escapes what it prints itself');
    assert.ok(/function readStore[\s\S]*?try \{[\s\S]*?\} catch/.test(board), 'localStorage read is guarded');
    assert.ok(/function writeStore[\s\S]*?try \{[\s\S]*?\} catch/.test(board), 'localStorage write is guarded');
    assert.ok(board.includes('window.history.replaceState'), 'view mirrored into the URL');
    assert.strictEqual((board.match(/data-ab-drop="\$\{esc\(col\.key\)\}"/g) || []).length, 2, 'open AND folded columns are drop zones');
});

check('the Fix pipeline list carries the live-check fields the board shows', () => {
    const api = read('netlify/functions/admin-issue-reports.ts');
    assert.ok(api.includes('fixedAt: fixLive.get(r.id)?.fixedAt ?? null'));
    assert.ok(api.includes('awaitingLive:'));
});

check('items added by hand land in the first bucket (owner 2026-11-13)', () => {
    // Fix pipeline: + Add issue → POST admin-issue-reports → Reported, the admin as reporter.
    assert.ok(html.includes('onclick="irOpenAdd()"'), 'Fix pipeline has an Add issue button');
    const submit = between('async function irSubmitAdd()', 'async function loadIssueReports()');
    assert.ok(submit.includes("api(IR_API, {") && submit.includes("method: 'POST'"), 'posts to the Fix pipeline API');
    const api = read('netlify/functions/admin-issue-reports.ts');
    const i = api.indexOf("if (event.httpMethod === 'POST' && !action && !id)");
    assert.ok(i > 0, 'plain POST creates an issue');
    const create = api.slice(i, api.indexOf("action === 'version'", i));
    assert.ok(create.includes("status: 'reported'"), 'lands in Reported');
    assert.ok(create.includes('userId: admin.id'), 'the admin is the reporter (never a customer)');
    assert.ok(!create.includes('notifyIssueUser') && !create.includes('notifyAdmins'), 'adding tells nobody');
    assert.strictEqual(ctx.irColumnOf({ status: 'reported' }), 'new');
    // Feature requests: + Add request → pending_review → the Backlog column (owner 2026-12-10).
    const fr = read('netlify/functions/admin-feature-requests.ts');
    const ins = fr.slice(fr.indexOf('const [inserted] = await db.insert(featureRequests)'));
    assert.ok(/status: 'pending_review',\s*source: 'manual'/.test(ins.slice(0, 600)), 'admin-added request is pending_review');
    assert.strictEqual(ctx.frColumnOf({ status: 'pending_review' }), 'backlog');
});

check('Feature board: Backlog, To Review, On Hold, Planned first; priority order; side panel (owner 2026-12-10)', () => {
    const cols = between('const FR_BOARD_COLUMNS = [', '];');
    const keys = [...cols.matchAll(/key: '([a-z]+)'/g)].map((m) => m[1]);
    assert.deepStrictEqual(keys, ['backlog', 'review', 'onhold', 'planned', 'building', 'released', 'closed']);
    assert.ok(cols.includes("label: 'To Review'") && cols.includes("label: 'On Hold'"));
    // Built but switched off reads "On hold" too, so it sits in On Hold, whatever its status says.
    assert.strictEqual(ctx.frColumnOf({ status: 'in_progress', proof: { goLiveHold: 'waiting for 3 Dec' } }), 'onhold');
    assert.strictEqual(ctx.frColumnOf({ status: 'in_progress', proof: { goLiveHold: 'x', liveAt: '2026-12-01' } }), 'building');
    assert.strictEqual(ctx.frColumnOf({ status: 'released', proof: { goLiveHold: 'x' } }), 'released');
    const board = between('function frBoard() {', 'async function frMergeRequest');
    assert.ok(board.includes("defaultSort: 'priority'"), 'priority is the default sort');
    assert.ok(board.includes("{ key: 'priority', label: 'Priority', compare: (a, b) => (FR_PRIORITY_RANK[a.priority] ?? 9) - (FR_PRIORITY_RANK[b.priority] ?? 9)"));
    assert.ok(between('const FR_COLUMN_OF_STATUS', 'function frBoardCard').includes('const FR_PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };'));
    assert.ok(board.includes("id: 'feature-board'"), 'fresh view state, so a remembered sort does not win');
    assert.ok(board.includes('onOpen: (it) => openRoadmapEdit(it.id)'));
    const form = between('<div id="fr-form"', '<!-- Board pane');
    assert.ok(form.startsWith('<div id="fr-form" class="hidden fixed inset-0 z-40"'), 'overlay');
    assert.ok(/id="fr-form-panel"[^>]*class="[^"]*absolute right-0 top-0 bottom-0[^"]*"[^>]*transform:translateX\(100%\)/.test(form), 'panel docked right, off-screen until opened');
    assert.ok(between('function openRoadmapEdit(id)', 'function closeRoadmapForm').includes('frShowFormPanel();'));
    assert.ok(between('function closeRoadmapForm() {', 'async function frEnhanceDescription').includes("panel.style.transform = 'translateX(100%)'"));

    // Review of #1102: parking/accepting a private card asks first; Escape/backdrop ask before losing typing.
    const drop = between('onDrop: async (it, to) => {', 'onOpen: (it) =>');
    // Going public or coming off the public board asks first on every path: drag, List dropdown, edit panel.
    assert.ok(drop.includes('frConfirmPublicMove(it, status)') && drop.includes('frSetStatus(it.id, status, { asked: true })'));
    const guard = between('async function frConfirmPublicMove(it, status) {', 'async function frSetStatus(');
    assert.ok(guard.includes('!wasPublic && goesPublic') && guard.includes('wasPublic && !goesPublic'));
    assert.ok(between('async function frSetStatus(', 'const FR_BOARD_COLUMNS').includes('if (!opts.asked && !(await frConfirmPublicMove('));
    assert.ok(between('async function submitRoadmapForm() {', 'async function deleteRoadmapItem').includes('frConfirmPublicMove(_frItems.find(x => x.id === Number(id)), status)'));
    assert.ok(between('async function frGanttDrop(e, quarter) {', '// ── Epic: Superadmin').includes('if (!(await frConfirmPublicMove(it, body.status)))'), 'Gantt drag asks too');
    assert.ok(form.includes(`onkeydown="if (event.key === 'Escape') frDismissForm()"`) && form.includes('onclick="frDismissForm()" data-fr-form-backdrop'));
    const dismiss = between('async function frDismissForm() {', 'function closeRoadmapForm() {');
    assert.ok(dismiss.includes('frFormValues() !== _frFormSnapshot || reviewing') && dismiss.includes('window.confirmModal'));
    assert.ok(board.includes("test: (it) => it.status === 'pending_review' || it.status === 'under_review'"), 'Needs me = only what waits on an admin');
});

check('Feature board: a held request in Building shows an On hold pill (owner 2026-11-14)', () => {
    const c: any = {
        _frItems: [], IR_CLAUDE_PILL: '<CLAUDE>', prPills: () => '', prApproveButton: () => '',
        FR_PRIORITY_CLS: {}, FR_PRIORITY_LABEL: {}, FR_ITEM_TYPE_CLS: {}, FR_ITEM_TYPE_LABEL: {}, FR_CATEGORY_LABEL: {},
    };
    vm.createContext(c);
    vm.runInContext(`${between('function _esc(s)', '\n')}\n${between('function _escH(s)', '\n')}\n${between('function frBoardCard(it)', 'const _frDistinct')}; this.frBoardCard = frBoardCard;`, c);
    const card = (proof: any) => c.frBoardCard({ id: 13, title: 'T', status: 'in_progress', priority: 'medium', category: 'app_core', proof });
    const held = card({ goLiveHold: 'Waits for "3 Dec" <date>', liveAt: null });
    assert.ok(held.includes('data-fr-hold-pill') && held.includes('⏸️ On hold'), 'held card has the pill');
    assert.ok(held.includes('&quot;3 Dec&quot; &lt;date&gt;'), 'reason in the tooltip, escaped');
    assert.ok(!card({ goLiveHold: null }).includes('data-fr-hold-pill'), 'not held → no pill');
    assert.ok(!card(null).includes('data-fr-hold-pill'), 'no proof row → no pill');
    assert.ok(!card({ goLiveHold: 'x', liveAt: '2026-12-03' }).includes('data-fr-hold-pill'), 'already live → no pill');
    // The On Hold STATUS (owner undecided, 2026-11-15) has its own pill, separate from "built but switched off".
    const parked = c.frBoardCard({ id: 30, title: 'T', status: 'on_hold', priority: 'medium', category: 'app_core', proof: null });
    assert.ok(parked.includes('data-fr-status-hold-pill') && parked.includes('⏸️ On hold'), 'on_hold card has the pill');
    assert.ok(!parked.includes('data-fr-hold-pill'), 'not the switched-off pill');
    assert.ok(!card(null).includes('data-fr-status-hold-pill'), 'in_progress → no status pill');
});

check('On Hold status: one list everywhere (TS, admin page, SQL, script, public filter) — owner 2026-11-15', () => {
    const ts = read('src/utils/feature-requests.ts');
    const statusList = ts.slice(ts.indexOf('export const FR_STATUSES'), ts.indexOf('] as const;', ts.indexOf('export const FR_STATUSES')));
    assert.ok(statusList.includes("'on_hold'"), 'FR_STATUSES has on_hold');
    assert.ok(/on_hold: 'On Hold'/.test(ts), 'TS label');
    // Owner 2026-12-10: only Planned and later are public; On Hold and Open stay private.
    assert.ok(/PUBLIC_STATUSES: readonly FeatureStatus\[\] = \['planned', 'brief_ready', 'in_progress', 'released'\];/.test(ts), 'public = Planned and later');
    assert.ok(html.includes("const FR_PUBLIC_STATUSES = ['planned', 'brief_ready', 'in_progress', 'released'];"), 'admin mirror matches');
    assert.ok(!/ROADMAP_STATUSES[^\n]*'on_hold'/.test(ts), 'not on the roadmap');
    assert.ok(between('const FR_STATUSES = [', '\n').includes("'on_hold'"), 'admin FR_STATUSES');
    assert.ok(html.includes("on_hold: 'On Hold'") && html.includes('<option value="on_hold">On Hold</option>'), 'admin label + filter');
    for (const f of ['db/feature-requests.sql', 'db/z-feature-on-hold-status.sql']) {
        const s = read(f);
        const chk = s.slice(s.lastIndexOf('feature_requests_status_check'));
        assert.ok(chk.includes("'on_hold'"), `${f} CHECK allows on_hold`);
    }
    assert.ok(/const STATUSES = \[[^\]]*'on_hold'/.test(read('scripts/feature-requests.ts')), 'script accepts on_hold');
    const help = read('help-content.html');
    const filter = help.slice(help.indexOf('<select id="fr-filter-status"'), help.indexOf('</select>', help.indexOf('<select id="fr-filter-status"')));
    assert.ok(!filter.includes('value="on_hold"') && !filter.includes('value="open"'), 'public filter offers only public statuses');
    assert.ok(help.includes("'On Hold':"), 'style kept for the submitter\'s own list');
});

console.log(`\n${passed} passed`);
