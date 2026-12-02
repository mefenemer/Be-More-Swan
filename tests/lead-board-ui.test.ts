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
check('registry entry is enabled: true (on for everyone since step 5b) and stays the off-switch', () => {
    const at = registry.indexOf('leadBoard: {');
    assert.ok(at !== -1, 'no leadBoard entry');
    assert.ok(/leadBoard: \{\s*label: 'Leads',\s*enabled: true,\s*\}/.test(registry.slice(at, at + 120)));
    assert.ok(registry.includes('This `enabled` is the OFF-SWITCH'), 'the comment says how to turn it off');
});
check('assistants.js shows the tab only through LeadBoardFlag', () => {
    assert.ok(assistants.includes("const leadBoardOn = !!cfg.leadBoard && !!window.LeadBoardFlag?.isOn(cfg.leadBoard);"));
    assert.ok(assistants.includes("toggle('maintab-btn-leadboard', leadBoardOn);"));
});
check('the flag is on only for enabled:true or this browser’s opt-in', () => {
    assert.ok(board.includes("isOn(cfg) { return !!(cfg && cfg.enabled === true) || store.get(FLAG_KEY) === '1'; }"));
    assert.ok(board.includes("if (p === '1') store.set(FLAG_KEY, '1');") && board.includes("if (p === '0') store.set(FLAG_KEY, null);"));
});
check('All leads / Outreach stay configured (their components still run), only their buttons hide', () => {
    assert.ok(registry.includes("label: 'All leads'"), 'hubTab kept: AssistantDataHub still initialises (Add a lead, Full details, Import)');
    assert.ok(!/toggle\('maintab-btn-datahub', false\)|toggle\('maintab-btn-review-queue', !leadBoardOn\)/.test(assistants), 'never hidden in a way that skips their init');
    assert.ok(!/hideDataHub:\s*true/.test(registry.slice(registry.indexOf('lead_qualifier: {'), registry.indexOf('accounts_receivable_clerk'))));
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
    // lead-threads only to turn a notification's thread into its lead (openLead); lead-generation
    // only for outreach_readiness (the can't-send banners).
    assert.deepStrictEqual([...new Set(urls)].sort(), ['lead-board', 'lead-generation', 'lead-threads']);
    assert.ok(/fetch\('\/\.netlify\/functions\/lead-threads'[^]*?action: 'get'/.test(board));
});
check('Approve & send goes through LeadBulkSend, capped at 50', () => {
    assert.ok(actions.includes('window.LeadBulkSend.run({ assistantId, items: ids.map((recordId) => ({ recordId }))'));
    assert.ok(actions.includes('const SEND_MAX = 50;') && actions.includes('if (ids.length > SEND_MAX)'));
    // send_outreach directly ONLY in sendOne (one lead, the Outreach tab's questions); many go through LeadBulkSend.
    const one = actions.slice(actions.indexOf('async function sendOne('), actions.indexOf('async function approveAndSend('));
    const rest = actions.replace(one, '');
    assert.ok(one.includes("'send_outreach'") && !rest.includes("'send_outreach'"));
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
check('with the board on, All leads / Outreach / Conversations are tucked and every request for them lands on Leads', () => {
    assert.ok(board.includes("const REPLACED_TABS = ['datahub', 'review-queue', 'conversations'];"));
    assert.ok(board.includes('[...FINDER_TABS, ...REPLACED_TABS].map((t) => `.lb-finders-tucked #maintab-btn-${t}`)'));
    assert.ok(assistants.includes("name = window.AssistantLeadBoard?.redirectTab?.(name) ?? name;"), 'one redirect at the top of _activateMainTab');
    assert.ok(/redirectTab\(name\) \{\s*if \(!state\.assistantId \|\| !REPLACED_TABS\.includes\(name\)\) return name;/.test(board), 'no-op unless the board is on');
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

console.log('Leads board UI — panel pieces (step 5a)');
check('no more jumps to the Outreach tab from the panel', () => {
    // The only one left is Reconnect's fallback when the connect helper is missing.
    const jumps = actions.split("_activateMainTab?.('review-queue')").length - 1;
    assert.strictEqual(jumps, 1);
    assert.ok(actions.includes("if (typeof window._rqOfferOutreachConnect === 'function') await window._rqOfferOutreachConnect();\n      else window._activateMainTab?.('review-queue');"));
});
check('email edit merges the draft and keeps the original on the first edit', () => {
    assert.ok(actions.includes('const merge = { outreachDraft: { ...old, subject, body } };'));
    assert.ok(actions.includes('if (!rec?.data?.draftOriginal) merge.draftOriginal ='));
    assert.ok(actions.includes("send(RECORDS, 'PATCH', { id, dataMerge: merge })"), 'server-side merge, never a wholesale data write');
});
check('rewrite uses improve_draft; mark as sent mirrors the Outreach tab write', () => {
    assert.ok(actions.includes("leadGen(ctx.assistantId, 'improve_draft', { recordId: id"));
    assert.ok(actions.includes("approvalStatus: 'scheduled', scheduledFor: chaseDate().toISOString(), dataMerge: { outreachSentAt: new Date().toISOString(), outreachSentVia: 'manual', outreachDraftedAt: null }"));
});
check('conversation, reply and stop follow-ups go through lead-threads on the row’s thread', () => {
    assert.ok(actions.includes("send(THREADS, 'POST', { action: 'get', assistantId: ctx.assistantId, threadId: row.threadId })"));
    assert.ok(actions.includes("send(THREADS, 'POST', { action: 'reply', assistantId: ctx.assistantId, threadId: row.threadId, replyBody })"));
    assert.ok(actions.includes("send(THREADS, 'POST', { action: 'stop_follow_ups', assistantId, threadId })"), 'bulk');
    assert.ok(actions.includes("send(BOARD, 'POST', { action: 'threads', assistantId, ids })"), 'bulk resolves threads on the server');
});
check('typed text lives in panel state: redraws, cancels and "not sent" never wipe it', () => {
    assert.ok(actions.includes("panel.draftReply = e.target.value;"), 'reply kept while typing');
    assert.ok(actions.includes("${esc(panel.draftReply)}</textarea>"), 'reply box refilled on every redraw');
    assert.ok(actions.includes("panel.draftEdit ? panel.draftEdit.body : draft.body"), 'edit box refilled on every redraw');
    assert.ok(/if \(r\.sent === false\) out = \{ ok: false[^}]*\};\s*else \{ panel\.draftReply = '';/.test(actions), 'cleared only after a real send');
    assert.ok(actions.includes('reply: String(panel.draftReply || \'\').trim(),'));
});
check('email save matches the Outreach tab and asks why it was changed', () => {
    assert.ok(actions.includes('merge.draftOriginal = { subject: old.subject ?? null,'));
    assert.ok(actions.includes("if (!body.trim()) throw new Error('The email can’t be empty.');") && !actions.includes("body: String(panel.draftEdit?.body ?? '').trim()"), 'body saved as typed');
    assert.ok(actions.includes("askEditReason(ctx.assistantId, id);") && actions.includes("leadGen(assistantId, 'record_edit_feedback', { recordId, editReason: reason"));
});
check('reply and mark as sent ask first', () => {
    assert.ok(/key === 'reply'[^]*?confirmModal/.test(actions) && /key === 'marksent'[^]*?confirmModal/.test(actions));
});
check('after a delete the panel offers the domain exclusion, like All leads', () => {
    assert.ok(actions.includes("if (del && del.canExcludeDomain && del.domain && del.campaignId)"));
    assert.ok(actions.includes("send(DISCOVERY, 'POST', { action: 'exclude_domain', campaignId: del.campaignId, domain: del.domain })"));
});
check('Export CSV comes from the server for the exact selection and keeps it selected', () => {
    assert.ok(actions.includes("send(BOARD, 'POST', { action: 'export', assistantId, ids })"));
    assert.ok(board.includes('if (out && out.changed === false) return;'));
});
check('research wording no longer claims every left-out lead was researched', () => {
    assert.ok(!actions.includes('researched already and will be left alone') && actions.includes('due for research'));
});

console.log('Leads board UI — before the switch-over (step 5b gaps)');
check('a single send asks what Outreach asked: named inbox, do-not-contact (with a reason), connect an inbox', () => {
    assert.ok(actions.includes("if (ids.length === 1) return sendOne(assistantId, ids[0], oneTitle);"));
    for (const m of ["check.reason === 'do_not_contact'", "leadGen(assistantId, 'override_do_not_contact', { recordId: id, reason: reason.trim() })",
        "check.reason === 'personal_inbox_unconfirmed'", "confirmPersonal: true", "window._rqOfferOutreachConnect()"]) assert.ok(actions.includes(m), m);
    assert.ok(actions.includes("reason.trim().length < 10"), 'the reason is the audit trail (server needs 10+)');
    const approveAt = actions.indexOf("await send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' });");
    assert.ok(approveAt > actions.indexOf('if (!ready) return'), 'approves only once the send is ready');
    assert.ok(actions.includes("if (!r.sent && (r.reason === 'not_connected' || r.reason === 'no_provider') && !connectTried"), 'a dead connection found at send time is offered a reconnect');
});
check('Deleted leads are on the board, folded, with Send back for enrichment', () => {
    assert.ok(board.includes("const LIST_STAGES = [...STAGES, 'deleted'];") && board.includes("collapsed: { won: true, closed: true, deleted: true }"));
    assert.ok(actions.includes("leadGen(assistantId, 'send_back_for_enrichment', { recordId: row.id })"), 'row');
    assert.ok(actions.includes("leadGen(ctx.assistantId, 'send_back_for_enrichment', { recordId: id })"), 'panel');
    assert.ok(actions.includes("if (stages.has('deleted')) return [{ key: 'export', label: 'Export CSV' }];"), 'no bulk Send back: it is a paid lookup per lead');
    assert.ok(!actions.includes("case 'restore':"), 'restore is one lead at a time (row and panel)');
    assert.ok(actions.includes("if (act === 'restore') {") && actions.includes("else if (key === 'restore') {"));
});
check('Import and Export open the All leads modals; Follow-up plan opens its editor', () => {
    assert.ok(board.includes("window.AssistantDataHub?.importLeads?.()") && board.includes("window.AssistantDataHub?.exportLeads?.()"));
    assert.ok(read('src/components/assistant-data-hub.js').includes('exportLeads: () => openExportModal(),'));
    assert.ok(board.includes("document.getElementById('lead-follow-up-plan')") && board.includes('home.parent.insertBefore(el, home.next)'), 'borrowed and returned');
});
check('the page Needs-you card counts and opens the board', () => {
    assert.ok(assistants.includes("window._detailNeedsYouModule = { tab: 'leadboard', where: 'Leads' };"));
    assert.ok(board.includes('window._setNeedsYouCount(n);'));
});
check('They replied to me directly is in the panel', () => {
    assert.ok(actions.includes("send(THREADS, 'POST', { action: 'record_direct_reply', assistantId: ctx.assistantId, threadId: row.threadId, note: String(note || '').trim() })"));
});
check('a reply notification opens that lead on the board', () => {
    assert.ok(board.includes("state.pendingFocus = { threadId: window._assistantDetailFocusThreadId };"));
    assert.ok(board.includes("row: String(id)") && read('netlify/functions/lead-board.ts').includes('loadLeadBoardRow(db, orgId, assistantId, rowId)'));
});
check('dashboard shortcut and page nudge point at Leads when the board is on', () => {
    assert.ok(assistants.includes("[['🎯', dReg.leadBoard.label || 'Leads', 'leadboard']]"));
    assert.ok(assistants.includes("tab: onBoard ? 'leadboard' : 'review-queue'"));
    assert.ok(assistants.includes('window.AssistantLeadBoard.waitingCount()'), 'the approve-worded nudge counts only approvals + replies');
});

console.log('Leads board UI — no visible copy sends people to a hidden tab (step 5b)');
check('screens a user can still reach never name the All leads or Outreach tab', () => {
    // Files whose words a user sees with the board on: the board, its bulk send, the chat (replies,
    // cards, prompt blocks), and the finder tabs and modals reachable from it. The old tabs' own
    // components (data hub, outreach, threads) are hidden, so their copy is not checked here.
    const files = ['src/components/lead-bulk-send.js', 'netlify/functions/chat-orchestrator.ts', 'src/utils/chat-lead-action.ts',
        'src/components/disruptive-ui-registry.js', 'src/utils/chat-outreach-offer.ts', 'src/utils/chat-follow-up-plan.ts',
        'src/components/chat-session.js', 'src/components/assistant-discovery-campaigns.js', 'src/components/assistant-dashboard-registry.js',
        'src/components/lead-calendar-modal.js', 'src/components/assistant-strategy.js', 'src/config/discovery-run-summary.ts',
        'src/config/lead-retention.ts', 'src/utils/notification-templates-catalog.ts'];
    const bad: string[] = [];
    for (const f of files) {
        read(f).split('\n').forEach((line: string, i: number) => {
            const code = line.replace(/^\s*(\/\/|\*).*$/, '');      // comments may say where things came from
            if (/Outreach tab|All leads tab|Outreach ›|move it to Outreach|already in Outreach/.test(code)) bad.push(`${f}:${i + 1}`);
        });
    }
    // The chat prompt's OLD NAMES line is allowed to quote them, to map them to the board.
    const allowed = (x: string) => x.startsWith('netlify/functions/chat-orchestrator.ts') && /OLD NAMES|they mean the Leads tab/.test(read('netlify/functions/chat-orchestrator.ts').split('\n')[Number(x.split(':')[1]) - 1]);
    assert.deepStrictEqual(bad.filter((x) => !allowed(x)), []);
});

console.log('Leads board UI — Help Centre file (step 5b)');
check('the help SQL is safe to paste, idempotent, and runs after the article it rewrites', () => {
    const { readdirSync } = require('node:fs') as typeof import('node:fs');
    const files = readdirSync('db').filter((f: string) => f.startsWith('help-articles-2026-12z'));
    const mine = files.find((f: string) => /-lead-board\.sql$/.test(f));
    const stages = files.find((f: string) => /-outreach-stages\.sql$/.test(f));
    assert.ok(mine && stages && mine > stages, 'sorts after the outreach-stages file whose article it rewrites');
    const sql = read(`db/${mine}`);
    const bodies = sql.split('$$').filter((_: string, i: number) => i % 2 === 1);
    assert.strictEqual(bodies.length, 2, 'two article bodies (new article + rewritten one)');
    for (const b of bodies) assert.ok(!b.includes(';'), 'no semicolon inside a body (the Neon editor splits on them)');
    assert.ok(sql.includes("'The Leads Board: Every Lead in One Place'") && sql.includes('ON CONFLICT (title) DO UPDATE SET'));
    assert.ok(sql.includes("AND content_md NOT LIKE '%are now one **Leads** tab%'"), 'the note is added once only');
});

console.log('Leads board UI — staging check fixes (2026-12-02)');
check('handlers follow the host element: a re-injected page is wired again', () => {
    assert.ok(board.includes('if (!el || el === boundEl) return;') && board.includes('boundEl = el;'));
    assert.ok(!/let bound = false;/.test(board), 'no global wired-once flag');
    assert.ok(board.includes('if (docBound) return;'), 'the page-wide Escape handler stays single');
});
check('the page Needs-you card counts leads that need fixing, like the board', () => {
    assert.ok(board.includes("const n = (ny.toApprove || 0) + (ny.replied || 0) + (ny.attention || 0);"));
    assert.ok(board.includes("{ label: 'Needs fixing', count: ny.attention || 0, tab: 'leadboard' }"));
});
check('the What happens next line points at Find more leads, not a Searches tab', () => {
    const inbox = read('src/components/assistant-signal-inbox.js');
    assert.ok(inbox.includes('start one from Find more leads ▸ Searches') && !inbox.includes('start one on the Searches tab'));
});

console.log('Leads board UI — post-launch follow-ups (2026-12-02)');
check('Closed: turn down (bulk reject, kept) and restore (only turned-down leads)', () => {
    assert.ok(actions.includes("send(RECORDS, 'PATCH', { ids: slice, approvalStatus: 'rejected' })"), 'the records endpoint’s bulk reject');
    assert.ok(actions.includes("{ action: 'eligible', assistantId, ids, step: 'restore' }"), 'server filters to turned-down leads');
    assert.ok(read('src/lib/lead-board-read.ts').includes("AND r.board_group = 'archived' AND r.board_stage = 'closed'"));
    assert.ok(board.includes("if (r.group === 'archived') return { label: 'Restore', act: 'unarchive' };"));
});
check('review fixes: restore checked per lead, never after a send; offer + readiness + nudge', () => {
    const lib = read('src/lib/lead-board-read.ts');
    assert.ok(lib.includes("AND NULLIF(r.data->>'outreachSentAt', '') IS NULL") && lib.includes("AND r.data->'dealOutcome'->>'outcome' IS NULL")
        && lib.includes('AND NOT EXISTS (SELECT 1 FROM lead_threads t'), 'restore never brings back an emailed lead');
    assert.ok(actions.includes("await restoreToApprove(assistantId, row.id);") && actions.includes("await restoreToApprove(ctx.assistantId, id);"), 'row + panel go through eligible');
    assert.ok(actions.includes("ids: [id], step: 'restore' }"));
    assert.ok(lib.includes("pg_input_is_valid(r.data #>> '{intel,whyNow,date}', 'date')"), 'an impossible date never 500s');
    assert.ok(actions.includes("const current = c && typeof c === 'object' ? c.kind : c;"), 'offer choice is {kind, formId}');
    assert.ok(board.includes('if (state.assistantId !== forAssistant) return;'), 'a late readiness reply for another assistant is dropped');
    assert.ok(actions.includes("err.data?.code === 'NOT_ACTIVE'"), 'other 409 reasons are shown as the server wrote them');
});
check('send-yourself extras and Clear chase reminder use the Outreach card’s writes', () => {
    assert.ok(actions.includes("extras.push(btn('sendnow', 'Send email now'), btn('backtoapprove', 'Back to To approve'));"));
    assert.ok(actions.includes("else if (key === 'sendnow') {\n        out = await sendOne(ctx.assistantId, id, row.title);"));
    assert.ok(actions.includes("await send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' });"), 'scheduled → approved drops the reminder');
});
check('can’t-send banners read outreach_readiness; offer picker uses set_outreach_offer', () => {
    assert.ok(board.includes("action: 'outreach_readiness'") && board.includes('No outreach can be sent yet.') && board.includes('No inbox connected.'));
    assert.ok(actions.includes("leadGen(assistantId, 'set_outreach_offer', { offer: kind"));
});
check('follow-ups: send the next one now (nudge, confirmed) and preview it (nothing sent)', () => {
    assert.ok(actions.includes("send(THREADS, 'POST', { action: 'nudge', assistantId: ctx.assistantId, threadId: row.threadId })"));
    assert.ok(actions.includes("leadGen(ctx.assistantId, 'preview_follow_up', { threadId: row.threadId })"));
});
check('search can include the emails; extra filters reach the server', () => {
    const lib = read('src/lib/lead-board-read.ts');
    assert.ok(lib.includes('JOIN lead_messages m ON m.lead_thread_id = t.id') && lib.includes('t.organisation_id = r.organisation_id'));
    for (const k of ["p.set('contact', f.contact)", "p.set('source', f.source)", "p.set('whyNow', '1')", "p.set('inEmails', '1')"]) assert.ok(board.includes(k), k);
});
check('Needs-you card speaks plainly and opens Leads', () => {
    assert.ok(board.includes("lead that needs' : 'leads that need'} fixing"));
    assert.ok(assistants.includes("summary ? `Needs you: ${summary}`") && assistants.includes("own && window._detailNeedsYouSummary ? `Open ${own.where}"));
    assert.ok(assistants.includes('window._detailNeedsYouSummary = null;'), 'reset per assistant');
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
