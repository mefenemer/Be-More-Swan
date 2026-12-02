// tests/lead-board-ui.test.ts
// The Leads board UI — docs/lead-board-plan.md, step 3 (feature request #82).
//
// Pinned (source scans; the screen itself was driven in a stubbed browser harness, see PR):
//   1. it ships OFF: the registry says enabled:false, and assistants.js shows the tab only when
//      window.LeadBoardFlag says so; the old tabs are not touched;
//   2. the page loads both scripts, has the tab button + panel, and activating the tab paints it;
//   3. the board never re-implements a lead action: it calls no lead endpoint itself, and the actions
//      file sends through window.LeadBulkSend (every gate) with the 50-lead cap (owner decision 6);
//   4. 25 rows a page come from the server, never a whole-list fetch.
//
// Run:  npx tsx tests/lead-board-ui.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(p, 'utf8');
const board = read('src/components/assistant-lead-board.js');
const actions = read('src/components/assistant-lead-board-actions.js');
const registry = read('src/components/assistant-dashboard-registry.js');
const assistants = read('assistants.js');
const detail = read('assistant-detail.html');
const workspace = read('workspace.html');

console.log('Leads board UI — ships off');
check('registry entry is enabled: false', () => {
    const at = registry.indexOf('leadBoard: {');
    assert.ok(at !== -1, 'no leadBoard entry');
    assert.ok(/leadBoard: \{\s*label: 'Leads',\s*enabled: false,\s*\}/.test(registry.slice(at, at + 120)));
});
check('assistants.js shows the tab only through LeadBoardFlag', () => {
    assert.ok(assistants.includes("const leadBoardOn = !!cfg.leadBoard && !!window.LeadBoardFlag?.isOn(cfg.leadBoard);"));
    assert.ok(assistants.includes("toggle('maintab-btn-leadboard', leadBoardOn);"));
});
check('the flag is on only for enabled:true or this browser’s opt-in', () => {
    assert.ok(board.includes("isOn(cfg) { return !!(cfg && cfg.enabled === true) || store.get(FLAG_KEY) === '1'; }"));
    assert.ok(board.includes("if (p === '1') store.set(FLAG_KEY, '1');") && board.includes("if (p === '0') store.set(FLAG_KEY, null);"));
});
check('the old All leads / Outreach tabs are left in place', () => {
    assert.ok(registry.includes("label: 'All leads'"), 'All leads kept');
    assert.ok(!/toggle\('maintab-btn-datahub', false\)|toggle\('maintab-btn-review-queue', !leadBoardOn\)/.test(assistants));
});

console.log('Leads board UI — wiring');
check('workspace.html loads both scripts', () => {
    assert.ok(workspace.includes('<script src="/src/components/assistant-lead-board-actions.js"></script>'));
    assert.ok(workspace.includes('<script src="/src/components/assistant-lead-board.js"></script>'));
});
check('tab button, badge and panel host exist and start hidden', () => {
    assert.ok(/id="maintab-btn-leadboard" data-maintab="leadboard" class="main-tab-btn hidden"/.test(detail));
    assert.ok(detail.includes('id="leadboard-badge"') && detail.includes('<div id="leadboard-host"></div>'));
});
check('activating the tab paints the board', () => {
    assert.ok(assistants.includes("if (name === 'leadboard') window.AssistantLeadBoard?.activate();"));
});
check('other roles reset the board (the view is reused across assistants)', () => {
    assert.ok(assistants.includes('window.AssistantLeadBoard?.reset?.();'));
});

console.log('Leads board UI — reuses existing actions');
check('the board itself calls only the board endpoint', () => {
    const urls = [...board.matchAll(/'\/\.netlify\/functions\/([\w-]+)'/g)].map((m) => m[1]);
    assert.deepStrictEqual([...new Set(urls)], ['lead-board']);
});
check('Approve & send goes through LeadBulkSend, capped at 50', () => {
    assert.ok(actions.includes('window.LeadBulkSend.run({ assistantId, items: ids.map((recordId) => ({ recordId }))'));
    assert.ok(actions.includes('const SEND_MAX = 50;') && actions.includes('if (ids.length > SEND_MAX)'));
    assert.ok(!/action: 'send_outreach'|'send_outreach'/.test(actions), 'never calls send_outreach directly');
});
check('research and move only touch leads the All leads rule allows (no paid re-research)', () => {
    assert.ok(actions.includes("{ action: 'eligible', assistantId, ids, step: 'research' }"));
    assert.ok(actions.includes("{ action: 'eligible', assistantId, ids, step: 'move_to_outreach' }"));
    assert.ok(actions.includes("if (row.assistantStep === 'research')"), 'row button follows the server step');
    assert.ok(!actions.includes('if (!row.contactEmail)'), 'never offers research just because there is no email');
});
check('send back clears the "yours to send" stamp, like the Outreach tab', () => {
    assert.ok(actions.includes("dataMerge: { outreachStage: 'triage', outreachDraftedAt: null }"));
});
check('the panel traps Tab on its own element and never uses a document-wide trap', () => {
    assert.ok(!actions.includes('holdDialogFocus('), 'no document-level trap left behind on redraws');
    assert.ok(actions.includes("if (e.key !== 'Tab' || !aside) return;"));
    assert.ok(actions.includes('if (!panel.focused && closeBtn) { panel.focused = true; closeBtn.focus(); }'), 'focus moves in only on open');
});
check('delete uses the existing DELETE with ids + reason, 25 at a time', () => {
    assert.ok(actions.includes("send(RECORDS, 'DELETE', reason ? { ids: slice, reason } : { ids: slice })"));
    assert.ok(actions.includes('const DELETE_CHUNK = 25;'));
});
check('outcomes, notes and full details use the existing modals/panel', () => {
    for (const m of ['window.LeadOutcomeModal?.open(', 'window.LeadNotesModal?.open(', 'window.AssistantDataHub?.openRecordModal?.(']) assert.ok(actions.includes(m), m);
});
check('moves use the server-side merge, never a whole-data PATCH', () => {
    assert.ok(actions.includes("dataMerge: { outreachStage: 'review' }") && actions.includes("dataMerge: { outreachStage: 'triage', outreachDraftedAt: null }"));
    assert.ok(!/send\(RECORDS, 'PATCH', \{[^}]*\bdata:/.test(actions), 'no wholesale data writes');
});

console.log('Leads board UI — finder tabs behind "Find more leads" (step 4)');
check('the four finder tab buttons are tucked by CSS while the board is on', () => {
    assert.ok(board.includes("const FINDER_TABS = ['signals', 'discussions', 'watchlist', 'strategy'];"));
    assert.ok(board.includes(".lb-finders-tucked #maintab-btn-${t}") && board.includes("{ display: none !important; }"));
    assert.ok(/init\([^]*?setTucked\(true\)/.test(board), 'init tucks');
    assert.ok(/reset\(\) \{\s*setTucked\(false\);/.test(board), 'reset untucks (another role reuses the view)');
});
check('All leads and Outreach are NOT tucked in preview', () => {
    assert.ok(!/FINDER_TABS = \[[^\]]*'(datahub|review-queue)'/.test(board));
});
check('every tab switch tells the board, and a finder gets one Back to leads bar', () => {
    assert.ok(assistants.includes('window.AssistantLeadBoard?.onTab?.(name);'));
    assert.ok(board.includes("panel.querySelector(':scope > [data-lb-backbar]')"), 'never twice');
    assert.ok(board.includes("window._activateMainTab?.('leadboard')"), 'back goes to the board');
});
check('the menu lists only finders the role really shows, with their own badges', () => {
    assert.ok(board.includes("return !!b && !b.classList.contains('hidden') && b.style.display !== 'none';"));
    assert.ok(board.includes("signals: 'signals-attention-badge', discussions: 'discussions-badge', watchlist: 'watchlist-badge'"));
});

check('keyboard: arrows skip tucked tabs; Leads is the strip’s selected Tab stop on a finder', () => {
    assert.ok(assistants.includes("t.style.display !== 'none' && getComputedStyle(t).display !== 'none'"));
    assert.ok(board.includes("lb.setAttribute('aria-selected', 'true'); lb.tabIndex = 0;"));
    assert.ok(board.includes("own.setAttribute('aria-selected', 'false'); own.tabIndex = -1;"));
});

console.log('Leads board UI — paging');
check('each group asks for one stage page (cursor), never the whole list', () => {
    assert.ok(board.includes('if (more) extra.cursor = g.nextCursor;'));
    assert.ok(!board.includes('assistant-records'), 'no whole-list fetch');
});
check('select-all asks the server for the exact ids', () => {
    assert.ok(board.includes("postJson({ action: 'select', stages: [selAll]"));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
