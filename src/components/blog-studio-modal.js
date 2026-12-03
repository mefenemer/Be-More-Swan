/**
 * src/components/blog-studio-modal.js
 *
 * Autonomous Content Engine — Blog Studio as a native in-SPA modal.
 *
 * Blog is authored like a social post: from an assistant context, surfaced as a popup from the
 * Review Queue / Calendar / Assistant Detail surfaces, never a sidebar page. This module owns the
 * whole surface — it injects its own markup + styles on first open, mounts the shared
 * window.MarkdownEditor, and drives the existing blog-* Netlify functions (no backend changes).
 *
 * The author is ALWAYS the user; the assistant only *supports* (tone/voice, and — Phase B —
 * scheduling cadence). There is no "Written by" picker: the supporting assistant is passed in by
 * whichever surface opened the modal.
 *
 * Public API (attached to window):
 *   openBlogStudio({ assistantId?, postId?, intent? })  — open the modal; postId loads an existing draft.
 *   openBlogStudio({ assistantId, withVideo: { assetId, title?, words? } })  — "Use in a blog post" from the
 *     Video Producer (docs/video-producer-studio-plan.md Phase 4): a new draft titled after the video,
 *     starting with its suggested words, with the video placed in the body. Free — no model call.
 *     intent:'review' puts the Approve / Pick a time / Reject bar on screen while the post is undecided.
 *   openBlogStudio({ mode:'setup', assistantId? })  — "Blog setup": Search Console and the blog widget
 *     only. Both are set once for the whole blog, so they are not shown in a post's editor.
 *   closeBlogStudio()                          — close + tear down the editor.
 *   blogStudioAvailable(assistants)            — gate helper: true iff an active Blog Writer exists.
 *
 * Reuses: marked@12 + dompurify@3 (already loaded by the host page), src/components/markdown-editor.js.
 */
(function () {
  'use strict';

  var BLOG_WRITER_ROLE = 'blog_writer';

  // ⚠️ THIS NEVER REJECTS, and that is the point. It used to call r.json() unconditionally, so any
  // response that wasn't JSON — a function timeout's raw 502, a gateway error page, a dropped
  // connection — rejected the promise. Most call sites in this file are a bare .then(), so the
  // rejection went nowhere and the surface simply froze on whatever "…" message it had painted.
  // That is what a hanging "Drafting…" was: not a slow draft, an error nobody could see.
  //
  // Failure now arrives as { ok: false, body: { error } }, which is the shape every call site
  // already branches on for a 4xx, so their existing error paths light up instead.
  var api = function (path, opts) {
    return fetch('/.netlify/functions/' + path, Object.assign({
      credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    }, opts)).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, body: j }; }, function () {
        // A body we can't parse. The status is the only honest thing we have, and 502/504 here
        // means the function was killed rather than that it refused.
        return { ok: false, body: { error: r.status >= 500
          ? 'The server took too long or stopped responding. Please try again.'
          : 'Unexpected response from the server (' + r.status + ').' } };
      });
    }, function () {
      return { ok: false, body: { error: 'Could not reach the server. Check your connection and try again.' } };
    });
  };

  var state = { injected: false, postId: null, editor: null, assistants: {}, assistantId: null,
    // The generate-blog job currently being polled, or null. Doubles as the poll's cancellation
    // token: every tick bails when this stops matching, so closing the modal or opening another
    // post cannot have a stale timer paint a draft into the wrong editor.
    aiDraftJobId: null,
    // Whether anything the list underneath RENDERS (title, body) changed this session. The modal
    // covers the Assistant Detail page, so nothing it does reaches that list on its own —
    // notifyChanged() is the only channel, and until now only LIFECYCLE moves used it.
    contentChanged: false,
    // Resolved lazily when no assistantId was passed in (the standalone page, the Calendar) so the
    // "Ask <name> to…" buttons can still name somebody. '' = looked and found none.
    assistantName: null, postStatus: null,
    // undefined = not fetched yet; null = fetched and the business has no URL on file.
    // The two must stay distinguishable or loadOrgWebsite() refetches on every open.
    orgWebsite: undefined,
    // Same undefined/null contract as orgWebsite. null = no kit, or the neutral default one.
    brandKit: undefined,
    // Whether this org's assistants may generate AI images. Admin-managed per assistant TYPE
    // (assistant_features), so it is re-resolved on every open and never assumed. false until
    // get-ai-credit-balance says otherwise — see loadMediaCapabilities().
    canImage: false };

  function el(id) { return document.getElementById(id); }

  function _bsSyncRejectLabel() {
    var redraft = el('bs-reject-redraft').checked && !el('bs-reject-redraft-row').classList.contains('bs-hidden');
    el('bs-reject-go').textContent = redraft ? 'Reject and redraft' : 'Reject (no redraft)';
  }
  function setStatus(id, msg) { var e = el(id); if (e) e.textContent = msg; }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // Coloured success/error banner — the Create Post sheet's gpSetPanelStatus, ported. Replaces the
  // grey one-liners and alert()s so a failure actually reads as one.
  // The one place an OPEN failure (create or load) is shown — visible while bs-workspace is hidden.
  // msg '' hides it. retry runs when "Try again" is pressed.
  // The opening line (msg '' hides it). Shown by startBlankPost / loadExistingPost; openWorkspace and
  // showOpenError take it down, so it never sits beside the editor or the error.
  function showOpening(msg) {
    var box = el('bs-opening');
    if (!box) return;
    el('bs-opening-msg').textContent = msg || '';
    box.classList.toggle('bs-hidden', !msg);
  }

  function showOpenError(msg, retry) {
    var box = el('bs-open-error');
    if (!box) return;
    if (msg) showOpening('');
    if (!msg) { box.classList.add('bs-hidden'); el('bs-open-retry').onclick = null; return; }
    el('bs-open-error-msg').textContent = msg;
    el('bs-open-retry').onclick = function () { showOpenError(''); if (retry) retry(); };
    box.classList.remove('bs-hidden');
  }

  function setBanner(id, msg, type) {
    var e = el(id);
    if (!e) return;
    if (!msg) { e.className = 'bs-banner bs-hidden'; e.textContent = ''; return; }
    e.className = 'bs-banner ' + (type === 'error' ? 'bs-banner-error' : 'bs-banner-ok');
    e.textContent = msg;
  }

  // What an edit to a LIVE article does: the blog copy is rebuilt on save, then CDN/browser caches
  // (widget-api / blog-page: max-age=120, s-maxage=300) can show the old one for up to ~5 minutes.
  var LIVE_DELAY = 'Readers see it within about 5 minutes.';
  var LIVE_SAVED = 'Saved \u2014 updating your live blog';

  var BUSY_BUTTONS = ['bs-approve', 'bs-pick-time', 'bs-publish', 'bs-schedule',
    'bs-unschedule', 'bs-unpublish', 'bs-repush', 'bs-discard', 'bs-reject-go',
    'bs-decide-approve', 'bs-decide-time', 'bs-decide-reject'];

  // Whole-modal busy state for the long-running lifecycle actions (publish). Shows the shared pink
  // busy spinner (window.bmsBusy, dialogs.js — it replaced the OS wait cursor) and disables every button in the footer, so a second click cannot fire a second publish
  // while the first is still in flight — publish-blog is not idempotent from the author's point of
  // view (it re-renders the payload and re-runs syndication).
  var busyShown = false;
  function setBusy(on) {
    var root = el('bms-blog-backdrop');
    if (root) root.classList.toggle('bs-busy', !!on);
    // bmsBusy is refcounted, so only report a real change — a second setBusy(false) on the
    // settled path must not decrement someone else's busy state.
    if (!!on !== busyShown) { busyShown = !!on; window.bmsBusy?.(busyShown); }
    // An explicit list, not a container sweep: the lifecycle row has no wrapper id, and the ones
    // that were ALREADY disabled (Unschedule/Unpublish are hidden+idle on a draft) must come back
    // disabled — hence the marker attribute rather than a blanket re-enable.
    BUSY_BUTTONS.forEach(function (id) {
      var b = el(id);
      if (!b) return;
      if (on) { if (!b.disabled) { b.dataset.bsBusyDisabled = '1'; b.disabled = true; } }
      else if (b.dataset.bsBusyDisabled) { delete b.dataset.bsBusyDisabled; b.disabled = false; }
    });
  }

  // ── Where a published post actually landed ─────────────────────────────────────────────────────
  // publish-blog and publish-blog-destinations both return `syndication`: one entry per connected
  // destination that was attempted, already labelled. An EMPTY array is the meaningful case and the
  // one that used to be invisible — it means nothing else is connected, so the post went to the
  // org's own site alone. That is a perfectly normal outcome, and it is also exactly what a
  // workspace that MEANT to syndicate looks like, so it has to be said out loud either way.
  function syndicationFailures(entries) {
    return (entries || []).filter(function (d) { return d.status === 'error' || d.status === 'not_connected'; });
  }

  // "The Swan Index (for review), Dev.to" — the destination plus, where it differs from what the
  // author just pressed, what state it arrived in over there.
  function syndicationNames(entries) {
    return (entries || []).map(function (d) {
      return d.label + (d.status === 'draft' ? ' (as a draft for review)' : '');
    }).join(', ');
  }

  // Live length readout for the body — the long-form equivalent of Create Post's per-platform
  // counter chips. Thin posts are the blog failure mode, so the chip warns under 300 words.
  function refreshReadout(md) {
    var out = el('bs-readout');
    if (!out) return;
    var words = (md || '').replace(/[#*_`>\-\[\]()!]/g, ' ').split(/\s+/).filter(Boolean).length;
    var mins = Math.max(1, Math.round(words / 200));
    out.textContent = words + (words === 1 ? ' word · ' : ' words · ') + (words < 200 ? 'under a minute read' : '~' + mins + ' min read');
    out.className = 'bs-chip' + (words > 0 && words < 300 ? ' bs-chip-warn' : '');
    // Shorter / Longer need something to work on (the server refuses under 20 words too).
    ['bs-resize-shorter', 'bs-resize-longer'].forEach(function (id) {
      var b = el(id);
      if (b) b.classList.toggle('bs-hidden', words < 20 || !state.postId);
    });
  }

  // ── Gate helpers ─────────────────────────────────────────────────────────────────────────────
  // "Active" mirrors the social gate in workspace.html (get-assistants filter): not pending/failed/
  // blocked, and not archived.
  function isActive(a) {
    return !!a && a.status !== 'pending' && a.status !== 'failed' && a.status !== 'blocked'
      && a.lifecycleStatus !== 'archived';
  }
  function activeBlogWriters(assistants) {
    if (!Array.isArray(assistants)) return [];
    return assistants.filter(function (a) { return isActive(a) && a.roleKey === BLOG_WRITER_ROLE; });
  }
  // Synchronous gate over an assistants array the caller already has.
  function blogStudioAvailable(assistants) { return activeBlogWriters(assistants).length > 0; }
  // Async convenience for the entry points: resolve the org's first active Blog Writer (or null).
  function resolveBlogWriter() {
    return (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants', { credentials: 'same-origin' }))
      .then(function (r) { return r.ok ? r.json() : { assistants: [] }; })
      .then(function (d) { return activeBlogWriters(d && d.assistants) [0] || null; })
      .catch(function () { return null; });
  }

  var STYLES = ''
    + '#bms-blog-backdrop{position:fixed;inset:0;z-index:85;background:rgba(17,24,39,.6);'
    + '-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);display:none;overflow-y:auto;}'
    + '#bms-blog-backdrop.bs-open{display:block;}'
    // PAGE mode inside the workspace (2026-10-02) — like the Email Studio and the social post editor:
    // under the 64px header, beside the sidebar (md and up; --sidebar-w, set by workspace.html, is
    // 16rem or 4.5rem when collapsed), full size, no backdrop, breadcrumbs.
    // The standalone blog-studio.html has no header or sidebar, so it keeps the pop-up look.
    + '#bms-blog-backdrop.bs-page{top:64px;left:0;background:#f9fafb;-webkit-backdrop-filter:none;backdrop-filter:none;}'
    + '@media (min-width:768px){#bms-blog-backdrop.bs-page{left:var(--sidebar-w,16rem);}}'
    // Centred and capped: with the side menu collapsed the page is ~1800px wide, and a writing
    // column that wide puts 25 words on a line and the assistant's buttons a screen away from the
    // title they act on.
    + '#bms-blog-backdrop.bs-page .bms-blog-panel{max-width:1360px;margin:0 auto;border-radius:0;box-shadow:none;min-height:100%;}'
    + '.bs-crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:14px;color:#6b7280;margin-bottom:6px;}'
    + '.bs-crumbs button{background:none;border:0;padding:0;font:inherit;font-weight:600;color:#6b7280;cursor:pointer;}'
    + '.bs-crumbs button:hover{color:#111827;text-decoration:underline;}'
    + '.bs-crumbs .bs-crumb-here{font-weight:600;color:#111827;}'
    + '.bms-blog-panel{max-width:1100px;margin:24px auto;background:#f9fafb;border-radius:16px;'
    + 'box-shadow:0 24px 70px rgba(0,0,0,.35);padding:24px;position:relative;}'
    + '.bms-blog-close{position:absolute;top:16px;right:16px;background:#f3f4f6;border:0;border-radius:8px;'
    + 'width:32px;height:32px;font-size:18px;line-height:1;cursor:pointer;color:#374151;}'
    + '.bms-blog-close:hover{background:#e5e7eb;}'
    + '.bs-grid{display:grid;grid-template-columns:320px minmax(0,1fr);gap:24px;align-items:start;}'
    // The assistant's chat docked on the right (chat-pane.js; owner 2026-11-05, as on the Website tab):
    // a third column on a wide screen, a panel over the right edge on a narrower one.
    + '.bs-grid.bs-chat-on{grid-template-columns:300px minmax(0,1fr) minmax(340px,400px);}'
    + '#bms-blog-backdrop.bs-page .bms-blog-panel.bs-chat-wide{max-width:1760px;}'
    + '.bs-chat-col{position:sticky;top:12px;height:calc(100vh - 150px);min-height:460px;}'
    + '.bs-chat-host{height:100%;}'
    + '@media (max-width:1279px){.bs-grid.bs-chat-on{grid-template-columns:300px minmax(0,1fr);}'
    + '.bs-chat-col{position:fixed;right:12px;top:76px;bottom:12px;height:auto;min-height:0;width:min(420px,calc(100vw - 24px));z-index:6;box-shadow:0 18px 50px rgba(0,0,0,.25);border-radius:16px;}}'
    + '@media (max-width:860px){.bs-grid.bs-chat-on{grid-template-columns:minmax(0,1fr);}}'
    // Folded to its strip (chat-pane.js, owner 2026-11-09): the article gets the room.
    + '@media (min-width:1280px){.bs-grid.bs-chat-on:has(.bs-chat-col .is-collapsed[data-chatpane]){grid-template-columns:300px minmax(0,1fr) 56px;}}'
    + '@media (max-width:1279px){.bs-chat-col:has(.is-collapsed[data-chatpane]){width:56px;bottom:auto;}}'
    // "Select": click a paragraph, heading or list to talk about it in the chat.
    + '@media (max-width:1279px){.bs-chat-col.bs-chat-aside{display:none;}}'   // over the article there, so it steps aside
    + '.bs-selecting .bmsme-block{cursor:crosshair;}'
    + '.bs-selecting .bmsme-block:hover{outline:2px solid #db2777;outline-offset:2px;background:rgba(219,39,119,.06);}'
    // Eight sections now live on the left (publishing controls included), so on a narrow screen the
    // two columns stack rather than crushing the editor.
    + '@media (max-width:860px){.bs-grid{grid-template-columns:minmax(0,1fr);}}'
    // Phone (issue #118, a customer: "cramped… a struggle scrolling up and down"). Stacked, the
    // eight sections came FIRST, with Images & media open, so the article's title started ~1,000px
    // down: every visit began with a screen and a half of scrolling to reach the post. The article
    // goes first and the sections follow it. The media tiles' own 320px scroll box is dropped too:
    // a scroll area inside the scrolling page catches the finger and stops the page moving.
    + '@media (max-width:860px){#bs-workspace > div:nth-child(2){order:-1;}'
    + '#bs-media-picker{max-height:none;overflow:visible;}}'
    // ...and the padding: panel 24 + editor 20 on each side left ~285px of a 375px screen for words.
    + '@media (max-width:640px){.bms-blog-panel{padding:16px 12px;}'
    + '#bms-blog-backdrop:not(.bs-page) .bms-blog-panel{margin:0;border-radius:0;min-height:100%;}'
    + '.bms-blog-close{top:12px;right:12px;width:40px;height:40px;}'
    + '#bms-blog-backdrop .bs-editor{padding:12px 12px 20px;}#bms-blog-backdrop .bs-title-input{font-size:22px;}}'
    + '.bs-panel{border:1px solid #e5e7eb;border-radius:12px;padding:16px;background:#fff;}'
    + '.bs-panel h3{margin:0 0 12px;font-size:14px;font-weight:600;}'
    // The left pane's sections — titled and collapsible, in the same shape as the social post
    // editor's step rail (numbered badge, title + one-line subtitle, chevron; pink when open).
    // Native <details>, so there is no handler to bind and nothing to go dead on a re-render.
    + '.bs-sec{border:1px solid #e5e7eb;border-radius:12px;background:#fff;margin-bottom:10px;overflow:hidden;}'
    + '.bs-sec[open]{border-color:#f9a8d4;}'
    + '.bs-sec-head{list-style:none;display:flex;align-items:center;gap:10px;padding:10px 12px;cursor:pointer;user-select:none;}'
    + '.bs-sec-head::-webkit-details-marker{display:none;}'
    + '.bs-sec-head:hover{background:#f9fafb;}'
    + '.bs-sec-num{width:20px;height:20px;flex-shrink:0;border-radius:6px;background:#f3f4f6;color:#6b7280;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;}'
    + '.bs-sec[open] .bs-sec-num{background:#db2777;color:#fff;}'
    + '.bs-sec-titles{flex:1;min-width:0;display:flex;flex-direction:column;}'
    + '.bs-sec-title{font-size:13px;font-weight:700;color:#374151;}'
    + '.bs-sec[open] .bs-sec-title{color:#9d174d;}'
    + '.bs-sec-sub{font-size:11px;color:#9ca3af;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
    + '.bs-sec-chev{width:12px;height:12px;flex-shrink:0;color:#d1d5db;transition:transform .15s;}'
    + '.bs-sec[open] .bs-sec-chev{transform:rotate(90deg);color:#db2777;}'
    + '.bs-sec-body{border-top:1px solid #f3f4f6;padding:12px;}'
    + '.bs-field{margin-bottom:12px;}'
    + '.bs-field label{display:block;font-size:12px;color:#6b7280;margin-bottom:4px;}'
    + '.bs-field input,.bs-field select,.bs-field textarea{width:100%;padding:8px;border:1px solid #d1d5db;border-radius:8px;font:inherit;}'
    // ...but a checkbox is not a text field: the rule above stretched it across the row and pushed
    // its label away. Keep it intrinsic and sit it next to the text it labels.
    + '.bs-field input[type="checkbox"]{width:auto;padding:0;margin:0 6px 0 0;vertical-align:middle;accent-color:#ec4899;}'
    // A flat grey rectangle with no border, no shadow and no hover reads as a label, not a control —
    // which is exactly how every media/layout/connect button in here was being read. Give the
    // secondary style a real edge, a lift on hover and a press state, and let each button carry a
    // leading glyph so the row scans as a set of actions.
    + '.bs-btn{display:inline-flex;align-items:center;gap:6px;padding:8px 14px;border-radius:8px;'
    + 'border:1px solid transparent;cursor:pointer;font-size:14px;font-weight:600;line-height:1.2;'
    + 'transition:background .12s ease,border-color .12s ease,box-shadow .12s ease,transform .06s ease;}'
    + '.bs-btn:active:not(:disabled){transform:translateY(1px);}'
    + '.bs-btn:focus-visible{outline:2px solid #ec4899;outline-offset:2px;}'
    // The app's deep pink (.btn-primary), not #ec4899 — white on that is ~3.5:1 and fails AA.
    + '.bs-btn-primary{background:#d6006b;color:#fff;border-color:#d6006b;box-shadow:0 1px 2px rgba(17,24,39,.12);}'
    + '.bs-btn-primary:hover:not(:disabled){background:#b0005a;border-color:#b0005a;}'
    + '.bs-btn-ghost{background:#fff;color:#374151;border-color:#d1d5db;box-shadow:0 1px 2px rgba(17,24,39,.06);}'
    + '.bs-btn-ghost:hover:not(:disabled){background:#fdf2f8;border-color:#f9a8d4;color:#9d174d;}'
    // The compact variant for the dense media row, so five actions still fit on one line.
    + '.bs-btn-sm{padding:6px 10px;font-size:13px;}'
    + '.bs-btn-ico{font-size:14px;line-height:1;}'
    + '.bs-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}'
    + '.bs-title-input{width:100%;font-size:26px;font-weight:700;border:0;outline:0;padding:8px 0;background:transparent;}'
    // The draft is the page: tall enough to write into, not a short box with a pink sliver in it.
    + '.bs-editor{min-height:max(420px,calc(100vh - 330px));border:1px solid #e5e7eb;border-radius:12px;padding:16px 20px 24px;background:#fff;}'
    // One bar above the draft: how long it is on the left, what the assistant can do on the right.
    + '.bs-actionbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;}'
    + '.bs-actionbar .bs-row{gap:6px;}'
    + '.bs-btn-assist{background:#fff;color:#9d174d;border-color:#f9a8d4;}'
    + '.bs-btn-assist:hover:not(:disabled){background:#fdf2f8;border-color:#ec4899;}'
    + '.bs-btn-assist img{width:16px;height:16px;object-fit:contain;}'
    + '.bs-snippet{font-family:ui-monospace,monospace;font-size:12px;background:#111827;color:#e5e7eb;'
    + 'padding:12px;border-radius:8px;white-space:pre-wrap;word-break:break-all;}'
    + '.bs-status{font-size:12px;color:#6b7280;}'
    + '.bs-gscq{margin-top:14px;border-top:1px solid #e5e7eb;padding-top:12px;}'
    + '.bs-gscq-title{font-size:13px;font-weight:600;color:#111827;margin:0 0 2px;}'
    + '.bs-gscq-table{width:100%;border-collapse:collapse;margin-top:8px;font-size:12px;}'
    + '.bs-gscq-table th{text-align:left;font-weight:500;color:#6b7280;padding:4px 6px;border-bottom:1px solid #e5e7eb;}'
    + '.bs-gscq-table td{padding:5px 6px;border-bottom:1px solid #f3f4f6;color:#374151;vertical-align:top;}'
    + '.bs-gscq-table td.bs-gscq-q{word-break:break-word;}'
    + '.bs-gscq-table .bs-gscq-n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;}'
    // Amber, not red: the value is not wrong, it is not finished. Same colour the SEO counters use
    // when they overrun.
    + '.bs-pending{display:block;font-size:11px;color:#b45309;margin-top:4px;}'
    + '.bs-hidden{display:none !important;}'
    // Setup vs post (2026-10-21). Search Console and the widget are set once per business, so a
    // post's editor no longer carries them as sections 7 and 8 — a link at the foot of its rail opens
    // "Blog setup", which is this same panel showing only those two.
    + '#bms-blog-backdrop:not(.bs-setup) [data-bs-sec=search],#bms-blog-backdrop:not(.bs-setup) [data-bs-sec=widget],#bms-blog-backdrop:not(.bs-setup) [data-bs-sec=default-picture],#bms-blog-backdrop:not(.bs-setup) [data-bs-sec=keywords]{display:none;}'
    + '#bms-blog-backdrop.bs-setup .bs-sec:not([data-bs-sec=search]):not([data-bs-sec=widget]):not([data-bs-sec=keywords]):not([data-bs-sec=default-picture]){display:none;}'
    + '#bms-blog-backdrop.bs-setup #bs-workspace{grid-template-columns:minmax(0,1fr);max-width:680px;}'
    + '#bms-blog-backdrop.bs-setup #bs-workspace > div:nth-child(2),#bms-blog-backdrop.bs-setup #bs-setup-link,#bms-blog-backdrop.bs-setup .bs-sec-num{display:none;}'
    + '#detail-rq-blog-setup .bs-sec-num{display:none;}'
    + '.bs-setup-link{display:block;width:100%;text-align:left;background:none;border:1px dashed #d1d5db;border-radius:12px;padding:10px 12px;'
    + 'font-size:13px;font-weight:600;color:#374151;cursor:pointer;}'
    + '.bs-setup-link:hover{border-color:#f9a8d4;color:#9d174d;background:#fff;}'
    + '.bs-setup-link span{display:block;font-weight:400;font-size:12px;color:#6b7280;}'
    // The decision bar (intent:'review'). The approve step was section 6 of 8, collapsed, under the
    // editor — on a phone, a long scroll from the post it decides. Sticky at the top of the editor
    // column on a wide screen; pinned to the bottom of the screen on a narrow one, where the columns
    // stack and "the top of the editor" is below the eight sections.
    + '.bs-decide{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;'
    + 'background:#fff;border:1px solid #f9a8d4;border-radius:12px;padding:10px 12px;margin-bottom:10px;box-shadow:0 4px 12px rgba(17,24,39,.08);}'
    + '.bs-decide-q{font-size:14px;font-weight:600;color:#111827;}'
    + '@media (max-width:860px){'
    + '.bs-decide{position:fixed;left:0;right:0;bottom:0;top:auto;margin:0;border-radius:12px 12px 0 0;border-width:1px 0 0;'
    + 'padding:10px 16px calc(10px + env(safe-area-inset-bottom));box-shadow:0 -4px 16px rgba(17,24,39,.12);}'
    + '.bs-decide .bs-btn{min-height:44px;}'
    // Room under the last section so the bar never covers it.
    + '#bms-blog-backdrop.bs-deciding .bms-blog-panel{padding-bottom:150px;}}'
    // Page mode keeps the sidebar from 768px; the pinned bar must start beside it, not under it.
    + '@media (min-width:768px) and (max-width:860px){#bms-blog-backdrop.bs-page .bs-decide{left:var(--sidebar-w,16rem);}}'
    // Explanatory prose. Used wherever a control's job isn't self-evident from its label — the
    // feature-image slot being the case that prompted it.
    + '.bs-help{font-size:12px;color:#6b7280;line-height:1.5;margin:0 0 10px;}'
    + '.bs-help strong{color:#374151;font-weight:600;}'
    + '.bs-subhead{font-size:12px;font-weight:600;color:#374151;margin-top:16px;}'
    // The feature slot is a DROP TARGET, so it has to look like one whether or not it is filled.
    + '.bs-feature-drop{position:relative;border-radius:10px;}'
    + '.bs-feature-drop.bs-drop-hot{outline:2px dashed #ec4899;outline-offset:3px;background:#fdf2f8;}'
    + '.bs-feature-empty{font-size:12px;color:#6b7280;border:2px dashed #d1d5db;border-radius:10px;'
    + 'padding:22px 14px;text-align:center;line-height:1.5;background:#fafafa;}'
    + '.bs-feature-preview{position:relative;}'
    + '.bs-feature-default img{opacity:.85;}'
    + '.bs-feature-default-note{font-size:12px;color:#6b7280;margin-top:6px;}'
    + '.bs-feature-preview img{width:100%;border-radius:10px;display:block;}'
    // Removing the hero used to be a grey word in a row of five other grey words. As a labelled
    // control sitting ON the image there is no question what it removes.
    + '.bs-feature-remove{position:absolute;top:8px;right:8px;display:inline-flex;align-items:center;gap:4px;'
    + 'background:rgba(17,24,39,.78);color:#fff;border:0;border-radius:8px;padding:5px 10px;font-size:12px;'
    + 'font-weight:600;cursor:pointer;line-height:1;}'
    + '.bs-feature-remove:hover{background:#b91c1c;}'
    // Two columns, not three. The panel lives in a 260px rail, so a 3-up grid gave ~48px tiles —
    // too small to judge a photo by, and far too narrow for the "Feature" chip to sit on.
    + '.bs-media-picker{margin-top:12px;display:grid;grid-template-columns:repeat(2,1fr);gap:8px;max-height:320px;overflow:auto;}'
    // One tile = one piece of media + the two things you can do with it. Both actions are on the
    // tile because "click to add, drag to feature" leaves the feature slot unreachable without a
    // pointer drag — and a drag is not an accessible-only path.
    + '.bs-tile{position:relative;border-radius:6px;overflow:hidden;}'
    + '.bs-media-picker img,.bs-media-picker video{width:100%;height:84px;object-fit:cover;border-radius:6px;cursor:pointer;border:2px solid transparent;background:#000;display:block;}'
    + '.bs-media-picker img:hover,.bs-media-picker video:hover{border-color:#ec4899;}'
    // Always visible, never hover-only. A destination you can only discover by hovering is the
    // same class of problem as the Remove button nobody could find.
    + '.bs-tile-feature{position:absolute;left:4px;bottom:4px;background:rgba(17,24,39,.8);color:#fff;'
    + 'border:0;border-radius:6px;padding:2px 7px;font-size:11px;font-weight:600;cursor:pointer;'
    + 'transition:background .12s ease;}'
    + '.bs-tile-feature:hover,.bs-tile-feature:focus{background:#ec4899;}'
    + '.bs-media-empty{grid-column:1 / -1;font-size:12px;color:#6b7280;text-align:center;padding:12px;}'
    // Distribution checkboxes — one row per connected platform.
    + '.bs-dest{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid #e5e7eb;'
    + 'border-radius:10px;background:#fff;cursor:pointer;}'
    + '.bs-dest:hover{border-color:#f9a8d4;background:#fdf2f8;}'
    + '.bs-dest input{margin:2px 0 0;accent-color:#ec4899;}'
    + '.bs-dest-name{font-size:13px;font-weight:600;color:#111827;}'
    + '.bs-dest-note{display:block;font-size:11px;color:#6b7280;font-weight:400;margin-top:1px;}'
    // Audio has no thumbnail — a labelled tile stands in, sized to match the image/video ones.
    + '.bs-media-audio{height:84px;border-radius:6px;cursor:pointer;border:2px solid #e5e7eb;'
      + 'display:flex;align-items:center;justify-content:center;text-align:center;padding:4px;'
      + 'font-size:11px;color:#374151;background:#f9fafb;overflow:hidden;word-break:break-word;}'
    + '.bs-media-audio:hover{border-color:#ec4899;}'
    + '.bs-hook{border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;margin-bottom:8px;}'
    + '.bs-hook:last-child{margin-bottom:0;}'
    + '.bs-hook-win{border-color:#ec4899;background:#fdf2f8;}'
    + '.bs-hook-tag{display:inline-block;font-size:11px;font-weight:700;color:#6b7280;'
      + 'background:#f3f4f6;border-radius:999px;padding:1px 8px;margin-bottom:6px;}'
    + '.bs-hook-win .bs-hook-tag{background:#ec4899;color:#fff;}'
    + '.bs-hook-h1{font-size:15px;font-weight:700;color:#111827;margin:0 0 4px;}'
    + '.bs-hook-intro{font-size:13px;color:#4b5563;margin:0;line-height:1.5;}'
    + '.bs-linkbtn{background:none;border:0;color:#6b7280;font-size:12px;cursor:pointer;text-decoration:underline;padding:0;}'
    // Keywords (src/utils/blog-keywords.ts): chips with a remove button, and an add box.
    + '.bs-kw-list{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;}'
    + '.bs-kw-chip{display:inline-flex;align-items:center;gap:4px;background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;border-radius:999px;padding:3px 4px 3px 10px;font-size:13px;}'
    + '.bs-kw-chip button{background:none;border:0;color:#047857;cursor:pointer;font-size:15px;line-height:1;width:22px;height:22px;border-radius:999px;}'
    + '.bs-kw-chip button:hover,.bs-kw-chip button:focus-visible{background:#d1fae5;}'
    + '.bs-kw-add{display:flex;gap:6px;}'
    + '.bs-kw-add input,.bs-kw-edit input{flex:1;min-width:0;font-size:13px;}'
    + '.bs-kw-table{width:100%;border-collapse:collapse;font-size:13px;}'
    + '.bs-kw-table td{padding:8px 4px;border-top:1px solid #f3f4f6;vertical-align:middle;}'
    + '.bs-kw-table td.bs-kw-n{color:#6b7280;font-size:12px;white-space:nowrap;}'
    + '.bs-kw-table td.bs-kw-act{text-align:right;white-space:nowrap;}'
    + '.bs-kw-edit{display:flex;gap:6px;flex-wrap:wrap;}'
    + '.bs-kw-edit input{min-width:140px;}'
    + '.bs-linkbtn:hover{color:#ec4899;}'
    // Feedback + composer affordances brought over from the Create Post sheet.
    + '.bs-banner{font-size:13px;border-radius:10px;padding:10px 12px;border:1px solid;margin-top:12px;}'
    + '.bs-banner-ok{background:#fdf2f8;color:#9d174d;border-color:#fbcfe8;}'
    + '.bs-banner-error{background:#fef2f2;color:#991b1b;border-color:#fecaca;}'
    + '.bs-opening{display:flex;align-items:center;justify-content:center;gap:10px;padding:64px 16px;font-size:14px;color:#6b7280;}'
    + '.bs-opening.bs-hidden{display:none;}'
    + '.bs-opening-ring{width:18px;height:18px;border-radius:50%;border:2px solid #fbcfe8;border-top-color:#ec4899;animation:bs-opening-spin .8s linear infinite;}'
    + '@keyframes bs-opening-spin{to{transform:rotate(360deg);}}'
    + '@media (prefers-reduced-motion:reduce){.bs-opening-ring{animation:none;}}'
    + '.bs-textarea-wrap{position:relative;}'
    + '.bs-mic{position:absolute;bottom:8px;right:8px;background:none;border:0;padding:0;cursor:pointer;'
    + 'color:#9ca3af;line-height:0;}'
    + '.bs-mic:hover{color:#ec4899;}'
    + '.bs-mic.bs-recording{color:#ef4444;}'
    + '.bs-textarea-wrap textarea{padding-right:34px;}'
    + '.bs-chip{display:inline-flex;align-items:center;gap:4px;padding:4px 8px;font-size:12px;border-radius:8px;'
    + 'border:1px solid #e5e7eb;color:#4b5563;background:#f9fafb;}'
    + '.bs-chip-warn{border-color:#fcd34d;color:#b45309;background:#fffbeb;}'
    + '.bs-swan{display:inline-flex;align-items:center;gap:6px;background:none;border:0;padding:0;cursor:pointer;'
    + 'font-size:12px;font-weight:600;color:#be185d;}'
    + '.bs-swan:hover{color:#9d174d;}'
    + '.bs-swan img{width:16px;height:16px;object-fit:contain;}'
    + '.bs-btn-danger{background:#fff;color:#b91c1c;border:1px solid #fecaca;}'
    + '.bs-btn-danger:hover{background:#fef2f2;}'
    + '.bs-btn-outline{background:#fff;color:#be185d;border:1px solid #f9a8d4;}'
    + '.bs-btn-outline:hover{background:#fdf2f8;}'
    + '.bs-btn:disabled{opacity:.5;cursor:not-allowed;}'
    // Publishing is the one action here that runs long enough for the author to wonder whether
    // the click landed, and the banner alone sits below the fold on a long post. The signal is the
    // shared pink spinner (setBusy → window.bmsBusy); the class only stops the disabled buttons
    // reading as clickable.
    + '#bms-blog-backdrop.bs-busy .bs-btn{cursor:default !important;}'
    + '.bs-ready-q{font-size:14px;font-weight:600;color:#1f2937;margin:0 0 8px;}'
    + '.bs-stack{display:flex;flex-direction:column;gap:8px;}';

  // Blog Studio opens straight into the editor; AI drafting from a topic is an inline action there.
  var MARKUP = ''
    + '<div class="bms-blog-panel">'
    + '  <button type="button" class="bms-blog-close" id="bs-close" aria-label="Close">&times;</button>'
    + '  <nav id="bs-crumbs" class="bs-crumbs" aria-label="Breadcrumb"></nav>'
    + '  <div class="bs-row" style="justify-content:space-between;margin-bottom:16px;padding-right:40px;">'
    + '    <h1 id="bs-dialog-title" style="font-size:20px;font-weight:700;">Blog Studio</h1>'
    + '    <span class="bs-row" style="gap:10px;"><span id="bs-save-status" class="bs-status"></span>'
    // Up here, not above the article: on a narrower screen the open chat covers that.
    + '      <button type="button" id="bs-select" class="bs-btn bs-btn-ghost bs-btn-sm bs-hidden" aria-pressed="false"'
    + '        title="Click a paragraph, heading or list to ask your assistant to change it">\uD83C\uDFAF Select</button>'
    + '      <button type="button" id="bs-chat-toggle" class="bs-btn bs-btn-sm bs-btn-assist bs-hidden" aria-pressed="false" title="Show or hide the chat beside your article">\uD83D\uDCAC <span data-bs-assistant-label="chat">Chat</span></button></span>'
    + '  </div>'
    // OUTSIDE bs-workspace, on purpose. The workspace stays hidden until a post is created or loaded,
    // so an error written into a banner inside it (bs-action-status) was invisible: when blog-posts
    // 502'd on prod (2026-11-12, columns missing), Blog Studio opened onto a blank panel.
    // While a post is being created or loaded (a few seconds on prod) — the panel was blank until then.
    + '  <div id="bs-opening" class="bs-opening bs-hidden" role="status" aria-live="polite">'
    + '    <span class="bs-opening-ring" aria-hidden="true"></span><span id="bs-opening-msg"></span>'
    + '  </div>'
    + '  <div id="bs-open-error" class="bs-banner bs-banner-error bs-hidden" role="alert">'
    + '    <span id="bs-open-error-msg"></span> <button type="button" id="bs-open-retry" class="bs-btn bs-btn-ghost bs-btn-sm" style="margin-left:8px;">Try again</button>'
    + '  </div>'
    // The old "Start a new post" brief screen is gone: opening Blog Studio drops straight into the
    // editor on a fresh draft. AI drafting from a topic now lives inline in the editor (bs-ai-draft).
    + '  <div id="bs-workspace" class="bs-grid bs-hidden">'
    + '    <div>'
    // ONE media panel, not two. There used to be a "Feature image" row of five buttons and an
    // "Inline body media" row of the same five, differing only in where the result landed — so the
    // author had to decide the destination BEFORE seeing the media, and the same five sources were
    // on screen twice. Now there is a single set of sources; every result lands in one picker, and
    // each tile carries the two destinations it can go to (click → into the post, "Feature" → the
    // hero). The hero slot is also a drop target, so a drag does the same job.
    + '      <details class="bs-sec" data-bs-sec="media" open>'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">1</span><span class="bs-sec-titles"><span class="bs-sec-title">Images &amp; media</span><span class="bs-sec-sub">Add pictures, video or audio to the post</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <p class="bs-help">Find something below, then <strong>click it to drop it into your post</strong>'
    + ' — or drag it onto the feature image, or press <strong>Feature</strong> on the tile.</p>'
    + '        <div class="bs-row">'
    + '          <button id="bs-media-library" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\uD83D\uDDC2</span>Library</button>'
    + '          <button id="bs-media-upload" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\u2B06\uFE0F</span>Upload</button>'
    + '          <button id="bs-media-canva" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\uD83C\uDFA8</span>Canva</button>'
    // These two are the assistant doing the work, not an anonymous "AI" — the label is rewritten
    // with the assistant's real name by applyAssistantNaming() as soon as one resolves.
    + '          <button id="bs-media-pexels" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\uD83D\uDD0D</span>'
    + '<span data-bs-assistant-label="stock">Ask your assistant to search stock</span></button>'
    + '          <button id="bs-media-ai" class="bs-btn bs-btn-ghost bs-btn-sm">'
    + '<img src="/images/BeMoreSwan_SwanAI.png" alt="" style="width:15px;height:15px;object-fit:contain;">'
    + '<span data-bs-assistant-label="generate">Ask your assistant to generate</span></button>'
    // "Add pictures" (src/utils/blog-add-images.ts): the assistant reads the article and puts
    // pictures where they help, or where the box below says. Words are never changed.
    + '          <button id="bs-media-auto" class="bs-btn bs-btn-assist bs-btn-sm">'
    + '<img src="/images/BeMoreSwan_SwanAI.png" alt="" style="width:15px;height:15px;object-fit:contain;">'
    + '<span data-bs-assistant-label="pictures">Ask your assistant to add pictures</span></button>'
    // Images, video and audio all land in the body; the hero stays images-only (blog-media rejects
    // anything else for the feature role). Audio is upload-only by decision (plan §7.4) — there is
    // no stock provider and no AI generation for it. MIME list mirrors content-upload-url.ts's
    // ALLOWED_MIME_TYPES — widening it here without widening that would just move the rejection to
    // a worse place.
    + '          <input type="file" id="bs-media-upload-input" class="bs-hidden" accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm,audio/mpeg,audio/mp4,audio/wav,audio/webm,audio/ogg">'
    + '        </div>'
    // AI image generation is a capability an org may simply not have. The button above is
    // disabled on open in that case and this line says why, so nobody writes a prompt only to
    // meet generate-ai-image's 403 — see applyMediaCapabilities().
    + '        <p id="bs-ai-unavailable" class="bs-help bs-hidden" style="margin-top:10px;"></p>'
    + '        <div id="bs-ai-form" class="bs-field bs-hidden" style="margin-top:12px;">'
    + '          <input id="bs-ai-prompt" placeholder="What should the image show? e.g. a team planning at a whiteboard">'
    + '          <p class="bs-help" style="margin-top:4px;">Leave blank and your assistant decides from the article.</p>'
    + '          <button id="bs-ai-go" class="bs-btn bs-btn-ghost bs-btn-sm" style="margin-top:8px;">Generate</button></div>'
    + '        <div id="bs-auto-form" class="bs-field bs-hidden" style="margin-top:12px;">'
    + '          <input id="bs-auto-prompt" maxlength="500" placeholder="Anything in particular? e.g. a photo of a busy café after the second section">'
    + '          <p class="bs-help" style="margin-top:4px;">Leave blank and your assistant reads the article and decides where pictures help (up to 3). Your words are not changed.</p>'
    + '          <div class="bs-row" style="margin-top:6px;gap:14px;">'
    + '            <label style="font-size:13px;"><input type="radio" name="bs-auto-source" value="stock" checked> Stock photos (free)</label>'
    + '            <label id="bs-auto-ai-label" style="font-size:13px;"><input type="radio" name="bs-auto-source" value="ai"> AI images (uses tasks for each)</label>'
    + '          </div>'
    + '          <button id="bs-auto-go" class="bs-btn bs-btn-primary bs-btn-sm" style="margin-top:8px;">Add pictures</button></div>'
    + '        <div id="bs-pexels-form" class="bs-field bs-hidden" style="margin-top:12px;">'
    + '          <input id="bs-pexels-query" placeholder="Search stock photos\u2026">'
    + '          <button id="bs-pexels-go" class="bs-btn bs-btn-ghost bs-btn-sm" style="margin-top:8px;">Search</button></div>'
    + '        <div id="bs-media-picker" class="bs-media-picker bs-hidden"></div>'
    + '        <span id="bs-media-status" class="bs-status"></span>'
    // The hero. It was previously an unexplained empty box above a row of buttons, with no hint
    // that it was fillable, and a "Remove" that hid among five identical grey buttons.
    + '        </div>'
    + '      </details>'
    + '      <details class="bs-sec" data-bs-sec="feature">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">2</span><span class="bs-sec-titles"><span class="bs-sec-title">Feature image</span><span class="bs-sec-sub">The banner at the top of the post</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <p class="bs-help">The banner shown at the top of the published post and on your blog'
    + ' index. Upload one or choose one from your library here, press <strong>Feature</strong> on a stock or AI picture'
    + ' in Images &amp; media, or drag an image onto the box below.</p>'
    // Issue #117: the "Add a feature image" answer before Approve / Publish / Schedule lands HERE,
    // and this card used to offer only a drop box — the author had to go back up to Images & media
    // to find anything to drop (and the sections are an accordion, so going there closes this one).
    // These reuse that panel's code — uploadContentAsset + routeFeature, and openLibrary/renderTiles
    // drawn into this card's own grid — rather than a second picker implementation.
    + '        <div class="bs-row" style="margin-bottom:10px;">'
    + '          <button type="button" id="bs-hero-upload" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\u2B06\uFE0F</span>Upload an image</button>'
    + '          <button type="button" id="bs-hero-choose" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\uD83D\uDDC2</span>Choose from your library</button>'
    + '          <input type="file" id="bs-hero-upload-input" class="bs-hidden" accept="image/png,image/jpeg,image/gif,image/webp">'
    + '        </div>'
    + '        <div id="bs-hero-picker" class="bs-media-picker bs-hidden" style="margin-bottom:10px;"></div>'
    + '        <div id="bs-feature-drop" class="bs-feature-drop">'
    + '          <div id="bs-feature-preview" class="bs-feature-empty">Drop an image here to make it the feature image.</div>'
    + '          <button type="button" id="bs-feature-remove" class="bs-feature-remove bs-hidden">\u2715 Remove feature image</button>'
    + '        </div>'
    + '        <div id="bs-feature-default-note" class="bs-feature-default-note bs-hidden"></div>'
    + '        <button type="button" id="bs-feature-make-default" class="bs-linkbtn bs-hidden" style="margin-top:6px;">Use this picture on every article that has no feature image of its own</button>'
    + '        <span id="bs-feature-status" class="bs-status"></span>'
    // Column layouts. Media and text blocks are then dragged in by their handles; the row stacks
    // on a phone.
    + '        </div>'
    + '      </details>'
    + '      <details class="bs-sec" data-bs-sec="columns">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">3</span><span class="bs-sec-titles"><span class="bs-sec-title">Side-by-side layout</span><span class="bs-sec-sub">Put text and images in columns</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <p class="bs-help">Adds an empty row of columns after the section you last clicked in.'
    + ' Fill it by dragging paragraphs or images into a column using the <strong>\u22EE\u22EE</strong> handle'
    + ' that appears to the left of each section. To take a row out again, hover it in the draft and'
    + ' press the <strong>\u2715</strong> on its right.</p>'
    + '        <div class="bs-row">'
    + '          <button id="bs-cols-2" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\u25A5</span>Add 2 columns</button>'
    + '          <button id="bs-cols-3" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\u25A4</span>Add 3 columns</button>'
    + '        </div>'
    + '        </div>'
    + '      </details>'
    // Syndication connectors moved to the assistant Connections tab; posts now auto-publish to
    // every connected blog on publish (no per-post panel here). See integrations.js / connection-map.
    // Crawler-facing metadata (US 1.3). Generate SEO fills these in; the author can override before
    // publishing. Saved via save-blog-draft; emitted server-side by the /b/:key/:slug permalink.
    + '      <details class="bs-sec" data-bs-sec="seo">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">4</span><span class="bs-sec-titles"><span class="bs-sec-title">Keywords, SEO &amp; social preview</span><span class="bs-sec-sub">Keywords, and how the post looks in Google and when shared</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <div class="bs-row" style="margin-bottom:10px;"><button id="bs-generate-seo" class="bs-btn bs-btn-ghost bs-btn-sm">Generate SEO</button></div>'
    // Keywords — this article's blog_posts.tags. Shown first: they're what readers browse by, and
    // until 2026-11-14 nobody could see or change them.
    + '        <div class="bs-field" id="bs-kw-field"><label for="bs-kw-input">Keywords <span id="bs-kw-count" class="bs-status" style="font-weight:400;"></span></label>'
    + '          <div id="bs-kw-list" class="bs-kw-list" aria-live="polite"></div>'
    + '          <div class="bs-kw-add" id="bs-kw-add"><input id="bs-kw-input" list="bs-kw-suggest" maxlength="40" autocomplete="off" placeholder="Add a keyword">'
    + '            <button id="bs-kw-add-btn" type="button" class="bs-btn bs-btn-ghost bs-btn-sm">Add</button></div>'
    + '          <div id="bs-kw-full" class="bs-status bs-hidden">That\u2019s the most an article can have. Remove one to add another.</div>'
    + '          <datalist id="bs-kw-suggest"></datalist>'
    + '          <div class="bs-status" style="font-size:11px;margin-top:4px;">Up to 3. Readers can browse your blog by these, and search engines read them. '
    + 'To rename or remove one on every article, use <button type="button" id="bs-kw-setup-link" class="bs-linkbtn">Blog setup › Keywords</button>.</div>'
    + '          <span id="bs-kw-status" class="bs-status"></span></div>'
    + '        <div class="bs-field"><label>Search title <span id="bs-meta-title-count" class="bs-status" style="font-weight:400;"></span></label>'
    + '          <input id="bs-meta-title" maxlength="120" placeholder="Shown as the clickable headline in Google"></div>'
    + '        <div class="bs-field"><label>Search description <span id="bs-meta-desc-count" class="bs-status" style="font-weight:400;"></span></label>'
    + '          <textarea id="bs-meta-desc" maxlength="320" rows="3" placeholder="The summary beneath the title in search results"></textarea></div>'
    + '        <div class="bs-field"><label>Search visibility</label>'
    + '          <select id="bs-robots">'
    + '            <option value="index,follow">Indexed — show in search results (default)</option>'
    + '            <option value="noindex,follow">Hidden from search — live but not indexed</option>'
    + '            <option value="index,nofollow">Indexed, don\'t follow links</option>'
    + '            <option value="noindex,nofollow">Fully hidden from search engines</option>'
    + '          </select></div>'
    + '        <div class="bs-field"><label>Canonical URL</label>'
    + '          <div id="bs-canonical" class="bs-status" style="word-break:break-all;">Set when the post is published.</div></div>'
    + '        <span id="bs-seo-status" class="bs-status"></span>'
    + '        </div>'
    + '      </details>'
    // Where the post is published, as a per-post choice. Connecting a blog in the assistant's
    // Connections tab used to opt it in permanently and silently — every published post went to
    // every connected platform with nothing on screen saying so, and no way to hold one back.
    + '      <details class="bs-sec" data-bs-sec="where">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">5</span><span class="bs-sec-titles"><span class="bs-sec-title">Where this post gets published</span><span class="bs-sec-sub">Your blog, plus any connected platforms</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <p class="bs-help">Your own blog always gets it. Tick any other connected platform'
    + ' you want this post sent to when it goes live.</p>'
    // Filled per post by loadDistribution. The panel used to describe the mechanic and never
    // the TIMING, so a scheduled post showed every destination ticked and read as though
    // distribution had already been arranged — it has not, and will not be until the post
    // publishes. That misread is what sent an author looking for their scheduled posts in a
    // review queue nothing had submitted them to.
    + '        <p id="bs-dist-when" class="bs-help" style="font-weight:600;"></p>'
    + '        <label class="bs-dest" style="border-color:#fbcfe8;background:#fdf2f8;cursor:default;">'
    + '          <input type="checkbox" checked disabled>'
    + '          <span class="bs-dest-name">Your blog<span class="bs-dest-note">Your embedded widget and its public permalink \u2014 always included.</span></span>'
    + '        </label>'
    + '        <div id="bs-dist-list" class="bs-stack" style="margin-top:8px;"></div>'
    + '        <div id="bs-dist-status" class="bs-status" style="margin-top:8px;">Checking connected platforms\u2026</div>'
    + '        </div>'
    + '      </details>'
    // Scheduling mirrors the Create Post sheet: one guided question, not three loose button rows.
    + '      <details class="bs-sec" data-bs-sec="publish">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">6</span><span class="bs-sec-titles"><span class="bs-sec-title">Approve &amp; publish</span><span class="bs-sec-sub">Schedule it, publish it now, or reject it</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <p class="bs-ready-q">Your post is ready. How should it go out?</p>'
    // bs-row, NOT bs-stack. A column stack stretches its children to the panel width, so these
    // three ran edge-to-edge while "Archive draft" — the one button that lives in a row below —
    // sat at its natural size. Four buttons doing the same job at two different widths reads as
    // two different kinds of control. All four are now natural-width in wrapping rows.
    + '        <div class="bs-row">'
    // Approve is the primary action — the home page promise is "you just approve". Publish now was
    // the pink one, and it went live with a single click; it is now the outline button and asks first.
    + '          <button id="bs-approve" class="bs-btn bs-btn-primary"><span>Approve \u2014 <span id="bs-approve-name">your assistant</span> picks the next free slot</span></button>'
    + '          <button id="bs-pick-time" class="bs-btn bs-btn-ghost">Pick the time myself</button>'
    + '          <button id="bs-publish" class="bs-btn bs-btn-outline">Publish now</button>'
    // Only on an assistant-written draft that is still undecided (syncRejectButton). The social
    // Review has had "reject, say why, and the assistant learns" since reject-post.ts; a blog draft
    // could only be approved or archived, and archiving taught the Blog Writer nothing.
    + '          <button id="bs-reject" class="bs-btn bs-btn-danger bs-hidden" type="button">Reject\u2026</button>'
    + '        </div>'
    + '        <div id="bs-reject-form" class="bs-hidden" style="margin-top:12px;">'
    + '          <div class="bs-field"><label for="bs-reject-reason">What\u2019s wrong with this draft?</label>'
    + '            <textarea id="bs-reject-reason" rows="3" maxlength="1000"'
    + '              placeholder="e.g. Too generic \u2014 write for small care providers, and use our own experience rather than statistics"></textarea></div>'
    + '          <label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin-top:6px;">'
    + '            <input id="bs-reject-rule" type="checkbox" checked style="margin-top:3px;">'
    + '            <span>Teach <span id="bs-reject-name">your assistant</span> \u2014 apply this to future posts</span></label>'
    + '          <label id="bs-reject-redraft-row" style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin-top:6px;">'
    + '            <input id="bs-reject-redraft" type="checkbox" checked style="margin-top:3px;">'
    + '            <span>Write a replacement for this slot</span></label>'
    + '          <div class="bs-row" style="margin-top:10px;">'
    + '            <button id="bs-reject-go" class="bs-btn bs-btn-danger" type="button">Reject and redraft</button>'
    + '            <button id="bs-reject-cancel" class="bs-btn bs-btn-ghost" type="button">Cancel</button>'
    + '          </div>'
    + '        </div>'
    + '        <div id="bs-schedule-picker" class="bs-hidden" style="margin-top:12px;">'
    + '          <div class="bs-field"><label for="bs-schedule-at">Scheduled date &amp; time</label>'
    + '            <input id="bs-schedule-at" type="datetime-local"></div>'
    + '          <div class="bs-row">'
    + '            <button id="bs-schedule" class="bs-btn bs-btn-primary">Confirm schedule</button>'
    + '            <button id="bs-schedule-back" class="bs-btn bs-btn-ghost">Back</button>'
    + '          </div>'
    + '        </div>'
    + '        <div class="bs-row" style="margin-top:12px;">'
    + '          <button id="bs-unschedule" class="bs-btn bs-btn-ghost bs-hidden">Unschedule</button>'
    + '          <button id="bs-repush" class="bs-btn bs-btn-ghost bs-hidden">Send to connected platforms</button>'
    + '          <button id="bs-make-video" class="bs-btn bs-btn-ghost bs-hidden" type="button">Make a video of this article</button>'
    + '          <button id="bs-unpublish" class="bs-btn bs-btn-ghost bs-hidden">Unpublish</button>'
    + '          <button id="bs-discard" class="bs-btn bs-btn-danger">Remove draft</button>'
    + '        </div>'
    + '        </div>'
    + '      </details>'
    // The blog's default feature image (Blog setup only; FR#83, src/utils/blog-default-picture.ts): the banner
    // on every article without a feature image of its own. Saved through blog-default-picture, as the chat card is.
    + '      <details class="bs-sec" data-bs-sec="default-picture">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">6</span><span class="bs-sec-titles"><span class="bs-sec-title">Default feature image</span><span class="bs-sec-sub">One picture for every article that has no feature image of its own</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <div class="bs-status" style="margin-bottom:8px;">Articles with their own feature image keep it. Every other article shows this picture as its banner — on your blog and when it\u2019s shared. '
    + 'Changing it updates your live articles straight away. To use a different picture on one article, choose it in that article\u2019s <strong>Feature image</strong> section in Blog Studio.</div>'
    + '        <div id="bs-dfp-current"><div class="bs-feature-empty">Loading&hellip;</div></div>'
    + '        <div id="bs-dfp-count" class="bs-status" style="font-size:11px;margin-top:4px;"></div>'
    + '        <div class="bs-row" style="margin-top:10px;">'
    + '          <button type="button" id="bs-dfp-upload" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\u2B06\uFE0F</span>Upload an image</button>'
    + '          <button type="button" id="bs-dfp-choose" class="bs-btn bs-btn-ghost bs-btn-sm"><span class="bs-btn-ico">\uD83D\uDDC2</span>Choose from your library</button>'
    + '          <button type="button" id="bs-dfp-clear" class="bs-linkbtn bs-hidden">Remove the default</button>'
    + '          <input type="file" id="bs-dfp-upload-input" class="bs-hidden" accept="image/png,image/jpeg,image/gif,image/webp">'
    + '        </div>'
    + '        <div id="bs-dfp-picker" class="bs-media-picker bs-hidden" style="margin-top:10px;"></div>'
    + '        <span id="bs-dfp-status" class="bs-status" role="status"></span>'
    + '        </div>'
    + '      </details>'
    // Blog-wide keywords (Blog setup only): every keyword the blog uses, with rename / merge / remove.
    + '      <details class="bs-sec" data-bs-sec="keywords">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">6</span><span class="bs-sec-titles"><span class="bs-sec-title">Keywords</span><span class="bs-sec-sub">The words readers browse your blog by — change one on every article at once</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <div class="bs-status" style="margin-bottom:8px;">Each article has up to 3 keywords. Rename one here and it changes on every article; rename it to a keyword you already use and the two are merged. '
    + 'To change what new articles are about, edit your assistant\'s <strong>Topics &amp; themes</strong> — new keywords follow those.</div>'
    + '        <div id="bs-kwm-body" class="bs-status">Loading&hellip;</div>'
    + '        <span id="bs-kwm-status" class="bs-status" role="status"></span>'
    + '        </div>'
    + '      </details>'
    + '      <details class="bs-sec" data-bs-sec="search">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">7</span><span class="bs-sec-titles"><span class="bs-sec-title">Search performance</span><span class="bs-sec-sub">Google Search Console: the searches that found you, and posts losing traffic</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <div id="bs-gsc-status" class="bs-status">Checking&hellip;</div>'
    + '        <div class="bs-row" style="margin-top:10px;">'
    + '          <button id="bs-gsc-connect" class="bs-btn bs-btn-ghost bs-btn-sm bs-hidden" type="button">'
    + '<span class="bs-btn-ico">\uD83D\uDD17</span>Connect Google Search Console</button>'
    + '          <button id="bs-gsc-disconnect" class="bs-linkbtn bs-hidden" type="button">Disconnect</button>'
    + '        </div>'
    + '        <div class="bs-status" style="font-size:11px;margin-top:4px;">Lets your ' + String(window.RoleLabels ? window.RoleLabels.get('blog_writer') : 'Blog Writing Assistant').replace(/[&<>"']/g, '') + ' spot posts losing search traffic and flag them for a refresh, and see the searches that bring people to your site.</div>'
    // "Searches that found you" (docs/google-trends-plan.md Phase 1b) — filled by loadSearchQueries().
    + '        <div id="bs-gsc-queries" class="bs-gscq bs-hidden"></div>'
    // "What people search for" (docs/google-trends-plan.md Phase 2) — Google Trends for the workspace's
    // tracked terms, rendered by src/components/search-trends-view.js (mode 'blog'). Filled by loadSearchTrends().
    + '        <div class="bs-gscq-head" style="margin-top:16px;font-weight:800;font-size:13px;color:#111827;">What people search for <span style="font-weight:400;color:#6b7280;">· Google Trends</span></div>'
    + '        <div id="bs-trends"></div>'
    + '        </div>'
    + '      </details>'
    + '      <details class="bs-sec" data-bs-sec="widget">'
    + '<summary class="bs-sec-head"><span class="bs-sec-num">8</span><span class="bs-sec-titles"><span class="bs-sec-title">Blog widget</span><span class="bs-sec-sub">Look, embed code and RSS feed — set up once</span></span><svg class="bs-sec-chev" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg></summary>'
    + '        <div class="bs-sec-body">'
    + '        <div class="bs-field"><label>Accent colour</label><input id="bs-accent" type="color" value="#ec4899"></div>'
    // Options are injected by populateFontPicker() from window.BlogFonts (generated from
    // src/config/blog-fonts.ts). Hand-writing them here is what left the picker at three choices —
    // two of which rendered identically, because nothing ever downloaded the font.
    + '        <div class="bs-field"><label>Font family</label><select id="bs-font"></select></div>'
    + '        <div class="bs-field"><label><input id="bs-badge" type="checkbox" checked> Show AI transparency badge</label></div>'
    // Where you republish the widget on your own site. Both fields let a post\'s canonical URL credit
    // YOUR domain instead of our permalink — leave blank to use the Be More Swan permalink.
    + '        <div class="bs-field"><label>Your site URL <span class="bs-status" style="font-weight:400;">(optional)</span></label>'
    + '          <input id="bs-site-base" type="url" placeholder="https://acme.com">'
    + '          <span id="bs-site-base-hint" class="bs-pending bs-hidden">Not saved yet \u2014 needs the full address, e.g. https://acme.com</span></div>'
    + '        <div class="bs-field"><label>Post URL pattern</label>'
    + '          <input id="bs-site-path" placeholder="/blog/{slug}">'
    + '          <span id="bs-site-path-hint" class="bs-pending bs-hidden">Not saved yet \u2014 must start with / and contain {slug}.</span>'
    + '          <span class="bs-status" style="font-size:11px;">Must start with / and contain {slug}. Needed for canonical URLs to point at your site.</span></div>'
    // These settings autosave like everything else in the Studio. The status line is the whole
    // feedback surface, so it has to say "Saving…"/"Saved" where the button used to be — a panel
    // that saves silently and shows nothing reads as a panel that has stopped saving.
    + '        <span id="bs-widget-status" class="bs-status"></span>'
    // The snippet is a two-line <script> tag nobody should have to select by hand — a copy
    // button is the difference between "paste this into your site" and a transcription bug
    // in a key that fails silently (widget-api 404s and the blog renders "Unable to load posts").
    + '        <div style="margin-top:12px;">'
    + '          <div class="bs-row" style="justify-content:space-between;">'
    + '            <label class="bs-status">Embed snippet</label>'
    + '            <button id="bs-snippet-copy" class="bs-linkbtn" type="button">Copy</button></div>'
    + '          <div id="bs-snippet" class="bs-snippet">Create a widget to get your embed code.</div>'
    + '          <span class="bs-status" style="font-size:11px;">Paste this into any page on your site, where you want the blog to appear.</span>'
    // Wix (and some Squarespace / Webflow blocks) put pasted code in a fixed-size frame. The widget
    // copes (posts open full-page in a new tab, see widget.js `framed`) but the list is only as
    // tall as the box, so say how to size it.
    + '          <span class="bs-status" style="font-size:11px;display:block;margin-top:4px;"><strong>On Wix:</strong> Wix shows pasted code in a fixed-size box, so your posts get cut off. Use the <strong>Blog page link</strong> below for your site\u2019s Blog menu item instead.</span></div>'
    // The RSS feed of published posts. Anything that reads a feed (Mailchimp, Zapier, an aggregator,
    // a reader) can pull the blog without a dedicated connector — see widget-rss.ts.
    + '        <div style="margin-top:12px;">'
    + '          <div class="bs-row" style="justify-content:space-between;">'
    + '            <label class="bs-status">RSS feed</label>'
    + '            <button id="bs-rss-copy" class="bs-linkbtn" type="button">Copy</button></div>'
    + '          <div id="bs-rss" class="bs-snippet">Create a widget to get your feed URL.</div>'
    + '          <span class="bs-status" style="font-size:11px;">Published posts only. Media is left out and AI-assisted posts carry the disclosure notice.</span></div>'
    // The hosted, full-page index (/b/:key, blog-page.ts). On Wix pasted code lives in a fixed-size
    // Embed HTML box, so the list is only as tall as the box — a menu link to this page needs no box.
    + '        <div style="margin-top:12px;">'
    + '          <div class="bs-row" style="justify-content:space-between;">'
    + '            <label class="bs-status">Blog page link</label>'
    + '            <button id="bs-index-copy" class="bs-linkbtn" type="button">Copy</button></div>'
    + '          <div id="bs-index-url" class="bs-snippet">Create a widget to get your blog page link.</div>'
    + '          <span class="bs-status" style="font-size:11px;">A full page of your posts that we host. <strong>On Wix</strong> (or any site builder), point your site\u2019s Blog menu item at this link instead of using an embed box.</span></div>'
    + '        </div>'
    + '      </details>'
    + '      <button type="button" id="bs-setup-link" class="bs-setup-link">Blog setup \u203A'
    + '<span>Default feature image, keywords, Google Search Console, the blog widget, embed code and RSS feed \u2014 set once for your whole blog.</span></button>'
    + '    </div>'
    + '    <div>'
    // The buttons here do nothing of their own: each presses its twin in "Approve & publish", so
    // there is one set of handlers (and one feature-image nudge, one busy state) for both.
    + '      <div id="bs-decide" class="bs-decide bs-hidden" role="region" aria-label="Decide on this draft">'
    + '        <span class="bs-decide-q">Waiting for you \u2014 how should it go out?</span>'
    + '        <div class="bs-row">'
    // The same words as the social Review (workspace.html #post-review-reschedule): "Approve" — the
    // assistant picks the next free slot — or "Pick the time myself" (owner, 2026-10-27).
    + '          <button type="button" id="bs-decide-approve" class="bs-btn bs-btn-primary">Approve</button>'
    + '          <button type="button" id="bs-decide-time" class="bs-btn bs-btn-ghost">Pick the time myself</button>'
    + '          <button type="button" id="bs-decide-reject" class="bs-btn bs-btn-danger bs-hidden">Reject\u2026</button>'
    + '        </div>'
    + '      </div>'
    // After approving: say what happens next and offer the next draft waiting — as the social Review
    // does (#post-review-approved, "Next: post 2 of 5 →"). Approving five articles used to be open →
    // approve → close → find the next one, five times (owner, 2026-10-27).
    + '      <div id="bs-approved" class="bs-decide bs-hidden" role="status">'
    + '        <span class="bs-decide-q"><span style="color:#047857;">\u2713 Approved</span> <span id="bs-approved-msg" style="font-weight:400;"></span></span>'
    + '        <div class="bs-row">'
    + '          <button type="button" id="bs-next" class="bs-btn bs-btn-primary bs-hidden">Review next draft \u2192</button>'
    + '          <button type="button" id="bs-approved-done" class="bs-btn bs-btn-ghost">Done</button>'
    + '        </div>'
    + '      </div>'
    + '      <div class="bs-actionbar">'
    + '        <span id="bs-readout" class="bs-chip">0 words · under a minute read</span>'
    + '        <div class="bs-row">'
    // The social post editor's two length buttons, for an article (src/utils/blog-resize.ts). Hidden
    // until there is a body to resize — refreshReadout shows them.
    + '          <button type="button" id="bs-resize-shorter" data-bs-resize="shorter" class="bs-btn bs-btn-ghost bs-btn-sm bs-hidden"'
    + '            title="Rewrite this article about a third shorter — same message, nothing new added">Make it shorter</button>'
    + '          <button type="button" id="bs-resize-longer" data-bs-resize="longer" class="bs-btn bs-btn-ghost bs-btn-sm bs-hidden"'
    + '            title="Rewrite this article about half as long again — developing what it already says, no invented facts">Make it longer</button>'
    // "AI draft" and "Ask Swan to improve" named nobody. The work is done by the workspace's own
    // Blog Writer, who has a name the user chose — so the buttons say so. The <span>s carry
    // data-bs-assistant-label and are rewritten by applyAssistantNaming(); the wording here is the
    // fallback for the case where no assistant can be resolved at all.
    + '          <button type="button" id="bs-ai-draft" class="bs-btn bs-btn-sm bs-btn-assist"'
    + '            title="Draft this post from a topic">'
    + '            <img src="/images/BeMoreSwan_SwanAI.png" alt="">'
    + '<span data-bs-assistant-label="draft">Ask your assistant to draft</span></button>'
    + '          <button type="button" id="bs-swan-improve" class="bs-btn bs-btn-sm bs-btn-assist bs-hidden"'
    + '            title="Ask your assistant to suggest improvements to this draft">'
    + '            <img src="/images/BeMoreSwan_SwanAI.png" alt="">'
    + '<span data-bs-assistant-label="improve">Ask your assistant to improve</span></button>'
    // "Generate A/B hooks" told the author nothing about what would happen, and the only trace the
    // feature left was a toast reading "3 hook variants ready" — three of WHAT, ready for what.
    // Up here with the other things the assistant does to the draft, not stranded under it.
    + '          <button id="bs-generate-hooks" class="bs-btn bs-btn-ghost bs-btn-sm"'
    + '            title="Write three alternative headlines and openings, then let your readers pick the winner">Test 3 headlines</button>'
    + '        </div>'
    + '      </div>'
    + '      <input id="bs-title" class="bs-title-input" placeholder="Post title">'
    // Inline AI-draft prompt (hidden until "AI draft" is clicked). Replaces the old brief screen —
    // collects a topic/keywords and drafts straight into the open editor via generate-blog.
    + '      <div id="bs-ai-draft-form" class="bs-panel bs-hidden" style="margin-bottom:12px;">'
    + '        <div class="bs-field"><label>Topic</label><input id="bs-ai-topic" placeholder="e.g. AI for small teams"></div>'
    + '        <div class="bs-field"><label>Keywords (optional)</label><input id="bs-ai-keywords" placeholder="comma,separated"></div>'
    // The kind of article — guide, opinion, true story… (src/utils/content-shapes.ts via the
    // generated constants). Default lets the assistant rotate through its Content mix, which is
    // what keeps posts from all sharing one structure; picking one is for "I want a story THIS time".
    + '        <div class="bs-field"><label>Type of article</label><select id="bs-ai-type">' + articleTypeOptions() + '</select></div>'
    + '        <div class="bs-row" style="margin-top:8px;">'
    + '          <button type="button" id="bs-ai-draft-go" class="bs-btn bs-btn-primary">Draft it</button>'
    + '          <button type="button" id="bs-ai-draft-cancel" class="bs-btn bs-btn-ghost">Cancel</button>'
    + '        </div>'
    + '        <div id="bs-ai-draft-status" class="bs-status" style="margin-top:6px;"></div>'
    + '      </div>'
    + '      <div id="bs-editor" class="bs-editor"></div>'
    // Every action's outcome is reported here ("Approved — scheduled for…", errors). It lives in the
    // right column, not in the Approve & publish section, so it stays visible when that section is
    // collapsed — a result nobody can see reads as a button that did nothing.
    + '      <div id="bs-action-status" class="bs-banner bs-hidden" role="status" aria-live="polite" style="margin-top:12px;"></div>'
    // The A/B test, made visible. It was running invisibly: the variants were never shown, no state
    // was reported, and the winner was promoted by a cron the author had no way of observing.
    + '      <div id="bs-hooks-panel" class="bs-panel bs-hidden" style="margin-top:16px;">'
    + '        <h3>Headline test</h3>'
    + '        <p id="bs-hooks-explainer" class="bs-status" style="line-height:1.5;margin-bottom:10px;"></p>'
    + '        <div id="bs-hooks-list"></div>'
    + '      </div>'
    + '    </div>'
    + '    <aside id="bs-chat-col" class="bs-chat-col bs-hidden" aria-label="Chat with your assistant"><div id="bs-chat-host" class="bs-chat-host"></div></aside>'
    + '  </div>'
    + '</div>';

  // ── Voice / tone: sourced from the supporting assistant's profile, else author-supplied ────────
  function selectedAssistant() {
    return state.assistantId != null ? state.assistants[state.assistantId] : null;
  }

  // Tone for AI drafting: the assistant's saved profile tone, or empty (the generator picks a default).
  function assistantTone() {
    var a = selectedAssistant();
    return (a && a.tone) ? a.tone : '';
  }

  // ── Naming the assistant on every button that asks it to do something ─────────────────────────
  // "AI draft", "Ask Swan to improve", "Stock photo", "AI generate" — four labels for work done by
  // ONE named colleague the user hired and named themselves. Each button's text node carries
  // data-bs-assistant-label; this is the single place that writes them.
  var ASSISTANT_LABELS = {
    draft: function (n) { return 'Ask ' + n + ' to draft'; },
    improve: function (n) { return 'Ask ' + n + ' to improve'; },
    stock: function (n) { return 'Ask ' + n + ' to search stock'; },
    generate: function (n) { return 'Ask ' + n + ' to generate'; },
    pictures: function (n) { return 'Ask ' + n + ' to add pictures'; },
    chat: function (n) { return 'Chat with ' + n; },
  };

  function assistantName() {
    var a = selectedAssistant();
    if (a && a.name) return a.name;
    return state.assistantName || '';
  }

  function applyAssistantNaming() {
    var name = assistantName() || 'your assistant';
    var root = el('bms-blog-backdrop');
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('[data-bs-assistant-label]'), function (n) {
      var make = ASSISTANT_LABELS[n.getAttribute('data-bs-assistant-label')];
      if (make) n.textContent = make(name);
    });
    var approve = el('bs-approve-name');
    if (approve) approve.textContent = name;
  }

  // Some entry points pass an assistantId (Assistant Detail, Review Queue); the Calendar and the
  // standalone page pass only a postId, or nothing at all. Fall back to the org's first active
  // Blog Writer so the buttons still name somebody real. Resolved once per session: '' records
  // "looked and found none" so a workspace without a Blog Writer doesn't refetch on every open.
  function ensureAssistantIdentity() {
    if (assistantName()) { applyAssistantNaming(); return Promise.resolve(); }
    if (state.assistantName === '') { applyAssistantNaming(); return Promise.resolve(); }
    return resolveBlogWriter().then(function (a) {
      state.assistantName = (a && a.name) || '';
      // Opened from the Calendar or the standalone page (no assistantId): the docked chat talks to
      // the workspace's Blog Writer.
      state.chatAssistantId = (a && a.id) || null;
      applyAssistantNaming();
      syncChatPane();
    });
  }

  // ── "Ask Swan to improve": hand the draft to the assistant in chat ────────────────────────────
  // Same affordance as the Create Post sheet's gpAskSwanImprove. The chat modal lives in
  // workspace.html, so on the standalone blog-studio.html page the button stays hidden.
  function swanAvailable() {
    return typeof window.openAssistantChatModal === 'function' && state.assistantId != null;
  }
  function syncSwanButton() {
    var btn = el('bs-swan-improve');
    if (btn) btn.classList.toggle('bs-hidden', !swanAvailable());
  }
  // blog-tone returns only { id, name, tone }; the chat modal also wants role/roleKey for its header
  // and prompt, so resolve those from get-assistants (cached per id).
  var metaCache = {};
  function resolveAssistantMeta(id) {
    if (metaCache[id]) return Promise.resolve(metaCache[id]);
    var fallback = { name: 'Your assistant', role: 'Digital Assistant', roleKey: null };
    return (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants', { credentials: 'same-origin' }))
      .then(function (r) { return r.ok ? r.json() : { assistants: [] }; })
      .then(function (d) {
        var a = (d.assistants || []).filter(function (x) { return Number(x.id) === Number(id); })[0];
        var meta = a ? { name: a.name || fallback.name, role: a.role || fallback.role, roleKey: a.roleKey || null } : fallback;
        metaCache[id] = meta;
        return meta;
      })
      .catch(function () { return fallback; });
  }
  function askSwanImprove() {
    if (!swanAvailable()) return;
    var title = el('bs-title').value.trim();
    var md = state.editor ? state.editor.getMarkdown().trim() : '';
    // The article is NAMED, not pasted. Pasting the whole body ran past the chat's 4,000-character
    // message limit ("Message too long") on any real article, and a whole article rewritten inside a
    // chat turn outruns its 26 seconds anyway. Saved first, so the assistant's "Revise" card
    // (generate-blog { revise }, src/utils/blog-resize.ts) rewrites what is on screen.
    var saved = (state.postId && (md || title)) ? flushDraft() : Promise.resolve();
    Promise.all([saved, resolveAssistantMeta(state.assistantId)]).then(function (res) {
      var meta = res[1];
      // With the chat docked beside the article, ask there rather than in a pop-up.
      var docked = state.chatPane && state.chatPane.session && el('bs-chat-toggle').getAttribute('aria-pressed') === 'true';
      var session = docked ? state.chatPane.session : window.openAssistantChatModal(state.assistantId, meta.name, meta.role, meta.roleKey);
      if (!md && !title) return;   // nothing to critique yet — just open the chat
      var seed = state.postId
        ? 'Please improve my article #' + state.postId + (title ? ' “' + title + '”' : '') + ' and give me a stronger version I can use.'
        : 'I’m working on a blog post' + (title ? ' called “' + title + '”' : '') + '. Please help me improve it.';
      setTimeout(function () { try { if (session) session.sendMessage(seed); } catch (_) {} }, 60);
    });
  }


  // ── The chat docked beside the article (chat-pane.js) ─────────────────────────────────────────
  // Owner, 2026-11-05: "loving the chat pane on the right" on the Website tab — the same here. The
  // article's own conversation (remembered per article in this browser); every change still arrives
  // as a card the author approves. "Select" puts a paragraph, heading or list on the chat's chip.
  var CHAT_ON_KEY = 'bms-blog-chat-on';
  var chatAssistant = function () { return state.assistantId != null ? state.assistantId : (state.chatAssistantId || null); };
  function chatPaneAvailable() { return !!(window.ChatPane && window.ChatPane.available && window.ChatPane.available()) && chatAssistant() != null; }
  function chatWanted() {
    try { var v = localStorage.getItem(CHAT_ON_KEY); if (v === '1' || v === '0') return v === '1'; } catch (_) { /* private window */ }
    return window.innerWidth >= 1280;   // on by default where it fits beside the article
  }
  function setChatWanted(on) { try { localStorage.setItem(CHAT_ON_KEY, on ? '1' : '0'); } catch (_) { /* private window */ } }
  function destroyChatPane() {
    if (state.chatPane) { try { state.chatPane.destroy(); } catch (_) { /* gone */ } }
    state.chatPane = null; state.chatPaneFor = null;
  }
  function syncChatPane() {
    var can = chatPaneAvailable() && state.postId != null;
    var on = can && chatWanted();
    el('bs-chat-toggle').classList.toggle('bs-hidden', !can);
    el('bs-chat-toggle').setAttribute('aria-pressed', on ? 'true' : 'false');
    el('bs-select').classList.toggle('bs-hidden', !can);
    el('bs-workspace').classList.toggle('bs-chat-on', on);
    el('bs-chat-col').classList.toggle('bs-hidden', !on);
    var panel = el('bms-blog-backdrop') && el('bms-blog-backdrop').querySelector('.bms-blog-panel');
    if (panel) panel.classList.toggle('bs-chat-wide', on);
    if (!on) return Promise.resolve();
    var key = chatAssistant() + ':' + state.postId;
    if (state.chatPane && state.chatPaneFor === key) return state.chatPane.ready || Promise.resolve();
    destroyChatPane();
    state.chatPaneFor = key;
    var forKey = key;
    var who = chatAssistant();
    return resolveAssistantMeta(who).then(function (meta) {
      if (state.chatPaneFor !== forKey || !el('bs-chat-host').isConnected) return null;
      var n = state.postId;
      state.chatPane = window.ChatPane.mount(el('bs-chat-host'), {
        assistantId: who, assistantName: meta.name, roleKey: meta.roleKey || BLOG_WRITER_ROLE,
        rememberKey: 'bms-blog-chat:' + forKey,
        placeholder: 'Ask for a change to this article…',
        starterPrompts: [
          'Make the opening of article #' + n + ' punchier.',
          'Add pictures to article #' + n + ' where they help the reader.',
          'What would make article #' + n + ' more useful to my customers?',
        ],
        composerRows: 4,
      });
      return state.chatPane.ready;
    });
  }
  function toggleChat() {
    var on = !(el('bs-chat-toggle').getAttribute('aria-pressed') === 'true');
    setChatWanted(on);
    syncChatPane().then(function () { if (on && state.chatPane) state.chatPane.focus(); });
  }

  // "Select": click a block to put it on the chat's chip. Clicking a block normally opens it for
  // typing; while selecting, the click is taken here first (capture) and never reaches the editor.
  function blockKind(raw) {
    var t = String(raw || '').trim();
    if (/^#{1,6}\s/.test(t)) return 'heading';
    if (/^(?:[-*+]|\d+[.)])\s/.test(t)) return 'list';
    if (/^>/.test(t)) return 'quote';
    if (/^:::media|^!\[/.test(t)) return 'picture';
    if (/^:::/.test(t)) return 'block';
    return 'paragraph';
  }
  function setSelecting(on) {
    state.selecting = !!on;
    el('bs-select').setAttribute('aria-pressed', on ? 'true' : 'false');
    el('bs-select').textContent = on ? '🎯 Click a part… (Esc to stop)' : '🎯 Select';
    el('bs-editor').classList.toggle('bs-selecting', !!on);
    el('bs-chat-col').classList.toggle('bs-chat-aside', !!on);
  }
  function onEditorSelect(e) {
    if (!state.selecting || !state.editor) return;
    var blockEl = e.target.closest && e.target.closest('.bmsme-block');
    if (!blockEl) return;
    e.preventDefault(); e.stopPropagation();
    var b = state.editor.getBlock && state.editor.getBlock(blockEl.getAttribute('data-block-id'));
    setSelecting(false);
    if (!b) return;
    var kind = blockKind(b.raw);
    var text = String(b.raw).trim();
    var short = text.replace(/\s+/g, ' ').replace(/^#{1,6}\s+/, '');
    // A picture's chip names it, not its markup; the message below still quotes the line, whose
    // asset number is what "replace this picture" swaps (issue 35).
    var pic = kind === 'picture' ? (/\balt\s*=\s*"([^"]+)"/.exec(text) || /^!\[([^\]]+)\]/.exec(text)) : null;
    var ref = {
      label: kind === 'picture'
        ? 'Picture' + (pic ? ' “' + (pic[1].length > 48 ? pic[1].slice(0, 47) + '…' : pic[1]) + '”' : '')
        : kind.charAt(0).toUpperCase() + kind.slice(1) + ' “' + (short.length > 48 ? short.slice(0, 47) + '…' : short) + '”',
      // The whole block, word for word: the assistant's blog_block_edit card must quote it back exactly.
      message: 'About this part of my article #' + state.postId + ': the ' + kind + ' “' + text.slice(0, 2500) + '”.',
    };
    if (el('bs-chat-toggle').getAttribute('aria-pressed') !== 'true') setChatWanted(true);
    syncChatPane().then(function () { if (state.chatPane) state.chatPane.setReference(ref); });
  }

  // The chat's blog_block_edit card, applied HERE when this article is open (chat-session.js
  // dispatches it): through the editor, so what is on screen and what is saved stay one thing.
  function isOpenHere(postId) {
    return !!state.editor && Number(postId) === Number(state.postId) && !!el('bms-blog-backdrop') && el('bms-blog-backdrop').classList.contains('bs-open');
  }
  document.addEventListener('blog:applyBlockEdit', function (e) {
    var d = e.detail || {};
    if (!isOpenHere(d.postId)) return;
    d.handled = true;
    if (state.aiDraftJobId || state.chatRewriting) { d.respond({ ok: false, error: 'Your assistant is still working on this article — try again when that has finished.' }); return; }
    if (!state.editor.replaceBlockText(d.find, d.replace)) { d.respond({ ok: false, error: 'That part has changed since — select it again and ask once more.' }); return; }
    // Saved now rather than on the autosave's debounce, so the card only says done once it is.
    var live = state.postStatus === 'published';
    flushDraft().then(function (res) {
      d.respond(res && res.ok
        ? { ok: true, message: live ? 'Done — it\u2019s changed on your live blog. ' + LIVE_DELAY : undefined }
        : { ok: false, error: 'It\u2019s changed on screen, but couldn\u2019t be saved just now — check your connection.' });
    });
  });

  // A Revise, Shorter, Longer or Add pictures card pressed in the chat (chat-session.js) while this
  // article is open. The worker writes its body on the server, so as with this studio's own buttons:
  // save what is on screen first, lock the editor meanwhile, and reload it afterwards. Without this the
  // editor's next autosave silently put the old words back over the rewrite.
  // A rewrite pressed in the chat beside the Blogs list, on an article that is NOT open yet: the list is right
  // there, so it can be opened mid-rewrite. openWorkspace locks it the same way, or it shows the old words and
  // the next autosave puts them back over the rewrite.
  // ONE rewrite per article at a time, open or not (#104), remembered for EVERY job however it started. A
  // second card pressed while the first job still ran was let through once the article was closed: its quick
  // failure released the lock on the reopened editor, the first job's "done" then skipped the reload, and
  // the autosave put the old picture back. Kept while the chat says the job is still running (it stopped
  // waiting after 3 minutes); forgotten after REWRITE_HOLD_MS so a job that never reports back can't lock
  // an article for the rest of the session.
  var rewritesRunning = {};
  var REWRITE_HOLD_MS = 10 * 60 * 1000;
  function rewriteRunning(postId) {
    var at = rewritesRunning[Number(postId)];
    if (at && Date.now() - at < REWRITE_HOLD_MS) return true;
    delete rewritesRunning[Number(postId)];
    return false;
  }
  document.addEventListener('blog:rewriteStarting', function (e) {
    var d = e.detail || {};
    if (rewriteRunning(d.postId)) { d.busy = true; return; }
    if (!isOpenHere(d.postId)) { rewritesRunning[Number(d.postId)] = Date.now(); return; }
    if (state.aiDraftJobId || state.chatRewriting) { d.busy = true; return; }
    rewritesRunning[Number(d.postId)] = Date.now();
    d.open = true;
    setSelecting(false);
    state.chatRewriting = state.postId;
    aiDraftBusy(true);
    setBanner('bs-action-status', 'Your assistant is working on this article\u2026 about a minute.', 'info');
    d.ready = flushDraft();
  });
  // A keyword card pressed in chat (chat-session.js). One article's card carries its saved keywords;
  // a blog-wide rename/remove carries none, so the open article and Blog setup's list are re-read.
  document.addEventListener('blog:keywordsChanged', function (e) {
    var d = e.detail || {};
    if (d.postId != null && Number(d.postId) === Number(state.postId) && Array.isArray(d.tags)) {
      setKeywords(d.tags);
      setStatus('bs-kw-status', 'Updated from chat');
    } else if (d.postId == null) {
      var id = state.postId;
      if (id) api('blog-posts?id=' + encodeURIComponent(id), { method: 'GET' }).then(function (res) {
        var post = res && res.ok && res.body && res.body.post;
        if (post && state.postId === id) setKeywords(post.tags);
      });
      loadKeywordSuggestions();
      if (el('bs-kwm-body') && el('bs-kwm-body').isConnected && (el('bms-blog-backdrop').classList.contains('bs-setup') || setupTab.host)) loadKeywordManager();
    }
  });
  document.addEventListener('blog:rewriteFinished', function (e) {
    var d = e.detail || {};
    if (d.outcome !== 'running') delete rewritesRunning[Number(d.postId)];
    if (state.chatRewriting == null || Number(d.postId) !== Number(state.chatRewriting)) return;
    // Still running: stays locked, because the worker has yet to write. Closing the article releases it.
    if (d.outcome === 'running') { setBanner('bs-action-status', 'Still working \u2014 close this article and reopen it in a minute to see the new version.', 'info'); return; }
    var postId = state.chatRewriting;
    state.chatRewriting = null;
    if (d.outcome !== 'done') { aiDraftBusy(false); setBanner('bs-action-status', '', 'info'); return; }
    api('blog-posts?id=' + encodeURIComponent(postId), { method: 'GET' }).then(function (p) {
      if (!isOpenHere(postId)) return;
      aiDraftBusy(false);
      var md = p.ok && p.body.post ? (p.body.post.bodyMarkdown || '') : '';
      if (!md) { setBanner('bs-action-status', 'Done, but the new version could not be loaded. Reopen this post to see it.', 'info'); return; }
      state.editor.setMarkdown(md);
      refreshReadout(md);
      loadFeature();                           // any new pictures' preview URLs
      setBanner('bs-action-status', '', 'info');
      state.contentChanged = false;
      notifyChanged();
    });
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.selecting) { e.preventDefault(); setSelecting(false); } }, true);

  function loadAssistants() {
    return api('blog-tone', { method: 'GET' }).then(function (res) {
      if (res.ok && Array.isArray(res.body.assistants)) {
        res.body.assistants.forEach(function (a) { state.assistants[a.id] = a; });
      }
    }).catch(function () { /* tone is best-effort */ });
  }

  // Split a body's own leading "# Heading" off. The title field IS the headline — every public
  // surface prints it above the article — so showing the H1 as well read as the title twice, and
  // the two drifted apart when only one was edited. The editor shows the body without it; the next
  // autosave stores the body without it. A heading mid-article is the author's and is left alone.
  function splitLeadingHeading(md) {
    var m = String(md || '').match(/^\s*#[ \t]+([^\n]*)(\n+|$)/);
    if (!m) return { heading: '', body: String(md || '') };
    return { heading: m[1].trim(), body: String(md).slice(m[0].length) };
  }

  // Reveal the editor workspace for a post (new or existing): mount the editor + side panels.
  function openWorkspace(postId, title, md, post) {
    var split = splitLeadingHeading(md);
    md = split.body;
    if (split.heading && (!title || title === 'Untitled draft')) title = split.heading;
    // Whatever was being drafted, it isn't this post — and the busy lock belongs to the editor
    // being replaced.
    stopAiDraftPoll();
    state.contentChanged = false;   // a fresh post, and the list behind is current for it
    state.postId = postId;
    state.hasFeature = null;   // unknown until loadFeature() answers for THIS post
    showOpening('');
    el('bs-workspace').classList.remove('bs-hidden');
    el('bs-title').value = title;
    if (state.editor && state.editor.destroy) state.editor.destroy();  // re-open safety: no leaked listeners
    state.editor = window.MarkdownEditor.mount({
      container: el('bs-editor'),
      blogPostId: postId,
      initialMarkdown: md,
      title: title,
      placeholder: 'Write your post here… (Markdown supported — or ask ' + (assistantName() || 'your assistant') + ' to draft it)',
      assistantName: assistantName,
      onChange: function (nextMd) {
        // The editor autosaves this, so the card in the list behind the modal is now out of date.
        state.contentChanged = true;
        refreshReadout(nextMd);
        setStatus('bs-save-status', 'Saving…');
        // A live article's saves now rebuild its blog copy (save-blog-draft → refreshLiveSnapshot), so say
        // so: "Saved" alone left authors guessing whether readers see the change (kudzucollab.com).
        setTimeout(function () { setStatus('bs-save-status', state.postStatus === 'published' ? LIVE_SAVED : 'Saved'); }, 1400);
      },
      onDropMedia: onEditorDropMedia,
    });
    refreshReadout(md);
    syncSwanButton();
    ensureAssistantIdentity();
    loadWidget();
    loadDistribution(post);
    loadFeature();
    loadSearchConsole();
    populateSeo(post);
    // Remembered because the headline-test copy differs before and after publication: a draft's test
    // has not started yet, and saying it is live would be a plain lie about what readers are seeing.
    state.postStatus = (post && post.status) || null;
    renderHooks(post);
    setSelecting(false);
    if (state.chatRewriting && Number(state.chatRewriting) !== Number(postId)) { state.chatRewriting = null; aiDraftBusy(false); }
    if (rewriteRunning(postId)) {
      state.chatRewriting = postId;
      aiDraftBusy(true);
      setBanner('bs-action-status', 'Your assistant is working on this article… about a minute.', 'info');
    }
    syncChatPane();
    return state.editor;
  }

  // Open Blog Studio straight onto a fresh, empty draft (no brief screen). The editor takes the
  // caret so the author can just start typing — or use the inline "AI draft" action.
  function startBlankPost() {
    // A blank post starts with a clean workspace: no stale schedule/publish affordances.
    el('bs-unschedule').classList.add('bs-hidden');
    el('bs-unpublish').classList.add('bs-hidden');
    el('bs-repush').classList.add('bs-hidden');
    syncVideoButton(null);
    el('bs-schedule-picker').classList.add('bs-hidden');
    el('bs-schedule-at').value = '';
    syncRejectButton(null);
    syncDecideBar(null);
    setStatus('bs-save-status', '');   // the centred opening line says it; one spinner, not two
    showOpening('Starting a new draft…');
    var video = state.pendingVideo;
    state.pendingVideo = null;
    var title = video && video.title ? String(video.title).slice(0, 200) : 'Untitled draft';
    var made = null;
    api('blog-posts', { method: 'POST', body: JSON.stringify({ title: title, assistantId: state.assistantId }) }).then(function (res) {
      if (!res.ok) { setStatus('bs-save-status', ''); showOpenError('Could not start a new draft: ' + ((res.body && res.body.error) || 'please try again.'), startBlankPost); return; }
      setStatus('bs-save-status', '');
      made = res.body.post.id;
      var editor = openWorkspace(made, title, video && video.words ? String(video.words) : '');
      // A video handed over by the Video Producer goes into the body straight away.
      if (video) attachInline({ assetId: Number(video.assetId) });
      var preset = state.presetArticleType;
      state.presetArticleType = null;
      if (preset && el('bs-ai-draft-form') && el('bs-ai-type')) {
        // Opened to write a particular kind of article: the draft form is open with it chosen, and
        // the cursor waits in the topic box. Nothing is drafted until they press the button.
        el('bs-ai-type').value = preset;
        el('bs-ai-draft-form').classList.remove('bs-hidden');
        setStatus('bs-ai-draft-status', '');
        el('bs-ai-topic').focus();
      } else if (editor && editor.focus) editor.focus();   // drop straight into typing
    }).catch(function () {
      // The draft row may already exist; Try again reopens it rather than creating a second one.
      openFailed('Could not start a new draft: please try again.', made ? function () { loadExistingPost(made); } : startBlankPost);
    });
  }

  // Inline "AI draft": collect a topic/keywords in the editor and draft straight into the open post
  // via generate-blog — the capability the old brief screen used to host.
  //
  // ⚠️ THIS IS ASYNCHRONOUS, and it has to be. generate-blog used to write the article inside the
  // request and hand it back; a draft takes 30-60 seconds and a Netlify function is killed at 10,
  // so in production the request died every time and this promise never settled. The endpoint now
  // enqueues a job and answers at once, a background worker writes the body straight into the post,
  // and we poll for it. See the header of netlify/functions/generate-blog.ts.

  /** How long to keep asking before we stop and tell the author where their draft went. */
  var DRAFT_POLL_TIMEOUT_MS = 240000;

  function aiDraftBusy(busy) {
    var go = el('bs-ai-draft-go');
    if (go) go.disabled = busy;
    ['bs-resize-shorter', 'bs-resize-longer', 'bs-auto-go', 'bs-media-auto'].forEach(function (id) { var b = el(id); if (b) b.disabled = busy; });
    // The editor is locked while the worker writes into this post. Not decoration: MarkdownEditor
    // autosaves 1.2s after any keystroke, so typing here would race the server's write — one of
    // the two bodies wins and the other is gone, with nothing on screen to say so.
    var ed = el('bs-editor');
    if (ed) {
      ed.style.pointerEvents = busy ? 'none' : '';
      ed.style.opacity = busy ? '0.55' : '';
    }
  }

  /**
   * Abandon the poll without touching the job.
   *
   * The work is server-side: it finishes, and the body is in the post the next time it is opened.
   * What must not survive is the timer — it would keep polling after the modal closed and paint a
   * draft into an editor that has been torn down, or into a different post. Nulling the token is
   * the cancellation, because every tick re-checks it.
   *
   * Safe next to the editor teardown: the draft lock means no autosave is pending, so destroy()
   * has nothing to flush over the worker's body.
   */
  function stopAiDraftPoll() {
    state.aiDraftJobId = null;
    aiDraftBusy(false);
  }

  function runAiDraft() {
    if (!state.postId) return;
    if (state.aiDraftJobId) return;             // already drafting; don't queue a second one
    var topic = el('bs-ai-topic').value.trim();
    if (!topic) { setStatus('bs-ai-draft-status', 'Add a topic to draft from.'); return; }

    aiDraftBusy(true);
    setStatus('bs-ai-draft-status', 'Asking ' + (assistantName() || 'your assistant') + '\u2026');

    api('generate-blog', { method: 'POST', body: JSON.stringify({
      blogPostId: state.postId,
      topic: topic,
      keywords: el('bs-ai-keywords').value.trim(),
      notes: '',
      tone: assistantTone(),
      articleType: (el('bs-ai-type') && el('bs-ai-type').value) || undefined,
    }) }).then(function (gen) {
      if (!gen.ok || !gen.body || !gen.body.jobId) {
        aiDraftBusy(false);
        setStatus('bs-ai-draft-status', (gen.body && gen.body.error) || 'Draft failed — try again.');
        return;
      }
      state.aiDraftJobId = gen.body.jobId;
      // `started` is whether the worker was actually poked. When it wasn't (no CRON_TRIGGER_SECRET,
      // or the dispatch failed) the job is still queued and correct — it just waits for the
      // ten-minute cron, and saying so beats a progress message that quietly isn't true.
      setStatus('bs-ai-draft-status', gen.body.started
        ? 'Your assistant is writing — this takes about a minute…'
        : 'Queued. Your assistant will start on this shortly…');
      pollAiDraft(state.aiDraftJobId, topic, Date.now());
    });
  }

  // ── Make it shorter / longer (src/utils/blog-resize.ts) ─────────────────────────────────────────
  // The same queue and poll as a draft (generate-blog with { resize }), and the same editor lock —
  // the worker writes this post's body, so typing meanwhile would race it. What is on screen is
  // saved first, so the rewrite works on what the author sees.
  function runResize(direction) {
    if (!state.postId || state.aiDraftJobId) return;
    aiDraftBusy(true);
    setBanner('bs-action-status', (direction === 'shorter' ? 'Making it shorter' : 'Making it longer') + '\u2026 about a minute.', 'info');
    flushDraft().then(function () {
      return api('generate-blog', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId, resize: direction }) });
    }).then(function (gen) {
      if (!gen.ok || !gen.body || !gen.body.jobId) {
        aiDraftBusy(false);
        setBanner('bs-action-status', (gen.body && gen.body.error) || 'Could not start that — try again.', 'error');
        return;
      }
      state.aiDraftJobId = gen.body.jobId;
      pollResize(gen.body.jobId, direction, Date.now());
    });
  }

  function pollResize(jobId, direction, startedAt) {
    if (state.aiDraftJobId !== jobId) return;
    if (Date.now() - startedAt > DRAFT_POLL_TIMEOUT_MS) {
      state.aiDraftJobId = null;
      aiDraftBusy(false);
      setBanner('bs-action-status', 'This is taking longer than usual. Close this post and reopen it in a minute to see the new version.', 'info');
      return;
    }
    var elapsed = Date.now() - startedAt;
    setTimeout(function () {
      if (state.aiDraftJobId !== jobId) return;
      api('generate-blog?jobId=' + encodeURIComponent(jobId), { method: 'GET' }).then(function (res) {
        if (state.aiDraftJobId !== jobId) return;
        if (!res.ok) { pollResize(jobId, direction, startedAt); return; }
        var status = res.body && res.body.status;
        if (status === 'failed') {
          state.aiDraftJobId = null;
          aiDraftBusy(false);
          setBanner('bs-action-status', (res.body && res.body.errorMessage) || 'That didn\u2019t work. Your article is unchanged.', 'error');
          return;
        }
        if (status !== 'completed') { pollResize(jobId, direction, startedAt); return; }
        var before = state.editor ? state.editor.getMarkdown() : '';
        api('blog-posts?id=' + encodeURIComponent(state.postId), { method: 'GET' }).then(function (p) {
          if (state.aiDraftJobId !== jobId) return;
          state.aiDraftJobId = null;
          aiDraftBusy(false);
          var md = p.ok && p.body.post ? (p.body.post.bodyMarkdown || '') : '';
          if (!md) { setBanner('bs-action-status', 'Done, but the new version could not be loaded. Reopen this post to see it.', 'info'); return; }
          state.editor.setMarkdown(md);
          refreshReadout(md);
          var count = function (t) { return (t || '').replace(/[#*_`>\-\[\]()!]/g, ' ').split(/\s+/).filter(Boolean).length; };
          setBanner('bs-action-status', (direction === 'shorter' ? 'Shorter' : 'Longer') + ' — ' + count(before) + ' \u2192 ' + count(md) + ' words.', 'success');
          state.contentChanged = false;
          notifyChanged();
        });
      });
    }, elapsed < 15000 ? 2000 : 5000);
  }

  // ── Add pictures (src/utils/blog-add-images.ts) ───────────────────────────────────────────────
  // Same queue, poll and editor lock as Shorter / Longer. What is on screen is saved first, so the
  // assistant places pictures in what the author sees. Exposed on window.BlogStudio for the chat card.
  // Said twice on purpose: the banner sits by the action bar, the button that started it is up in
  // the media panel, and the author is looking at whichever they last touched.
  function pictureSay(msg, tone) {
    setBanner('bs-action-status', msg, tone);
    setStatus('bs-media-status', msg);
  }

  function runAddPictures(instruction, source) {
    if (!state.postId || state.aiDraftJobId) return;
    aiDraftBusy(true);
    setStatus('bs-media-status', '');
    pictureSay((assistantName() || 'Your assistant') + ' is reading the article and finding pictures\u2026 about a minute.', 'info');
    flushDraft().then(function () {
      return api('generate-blog', { method: 'POST', body: JSON.stringify({
        blogPostId: state.postId, addImages: { source: source, instruction: instruction || undefined },
      }) });
    }).then(function (gen) {
      if (!gen.ok || !gen.body || !gen.body.jobId) {
        aiDraftBusy(false);
        pictureSay((gen.body && gen.body.error) || 'Could not start that \u2014 try again.', 'error');
        return;
      }
      state.aiDraftJobId = gen.body.jobId;
      pollAddPictures(gen.body.jobId, Date.now());
    });
  }

  function pollAddPictures(jobId, startedAt) {
    if (state.aiDraftJobId !== jobId) return;
    if (Date.now() - startedAt > DRAFT_POLL_TIMEOUT_MS) {
      state.aiDraftJobId = null;
      aiDraftBusy(false);
      pictureSay('This is taking longer than usual. Close this post and reopen it in a minute to see the pictures.', 'info');
      return;
    }
    var elapsed = Date.now() - startedAt;
    setTimeout(function () {
      if (state.aiDraftJobId !== jobId) return;
      api('generate-blog?jobId=' + encodeURIComponent(jobId), { method: 'GET' }).then(function (res) {
        if (state.aiDraftJobId !== jobId) return;
        if (!res.ok) { pollAddPictures(jobId, startedAt); return; }
        var status = res.body && res.body.status;
        if (status === 'failed') {
          state.aiDraftJobId = null;
          aiDraftBusy(false);
          pictureSay((res.body && res.body.errorMessage) || 'No pictures were added. Your article is unchanged.', 'error');
          return;
        }
        if (status !== 'completed') { pollAddPictures(jobId, startedAt); return; }
        var note = res.body && res.body.errorMessage;
        var count = function (t) { return ((t || '').match(/^:::media\{/gm) || []).length; };
        var before = count(state.editor ? state.editor.getMarkdown() : '');
        api('blog-posts?id=' + encodeURIComponent(state.postId), { method: 'GET' }).then(function (p) {
          if (state.aiDraftJobId !== jobId) return;
          state.aiDraftJobId = null;
          aiDraftBusy(false);
          var md = p.ok && p.body.post ? (p.body.post.bodyMarkdown || '') : '';
          if (!md) { pictureSay('Done, but the article could not be reloaded. Reopen this post to see the pictures.', 'info'); return; }
          state.editor.setMarkdown(md);
          refreshReadout(md);
          loadFeature();                           // the new pictures' preview URLs
          var added = Math.max(0, count(md) - before);
          pictureSay((added ? 'Added ' + added + ' picture' + (added === 1 ? '' : 's') + '. Drag any of them to move it, or remove it.' : 'Done.')
            + (note ? ' ' + note : ''), 'success');
          mediaEls.autoForm.classList.add('bs-hidden');
          state.contentChanged = false;
          notifyChanged();
        });
      });
    }, elapsed < 15000 ? 2000 : 5000);
  }

  function pollAiDraft(jobId, topic, startedAt) {
    // Cheap insurance against a stale timer: the author closed the modal, or opened another post.
    if (state.aiDraftJobId !== jobId) return;

    if (Date.now() - startedAt > DRAFT_POLL_TIMEOUT_MS) {
      state.aiDraftJobId = null;
      aiDraftBusy(false);
      // The job is still running server-side — the body lands in the post whether we watched or
      // not, so send them back to it rather than implying the work was lost.
      setStatus('bs-ai-draft-status', 'This is taking longer than usual. Your draft is still being '
        + 'written — close this post and reopen it in a minute to pick it up.');
      return;
    }

    var elapsed = Date.now() - startedAt;
    setTimeout(function () {
      if (state.aiDraftJobId !== jobId) return;
      api('generate-blog?jobId=' + encodeURIComponent(jobId), { method: 'GET' }).then(function (res) {
        if (state.aiDraftJobId !== jobId) return;

        // A transient read failure is not a failed draft — the job is untouched, so keep watching.
        if (!res.ok) { pollAiDraft(jobId, topic, startedAt); return; }

        var status = res.body && res.body.status;
        if (status === 'completed') {
          applyAiDraft(jobId, topic, res.body.resultBlogPostId || state.postId);
          return;
        }
        if (status === 'failed') {
          state.aiDraftJobId = null;
          aiDraftBusy(false);
          setStatus('bs-ai-draft-status', (res.body && res.body.errorMessage)
            || 'Your assistant could not finish this draft. Try again, or reword the topic.');
          return;
        }
        // queued / processing — including a retry after a failed attempt, which re-queues.
        pollAiDraft(jobId, topic, startedAt);
      });
    // Start attentive, then ease off: a draft is rarely ready inside 10 seconds and there is no
    // point asking 90 times for something that takes a minute.
    }, elapsed < 15000 ? 2000 : 5000);
  }

  function applyAiDraft(jobId, topic, postId) {
    // The worker wrote body_markdown itself, so this is a read of what is already saved — not the
    // old setMarkdown() that painted text the server had never seen.
    api('blog-posts?id=' + encodeURIComponent(postId), { method: 'GET' }).then(function (res) {
      if (state.aiDraftJobId !== jobId) return;
      state.aiDraftJobId = null;
      aiDraftBusy(false);

      var md = res.ok && res.body.post ? (res.body.post.bodyMarkdown || '') : '';
      if (!md) {
        setStatus('bs-ai-draft-status', 'The draft finished but could not be loaded. Reopen this post to see it.');
        return;
      }
      // ⚠️ The rename has to LAND before the page underneath re-renders, or the list repaints
      // itself with the title it already had — "Untitled draft", the very thing that makes a
      // finished draft look unfinished.
      // The draft's own headline (its leading H1) is a better title than the brief it was asked
      // for, and it comes OUT of the body so the post is not titled twice.
      var split = splitLeadingHeading(md);
      md = split.body;
      var titled = Promise.resolve();
      if (!el('bs-title').value.trim() || el('bs-title').value.trim() === 'Untitled draft') {
        var newTitle = split.heading || topic;
        el('bs-title').value = newTitle;
        titled = api('save-blog-draft', { method: 'POST', body: JSON.stringify({ id: state.postId, title: newTitle }) });
      }
      state.editor.setMarkdown(md);
      refreshReadout(md);                      // setMarkdown doesn't fire onChange
      // The worker writes SEO alongside the body now (process-blog-jobs). Show it — unless the
      // author has already typed their own while waiting.
      var drafted = res.body.post;
      if (!el('bs-meta-title').value.trim() && !el('bs-meta-desc').value.trim()) populateSeo(drafted);
      setStatus('bs-ai-draft-status', '');
      el('bs-ai-draft-form').classList.add('bs-hidden');

      // The post's STATUS did not move, which is why this needed saying explicitly: notifyChanged
      // was only ever called by lifecycle actions (publish, approve, unschedule), and a draft that
      // gains a title and a body changes nothing those watch. The card underneath still read
      // "Untitled draft" with no excerpt, so a finished article looked like a draft that never ran.
      // setMarkdown does not fire onChange, so nothing else marks this dirty either.
      state.contentChanged = false;            // this notify covers it; don't fire twice on close
      titled.then(function () { notifyChanged(); });
    });
  }

  // Statuses a human can still reject (mirrors REJECTABLE in reject-blog-post.ts).
  var REJECTABLE = ['draft', 'pending_approval', 'in_review', 'approved', 'scheduled'];

  // Reject is for judging something the ASSISTANT wrote. The author's own draft has nobody to teach,
  // so it gets Archive, as before.
  // Statuses that still wait on the author's decision — the Blogs tab's Review column, plus an
  // approved post that was never booked (Needs attention).
  var UNDECIDED = ['draft', 'pending_approval', 'in_review', 'approved'];

  // Show the decision bar only when the post was opened to be reviewed and is still undecided. Call
  // after syncRejectButton: its Reject mirrors whether the real Reject button is offered.
  function syncDecideBar(post) {
    var show = !!(state.reviewIntent && post && UNDECIDED.indexOf(post.status) !== -1);
    el('bs-decide').classList.toggle('bs-hidden', !show);
    el('bms-blog-backdrop').classList.toggle('bs-deciding', show);
    el('bs-decide-reject').classList.toggle('bs-hidden', el('bs-reject').classList.contains('bs-hidden'));
    // Reviewing is reading: start with every section folded (media is open by default), so the
    // post and the bar are what is on screen.
    if (show) Array.prototype.forEach.call(document.querySelectorAll('#bms-blog-backdrop .bs-sec[open]'), function (d) { d.open = false; });
  }

  // Plain words for the status banner on open — it used to print the raw value ("pending_approval").
  var STATUS_WORDS = {
    draft: 'Draft', pending_approval: 'Waiting for you', in_review: 'Waiting for you', approved: 'Approved, not booked yet',
    scheduled: 'Scheduled', publishing: 'Publishing now', published: 'Live', failed: 'Didn\u2019t publish',
    paused: 'Paused', archived: 'Archived', rejected: 'Turned down',
  };

  function syncRejectButton(post) {
    var show = !!(post && post.assistantId != null && post.generationReason && REJECTABLE.indexOf(post.status) !== -1);
    el('bs-reject').classList.toggle('bs-hidden', !show);
    el('bs-reject-form').classList.add('bs-hidden');
    // A replacement can only be written for a slot still ahead of us (reject-blog-post.ts).
    var future = !!(post && post.publishDate && new Date(post.publishDate).getTime() > Date.now() + 3600000);
    el('bs-reject-redraft-row').classList.toggle('bs-hidden', !future);
    el('bs-reject-redraft').checked = future;
    _bsSyncRejectLabel();
  }

  // An assistant-written post that arrives without search metadata gets it now, once, on open —
  // chat-saved drafts and anything drafted before every path generated SEO. Only fills fields that
  // are still empty, so nothing the author typed is overwritten.
  function autoGenerateSeo(post) {
    if (!post || !post.bodyMarkdown || !post.generationReason || post.status === 'published') return;
    if ((post.metaTitle || '').trim() || (post.metaDescription || '').trim()) return;
    var id = post.id;
    setStatus('bs-seo-status', 'Writing the search title and description\u2026');
    api('generate-seo', { method: 'POST', body: JSON.stringify({ blogPostId: id }) }).then(function (res) {
      if (state.postId !== id) return;
      if (!res.ok) { setStatus('bs-seo-status', 'SEO not written yet \u2014 press Generate SEO to try again.'); return; }
      if (res.body.metaTitle && !el('bs-meta-title').value.trim()) el('bs-meta-title').value = res.body.metaTitle;
      if (res.body.metaDescription && !el('bs-meta-desc').value.trim()) el('bs-meta-desc').value = res.body.metaDescription;
      if (Array.isArray(res.body.tags) && !(state.keywords || []).length) setKeywords(res.body.tags);
      refreshSeoCounts();
      syncSeoButton();
      setStatus('bs-seo-status', 'SEO written by ' + (assistantName() || 'your assistant') + ' \u2014 edit it if you like.');
    }).catch(function () {
      setStatus('bs-seo-status', '');
    });
  }

  function loadExistingPost(id) {
    setStatus('bs-save-status', '');   // the centred opening line says it; one spinner, not two
    showOpening('Opening your article…');
    api('blog-posts?id=' + encodeURIComponent(id), { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.body.post) {
        setStatus('bs-save-status', '');
        // A post that can't load used to leave the panel blank with nothing said.
        showOpenError('Could not open this article: ' + ((res.body && res.body.error) || 'please try again.'),
          function () { loadExistingPost(id); });
        return;
      }
      var post = res.body.post;
      if (post.assistantId != null) state.assistantId = post.assistantId;
      openWorkspace(post.id, post.title || 'Untitled draft', post.bodyMarkdown || '', post);
      setStatus('bs-save-status', 'Saved');
      syncRejectButton(post);
      syncDecideBar(post);
      autoGenerateSeo(post);
      if (post.status) setBanner('bs-action-status', 'Status: ' + (STATUS_WORDS[post.status] || post.status));
      // A post already on the calendar can be pulled back off it.
      if (post.status === 'scheduled') el('bs-unschedule').classList.remove('bs-hidden');
      // A live post can be taken back off the site.
      if (post.status === 'published') {
        el('bs-unpublish').classList.remove('bs-hidden');
        el('bs-repush').classList.remove('bs-hidden');
      }
      syncVideoButton(post);
    }).catch(function () { openFailed('Could not open this article: please try again.', function () { loadExistingPost(id); }); });
  }

  // Something THREW while the editor was being built (api() itself never rejects). This catch used to
  // clear the status line and nothing else, so the author was left on a blank or half-built panel.
  function openFailed(msg, retry) {
    setStatus('bs-save-status', '');
    el('bs-workspace').classList.add('bs-hidden');
    showOpenError(msg, retry);
  }

  // ── Widget config / theming ────────────────────────────────────────────────────────────────────
  function renderSnippet(key) {
    // The mount <div> is part of the snippet. It used to be a separate instruction in the small
    // print, and a script pasted without it renders nothing (widget.js logs "mount element not
    // found" to a console the site owner never opens).
    el('bs-snippet').textContent =
      '<div id="bms-blog"></div>\n'
      + '<script async src="' + location.origin + '/widget.js"\n        data-bms-key="' + key + '" data-bms-mount="#bms-blog"><\/script>';
    el('bs-rss').textContent = location.origin + '/api/widget/' + key + '/rss';
  }
  // Where the customer publishes. Both fields were left blank until someone typed them in, which
  // meant every canonical URL quietly credited OUR permalink instead of their domain — the opposite
  // of the point. The business URL is already on file (Business Information → organisations.
  // website_url), so asking a second time is asking for a value we hold.
  //
  // These are SUGGESTIONS painted into the inputs on OPEN, never a silent write, and the autosave
  // does not change that: applyWidget assigns .value directly, which fires neither `input` nor
  // `change`, so a suggestion sits there until the author touches it and a stored value always
  // wins. Suggestions are deliberately not re-applied after a save (applyWidget's `suggest` flag)
  // — clearing a field, saving, and watching it refill itself reads as the clear being ignored.
  var DEFAULT_SITE_POST_PATH = '/blog/{slug}';

  // save-widget-config demands a full http(s) URL; Business Information accepts a bare host
  // ("acme.com"). Normalise here rather than let a perfectly good default fail validation on save.
  function normaliseSiteBase(raw) {
    var v = String(raw || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v.replace(/^\/+/, '');
    if (!/^https?:\/\/[^\s/]+/i.test(v)) return '';
    return v.replace(/\/+$/, '');
  }

  // Fetched once per session. A failure is non-fatal — the field simply stays empty, exactly as it
  // behaved before, so a business-profile outage can never block the Widget panel from painting.
  function loadOrgWebsite() {
    if (state.orgWebsite !== undefined) return Promise.resolve(state.orgWebsite);
    return api('organisation-profile', { method: 'GET' })
      .then(function (res) {
        var profile = (res.ok && res.body && res.body.profile) || null;
        state.orgWebsite = normaliseSiteBase(profile && profile.websiteUrl) || null;
        return state.orgWebsite;
      })
      .catch(function () { state.orgWebsite = null; return null; });
  }

  // The org's own colours and typeface, extracted from their website (organisations.brand_kit).
  // Only a REAL kit is kept: source 'default' is the neutral monochrome placeholder, and treating
  // it as a brand choice would paint every unconfigured blog near-black on purpose.
  function loadBrandKit() {
    if (state.brandKit !== undefined) return Promise.resolve(state.brandKit);
    return api('brand-kit', { method: 'GET' })
      .then(function (res) {
        var kit = (res.ok && res.body && res.body.brandKit) || null;
        state.brandKit = (kit && kit.source && kit.source !== 'default') ? kit : null;
        return state.brandKit;
      })
      .catch(function () { state.brandKit = null; return null; });
  }

  // The theme this org's blog should start on, from their brand kit — the client-side twin of
  // brandSeedTheme() in save-widget-config.ts, which seeds it for widgets created from now on.
  // This covers the ones created BEFORE that, whose theme is still {}.
  function brandTheme() {
    var kit = state.brandKit;
    if (!kit) return null;
    var theme = {};
    if (kit.primaryColor) theme.accent = kit.primaryColor;
    var font = window.BlogFonts && window.BlogFonts.matchFamily
      ? window.BlogFonts.matchFamily(kit.fontFamily) : null;
    if (font) theme.fontFamily = font.stack;
    return (theme.accent || theme.fontFamily) ? theme : null;
  }

  function loadWidget() {
    // Both in flight together: the config read is the slow one, and the org profile must be in hand
    // before applyWidget paints or the suggestion lands after the user has started typing.
    Promise.all([
      api('save-widget-config', { method: 'GET' }),
      loadOrgWebsite(),
      loadBrandKit(),
    ]).then(function (out) {
      var res = out[0];
      var cfg = res.body.config;
      if (!cfg) {
        return api('save-widget-config', { method: 'POST', body: JSON.stringify({ action: 'create' }) })
          .then(function (r) { if (r.ok) applyWidget(r.body.config, { suggest: true }); });
      }
      applyWidget(cfg, { suggest: true });
    });
  }
  // Fill the Font family picker from the generated catalogue, grouped by category. Called before
  // every applyWidget so the stored value has an option to select — assigning select.value to a
  // family with no matching <option> silently selects NOTHING, which reads as the setting being lost.
  function populateFontPicker() {
    var sel = el('bs-font');
    if (!sel || sel.dataset.populated === '1') return;
    var catalogue = window.BlogFonts;
    if (!catalogue) return;   // generated file not loaded — leave the select alone rather than empty it
    catalogue.categories.forEach(function (category) {
      var fonts = catalogue.inCategory(category);
      if (!fonts.length) return;
      var group = document.createElement('optgroup');
      group.label = category;
      fonts.forEach(function (f) {
        var opt = document.createElement('option');
        opt.value = f.stack;
        opt.textContent = f.label;
        // Preview each family in its own face. Only meaningful once the sheet is loaded, which is
        // what previewFont() below arranges as soon as one is selected.
        opt.style.fontFamily = f.stack;
        group.appendChild(opt);
      });
      sel.appendChild(group);
    });
    sel.dataset.populated = '1';
  }

  // Load the chosen font into the STUDIO so the picker isn't a blind choice — the author sees the
  // face they are about to publish. One <link> per family, kept and reused: re-adding on every
  // change would leave a growing pile of stylesheets in the modal's host page.
  function previewFont(stack) {
    var url = window.BlogFonts && window.BlogFonts.urlFor(stack);
    if (!url || document.querySelector('link[data-bms-font="' + CSS.escape(url) + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.setAttribute('data-bms-font', url);
    document.head.appendChild(link);
  }

  // Put the chosen family on the DRAFT. previewFont only downloads the stylesheet; nothing ever
  // applied the face to the editor, so changing "Font family" moved a setting and changed nothing
  // the author could see — a picker of 53 names rendered in a font none of them was.
  function applyFontToEditor(stack) {
    previewFont(stack);
    if (state.editor && state.editor.setFontFamily) state.editor.setFontFamily(stack || '');
  }

  function applyWidget(cfg, opts) {
    var suggest = !!(opts && opts.suggest);
    renderSnippet(cfg.publicKey);
    // The hosted full-page index — what a Wix site's Blog menu item should link to.
    el('bs-index-url').textContent = location.origin + '/b/' + cfg.publicKey;
    populateFontPicker();
    var theme = cfg.theme || {};
    // ⚠️ An unset accent is NOT neutral. widget.js and the /b/:key/:slug permalink both fall back
    // to #ec4899 — Be More Swan's pink — so a workspace that never opened this panel was publishing
    // a blog on its OWN domain in our brand colour. When nothing has been chosen, the org's own
    // brand kit is the honest default, and it is WRITTEN BACK rather than only shown: a suggestion
    // sitting unsaved in the picker would leave the panel disagreeing with the live blog.
    // Only an untouched theme is seeded — a stored accent is a decision and is never overwritten.
    var seed = (!theme.accent && !theme.fontFamily) ? brandTheme() : null;
    if (seed) {
      theme = seed;
      // Best effort. A non-admin gets a 403 here (theming is owner/admin), and that is fine —
      // the picker still shows their brand, and saving is their admin's to do.
      api('save-widget-config', {
        method: 'POST',
        body: JSON.stringify({ action: 'update', theme: seed }),
      }).catch(function () {});
    }
    // The merge base for saveWidgetSettings — see the ⚠️ there. Held because the theme column is
    // replaced wholesale on write, so anything this panel cannot re-derive from its own inputs has
    // to be carried forward from what was last read.
    state.widgetTheme = theme;
    if (theme.accent) el('bs-accent').value = theme.accent;
    if (theme.fontFamily) { el('bs-font').value = theme.fontFamily; applyFontToEditor(theme.fontFamily); }
    el('bs-badge').checked = cfg.badgeEnabled !== false;
    el('bs-site-base').value = cfg.siteBaseUrl || (suggest ? (state.orgWebsite || '') : '');
    el('bs-site-path').value = cfg.sitePostPath || (suggest ? DEFAULT_SITE_POST_PATH : '');
    // Autosave is armed only once the panel is showing the org's own settings rather than the
    // markup's defaults. Before this the accent input reads #ec4899 — OUR pink — and the font
    // select is empty, and save-widget-config treats an empty fontFamily as "reset to default".
    // A save fired in that window would quietly overwrite a stored brand with placeholders.
    state.widgetReady = true;
  }

  // ── SEO metadata panel ─────────────────────────────────────────────────────────────────────────
  // Google truncates around 60 chars (title) / 155 (description); show a live count that turns amber
  // past those so the author can see when they overrun without a hard block.
  function refreshSeoCounts() {
    var t = el('bs-meta-title').value.length, d = el('bs-meta-desc').value.length;
    var tc = el('bs-meta-title-count'), dc = el('bs-meta-desc-count');
    tc.textContent = t + '/60'; tc.style.color = t > 60 ? '#b45309' : '';
    dc.textContent = d + '/155'; dc.style.color = d > 155 ? '#b45309' : '';
  }
  function populateSeo(post) {
    el('bs-meta-title').value = (post && post.metaTitle) || '';
    el('bs-meta-desc').value = (post && post.metaDescription) || '';
    el('bs-robots').value = (post && post.robots) || 'index,follow';
    el('bs-canonical').textContent = (post && post.canonicalUrl) || 'Set when the post is published.';
    refreshSeoCounts();
    syncSeoButton();
    setKeywords(post && post.tags);
    setStatus('bs-kw-status', '');
    loadKeywordSuggestions();
  }

  // ── Keywords (blog_posts.tags) ─────────────────────────────────────────────────────────────────
  // The same rules as the server (src/utils/blog-keywords.ts — tests/blog-keywords.test.ts keeps the
  // two in step): trimmed, lowercase, single-spaced, at most 40 characters, no duplicates, up to 3.
  var KW_MAX = 3, KW_LEN = 40;
  function cleanKeyword(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().replace(/^[#,;.\s]+|[,;.\s]+$/g, '').toLowerCase().slice(0, KW_LEN).trim();
  }
  function setKeywords(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (k) { k = cleanKeyword(k); if (k && out.indexOf(k) < 0 && out.length < KW_MAX) out.push(k); });
    state.keywords = out;
    renderKeywords();
  }
  function renderKeywords() {
    var list = el('bs-kw-list'); if (!list) return;
    var kws = state.keywords || [];
    list.innerHTML = kws.length
      ? kws.map(function (k) {
          return '<span class="bs-kw-chip">' + esc(k) + '<button type="button" data-kw-remove="' + esc(k) + '" aria-label="Remove keyword ' + esc(k) + '" title="Remove">\u00D7</button></span>';
        }).join('')
      : '<span class="bs-status">No keywords yet.</span>';
    var full = kws.length >= KW_MAX;
    el('bs-kw-count').textContent = kws.length + '/' + KW_MAX;
    // Full: the add box gives way to a sentence saying why, rather than sitting there greyed out.
    el('bs-kw-add').classList.toggle('bs-hidden', full);
    el('bs-kw-full').classList.toggle('bs-hidden', !full);
  }
  function saveKeywords(next, okMsg) {
    if (!state.postId) return;
    var id = state.postId, before = (state.keywords || []).slice();
    setKeywords(next);
    setStatus('bs-kw-status', 'Saving\u2026');
    api('save-blog-draft', { method: 'POST', body: JSON.stringify({ id: id, tags: state.keywords }) }).then(function (res) {
      if (state.postId !== id) return;
      if (!res.ok) { setKeywords(before); setStatus('bs-kw-status', (res.body && res.body.error) || 'Not saved \u2014 try again.'); return; }
      if (res.body && Array.isArray(res.body.tags)) setKeywords(res.body.tags);
      setStatus('bs-kw-status', okMsg || 'Saved');
    }).catch(function () { setKeywords(before); setStatus('bs-kw-status', 'Not saved \u2014 try again.'); });
  }
  function addKeywordFromInput() {
    var input = el('bs-kw-input');
    // A comma-separated paste adds each one.
    var adds = String(input.value || '').split(',').map(cleanKeyword).filter(Boolean);
    if (!adds.length) return;
    var kws = (state.keywords || []).slice(), skipped = 0;
    adds.forEach(function (k) {
      if (kws.indexOf(k) >= 0) return;
      if (kws.length >= KW_MAX) { skipped++; return; }
      kws.push(k);
    });
    input.value = '';
    if (kws.length === (state.keywords || []).length) {
      setStatus('bs-kw-status', skipped ? 'This article already has 3 keywords \u2014 remove one first.' : 'That keyword is already on this article.');
      return;
    }
    saveKeywords(kws, skipped ? 'Saved \u2014 only 3 fit, so ' + skipped + ' wasn\u2019t added.' : 'Saved');
  }
  // The blog's keywords as suggestions, so a new article reuses "retirement" rather than adding "retiring".
  function loadKeywordSuggestions() {
    var dl = el('bs-kw-suggest'); if (!dl) return;
    api('blog-keywords', { method: 'GET' }).then(function (res) {
      var rows = (res && res.ok && res.body && res.body.keywords) || [];
      dl.innerHTML = rows.map(function (r) { return '<option value="' + esc(r.keyword) + '"></option>'; }).join('');
    }).catch(function () {});
  }

  // Autopilot drafts now arrive WITH metadata (process-blog-jobs calls generateBlogSeo as soon as
  // the body is written), so for most posts this button is no longer the thing that produces SEO —
  // it is the thing that refreshes it after an edit. Label it for what it does, or it reads as an
  // unfinished step on a draft that is already complete.
  function syncSeoButton() {
    var btn = el('bs-generate-seo');
    if (!btn) return;
    var has = !!(el('bs-meta-title').value || '').trim() || !!(el('bs-meta-desc').value || '').trim();
    btn.textContent = has ? 'Regenerate SEO' : 'Generate SEO';
    btn.title = has
      ? 'Rewrite the search title, description and keywords from the current draft.'
      : 'Write a search title, description, web address and keywords from this draft.';
  }

  // ── Headline A/B test (US 5.2) ────────────────────────────────────────────────────────────────
  // What the feature actually does, in plain terms, because none of it was on screen: generate-hooks
  // writes three alternative H1 + opening-paragraph pairs to blog_posts.hook_variants and flips
  // ab_state to 'testing'. The embedded widget then serves ONE variant per visitor at random, sticky
  // in localStorage so that reader's dwell time and scroll depth are attributed to one version. Once
  // the variants total 200 impressions, the resolve-ab-tests cron scores them (60% engaged rate, 25%
  // dwell, 15% scroll), stamps winning_variant and flips ab_state to 'decided' — after which every
  // reader gets the winner.
  //
  // Until now the author saw a toast reading "3 hook variants ready" and nothing else: not the three
  // headlines, not that a test was running, not which one won. The work was real and entirely
  // invisible, which is indistinguishable from it not happening.
  function bsEscape(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hooksExplainer(state_, winner, isPublished) {
    if (state_ === 'decided' && winner) {
      return 'Version ' + bsEscape(winner) + ' won and is now the headline every reader sees. '
        + 'The others are kept for reference.';
    }
    if (!isPublished) {
      return 'These three openings are ready. The test starts when the post is published: readers '
        + 'each see one version at random, and the one that holds attention longest becomes the '
        + 'permanent headline.';
    }
    return 'Live test. Each reader sees one of these three at random — the same one on every visit, '
      + 'so their reading time counts for that version. After around 200 readers in total, whichever '
      + 'keeps people reading longest becomes the permanent headline. Only the headline and opening '
      + 'paragraph change; the rest of the post is identical.';
  }

  function renderHooks(post) {
    var panel = el('bs-hooks-panel');
    var list = el('bs-hooks-list');
    if (!panel || !list) return;
    var variants = (post && post.hookVariants) || [];
    if (!Array.isArray(variants) || !variants.length) {
      panel.classList.add('bs-hidden');
      list.innerHTML = '';
      return;
    }
    var abState = post.abState || 'testing';
    var winner = post.winningVariant || null;
    panel.classList.remove('bs-hidden');
    el('bs-hooks-explainer').innerHTML = hooksExplainer(abState, winner, post.status === 'published');
    list.innerHTML = variants.map(function (v) {
      var won = abState === 'decided' && winner && v.id === winner;
      return '<div class="bs-hook' + (won ? ' bs-hook-win' : '') + '">'
        + '<span class="bs-hook-tag">Version ' + bsEscape(v.id) + (won ? ' · winner' : '') + '</span>'
        + '<p class="bs-hook-h1">' + bsEscape(v.h1) + '</p>'
        + '<p class="bs-hook-intro">' + bsEscape(v.intro) + '</p>'
        + '</div>';
    }).join('');
  }

  // ── Feature / inline media (reuses content-assets + generate-ai-image + pexels-search) ─────────
  var mediaEls;
  // `defaultFeature` (FR#83): the blog's default feature image, sent by blog-media when the article has
  // no picture of its own. It is shown, faded, with a note saying where it comes from — and counts as a
  // feature image, so confirmFeatureImage() doesn't ask about one the article will in fact have.
  function renderFeature(feature, defaultFeature) {
    // Read by confirmFeatureImage() before Publish / Approve / Schedule. null until blog-media
    // answers: a failed load must not nag about an image the post may well have.
    var own = !!(feature && feature.url);
    var dflt = !own && !!(defaultFeature && defaultFeature.url);
    state.hasFeature = own || dflt;
    state.featureAssetId = own ? feature.assetId : null;
    var note = el('bs-feature-default-note'), makeDefault = el('bs-feature-make-default');
    if (note) {
      note.classList.toggle('bs-hidden', !dflt);
      note.innerHTML = dflt ? 'This is your blog\u2019s <strong>default feature image</strong> (Blog setup). Upload or choose a picture here to use a different one on this article.' : '';
    }
    // Changing the whole blog's default is owners' and admins' only (blog-settings-access.ts).
    if (makeDefault) makeDefault.classList.toggle('bs-hidden', !own || state.canManageBlogSettings === false);
    if (dflt) {
      mediaEls.preview.className = 'bs-feature-preview bs-feature-default';
      mediaEls.preview.innerHTML = '<img src="' + esc(defaultFeature.url) + '" alt="">';
      mediaEls.remove.classList.add('bs-hidden');
    } else if (own) {
      mediaEls.preview.className = 'bs-feature-preview';
      mediaEls.preview.innerHTML = '<img src="' + feature.url + '" alt="">';
      mediaEls.remove.classList.remove('bs-hidden');
    } else {
      mediaEls.preview.className = 'bs-feature-empty';
      // Say what the box is FOR. "No feature image yet." reported a state and offered no way out
      // of it, which is why the slot read as something the system fills, not something you can.
      mediaEls.preview.textContent = 'Drop an image here to make it the feature image.';
      mediaEls.remove.classList.add('bs-hidden');
    }
  }
  function loadFeature() {
    if (!state.postId) return;
    api('blog-media?blogPostId=' + state.postId, { method: 'GET' }).then(function (res) {
      if (!res.ok) return;
      state.canManageBlogSettings = res.body.canManageBlogSettings !== false;
      renderFeature(res.body.feature, res.body.defaultFeature);
      var map = {};
      (res.body.inline || []).forEach(function (m) { if (m.url) map[m.assetId] = m.url; });
      if (state.editor && state.editor.setAssetUrls) state.editor.setAssetUrls(map);
    });
  }
  // The picker deliberately STAYS open after a placement. A post takes several images, and closing
  // the grid on each one turned the second image into a fresh search.
  // Feature outcomes are said in BOTH sections: the author may be in the Feature image card
  // (issue #117 — its own Upload button) or up in Images & media pressing Feature on a tile.
  function setFeatureStatus(msg) { setStatus('bs-media-status', msg); setStatus('bs-feature-status', msg); }
  function featureAttached(res) {
    if (res.ok) {
      renderFeature(res.body.feature);
      setFeatureStatus(res.body.live ? 'Set as the feature image. ' + LIVE_DELAY
        : state.postStatus === 'published' ? 'Set as the feature image, but your live blog could not be updated just now. Click Publish now to update it.'
        : 'Set as the feature image.');
    }
    else setFeatureStatus((res.body && res.body.error) || 'Failed');
  }
  function attachFeature(assetId) {
    setFeatureStatus('Attaching…');
    api('blog-media', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId, action: 'attach', role: 'feature', assetId: assetId }) })
      .then(featureAttached);
  }
  function attachFeatureCandidate(candidate) {
    setFeatureStatus('Attaching…');
    api('blog-media', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId, action: 'attach', role: 'feature', pexelsCandidate: candidate }) })
      .then(featureAttached);
  }
  // Attach media as inline body media, then insert a block for it. `body` is { assetId } or
  // { pexelsCandidate }. Inline attach appends, so the new asset is the last inline[] item.
  //
  // The server's inline[] carries the asset's real assetType, so we hand that to insertMedia rather
  // than assuming an image: a video needs a `:::media{type=video}` directive, and inserting it as
  // `![](asset://N)` is exactly the bug that made attached videos render as nothing.
  // Attach to the inline role and RESOLVE to an insertMedia descriptor — without inserting it.
  // Split out of attachInline because a drop needs the assetId in hand before anything is written
  // to the Markdown (plan §4.3.3), and it places the media at the dropped gap, not at the caret.
  // Resolves null on failure; every caller treats that as "write nothing".
  function attachInlineAsset(body) {
    if (!state.postId) return Promise.resolve(null);
    return api('blog-media', { method: 'POST', body: JSON.stringify(Object.assign({ blogPostId: state.postId, action: 'attach', role: 'inline' }, body)) })
      .then(function (res) {
        if (!res.ok) { setStatus('bs-media-status', (res.body && res.body.error) || 'Failed'); return null; }
        var inline = (res.body && res.body.inline) || [];
        var item = body.assetId != null
          ? (inline.filter(function (m) { return m.assetId === body.assetId; })[0] || inline[inline.length - 1])
          : inline[inline.length - 1];
        if (!item) return null;
        return { assetId: item.assetId, url: item.url, alt: item.name || '', type: item.assetType || 'image' };
      });
  }

  function attachInline(body) {
    if (!state.postId || !state.editor) return;
    setStatus('bs-media-status', 'Adding…');
    attachInlineAsset(body).then(function (media) {
      if (!media) return;
      var blockId = state.editor.insertMedia(media);
      // Show where it landed. An insert anchored to the last-touched block can easily be off
      // screen, and an image you can't see is an image you assume didn't arrive.
      if (blockId && state.editor.revealBlock) state.editor.revealBlock(blockId);
      setStatus('bs-media-status', 'Added to your post.');
    });
  }

  // The editor's drop hook: turn whatever was dropped into an ATTACHED asset and hand back the
  // descriptor(s). The editor owns placement — this owns only "how does this become an assetId".
  function onEditorDropMedia(payload) {
    if (!state.postId) return Promise.resolve(null);

    if (payload.kind === 'files') {
      // Mirrors content-upload-url's ALLOWED_MIME_TYPES families; anything else has no assetType we
      // can file it under, so reject it here rather than upload something the body can't render.
      var files = payload.files.filter(function (f) { return /^(image|video|audio)\//.test(f.type || ''); });
      if (!files.length) {
        setStatus('bs-media-status', 'Only images, videos and audio can be dropped into a post.');
        return Promise.resolve(null);
      }
      setStatus('bs-media-status', 'Uploading…');
      return Promise.all(files.map(function (f) {
        return uploadContentAsset(f)
          .then(function (asset) { return attachInlineAsset({ assetId: asset.id }); })
          .catch(function (err) { setStatus('bs-media-status', err.message || 'Upload failed.'); return null; });
      })).then(function (list) {
        var ok = list.filter(Boolean);
        setStatus('bs-media-status', ok.length ? '' : 'Nothing could be added.');
        return ok;
      });
    }

    var d = payload.data || {};
    setStatus('bs-media-status', 'Adding…');
    return attachInlineAsset(d.pexelsCandidate ? { pexelsCandidate: d.pexelsCandidate } : { assetId: d.assetId })
      .then(function (media) { setStatus('bs-media-status', media ? '' : 'Failed'); return media; });
  }

  // Make a picker tile draggable into the body. The payload carries only what identifies the item;
  // onEditorDropMedia attaches it and the editor places it. Uses the editor's own exported MIME so
  // the two can't drift — a mismatched string would present as "dragging just does nothing".
  function makeTileDraggable(tile, payload) {
    // EVERY tile is draggable, whichever source produced it. The gate used to be
    // `state.mediaTarget !== 'inline'`, which made the tiles under the FEATURE row's buttons
    // silently inert — two near-identical button rows, only the smaller inline one draggable, and
    // no feedback on the wrong one. That reads as "dragging is broken", not "wrong button".
    // The mode flag is gone entirely now: a tile carries its own destinations.
    tile.draggable = true;
    tile.addEventListener('dragstart', function (e) {
      e.dataTransfer.setData(window.MarkdownEditor.MEDIA_MIME, JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'copy';
    });
  }

  // The hero. Split out of the old routeMedia(), which decided the destination from a mode flag
  // set by whichever of the two duplicate button rows had been pressed — the thing that forced the
  // author to choose a destination before they could see the media.
  function routeFeature(body) {
    if (body.pexelsCandidate) return attachFeatureCandidate(body.pexelsCandidate);
    return attachFeature(body.assetId);
  }
  // A picker/editor drag payload → the body blog-media wants. Both sources use the same shape.
  function attachBodyFor(d) {
    return (d && d.pexelsCandidate) ? { pexelsCandidate: d.pexelsCandidate } : { assetId: d && d.assetId };
  }
  // content_assets.assetType is the thing that decides how the body renders the media, so derive it
  // from the file rather than assuming 'image' — an mp4 filed as an image renders as a broken <img>.
  function assetTypeOf(mimeType) {
    var m = String(mimeType || '');
    if (/^video\//.test(m)) return 'video';
    if (/^audio\//.test(m)) return 'audio';
    return 'image';
  }

  // Upload a new file straight into the content library, then attach it (issue #184 — the Blog
  // Writer's media picker needs its own upload entry point now that My Content isn't a nav item).
  function uploadContentAsset(file) {
    return fetch('/.netlify/functions/content-upload-url', {
      credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, mimeType: file.type, fileSize: file.size }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error((res.body && res.body.error) || 'Could not get an upload URL.');
        var uploadUrl = res.body.uploadUrl, storageKey = res.body.storageKey, storageUrl = res.body.storageUrl, mock = res.body.mock;
        var putPromise = mock ? Promise.resolve() : fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
          .then(function (r) { if (!r.ok) throw new Error('Upload failed.'); });
        return putPromise.then(function () {
          return api('content-assets', { method: 'POST', body: JSON.stringify({
            name: file.name, assetType: assetTypeOf(file.type), mimeType: file.type,
            fileSize: file.size, storageKey: storageKey, storageUrl: storageUrl,
          }) });
        });
      })
      .then(function (res) {
        if (!res.ok) throw new Error((res.body && res.body.error) || 'Could not save the upload.');
        if (res.body.rejected) throw new Error((res.body.asset && res.body.asset.rejectionReason) || 'That image was flagged and could not be used.');
        return res.body.asset;
      });
  }
  function handleUploadInput(e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || !state.postId) return;
    mediaEls.picker.classList.add('bs-hidden');
    setStatus('bs-media-status', 'Uploading…');
    uploadContentAsset(file).then(function (asset) {
      // Show it rather than place it. Where an upload belongs is a decision the author can only
      // really make once they can see it, and it is the same decision as for anything else in the
      // grid — so it gets the same tile with the same two actions.
      openLibrary({ only: [asset.id] });
      setStatus('bs-media-status', 'Uploaded — click it to add it to your post, or press Feature.');
    }).catch(function (err) {
      setStatus('bs-media-status', err.message || 'Upload failed. Please try again.');
    });
  }

  // Canva imports land in content_assets like any other source, so once the picker reports back
  // there is nothing Canva-specific left to do — the import shows up as a tile exactly as the
  // Library, Upload, stock and AI paths do. assetType 'image' keeps video designs out: a feature
  // or inline image can't be an mp4.
  function openCanva() {
    if (!state.postId || !window.CanvaBrowser) return;
    mediaEls.picker.classList.add('bs-hidden');
    mediaEls.aiForm.classList.add('bs-hidden');
    mediaEls.pexelsForm.classList.add('bs-hidden');
    window.CanvaBrowser.open({
      assetType: 'image',
      multiple: false,
      onImported: function (assetIds) {
        if (!assetIds || !assetIds.length) return;
        // A multi-page design yields several assets; show them all and let the author place the
        // one they want rather than stuffing every page into the post.
        openLibrary({ only: assetIds });
        setStatus('bs-media-status', 'Imported from Canva — click to add it to your post, or press Feature.');
      },
    });
  }
  // ── The picker: one grid, one tile shape, two destinations per tile ───────────────────────────
  // Every source (Library, Upload, Canva, stock search, AI generation) now ends here rather than
  // dropping its result straight into a destination the author chose beforehand. An `item` is:
  //   { type, url, name, title, body }  where `body` is the blog-media attach body.
  function mediaNodeFor(item) {
    var isVideo = item.type === 'video';
    var isAudio = item.type === 'audio';
    // A <video> with preload=metadata shows its first frame, which is a usable thumbnail —
    // content_assets has no separate poster to fall back on. Audio has no frame at all, so it gets
    // a labelled tile; a real <audio> here would be a player the author has to avoid clicking.
    var node = document.createElement(isAudio ? 'div' : (isVideo ? 'video' : 'img'));
    if (isAudio) {
      node.className = 'bs-media-audio';
      node.textContent = '\u266A ' + (item.name || 'Audio');
    } else {
      node.src = item.url;
      if (isVideo) { node.preload = 'metadata'; node.muted = true; }
      else { node.alt = item.name || ''; }
    }
    return node;
  }

  // `featureOnly` (issue #117) draws into the Feature image card's own grid: images only, and a
  // click sets the feature image — the author already said where it goes by choosing from there.
  function renderTiles(items, emptyMessage, featureOnly) {
    var picker = featureOnly ? el('bs-hero-picker') : mediaEls.picker;
    picker.classList.remove('bs-hidden');
    picker.innerHTML = '';
    if (featureOnly) items = items.filter(function (it) { return (it.type || 'image') === 'image'; });
    if (!items.length) {
      picker.innerHTML = '<div class="bs-media-empty">' + (emptyMessage || 'Nothing to show.') + '</div>';
      return;
    }
    items.forEach(function (item) {
      var tile = document.createElement('div');
      tile.className = 'bs-tile';
      var node = mediaNodeFor(item);
      if (featureOnly) {
        node.title = (item.name ? item.name + ' \u2014 ' : '') + 'Click to make this the feature image';
        // A post has ONE feature image, so the grid closes on the pick (the body picker stays open).
        node.addEventListener('click', function () { picker.classList.add('bs-hidden'); routeFeature(item.body); });
        tile.appendChild(node);
        picker.appendChild(tile);
        return;
      }
      node.title = (item.title || item.name || '') + (item.title || item.name ? ' \u2014 ' : '') + 'Click to add to your post';
      node.addEventListener('click', function () { attachInline(item.body); });
      makeTileDraggable(node, Object.assign({ source: item.source || 'library', type: item.type || 'image' }, item.body));
      tile.appendChild(node);
      // The hero must be an image — blog-media refuses any other assetType for the feature role,
      // so offering "Feature" on a video would be offering an action that always fails.
      if ((item.type || 'image') === 'image') {
        var feature = document.createElement('button');
        feature.type = 'button';
        feature.className = 'bs-tile-feature';
        feature.textContent = 'Feature';
        feature.title = 'Use this as the feature image';
        feature.addEventListener('click', function (e) {
          e.stopPropagation();          // the tile's own click adds to the post — not both
          routeFeature(item.body);
        });
        tile.appendChild(feature);
      }
      mediaEls.picker.appendChild(tile);
    });
  }

  // `opts.only` narrows the grid to specific asset ids — how a fresh upload, Canva import or saved
  // AI image is presented: the same tile with the same two actions, rather than a silent insert
  // into a destination that was chosen before the author had seen the image.
  function openLibrary(opts) {
    if (!state.postId) return;
    var only = (opts && opts.only) || null;
    var featureOnly = !!(opts && opts.featureOnly);
    var picker = featureOnly ? el('bs-hero-picker') : mediaEls.picker;
    if (!featureOnly) {
      mediaEls.aiForm.classList.add('bs-hidden');
      mediaEls.pexelsForm.classList.add('bs-hidden');
    }
    picker.classList.remove('bs-hidden');
    picker.innerHTML = '<div class="bs-media-empty">Loading\u2026</div>';
    api('content-assets', { method: 'GET' }).then(function (res) {
      if (!res.ok) { picker.innerHTML = '<div class="bs-media-empty">Could not load library.</div>'; return; }
      var groups = res.body.assets || {};
      var all = [].concat(groups.pending || [], groups.scheduled || [], groups.posted || []);
      var items = all.filter(function (a) {
        if (!(a.storageUrl || a.externalUrl)) return false;
        if (only && only.indexOf(a.id) < 0) return false;
        return a.assetType === 'image' || a.assetType === 'video' || a.assetType === 'audio';
      }).map(function (a) {
        return {
          type: a.assetType || 'image', url: a.storageUrl || a.externalUrl,
          name: a.name || '', title: a.name || '', body: { assetId: a.id },
        };
      });
      renderTiles(items, only
        ? 'That upload is still processing \u2014 open Library in a moment to place it.'
        : featureOnly ? 'No images in your library yet \u2014 upload one, or find one in Images &amp; media.'
        : 'No images, videos or audio in your library yet.', featureOnly);
    });
  }

  // ── AI image generation: resolve the capability BEFORE offering it ───────────────────────────
  // Generating images is an admin-managed capability of an assistant TYPE (assistant_features), so
  // an org can have an active Blog Writer and still not be allowed to generate. My Content already
  // preflights this on modal-open and hides its AI tab (_mcLoadCapabilities / _mcApplyTabVisibility
  // in my-content.js); the Studio offered a live-looking button either way, and the author found
  // out from generate-ai-image's raw 403 sentence after writing a prompt.
  //
  // The button is DISABLED rather than removed: unlike My Content's tab strip, this row is the
  // author's map of where images come from, and a source that silently isn't there reads as a bug.
  var AI_UNAVAILABLE = 'None of your assistants can generate images \u2014 use Library, Upload, '
    + 'Canva or stock search instead, or ask an admin to enable AI image generation.';

  function loadMediaCapabilities() {
    return api('get-ai-credit-balance', { method: 'GET' })
      .then(function (res) { state.canImage = !!(res.ok && res.body && res.body.canImage); })
      // Failed lookup means "not offered", never "offered": generate-ai-image is the real gate,
      // and a hopeful button here would only move the 403 later.
      .catch(function () { state.canImage = false; })
      .then(applyMediaCapabilities);
  }

  function applyMediaCapabilities() {
    var can = !!state.canImage;
    var btn = el('bs-media-ai');
    if (btn) {
      btn.disabled = !can;                     // .bs-btn:disabled already dims it and kills the cursor
      if (can) btn.removeAttribute('title'); else btn.setAttribute('title', AI_UNAVAILABLE);
    }
    var note = el('bs-ai-unavailable');
    if (note) {
      note.textContent = can ? '' : AI_UNAVAILABLE;
      note.classList.toggle('bs-hidden', can);
    }
    // A capability lost mid-session must not leave a live prompt box open behind the explanation.
    if (!can && mediaEls && mediaEls.aiForm) mediaEls.aiForm.classList.add('bs-hidden');
  }

  function openAiForm() {
    // A disabled button fires no click, so this only catches a programmatic call — but the panel
    // must never be reachable when the server would refuse the generate.
    if (!state.canImage) { setStatus('bs-media-status', AI_UNAVAILABLE); return; }
    mediaEls.picker.classList.add('bs-hidden');
    mediaEls.pexelsForm.classList.add('bs-hidden');
    mediaEls.autoForm.classList.add('bs-hidden');
    mediaEls.aiForm.classList.remove('bs-hidden');
    mediaEls.aiPrompt.focus();
  }
  function openPexelsForm() {
    mediaEls.picker.classList.add('bs-hidden');
    mediaEls.aiForm.classList.add('bs-hidden');
    mediaEls.autoForm.classList.add('bs-hidden');
    mediaEls.pexelsForm.classList.remove('bs-hidden');
    if (!mediaEls.pexelsQuery.value.trim()) mediaEls.pexelsQuery.value = (el('bs-title').value || '').trim();
    mediaEls.pexelsQuery.focus();
  }

  function localToISO(v) {
    if (!v) return null;
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  // Push what's on screen to the server before any action that validates the *stored* body.
  // Typing autosaves on a debounce and neither mount() nor setMarkdown() persists at all, so a body
  // the author can plainly see (notes carried in by "Improve draft", or a sentence typed a moment
  // ago) may not have landed yet. publish-blog and schedule-blog both reject on the stored
  // bodyMarkdown, which surfaced as "Cannot publish an empty post." over visible text.
  // publish-blog / schedule-blog both refuse an empty body. Catch it here so the author gets a
  // useful nudge instead of the server's "Cannot publish an empty post." after a round trip.
  function blockedAsEmpty() {
    if (state.editor && state.editor.getMarkdown().trim()) return false;
    setBanner('bs-action-status', 'This draft is empty — write something before publishing.', 'error');
    return true;
  }

  // No feature image? Ask once, before the post is committed to going out. It is a nudge, never a
  // gate: the reader's site shows a placeholder plate instead (widget.js / blog-seo.ts), so
  // "Continue without one" is a real answer. "Add one" opens the Feature image section and stops.
  // Resolves true to carry on, false to stop.
  function confirmFeatureImage() {
    if (state.hasFeature !== false || typeof window.choiceModal !== 'function') return Promise.resolve(true);
    return window.choiceModal(
      'Posts with a feature image look far better on your blog and in The Swan Index, and when they are shared. '
        + 'Without one, readers see a plain placeholder instead.',
      [
        { value: 'add', label: 'Add a feature image', description: 'Upload or choose one in the Feature image section.' },
        { value: 'skip', label: 'Continue without one', description: 'A placeholder is shown in its place.' },
      ],
      { title: 'This post has no feature image', cancelLabel: 'Cancel' },
    ).then(function (choice) {
      if (choice === 'add') {
        var sec = document.querySelector('[data-bs-sec="feature"]');
        if (sec) { sec.open = true; sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      }
      return choice === 'skip';
    });
  }

  function flushDraft() {
    if (!state.postId || !state.editor) return Promise.resolve();
    return api('save-blog-draft', { method: 'POST', body: JSON.stringify({
      id: state.postId,
      title: el('bs-title').value,
      bodyMarkdown: state.editor.getMarkdown(),
    }) }).catch(function () { /* the action below reports its own failure */ });
  }

  // Syndication connectors + push now live in the assistant Connections tab (integrations.js): posts
  // auto-publish to every connected blog on publish. No per-post syndication UI here any more.

  // ── Where this post gets published (per-post syndication targets) ──────────────────────────────
  // Connecting a blog in the assistant's Connections tab opted it in permanently: every published
  // post went to every connected platform, with nothing on screen saying so and no way to hold one
  // post back. The choice is stored as the reserved `selected` key inside blog_posts.destinations
  // and honoured by syndicatePublishedPost().
  //
  // ABSENT (not empty) means "everything connected" — that is what posts written before this panel
  // existed carry, and it is the behaviour they were published under. So the first time a post is
  // opened here, every connected destination is ticked; unticking one is a real, saved decision.
  function selectedDestinations(post) {
    var d = (post && post.destinations) || {};
    return Array.isArray(d.selected) ? d.selected.map(String) : null;
  }

  function saveDistribution() {
    if (!state.postId) return;
    var boxes = el('bs-dist-list').querySelectorAll('input[type="checkbox"]');
    var chosen = Array.prototype.filter.call(boxes, function (b) { return b.checked; })
      .map(function (b) { return b.value; });
    setStatus('bs-dist-status', 'Saving…');
    api('save-blog-draft', { method: 'POST', body: JSON.stringify({ id: state.postId, distribution: chosen }) })
      .then(function (res) {
        setStatus('bs-dist-status', res.ok
          ? (chosen.length ? 'Saved — also publishing to ' + chosen.length + ' other platform'
              + (chosen.length === 1 ? '.' : 's.') : 'Saved — your blog only.')
          : ((res.body && res.body.error) || 'Could not save that choice.'));
      });
  }

  // When does anything on this panel actually happen? Nothing here is sent on save, on schedule, or
  // on approval — syndicatePublishedPost runs inside publishBlogPost and nowhere else. A scheduled
  // post therefore has an untouched set of destinations for as long as it stays scheduled, which is
  // invisible unless the panel says so.
  function distributionTiming(post) {
    var status = (post && post.status) || '';
    if (status === 'published') {
      // Past tense on purpose. After publication the ticks are a record of where it went, and a
      // platform connected since then needs the re-push button lower down — it is not retroactive.
      return 'This post is live — these are where it was sent when it published. '
        + 'Connected something since? Use “Send to connected platforms” below to send it there too.';
    }
    var when = post && post.publishDate ? new Date(post.publishDate) : null;
    var dated = when && !isNaN(when) && when.getTime() > Date.now()
      ? ' when it publishes on ' + when.toLocaleString('en-GB', {
          weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        })
      : ' when it publishes';
    return 'Nothing has been sent anywhere yet — this happens' + dated + '.';
  }

  // What this destination does with the post, in one line under its name.
  //
  // The FIRST-PARTY destination (The Swan Index) used to fall through to the generic draft line —
  // "sent as a draft for you to release over there" — which is wrong in the part that matters: the
  // author cannot release it. It is submitted to the magazine's EDITORS as `pending` and appears
  // when one of them approves it. That is also why a published post can be absent from the Index
  // for days with nothing wrong, which is worth saying before it happens rather than after.
  //
  // Worded without naming the publication: the label directly above this line already does, and a
  // note that repeats it reads as boilerplate.
  function destinationNote(d) {
    // A social destination receives a short lead-in and a link, not the article — saying
    // "published live" there would promise the reader gets the whole post over there.
    if (d.social) return 'Shared to your feed as a short lead-in linking back to this post.';
    if (d.firstParty) {
      return d.publishMode === 'live'
        ? 'Goes straight onto the magazine when this post publishes.'
        : 'Submitted to the editors for review when this post publishes — it appears on the '
          + 'magazine once one of them approves it.';
    }
    return d.publishMode === 'live'
      ? 'Published live as soon as this post goes out.'
      : 'Sent as a draft for you to release over there.';
  }

  function loadDistribution(post) {
    var list = el('bs-dist-list');
    if (!list) return;
    list.innerHTML = '';
    var whenEl = el('bs-dist-when');
    if (whenEl) whenEl.textContent = distributionTiming(post);
    setStatus('bs-dist-status', 'Checking connected platforms…');
    var selected = selectedDestinations(post);
    api('connect-blog-destination', { method: 'GET' }).then(function (res) {
      // The Swan Index is not a per-post choice (it ignores this list at publish — see
      // syndicate.ts), so it is not offered as a box to untick here either.
      var connected = ((res.ok && res.body.destinations) || []).filter(function (d) { return d.connected && !d.firstParty; });
      if (!connected.length) {
        // Names only what the Connections tab can actually offer today — see
        // WITHHELD_BLOG_DESTINATIONS. Listing a platform here that has no card there sends the
        // author looking for a button that is not on the screen.
        setStatus('bs-dist-status', 'No other platforms connected yet. Connect LinkedIn in Assistant Settings \u25b8 Connections '
          + 'on your assistant\u2019s page and it\u2019ll appear here.');
        return;
      }
      connected.forEach(function (d) {
        var label = document.createElement('label');
        label.className = 'bs-dest';
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.value = d.id;
        box.checked = selected === null || selected.indexOf(d.id) >= 0;
        box.addEventListener('change', saveDistribution);
        var text = document.createElement('span');
        text.className = 'bs-dest-name';
        // Say which way it lands over there. "draft" vs "live" is the difference between a post
        // appearing on someone's public blog and waiting for them there.
        text.innerHTML = bsEscape(d.label + (d.accountLabel ? ' \u00b7 ' + d.accountLabel : ''))
          + '<span class="bs-dest-note">' + bsEscape(destinationNote(d)) + '</span>';
        label.appendChild(box);
        label.appendChild(text);
        list.appendChild(label);
      });
      setStatus('bs-dist-status', selected === null
        ? 'All connected platforms are selected. Untick any you want to skip for this post.'
        : '');
    }).catch(function () { setStatus('bs-dist-status', 'Could not check connected platforms.'); });
  }

  // ── Search Console (US 5.1 content-decay loop) — connect status ────────────────────────────────
  /** Google Trends for the tracked terms (search-trends-view.js), whether or not Search Console is connected. */
  function loadSearchTrends() {
    var box = el('bs-trends');
    if (!box || !window.SearchTrendsView) return;
    window.SearchTrendsView.mount(box, { mode: 'blog' });
  }

  function loadSearchConsole() {
    var statusEl = el('bs-gsc-status');
    if (!statusEl) return;
    loadSearchTrends();
    statusEl.textContent = 'Checking…';
    el('bs-gsc-connect').classList.add('bs-hidden');
    el('bs-gsc-disconnect').classList.add('bs-hidden');
    api('oauth-integrations?action=status', { method: 'GET' }).then(function (res) {
      var p = res.ok && res.body.providers ? res.body.providers.searchconsole : null;
      if (p && p.connected) {
        statusEl.textContent = 'Connected' + (p.accountName ? ' · ' + p.accountName : '');
        el('bs-gsc-disconnect').classList.remove('bs-hidden');
        loadSearchQueries();
      } else {
        statusEl.textContent = 'Not connected.';
        el('bs-gsc-connect').classList.remove('bs-hidden');
        var q = el('bs-gsc-queries');
        if (q) { q.classList.add('bs-hidden'); q.innerHTML = ''; }
      }
    }).catch(function () { statusEl.textContent = 'Could not check status.'; });
  }

  // ── "Searches that found you" (docs/google-trends-plan.md Phase 1b) ─────────────────────────────
  // The daily Search Console ingest stores the top searches that showed the workspace's own site;
  // this lists them. Ten first, the rest behind "Show more". Counts are this site's, not national volumes.
  var SEARCH_QUERIES_FIRST = 10;
  function loadSearchQueries() {
    var box = el('bs-gsc-queries');
    if (!box) return;
    box.classList.remove('bs-hidden');
    box.innerHTML = '<div class="bs-gscq-title">Searches that found you</div><div class="bs-status">Loading&hellip;</div>';
    api('get-search-queries?limit=25', { method: 'GET' }).then(function (res) {
      if (!res.ok) { box.innerHTML = '<div class="bs-gscq-title">Searches that found you</div><div class="bs-status">Could not load your searches.</div>'; return; }
      renderSearchQueries(box, res.body || {}, false);
    }).catch(function () { box.innerHTML = '<div class="bs-gscq-title">Searches that found you</div><div class="bs-status">Could not load your searches.</div>'; });
  }

  function renderSearchQueries(box, snap, showAll) {
    var list = Array.isArray(snap.queries) ? snap.queries : [];
    var head = '<div class="bs-gscq-title">Searches that found you</div>';
    if (!list.length) {
      box.innerHTML = head + '<div class="bs-status">Nothing yet. Your list appears within a day of connecting, once Google has searches for your site to report. '
        + 'If it stays empty, check that your website address in Business Information matches the site in your Search Console.</div>';
      return;
    }
    var when = snap.windowStart && snap.windowEnd ? fmtShortDate(snap.windowStart) + ' to ' + fmtShortDate(snap.windowEnd) : 'the last 28 days';
    var shown = showAll ? list : list.slice(0, SEARCH_QUERIES_FIRST);
    var rows = shown.map(function (q) {
      return '<tr><td class="bs-gscq-q">' + esc(q.query) + '</td>'
        + '<td class="bs-gscq-n">' + esc(Number(q.impressions || 0).toLocaleString()) + '</td>'
        + '<td class="bs-gscq-n">' + esc(Number(q.clicks || 0).toLocaleString()) + '</td>'
        + '<td class="bs-gscq-n">' + (q.position == null ? '&ndash;' : esc(Number(q.position).toFixed(1))) + '</td></tr>';
    }).join('');
    box.innerHTML = head
      + '<div class="bs-status">What people typed into Google before your site appeared, ' + esc(when) + '. Your ' + esc(window.RoleLabels ? window.RoleLabels.get('blog_writer') : 'Blog Writing Assistant') + ' uses these when choosing topics.</div>'
      + '<table class="bs-gscq-table"><thead><tr><th scope="col">Search</th><th scope="col" class="bs-gscq-n" title="Times your site appeared in results">Seen</th>'
      + '<th scope="col" class="bs-gscq-n" title="Times someone clicked through to your site">Clicks</th><th scope="col" class="bs-gscq-n" title="Average position in Google results (1 = top)">Position</th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table>'
      + (list.length > SEARCH_QUERIES_FIRST
        ? '<button type="button" class="bs-linkbtn" id="bs-gscq-more" style="margin-top:6px;">' + (showAll ? 'Show fewer' : 'Show all ' + list.length) + '</button>'
        : '');
    var more = el('bs-gscq-more');
    if (more) more.addEventListener('click', function () { renderSearchQueries(box, snap, !showAll); });
  }

  function fmtShortDate(iso) {
    var d = new Date(String(iso) + 'T00:00:00Z');
    return isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  // ── Wire all events once, after markup injection ───────────────────────────────────────────────
  function wireEvents() {
    // Breadcrumbs (page mode) — delegated, bound once; renderCrumbs only writes them.
    el('bs-crumbs').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-bs-crumb]');
      if (!b) return;
      var act = b.getAttribute('data-bs-crumb');
      closeBlogStudio();
      if (act === 'assistants' && typeof window.loadView === 'function') window.loadView('assistants');
    });
    el('bs-close').addEventListener('click', closeBlogStudio);
    el('bms-blog-backdrop').addEventListener('mousedown', function (e) {
      if (e.target === el('bms-blog-backdrop')) closeBlogStudio();  // click the dimmed area to dismiss
    });
    document.addEventListener('keydown', function (e) {
      // Esc dismisses, unless the chat modal opened on top of us — it owns the key then.
      if (e.key !== 'Escape' || !el('bms-blog-backdrop').classList.contains('bs-open')) return;
      var chat = document.getElementById('chat-modal');
      if (chat && !chat.classList.contains('hidden')) return;
      closeBlogStudio();
    });

    el('bs-title').addEventListener('blur', function () {
      if (!state.postId) return;
      state.contentChanged = true;   // the title is what the card in the list is labelled with
      api('save-blog-draft', { method: 'POST', body: JSON.stringify({ id: state.postId, title: this.value }) });
    });

    el('bs-swan-improve').addEventListener('click', askSwanImprove);
    el('bs-chat-toggle').addEventListener('click', toggleChat);
    el('bs-select').addEventListener('click', function () { setSelecting(!state.selecting); });
    el('bs-editor').addEventListener('click', onEditorSelect, true);
    el('bs-editor').addEventListener('mousedown', function (e) { if (state.selecting && e.target.closest && e.target.closest('.bmsme-block')) { e.preventDefault(); e.stopPropagation(); } }, true);

    // Inline AI draft: reveal the topic form, draft into the editor, or cancel.
    el('bs-ai-draft').addEventListener('click', function () {
      var form = el('bs-ai-draft-form');
      var showing = !form.classList.contains('bs-hidden');
      form.classList.toggle('bs-hidden', showing);
      if (!showing) { setStatus('bs-ai-draft-status', ''); el('bs-ai-topic').focus(); }
    });
    el('bs-ai-draft-go').addEventListener('click', runAiDraft);
    el('bs-resize-shorter').addEventListener('click', function () { runResize('shorter'); });
    el('bs-resize-longer').addEventListener('click', function () { runResize('longer'); });
    el('bs-ai-draft-cancel').addEventListener('click', function () { el('bs-ai-draft-form').classList.add('bs-hidden'); });

    // Publish now. The slowest action in the Studio — it re-renders the payload, stamps provenance
    // and awaits syndication to every connected destination — so it runs behind the wait cursor and
    // a disabled button row rather than leaving the author staring at a click that appears to have
    // done nothing.
    //
    // On success the modal CLOSES and hands the host the Published column to open: the post has left
    // every state this screen can still act on, so keeping it up (as it used to, with a green banner
    // and a live Unpublish button) invited the author to undo the thing they had just asked for. The
    // toast carries the confirmation the banner used to.
    //
    // Publishing goes live on the owner's site and every connected platform at once, with no second
    // look, so it asks — like Archive and Unpublish — after the feature-image nudge.
    el('bs-publish').addEventListener('click', async function () {
      if (!state.postId || blockedAsEmpty()) return;
      if (!(await confirmFeatureImage())) return;
      if (!(await window.confirmModal(
        'It goes live on your blog straight away, and is sent to any other platforms you have connected.',
        { title: 'Publish this post now?', confirmLabel: 'Yes, publish now', cancelLabel: 'Not yet', tone: 'golive' },
      ))) return;
      setBanner('bs-action-status', 'Publishing…');
      setBusy(true);
      flushDraft().then(function () {
        return api('publish-blog', { method: 'POST', body: JSON.stringify({ id: state.postId }) });
      }).then(function (res) {
        setBusy(false);
        if (!res.ok) {
          setBanner('bs-action-status', (res.body && res.body.error) || 'Could not publish — please try again.', 'error');
          return;
        }
        var slug = (res.body.post && res.body.post.slug) || '';
        var sent = res.body.syndication || [];
        var failed = syndicationFailures(sent);
        // Refresh the list underneath either way — the post IS published, so the counts behind have
        // moved whether or not every destination took it.
        notifyChanged({ focusStatus: 'posted' });
        if (failed.length) {
          // A destination that refused is not a transient thing to flash in a toast on a screen the
          // author is being navigated away from: the post is live on their own site and NOT where
          // they expected it. Stay put and name what happened, with the server's own reason.
          setBanner('bs-action-status', 'Published to your site ✓ — but ' + failed.map(function (d) {
            return d.label + ' (' + (d.error || 'not connected') + ')';
          }).join('; '), 'error');
          el('bs-unschedule').classList.add('bs-hidden');
          el('bs-unpublish').classList.remove('bs-hidden');
          el('bs-repush').classList.remove('bs-hidden');   // retry the leg that failed, without republishing
          return;
        }
        closeBlogStudio();
        window.showToast && window.showToast(sent.length
          ? 'Published ✓ — also sent to ' + syndicationNames(sent) + '.'
          : 'Published ✓ — on your own site only. No other platforms are connected.');
      }).catch(function () {
        setBusy(false);
        setBanner('bs-action-status', 'Could not publish — please try again.', 'error');
      });
    });

    // Reveal / hide the manual date-time picker ("Pick a time myself").
    el('bs-pick-time').addEventListener('click', function () {
      el('bs-schedule-picker').classList.remove('bs-hidden');
      el('bs-schedule-at').focus();
    });
    el('bs-schedule-back').addEventListener('click', function () {
      el('bs-schedule-picker').classList.add('bs-hidden');
    });

    // The decision bar presses the real buttons. Pick a time and Reject open a form that lives in
    // "Approve & publish", so that section opens and comes into view first.
    function openPublishSection() {
      var sec = document.querySelector('[data-bs-sec="publish"]');
      if (sec) { sec.open = true; sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }
    el('bs-setup-link').addEventListener('click', function () {
      var aid = state.assistantId;
      closeBlogStudio();
      // On this assistant's own page it is a sub tab of Blogs. Opened from anywhere else, the studio shows it.
      if (document.getElementById('detail-rq-col-setup') && window._rqOpenBlogSetup && Number(window._currentAssistantId) === Number(aid)) {
        if (window._activateMainTab) window._activateMainTab('review-queue');
        window._rqOpenBlogSetup();
        return;
      }
      openBlogStudio({ mode: 'setup', assistantId: aid });
    });
    el('bs-decide-approve').addEventListener('click', function () { el('bs-approve').click(); });
    el('bs-next').addEventListener('click', function () {
      var id = state.nextPostId;
      if (!id) return;
      var aid = state.assistantId;
      closeBlogStudio();
      openBlogStudio({ assistantId: aid, postId: id, intent: 'review' });
    });
    el('bs-approved-done').addEventListener('click', function () { el('bs-approved').classList.add('bs-hidden'); });
    el('bs-decide-time').addEventListener('click', function () { openPublishSection(); el('bs-pick-time').click(); });
    el('bs-decide-reject').addEventListener('click', function () { openPublishSection(); el('bs-reject').click(); });

    // Archive — drafts only; blog-posts DELETE refuses a published post. That endpoint no longer
    // destroys the row (it sets status='archived'), so this must not warn about permanence.
    // The submit button says what will happen: "Reject and redraft", or without a replacement when the
    // box is unticked (or hidden, for a slot already in the past).
    el('bs-reject-redraft').addEventListener('change', _bsSyncRejectLabel);
    el('bs-discard').addEventListener('click', async function () {
      if (!state.postId) return;
      // window.confirm() is the browser's own grey box: wrong typeface, wrong buttons, and it names
      // the site rather than the product. Every other dialog in the app goes through /dialogs.js.
      if (!(await window.confirmModal(
        // "Remove", the product's word for "no, and nothing to learn" (2026-10-23) — Reject and
        // redraft is the other one. The draft is kept, so it must not promise permanence.
        'Nothing is learned from it and no replacement is written. The draft is kept — you can find it again under Archived and bring it back.',
        { title: 'Remove this draft?', confirmLabel: 'Yes, remove it', cancelLabel: 'Keep editing' },
      ))) return;
      setBanner('bs-action-status', 'Archiving…');
      setBusy(true);
      api('blog-posts?id=' + encodeURIComponent(state.postId), { method: 'DELETE' }).then(function (res) {
        setBusy(false);
        if (res.ok) { notifyChanged(); closeBlogStudio(); }
        else setBanner('bs-action-status', (res.body && res.body.error) || 'Could not archive this draft.', 'error');
      });
    });

    // ── Reject, say why, and the assistant learns (reject-blog-post.ts) ──────────────────────
    el('bs-reject').addEventListener('click', function () {
      el('bs-schedule-picker').classList.add('bs-hidden');
      el('bs-reject-name').textContent = assistantName() || 'your assistant';
      el('bs-reject-form').classList.remove('bs-hidden');
      el('bs-reject-reason').focus();
    });
    el('bs-reject-cancel').addEventListener('click', function () {
      el('bs-reject-form').classList.add('bs-hidden');
      setBanner('bs-action-status', '');
    });
    el('bs-reject-reason').addEventListener('input', function () { setBanner('bs-action-status', ''); });
    el('bs-reject-go').addEventListener('click', function () {
      if (!state.postId) return;
      var reason = el('bs-reject-reason').value.trim();
      if (!reason) {
        setBanner('bs-action-status', 'Say what is wrong with this draft first \u2014 that is what ' + (assistantName() || 'your assistant') + ' learns from.', 'error');
        el('bs-reject-reason').focus();
        return;
      }
      var name = assistantName() || 'Your assistant';
      setBanner('bs-action-status', 'Rejecting\u2026');
      // Busy: a second click with "Write a replacement" ticked would queue a second redraft.
      setBusy(true);
      api('reject-blog-post', { method: 'POST', body: JSON.stringify({
        id: state.postId,
        feedbackText: reason,
        applyAsRule: el('bs-reject-rule').checked,
        redraft: el('bs-reject-redraft').checked && !el('bs-reject-redraft-row').classList.contains('bs-hidden'),
      }) }).then(function (res) {
        setBusy(false);
        if (!res.ok) { setBanner('bs-action-status', (res.body && res.body.error) || 'Could not reject this draft.', 'error'); return; }
        var msg = 'Draft rejected.'
          + (res.body.ruleId ? ' ' + name + ' will remember your feedback.' : '')
          + (res.body.redraftQueued ? ' A replacement is being written for this slot.' : '');
        if (window.showToast) window.showToast(msg, { icon: '\u2713' });
        notifyChanged();
        closeBlogStudio();
      });
    });

    // Search Console connect / disconnect for the content-decay loop.
    // Fix pipeline #66: Connect went straight into the OAuth redirect with no assistant, so every outcome
    // landed on the workspace-wide integrations page. Search Console has its row on the assistant's
    // Connections tab (Assistant Settings, down the right), so on that assistant's page open it there.
    // Anywhere else (the standalone page, the Calendar) start the connect WITH the assistant, so the
    // callback returns to that assistant's Connections tab (oauth-integrations.ts, state.assistantId).
    el('bs-gsc-connect').addEventListener('click', function () {
      var aid = state.assistantId;
      var onThisAssistant = aid != null && typeof window._openBriefDrawer === 'function'
        && Number(window._currentAssistantId) === Number(aid);
      if (onThisAssistant) {
        if (!setupTab.host) closeBlogStudio();   // the Blog setup TAB stays; the modal steps aside
        window._openBriefDrawer('platforms');
        return;
      }
      window.location.href = '/.netlify/functions/oauth-integrations?provider=searchconsole&action=connect'
        + (aid != null ? '&assistantId=' + encodeURIComponent(aid) : '');
    });
    el('bs-gsc-disconnect').addEventListener('click', function () {
      api('oauth-integrations?provider=searchconsole&action=disconnect', { method: 'POST' }).then(function () { loadSearchConsole(); });
    });

    // Approve & schedule — the assistant picks the next free cadence slot (no manual date).
    el('bs-approve').addEventListener('click', async function () {
      if (!state.postId || blockedAsEmpty()) return;
      if (!(await confirmFeatureImage())) return;
      setBanner('bs-action-status', 'Scheduling…');
      setBusy(true);
      flushDraft().then(function () {
        return api('schedule-blog', { method: 'POST', body: JSON.stringify({ id: state.postId, action: 'approve' }) });
      }).then(function (res) {
        setBusy(false);
        if (res.ok && res.body.post) {
          setBanner('bs-action-status', 'Approved — scheduled for ' + new Date(res.body.post.publishDate).toLocaleString());
          el('bs-unschedule').classList.remove('bs-hidden');
          syncDecideBar(res.body.post);
          notifyChanged();   // leaves Review for Scheduled — both counts move
          showApproved(res.body.post);
        } else setBanner('bs-action-status', (res.body && res.body.error) || 'Could not schedule this post.', 'error');
      });
    });

    el('bs-schedule').addEventListener('click', async function () {
      if (!state.postId || blockedAsEmpty()) return;
      var iso = localToISO(el('bs-schedule-at').value);
      if (!iso) { setBanner('bs-action-status', 'Pick a date & time.', 'error'); return; }
      if (!(await confirmFeatureImage())) return;
      setBanner('bs-action-status', 'Scheduling…');
      setBusy(true);
      flushDraft().then(function () {
        return api('schedule-blog', { method: 'POST', body: JSON.stringify({ id: state.postId, publishDate: iso }) });
      }).then(function (res) {
        setBusy(false);
        if (res.ok) {
          setBanner('bs-action-status', 'Scheduled for ' + new Date(res.body.post.publishDate).toLocaleString());
          el('bs-schedule-picker').classList.add('bs-hidden');
          el('bs-unschedule').classList.remove('bs-hidden');
          syncDecideBar(res.body.post);
          notifyChanged();   // manual date — same lifecycle move as approve
        } else setBanner('bs-action-status', (res.body && res.body.error) || 'Could not schedule this post.', 'error');
      });
    });
    el('bs-unschedule').addEventListener('click', function () {
      if (!state.postId) return;
      setBusy(true);
      api('schedule-blog', { method: 'POST', body: JSON.stringify({ id: state.postId, action: 'unschedule' }) }).then(function (res) {
        setBusy(false);
        if (res.ok) {
          setBanner('bs-action-status', 'Schedule cleared — back to draft.');
          el('bs-unschedule').classList.add('bs-hidden');
          notifyChanged();   // Scheduled → Review: two counts move, same as approve/schedule
        } else setBanner('bs-action-status', (res.body && res.body.error) || 'Could not clear the schedule.', 'error');
      });
    });

    // Unpublish — takes the post off the org's own site only. Syndicated copies stay live (no
    // adapter can retract them), so name the ones that do in the confirm AND in the result banner.
    // Re-push to the connected blogs, without republishing. Idempotent server-side (each
    // destination is edited through its stored externalId), so this is safe to press twice — and it
    // is the only way to syndicate a post to a destination connected AFTER the post went live.
    el('bs-repush').addEventListener('click', function () {
      if (!state.postId) return;
      setBanner('bs-action-status', 'Sending…');
      setBusy(true);
      api('publish-blog-destinations', { method: 'POST', body: JSON.stringify({ postId: state.postId }) })
        .then(function (res) {
          setBusy(false);
          if (!res.ok) {
            setBanner('bs-action-status', (res.body && res.body.error) || 'Could not send this post.', 'error');
            return;
          }
          var sent = res.body.syndication || [];
          var failed = syndicationFailures(sent);
          if (failed.length) {
            setBanner('bs-action-status', failed.map(function (d) {
              return d.label + ': ' + (d.error || 'not connected');
            }).join('; '), 'error');
          } else if (!sent.length) {
            setBanner('bs-action-status', 'No other platforms are connected — add one in Assistant Settings \u25b8 Connections on your '
              + 'assistant\u2019s page first.', 'error');
          } else {
            setBanner('bs-action-status', 'Sent to ' + syndicationNames(sent) + '.');
          }
        })
        .catch(function () { setBusy(false); setBanner('bs-action-status', 'Could not send this post.', 'error'); });
    });

    // FR#80 "Make a video of this article": the Video Producer plans a storyboard from this article (free); the owner
    // checks it on its Videos tab before anything is made. A second press opens the video the first one started.
    el('bs-make-video').addEventListener('click', function () {
      if (!state.postId || state.videoBusy) return;
      var postId = state.postId;
      state.videoBusy = true;
      el('bs-make-video').disabled = true;
      setBanner('bs-action-status', 'Starting the video\u2026');
      api('video-projects', { method: 'POST', body: JSON.stringify({ action: 'from_blog', blogPostId: postId }) }).then(function (res) {
        state.videoBusy = false;
        el('bs-make-video').disabled = false;
        if (!res.ok) { setBanner('bs-action-status', (res.body && (res.body.message || res.body.error)) || 'Could not start the video.', 'error'); return; }
        var d = res.body || {};
        var name = d.assistantName || 'Your Video Producer';
        setBanner('bs-action-status', d.created
          ? name + ' is planning a video of this article \u2014 about a minute. You check the storyboard before anything is made or any task is used.'
          : 'There is already a video of this article.');
        var go = document.createElement('button');
        go.type = 'button';
        go.className = 'bs-btn bs-btn-ghost';
        go.style.marginLeft = '8px';
        go.textContent = 'Open the Videos tab';
        go.addEventListener('click', function () {
          closeBlogStudio();
          window._assistantDetailInitialTab = 'videos';
          if (typeof window.routeToAssistantDetail === 'function') window.routeToAssistantDetail(String(Number(d.assistantId)));
        });
        var banner = el('bs-action-status');
        if (banner && Number(d.assistantId) > 0) banner.appendChild(go);
      });
    });

    el('bs-unpublish').addEventListener('click', async function () {
      if (!state.postId) return;
      if (!(await window.confirmModal(
        'It goes back to a draft — the URL and its content are kept, so you can publish it again later.'
        + '<br><br>Copies on other platforms stay live.',
        { title: 'Take this post off your site?', confirmLabel: 'Yes, unpublish', cancelLabel: 'Leave it live' },
      ))) return;
      setBanner('bs-action-status', 'Unpublishing…');
      setBusy(true);
      api('unpublish-blog', { method: 'POST', body: JSON.stringify({ id: state.postId }) }).then(function (res) {
        setBusy(false);
        if (!res.ok) {
          setBanner('bs-action-status', (res.body && res.body.error) || 'Could not unpublish this post.', 'error');
          return;
        }
        var live = (res.body.stillLive || []).map(function (d) { return d.target; });
        setBanner('bs-action-status', live.length
          ? 'Off your site — back to draft. Still live on ' + live.join(', ') + ' — remove there separately.'
          : 'Off your site — back to draft.');
        el('bs-unpublish').classList.add('bs-hidden');
    el('bs-repush').classList.add('bs-hidden');
        syncVideoButton(null);
        notifyChanged();   // Published → Review: same lifecycle move, same stale counts without it
      });
    });

    el('bs-generate-hooks').addEventListener('click', function () {
      if (!state.postId) return;
      setBanner('bs-action-status', 'Writing three headlines\u2026');
      api('generate-hooks', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId }) }).then(function (res) {
        if (!res.ok) { setBanner('bs-action-status', (res.body && res.body.error) || 'Could not write the headlines.', 'error'); return; }
        // generate-hooks returns the variants but not the post, and it has just set ab_state to
        // 'testing' server-side — so hand renderHooks that state rather than re-reading the row.
        renderHooks({ hookVariants: res.body.hookVariants, abState: 'testing', winningVariant: null, status: state.postStatus });
        setBanner('bs-action-status', 'Three headlines ready \u2014 see "Headline test" below.');
        var panel = el('bs-hooks-panel');
        if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
    el('bs-generate-seo').addEventListener('click', function () {
      if (!state.postId) return;
      setBanner('bs-action-status', 'Generating SEO…');
      api('generate-seo', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId }) }).then(function (res) {
        if (!res.ok) { setBanner('bs-action-status', (res.body && res.body.error) || 'Could not generate SEO.', 'error'); return; }
        var slugPart = res.body.urlSlug ? ('/' + res.body.urlSlug + ' · ') : '';
        var kwN = (res.body.tags || []).length;
        setBanner('bs-action-status', 'SEO ready — ' + slugPart + kwN + (kwN === 1 ? ' keyword' : ' keywords'));
        // The SEO step rewrites the keywords too — show the new ones so they can be changed straight away.
        if (Array.isArray(res.body.tags)) { setKeywords(res.body.tags); setStatus('bs-kw-status', 'New keywords suggested \u2014 change them if they don\u2019t fit.'); }
        // Surface the freshly generated meta in the editable panel so the author can tweak it.
        if (res.body.metaTitle) el('bs-meta-title').value = res.body.metaTitle;
        if (res.body.metaDescription) el('bs-meta-desc').value = res.body.metaDescription;
        refreshSeoCounts();
        // After the fields are populated, never before — the label is derived from their values.
        syncSeoButton();
      });
    });

    // ── Copy-to-clipboard for the embed snippet / feed URL ────────────────────────────────────
    // navigator.clipboard needs a secure context; it is absent over plain http and rejects when the
    // document is not focused. Falling back to execCommand('copy') via a throwaway textarea keeps
    // the button working there instead of failing silently, which is the whole point of adding it.
    function copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
      }
      return new Promise(function (resolve, reject) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        ok ? resolve() : reject(new Error('copy failed'));
      });
    }

    // srcId's text is the source of truth, so the button can never copy something stale — it reads
    // whatever renderSnippet() last wrote. Guarded on both elements: the RSS pair may not exist.
    function wireCopy(btnId, srcId) {
      var btn = document.getElementById(btnId), src = document.getElementById(srcId);
      if (!btn || !src) return;
      btn.addEventListener('click', function () {
        var text = src.textContent || '';
        // Before a widget exists the box holds placeholder prose, not a snippet. Copying that would
        // hand the user something broken to paste into their site.
        if (!/wgt_/.test(text)) { btn.textContent = 'Not ready yet'; }
        else { copyText(text).then(function () { btn.textContent = 'Copied'; })
                             .catch(function () { btn.textContent = 'Press Ctrl+C'; }); }
        setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
      });
    }
    wireCopy('bs-snippet-copy', 'bs-snippet');
    wireCopy('bs-rss-copy', 'bs-rss');
    wireCopy('bs-index-copy', 'bs-index-url');

    // Preview as soon as a family is picked — otherwise the author is choosing from a list of
    // names rendered in a font they cannot see.
    el('bs-font').addEventListener('change', function () { applyFontToEditor(el('bs-font').value); });

    // ── Widget settings — debounced autosave, mirroring the body and SEO contract ────────────────
    //
    // This panel was the one thing in the Studio kept behind a Save button, and the reason was
    // real: save-widget-config validates both site fields and answers a half-typed address with a
    // 400, so sending every keystroke would throw "must be a full http(s) URL" at someone who is
    // still typing it. That reason survives as the HOLD-BACK rule rather than as a button — a
    // field is sent only once it is something the server will accept, and until then it says so
    // beneath itself. Silence there would be the worst of both: a URL typed halfway, abandoned,
    // and never persisted, with nothing on screen admitting it.
    //
    // '' is a decision, not an in-progress value: it clears the field server-side, so it sends.
    function siteBaseState() {
      var v = el('bs-site-base').value.trim();
      if (!v) return { send: true, value: '' };
      return /^https?:\/\/[^\s/]+/i.test(v) ? { send: true, value: v } : { send: false, value: null };
    }
    function sitePathState() {
      var v = el('bs-site-path').value.trim();
      if (!v) return { send: true, value: '' };
      return (v.charAt(0) === '/' && v.indexOf('{slug}') >= 0)
        ? { send: true, value: v } : { send: false, value: null };
    }
    function toggleHint(id, show) {
      var e = el(id);
      if (e) e.classList.toggle('bs-hidden', !show);
    }

    var widgetTimer = null;
    function saveWidgetSettings() {
      clearTimeout(widgetTimer);
      widgetTimer = null;
      if (!state.widgetReady) return Promise.resolve();
      var base = siteBaseState(), path = sitePathState();
      toggleHint('bs-site-base-hint', !base.send);
      toggleHint('bs-site-path-hint', !path.send);

      // ⚠️ `theme` is ONE json column and save-widget-config REPLACES it wholesale
      // (`updates.theme = checked.theme`). The omit-don't-blank rule used on the site fields below
      // is therefore exactly wrong here: inside the theme, an omitted key is a DELETED key. Every
      // value the panel is not changing has to be re-sent, which is what state.widgetTheme — the
      // last config applyWidget painted from, refreshed from each save's response — is for.
      //
      // The picker reads '' whenever the stored stack has no matching <option>, which happens two
      // ways and they need opposite answers:
      //   • the catalogue never loaded (platform-constants.js missing) — the stored face is fine,
      //     carry it forward, or changing the accent silently strips the author's typeface;
      //   • the family was RETIRED from src/config/blog-fonts.ts — findBlogFont refuses it, so
      //     re-sending it 400s the WHOLE save and the accent the author just picked is refused
      //     along with it, from a panel whose picker cannot show them the offending value either.
      // BlogFonts.get() is the difference: it recognises a stack the catalogue still offers.
      var stored = state.widgetTheme || {};
      var catalogue = window.BlogFonts;
      var stack = el('bs-font').value;
      if (!stack && stored.fontFamily) {
        stack = (!catalogue || catalogue.get(stored.fontFamily)) ? stored.fontFamily : '';
      }
      var payload = {
        action: 'update',
        // fontUrl travels WITH the stack. widget.js and the /b/:key/:slug permalink both need the
        // stylesheet, and neither carries the catalogue. The server derives its own from
        // fontFamily and ignores this — it is sent so the two stay visibly in step.
        theme: {
          accent: el('bs-accent').value,
          fontUrl: (catalogue && catalogue.urlFor(stack)) || null,
        },
        badgeEnabled: el('bs-badge').checked,
      };
      // Still guarded: '' is a RESET to the default stack server-side, so a workspace that has
      // genuinely never chosen a face must send nothing rather than record a choice nobody made.
      if (stack) payload.theme.fontFamily = stack;
      // Omitted, not blanked — and here it really does preserve, because these are TOP-LEVEL keys
      // and the update branch only assigns the ones present in the body.
      if (base.send) payload.siteBaseUrl = base.value;
      if (path.send) payload.sitePostPath = path.value;

      setStatus('bs-widget-status', 'Saving\u2026');
      return api('save-widget-config', { method: 'POST', body: JSON.stringify(payload) })
        .then(function (res) {
          // Deliberately NOT applyWidget(): it repaints the inputs from the stored config, which
          // would yank a half-typed URL out from under the person still typing it.
          if (!res.ok) { setStatus('bs-widget-status', (res.body && res.body.error) || 'Not saved'); return; }
          // Keep the merge base honest: the server normalises what it stored (accent lower-cased,
          // fontUrl derived), and the NEXT save re-sends this theme's untouched keys.
          if (res.body && res.body.config) state.widgetTheme = res.body.config.theme || {};
          setStatus('bs-widget-status', (base.send && path.send) ? 'Saved' : 'Saved \u2014 one field is still waiting');
        })
        .catch(function () { setStatus('bs-widget-status', 'Not saved'); });
    }

    // Only USER edits schedule a save. applyWidget assigns .value directly and that fires neither
    // `input` nor `change`, so painting the panel on open — including the site-URL suggestions,
    // which are still suggestions and not decisions — never writes anything by itself.
    function widgetChanged() {
      if (!state.widgetReady) return;
      clearTimeout(widgetTimer);
      widgetTimer = setTimeout(saveWidgetSettings, 900);
    }
    // `input` on the colour picker fires continuously while the swatch is dragged; the debounce is
    // what keeps that from becoming a request per frame.
    el('bs-accent').addEventListener('input', widgetChanged);
    el('bs-font').addEventListener('change', widgetChanged);
    el('bs-badge').addEventListener('change', widgetChanged);
    el('bs-site-base').addEventListener('input', widgetChanged);
    el('bs-site-path').addEventListener('input', widgetChanged);
    // Leaving a field is the author saying they are done with it — don't sit on the debounce.
    el('bs-site-base').addEventListener('blur', function () { if (widgetTimer) saveWidgetSettings(); });
    el('bs-site-path').addEventListener('blur', function () { if (widgetTimer) saveWidgetSettings(); });

    // Closing the modal inside the debounce window must not drop the edit. Exposed on `state`
    // because closeBlogStudio lives outside this closure.
    state.flushWidgetSettings = function () { if (widgetTimer) saveWidgetSettings(); };

    // ── SEO metadata overrides (US 1.3) — debounced autosave, mirrors the body autosave contract ──
    function saveSeo() {
      if (!state.postId) return;
      setStatus('bs-seo-status', 'Saving…');
      api('save-blog-draft', { method: 'POST', body: JSON.stringify({
        id: state.postId,
        metaTitle: el('bs-meta-title').value,
        metaDescription: el('bs-meta-desc').value,
        robots: el('bs-robots').value,
      }) }).then(function (res) {
        setStatus('bs-seo-status', res.ok ? 'Saved' : ((res.body && res.body.error) || 'Not saved'));
      });
    }
    var seoTimer;
    function seoChanged() {
      refreshSeoCounts();
      clearTimeout(seoTimer);
      seoTimer = setTimeout(saveSeo, 900);
    }
    el('bs-meta-title').addEventListener('input', seoChanged);
    el('bs-meta-desc').addEventListener('input', seoChanged);
    el('bs-robots').addEventListener('change', saveSeo);

    // ── Keywords — saved the moment one is added or removed ─────────────────────────────────────
    el('bs-kw-add-btn').addEventListener('click', addKeywordFromInput);
    el('bs-kw-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addKeywordFromInput(); }
    });
    el('bs-kw-list').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-kw-remove]') : null;
      if (!b) return;
      var k = b.getAttribute('data-kw-remove');
      saveKeywords((state.keywords || []).filter(function (x) { return x !== k; }), 'Removed \u201C' + k + '\u201D');
      // The add box is back now there's room — put the cursor there.
      setTimeout(function () { var i = el('bs-kw-input'); if (i && !el('bs-kw-add').classList.contains('bs-hidden')) i.focus(); }, 0);
    });
    el('bs-kwm-body').addEventListener('click', onKeywordManagerClick);
    el('bs-kw-setup-link').addEventListener('click', function () {
      state.openKeywordsSetup = true;
      el('bs-setup-link').click();
    });

    mediaEls = {
      preview: el('bs-feature-preview'), drop: el('bs-feature-drop'), remove: el('bs-feature-remove'),
      library: el('bs-media-library'), upload: el('bs-media-upload'), uploadInput: el('bs-media-upload-input'),
      pexels: el('bs-media-pexels'), ai: el('bs-media-ai'), canva: el('bs-media-canva'),
      aiForm: el('bs-ai-form'), aiPrompt: el('bs-ai-prompt'), aiGo: el('bs-ai-go'),
      auto: el('bs-media-auto'), autoForm: el('bs-auto-form'), autoPrompt: el('bs-auto-prompt'), autoGo: el('bs-auto-go'),
      pexelsForm: el('bs-pexels-form'), pexelsQuery: el('bs-pexels-query'), pexelsGo: el('bs-pexels-go'),
      picker: el('bs-media-picker'),
      cols2: el('bs-cols-2'), cols3: el('bs-cols-3'),
    };

    mediaEls.remove.addEventListener('click', function () {
      if (!state.postId) return;
      setFeatureStatus('Removing…');
      api('blog-media', { method: 'POST', body: JSON.stringify({ blogPostId: state.postId, action: 'detach', role: 'feature' }) })
        .then(function (res) {
          if (res.ok) {
            renderFeature(res.body.feature, res.body.defaultFeature);
            setFeatureStatus(res.body.defaultFeature ? 'Feature image removed \u2014 your blog\u2019s default feature image is used instead.' : 'Feature image removed.');
          }
          else setFeatureStatus((res.body && res.body.error) || 'Could not remove it.');
        });
    });

    // ── The feature slot as a drop target ────────────────────────────────────────────────────────
    // The body was already the only place anything could be dropped, which is what made the hero
    // feel like a box the system owns. It now accepts the same picker payloads as the editor, plus
    // files straight off the desktop.
    function featureDragKind(dt) {
      if (!dt) return null;
      var types = Array.prototype.slice.call(dt.types || []);
      if (types.indexOf(window.MarkdownEditor.MEDIA_MIME) >= 0) return 'media';
      if (types.indexOf('Files') >= 0) return 'files';
      return null;
    }
    mediaEls.drop.addEventListener('dragover', function (e) {
      if (!state.postId || !featureDragKind(e.dataTransfer)) return;
      e.preventDefault();                       // required, or the browser refuses to fire `drop`
      e.dataTransfer.dropEffect = 'copy';
      mediaEls.drop.classList.add('bs-drop-hot');
    });
    mediaEls.drop.addEventListener('dragleave', function (e) {
      // Only when the pointer has actually left the box — dragleave also fires crossing into a child.
      if (!mediaEls.drop.contains(e.relatedTarget)) mediaEls.drop.classList.remove('bs-drop-hot');
    });
    mediaEls.drop.addEventListener('drop', function (e) {
      var kind = featureDragKind(e.dataTransfer);
      if (!state.postId || !kind) return;
      e.preventDefault();
      mediaEls.drop.classList.remove('bs-drop-hot');
      if (kind === 'media') {
        var payload;
        try { payload = JSON.parse(e.dataTransfer.getData(window.MarkdownEditor.MEDIA_MIME)); }
        catch (_) { return; }                   // malformed — never guess at what was dropped
        // The hero is images-only. Say so rather than letting blog-media reject it downstream.
        if (payload && payload.type && payload.type !== 'image') {
          setFeatureStatus('The feature image has to be an image — video and audio go in the post body.');
          return;
        }
        routeFeature(attachBodyFor(payload));
        return;
      }
      var file = (e.dataTransfer.files || [])[0];
      if (!file) return;
      if (!/^image\//.test(file.type || '')) {
        setFeatureStatus('The feature image has to be an image.');
        return;
      }
      setFeatureStatus('Uploading…');
      uploadContentAsset(file)
        .then(function (asset) { routeFeature({ assetId: asset.id }); })
        .catch(function (err) { setFeatureStatus(err.message || 'Upload failed. Please try again.'); });
    });

    // ── Feature image card's own controls (issue #117) ──────────────────────────────────────────
    // Upload goes straight to the hero — the author already said where it belongs by pressing it
    // here — through the same path as a file dropped on the box. "Choose" draws the library grid
    // (openLibrary) inside this card, images only, where a click sets the feature image. It stays
    // here: the sections are an accordion, so opening Images & media would close this card.
    el('bs-hero-upload').addEventListener('click', function () { el('bs-hero-upload-input').click(); });
    el('bs-hero-upload-input').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file || !state.postId) return;
      if (!/^image\//.test(file.type || '')) { setFeatureStatus('The feature image has to be an image.'); return; }
      setFeatureStatus('Uploading…');
      uploadContentAsset(file)
        .then(function (asset) { routeFeature({ assetId: asset.id }); })
        .catch(function (err) { setFeatureStatus(err.message || 'Upload failed. Please try again.'); });
    });
    el('bs-hero-choose').addEventListener('click', function () {
      openLibrary({ featureOnly: true });
      setStatus('bs-feature-status', 'Click the picture you want as the feature image.');
    });
    // FR#83: this article's picture becomes the blog's default feature image.
    el('bs-feature-make-default').addEventListener('click', function () {
      if (!state.featureAssetId) return;
      saveDefaultPicture(state.featureAssetId, 'bs-feature-status');
    });

    // ── Blog setup ▸ Default feature image (FR#83) ─────────────────────────────────────────────────
    el('bs-dfp-upload').addEventListener('click', function () { el('bs-dfp-upload-input').click(); });
    el('bs-dfp-upload-input').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (!/^image\//.test(file.type || '')) { setStatus('bs-dfp-status', 'The default feature image has to be a picture.'); return; }
      setStatus('bs-dfp-status', 'Uploading\u2026');
      uploadContentAsset(file)
        .then(function (asset) { saveDefaultPicture(asset.id, 'bs-dfp-status'); })
        .catch(function (err) { setStatus('bs-dfp-status', err.message || 'Upload failed. Please try again.'); });
    });
    el('bs-dfp-choose').addEventListener('click', openDefaultPicker);
    el('bs-dfp-clear').addEventListener('click', function () { saveDefaultPicture(null, 'bs-dfp-status'); });

    // A column layout is body structure, not media, so it doesn't go through the picker — it goes
    // straight into the draft, after whichever block the author last touched, and the editor
    // scrolls it into view and flashes it so "nothing happened" is never the reading.
    function insertColumns(n) {
      if (!state.editor) return;
      state.editor.insertColumns(n);
      setStatus('bs-media-status', n + '-column row added. Drag a paragraph or image into a column '
        + 'using the \u22EE\u22EE handle on its left.');
    }
    mediaEls.cols2.addEventListener('click', function () { insertColumns(2); });
    mediaEls.cols3.addEventListener('click', function () { insertColumns(3); });
    mediaEls.library.addEventListener('click', function () { openLibrary(); });
    mediaEls.ai.addEventListener('click', openAiForm);
    mediaEls.auto.addEventListener('click', function () {
      mediaEls.picker.classList.add('bs-hidden');
      mediaEls.aiForm.classList.add('bs-hidden');
      mediaEls.pexelsForm.classList.add('bs-hidden');
      mediaEls.autoForm.classList.remove('bs-hidden');
      // AI is only offered where the workspace can generate (applyMediaCapabilities' preflight).
      var aiOpt = document.querySelector('input[name="bs-auto-source"][value="ai"]');
      if (aiOpt) { aiOpt.disabled = !state.canImage; if (!state.canImage) aiOpt.checked = false; }
      var stockOpt = document.querySelector('input[name="bs-auto-source"][value="stock"]');
      if (stockOpt && !state.canImage) stockOpt.checked = true;
      mediaEls.autoPrompt.focus();
    });
    mediaEls.autoGo.addEventListener('click', function () {
      var picked = document.querySelector('input[name="bs-auto-source"]:checked');
      runAddPictures(mediaEls.autoPrompt.value.trim(), picked && picked.value === 'ai' ? 'ai' : 'stock');
    });
    mediaEls.pexels.addEventListener('click', openPexelsForm);
    mediaEls.canva.addEventListener('click', openCanva);
    mediaEls.upload.addEventListener('click', function () { mediaEls.uploadInput.click(); });
    mediaEls.uploadInput.addEventListener('change', handleUploadInput);

    // AI generation is a two-stage flow of its own: the variations are not assets yet, so they get
    // a bare grid, and only the CHOSEN one becomes an asset — which then appears as an ordinary
    // tile with the ordinary two actions.
    mediaEls.aiGo.addEventListener('click', function () {
      // Blank is allowed: the server reads the article and decides (generate-ai-image.ts,
      // blogPostImageRequest). It used to do nothing at all until something was typed.
      var prompt = mediaEls.aiPrompt.value.trim();
      if (!state.postId) return;
      setStatus('bs-media-status', 'Generating…');
      mediaEls.picker.classList.remove('bs-hidden');
      mediaEls.picker.innerHTML = '<div class="bs-media-empty">Generating…</div>';
      // Blank reads the SAVED article, so save what is on screen first.
      (prompt ? Promise.resolve() : flushDraft())
        .then(function () { return api('generate-ai-image', { method: 'POST', body: JSON.stringify({ assistantId: state.assistantId || undefined, prompt: prompt, blogPostId: state.postId, aspectRatio: '16:9' }) }); })
        .then(function (res) {
          if (!res.ok) {
            mediaEls.picker.innerHTML = '';
            mediaEls.picker.classList.add('bs-hidden');
            // The capability went away since this modal opened (or the tab predates the preflight).
            // Retire the control and explain, rather than printing the server's raw sentence.
            if (res.body && res.body.code === 'feature_unavailable') {
              state.canImage = false;
              applyMediaCapabilities();
              setStatus('bs-media-status', AI_UNAVAILABLE);
              return;
            }
            // 402 carries the machine code 'insufficient_credits' in `error` — showing that verbatim
            // is the same fault in a different branch. Wording mirrors my-content.html's warning.
            if (res.body && res.body.error === 'insufficient_credits') {
              setStatus('bs-media-status', res.body.unit === 'tasks'
                ? 'Your monthly tasks are used up \u2014 they reset on the 1st. Upgrade your plan for more.'
                : 'You don\u2019t have enough credits to generate an image. Upgrade your plan for more.');
              return;
            }
            setStatus('bs-media-status', (res.body && res.body.error) || 'Generation failed');
            return;
          }
          // Picture first, words second: words the prompt asked to see on the picture are drawn on
          // when the chosen one is saved (generate-ai-image.ts), spelt exactly — the AI can't.
          var words = (res.body.words || []).filter(Boolean);
          setStatus('bs-media-status', words.length
            ? 'Pick a variation — your words (“' + words.join('”, “') + '”) are added to the one you pick, spelt exactly.'
            : 'Pick a variation');
          var jobId = res.body.jobId;
          mediaEls.picker.innerHTML = '';
          var allImages = res.body.images || [];
          allImages.forEach(function (im, at) {
            var img = document.createElement('img');
            img.src = im.url;
            img.title = 'Keep this variation';
            img.addEventListener('click', function () {
              setStatus('bs-media-status', 'Saving…');
              api('generate-ai-image', { method: 'POST', body: JSON.stringify({ action: 'select', jobId: jobId, index: im.index }) })
                .then(function (sel) {
                  if (!sel.ok || !sel.body.assetId) {
                    setStatus('bs-media-status', (sel.body && sel.body.error) || 'Could not save image');
                    return;
                  }
                  // The variation URL is already in hand, so the tile can be built without a
                  // library round-trip — no waiting to find out where the image can go.
                  renderTiles([{ type: 'image', url: sel.body.url || im.url, name: prompt, title: prompt,
                    source: 'ai', body: { assetId: sel.body.assetId } }]);
                  setStatus('bs-media-status', 'Saved — click it to add it to your post, or press Feature.');
                });
            });
            // An enlarge button (image-lightbox.js): the variations are thumbnails, and "Use this" in
            // the preview keeps the one on screen exactly as clicking it here does.
            if (window.ImageLightbox) {
              var wrap = document.createElement('span');
              wrap.style.cssText = 'position:relative;display:inline-block';
              var zoom = document.createElement('button');
              zoom.type = 'button';
              zoom.title = 'See it larger';
              zoom.setAttribute('aria-label', 'See variation ' + (at + 1) + ' larger');
              zoom.style.cssText = window.ImageLightbox.ZOOM_BUTTON_STYLE;
              zoom.innerHTML = '&#128269;';
              zoom.addEventListener('click', function (e) {
                e.stopPropagation();
                var imgs = mediaEls.picker.querySelectorAll('img');
                window.ImageLightbox.open({ urls: allImages.map(function (x) { return x.url; }), index: at,
                  actionLabel: 'Keep this one', onAction: function (k) { if (imgs[k]) imgs[k].click(); } });
              });
              wrap.appendChild(img);
              wrap.appendChild(zoom);
              mediaEls.picker.appendChild(wrap);
            } else {
              mediaEls.picker.appendChild(img);
            }
          });
        });
    });

    mediaEls.pexelsGo.addEventListener('click', function () {
      var topic = mediaEls.pexelsQuery.value.trim();
      if (!topic || !state.postId) return;
      setStatus('bs-media-status', 'Searching…');
      mediaEls.picker.classList.remove('bs-hidden');
      mediaEls.picker.innerHTML = '<div class="bs-media-empty">Searching…</div>';
      api('pexels-search', { method: 'POST', body: JSON.stringify({ topic: topic, dedup: false }) })
        .then(function (res) {
          if (!res.ok) { setStatus('bs-media-status', (res.body && res.body.error) || 'Search failed'); mediaEls.picker.innerHTML = ''; return; }
          var candidates = (res.body && res.body.candidates) || [];
          renderTiles(candidates.map(function (c) {
            return {
              type: 'image', url: c.url, name: c.title || '', source: 'pexels',
              title: c.photographer ? ('Photo by ' + c.photographer + ' on Pexels') : (c.title || ''),
              body: { pexelsCandidate: c },
            };
          }), 'No matches — try a different search.');
          setStatus('bs-media-status', candidates.length ? 'Pick a photo' : '');
        });
    });
  }

  function inject() {
    if (state.injected) return;
    var style = document.createElement('style');
    style.id = 'bms-blog-studio-styles';
    style.textContent = STYLES;
    document.head.appendChild(style);

    var backdrop = document.createElement('div');
    backdrop.id = 'bms-blog-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'bs-dialog-title');
    backdrop.innerHTML = MARKUP;
    document.body.appendChild(backdrop);

    // One step open at a time, like the post editor's rail. Two open at once (media at the top,
    // publishing at the bottom) pushed the pane past the screen and left the author scrolling a
    // column of controls to find the one they were using. `toggle` does not bubble, so capture it.
    backdrop.addEventListener('toggle', function (e) {
      var d = e.target;
      if (!d || !d.classList || !d.classList.contains('bs-sec') || !d.open) return;
      backdrop.querySelectorAll('details.bs-sec[open]').forEach(function (o) { if (o !== d) o.open = false; });
    }, true);

    wireEvents();
    state.injected = true;
  }

  // Clear transient editor state before (re)opening onto a post — the modal is injected once and
  // reused, so status lines and the AI-draft form must not carry over between opens.
  function clearWorkspaceState() {
    showOpenError('');
    showOpening('');
    // Disarm the widget autosave until loadWidget has repainted the panel. The DOM survives between
    // opens, so without this a change made during the reload would save the PREVIOUS session's
    // values back over whatever this one just fetched.
    state.widgetReady = false;
    state.widgetTheme = null;
    ['bs-save-status', 'bs-media-status', 'bs-feature-status', 'bs-ai-draft-status', 'bs-dist-status', 'bs-widget-status'].forEach(function (id) { setStatus(id, ''); });
    var dist = el('bs-dist-list'); if (dist) dist.innerHTML = '';
    var when = el('bs-dist-when'); if (when) when.textContent = '';
    var picker = el('bs-media-picker');
    if (picker) { picker.innerHTML = ''; picker.classList.add('bs-hidden'); }
    // The Feature image card's own grid (issue #117) — post B must not open on post A's picks.
    var heroPicker = el('bs-hero-picker');
    if (heroPicker) { heroPicker.innerHTML = ''; heroPicker.classList.add('bs-hidden'); }
    ['bs-ai-form', 'bs-pexels-form'].forEach(function (id) { var e = el(id); if (e) e.classList.add('bs-hidden'); });
    ['bs-action-status'].forEach(function (id) { setBanner(id, ''); });
    var f = el('bs-ai-draft-form'); if (f) f.classList.add('bs-hidden');
    ['bs-ai-topic', 'bs-ai-keywords', 'bs-ai-type'].forEach(function (id) { var e = el(id); if (e) e.value = ''; });
  }

  /** <option>s for "Type of article". Empty value = let the assistant choose. */
  function articleTypeOptions() {
    var types = (window.ContentShapes && window.ContentShapes.articleTypes) || [];
    return '<option value="">Let my assistant choose</option>' + types.map(function (t) {
      return '<option value="' + bsEscape(t.key) + '">' + bsEscape(t.label + ' \u2014 ' + t.summary) + '</option>';
    }).join('');
  }

  /**
   * Breadcrumbs back to where the Studio was opened from: the view still behind it, and — on an
   * assistant's page — that assistant. Every crumb closes the Studio; "Assistants" also navigates.
   * Bound once in wireEvents by delegation; this only writes the trail.
   */
  function renderCrumbs(inWorkspace) {
    var nav = el('bs-crumbs');
    if (!nav) return;
    if (!inWorkspace) { nav.innerHTML = ''; return; }
    var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var sep = '<span aria-hidden="true">\u203A</span>';
    var view = window._currentViewKey || '';
    var trail;
    if (view === 'assistant-detail') {
      var nameEl = document.getElementById('detail-name-input');
      trail = '<button type="button" data-bs-crumb="assistants">Assistants</button>' + sep
        + '<button type="button" data-bs-crumb="back">' + esc((nameEl && nameEl.value) || 'Assistant') + '</button>' + sep;
    } else {
      trail = '<button type="button" data-bs-crumb="back">' + esc(window._currentViewTitle || 'Back') + '</button>' + sep;
    }
    var here = el('bms-blog-backdrop').classList.contains('bs-setup') ? 'Blog setup' : 'Blog Studio';
    nav.innerHTML = trail + '<span class="bs-crumb-here" aria-current="page">' + here + '</span>';
  }

  // ── Public API ─────────────────────────────────────────────────────────────────────────────────
  // The statuses Review's "To approve" lists (blog-posts.ts countReview, RQ_BLOG_STATUSES.review).
  var REVIEW_STATUSES = ['draft', 'pending_approval', 'in_review'];

  /** Pure: the drafts still waiting after this one, soonest slot first (undated last, then oldest id). */
  function waitingAfter(posts, currentId) {
    var at = function (p) { var t = p.publishDate ? Date.parse(p.publishDate) : NaN; return isFinite(t) ? t : Infinity; };
    return (posts || []).filter(function (p) {
      return p && p.id !== currentId && REVIEW_STATUSES.indexOf(p.status) !== -1 && p.writtenByAssistant !== false;
    }).sort(function (a, b) { return (at(a) - at(b)) || (a.id - b.id); });
  }

  // "✓ Approved — Lyra will publish this on …", and the next draft waiting for the same writer.
  function showApproved(post) {
    var name = assistantName() || 'Your assistant';
    var when = post && post.publishDate
      ? new Date(post.publishDate).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
      : null;
    el('bs-approved-msg').textContent = when
      ? '\u2014 ' + name + ' will publish this on ' + when + '.'
      : '\u2014 ' + name + ' will pick a time and schedule it.';
    el('bs-decide').classList.add('bs-hidden');
    el('bs-approved').classList.remove('bs-hidden');
    var next = el('bs-next');
    next.classList.add('bs-hidden');
    state.nextPostId = null;
    var approvedId = post && post.id;
    var q = 'blog-posts' + (state.assistantId != null ? '?assistantId=' + encodeURIComponent(state.assistantId) : '');
    api(q, { method: 'GET' }).then(function (res) {
      if (state.postId !== approvedId) return;   // moved on while the list was out
      var left = waitingAfter(res.ok && res.body ? res.body.posts : [], approvedId);
      if (!left.length) {
        el('bs-approved-msg').textContent += ' That was the last article waiting.';
        el('bs-approved-done').focus();
        return;
      }
      state.nextPostId = left[0].id;
      next.textContent = left.length === 1 ? 'Review the last draft \u2192' : 'Next: 1 of ' + left.length + ' waiting \u2192';
      next.classList.remove('bs-hidden');
      next.focus();
    });
  }

  function openBlogStudio(opts) {
    opts = opts || {};
    inject();
    returnSetupSections();   // the studio's own code expects them in the page whenever it is open
    state.assistantId = opts.assistantId != null ? opts.assistantId : null;
    state.reviewIntent = opts.intent === 'review';
    state.pendingVideo = opts.withVideo && opts.withVideo.assetId ? opts.withVideo : null;
    // "Type of article" chosen on the way in — the Mentor's Take Me There for a Top list (Phase 3).
    // Only a key the select actually offers; anything else opens as before.
    state.presetArticleType = typeof opts.articleType === 'string'
      && ((window.ContentShapes && window.ContentShapes.articleTypes) || []).some(function (t) { return t.key === opts.articleType; })
      ? opts.articleType : null;
    state.nextPostId = null;
    el('bs-approved').classList.add('bs-hidden');
    var setup = opts.mode === 'setup';
    var bd = el('bms-blog-backdrop');
    bd.classList.toggle('bs-setup', setup);
    el('bs-dialog-title').textContent = setup ? 'Blog setup' : 'Blog Studio';
    // Page mode only inside the workspace — it needs a header and a sidebar to sit beside.
    var inWorkspace = !!document.getElementById('sidebar-container');
    bd.classList.toggle('bs-page', inWorkspace);
    renderCrumbs(inWorkspace);
    bd.classList.add('bs-open');
    window.ScrollLock.lock('blog-studio');
    // Remembered so closing puts keyboard focus back where the user was, not at the top of the page.
    state.returnFocus = document.activeElement;

    clearWorkspaceState();
    // Blog setup: no post, no editor — just the two whole-blog panels, loaded fresh.
    if (setup) {
      state.postId = null;
      el('bs-decide').classList.add('bs-hidden');
      bd.classList.remove('bs-deciding');
      el('bs-workspace').classList.remove('bs-hidden');
      loadWidget();
      loadSearchConsole();
      loadKeywordManager();
      loadDefaultPicture();
      var gsc = document.querySelector('#bms-blog-backdrop [data-bs-sec="search"]');
      if (gsc) gsc.open = true;
      revealKeywordsIfAsked();
      return;
    }
    // Resolve AI image generation before the author can reach for it. Reset to "no" first and paint
    // that, so a previous org's capability can never leave the button live for a beat.
    state.canImage = false;
    applyMediaCapabilities();
    loadMediaCapabilities();
    // Paint the fallback wording immediately so no button is briefly blank, then correct it once
    // the assistant list is in.
    applyAssistantNaming();
    // Say so at once. The post is only asked for once the assistant list is in, and until then the
    // panel was blank — or still showed the PREVIOUS article's editor. openWorkspace reveals it again.
    el('bs-workspace').classList.add('bs-hidden');
    el('bs-decide').classList.add('bs-hidden');
    bd.classList.remove('bs-deciding');
    showOpening(opts.postId ? 'Opening your article…' : 'Starting a new draft…');
    loadAssistants().then(function () {
      // Opening onto an existing post loads it; opening fresh drops straight into a blank draft in
      // the editor (the old "Start a new post" brief screen is gone).
      if (opts.postId) {
        loadExistingPost(Number(opts.postId));   // sets assistantId from the post itself
      } else {
        startBlankPost();
      }
    }).catch(function () {
      // Anything that threw before the load started would otherwise leave the opening line spinning.
      var retry = function () { openBlogStudio(opts); };
      openFailed(opts.postId ? 'Could not open this article: please try again.' : 'Could not start a new draft: please try again.', retry);
    });
  }

  // Tell the host page a post changed lifecycle, so the Blogs list and its tab badge reload.
  //
  // Both come from the SAME call (_detailRqRenderBlog sets the list, the column badge, the tab badge,
  // the pending-review count and the op signals), so without this the count keeps its pre-action
  // value until the user switches tabs or reloads. The list card's own Archive button always
  // refreshed; the modal never did, which is why archiving from inside Blog Studio left the Review
  // count one too high.
  //
  // `opts.focusStatus` names a lifecycle column for the host to OPEN as it refreshes (Publish sends
  // 'posted'). Optional, and an older host that ignores the argument still refreshes in place.
  function notifyChanged(opts) {
    try { window._onBlogStudioChanged && window._onBlogStudioChanged(opts || {}); }
    catch (e) { /* the host page is optional — the modal must still close */ }
  }

  // FR#80: the workspace's active Video Producer on a plan that makes videos (video-projects.ts ?producer=1), asked
  // once per page load. undefined = not asked; null = none, so the button never shows.
  var videoProducerAsk = null;
  function videoProducer() {
    if (!videoProducerAsk) {
      videoProducerAsk = api('video-projects?producer=1', { method: 'GET' })
        .then(function (res) { return res.ok && res.body && res.body.producer ? res.body.producer : null; })
        .catch(function () { return null; });
    }
    return videoProducerAsk;
  }
  /** "Make a video of this article" only on a published article, and only when there is a Video Producer to make it. */
  function syncVideoButton(post) {
    var btn = el('bs-make-video');
    if (!btn) return;
    btn.classList.add('bs-hidden');
    if (!post || post.status !== 'published' || !post.id) return;
    var shownFor = post.id;
    videoProducer().then(function (producer) {
      if (!producer || Number(state.postId) !== Number(shownFor)) return;
      btn.title = producer.name + ' plans a video from this article. Nothing is made until you press \u201cMake the video\u201d on its Videos tab.';
      btn.classList.remove('bs-hidden');
    });
  }

  function closeBlogStudio() {
    if (!state.injected) return;
    // Widget settings autosave on a debounce; close inside that window and the last edit would be
    // lost. The editor's own destroy() flushes the body for the same reason.
    if (state.flushWidgetSettings) state.flushWidgetSettings();
    stopAiDraftPoll();   // see the note on stopAiDraftPoll: the job survives, the timer must not
    state.chatRewriting = null;
    if (state.editor && state.editor.destroy) { state.editor.destroy(); state.editor = null; }
    destroyChatPane();
    setSelecting(false);
    el('bms-blog-backdrop').classList.remove('bs-open');
    window.ScrollLock.release('blog-studio');
    if (setupTab.host && setupTab.host.isConnected && !setupTab.host.classList.contains('hidden')) mountBlogSetup(setupTab.host, setupTab.assistantId);
    // Edits that never moved the post between lifecycle columns still change what the list behind
    // this modal draws — its title and its excerpt. Those had no refresh at all: notifyChanged was
    // wired only to publish/approve/schedule/unschedule, so renaming a post or writing its body and
    // closing left the card underneath showing the state it was opened in.
    //
    // AFTER the teardown, and last: the host re-renders synchronously, and doing it first would
    // repaint the list while this modal is still on screen over the top of it.
    if (state.contentChanged) {
      state.contentChanged = false;
      notifyChanged();
    }
    // Focus back where the user was — only if it survived that re-render (a rebuilt card is gone).
    var back = state.returnFocus;
    state.returnFocus = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
  }

  // ── Blog setup ▸ Keywords: every keyword the blog uses, renamed / merged / removed everywhere ───
  // blog-keywords.ts does the work on the server; this only draws the list and asks before changing
  // more than one article.
  var kwm = { rows: [], editing: null, removing: null };

  // ── The blog's default feature image (FR#83) ────────────────────────────────────────────────────
  // netlify/functions/blog-default-picture does the work (and rebuilds the live articles that use it);
  // this draws Blog setup's section and saves from it or from an article's "Use this picture on every
  // article" link. The chat card saves through the same endpoint and fires blog:defaultPictureChanged.
  function defaultCountText(b) {
    if (!b || typeof b.articles !== 'number' || !b.articles) return '';
    var n = b.articles === 1 ? '1 article has no feature image of its own' : b.articles + ' articles have no feature image of their own';
    return n + (b.published ? ' (' + b.published + ' live)' : '') + '.';
  }
  function renderDefaultPicture(b) {
    var box = el('bs-dfp-current'); if (!box) return;
    var d = b && b.default;
    box.innerHTML = d && d.url
      ? '<div class="bs-feature-preview"><img src="' + esc(d.url) + '" alt="' + esc(d.name || '') + '"></div>'
      : '<div class="bs-feature-empty">' + (d ? esc(d.name || 'Picture') : 'No default yet \u2014 articles without a feature image show a plain placeholder.') + '</div>';
    // Owners and admins only (src/utils/blog-settings-access.ts): everyone else sees it, not the controls.
    var canManage = !(b && b.canManageBlogSettings === false);
    el('bs-dfp-clear').classList.toggle('bs-hidden', !d || !canManage);
    el('bs-dfp-upload').classList.toggle('bs-hidden', !canManage);
    el('bs-dfp-choose').classList.toggle('bs-hidden', !canManage);
    if (!canManage) el('bs-dfp-picker').classList.add('bs-hidden');
    setStatus('bs-dfp-count', defaultCountText(b) + (canManage ? '' : (defaultCountText(b) ? ' ' : '') + 'Only the workspace owner or an admin can change it.'));
  }
  function loadDefaultPicture() {
    if (!el('bs-dfp-current')) return;
    el('bs-dfp-picker').classList.add('bs-hidden');
    setStatus('bs-dfp-status', '');
    api('blog-default-picture', { method: 'GET' }).then(function (res) {
      if (res.ok) renderDefaultPicture(res.body);
      else el('bs-dfp-current').innerHTML = '<div class="bs-feature-empty">Couldn\u2019t load it \u2014 try again in a moment.</div>';
    }).catch(function () {});
  }
  function saveDefaultPicture(assetId, statusId) {
    setStatus(statusId, assetId ? 'Saving\u2026' : 'Removing\u2026');
    api('blog-default-picture', { method: 'POST', body: JSON.stringify({ assetId: assetId }) }).then(function (res) {
      if (!res.ok) { setStatus(statusId, (res.body && res.body.error) || 'Couldn\u2019t save it \u2014 please try again.'); return; }
      // A big blog is rebuilt in batches: ask for the next one until none are left.
      var total = (res.body && res.body.refreshed) || 0;
      function more(r, rounds) {
        if (!r.ok || !r.body || !(r.body.left > 0) || rounds >= 30) return Promise.resolve(r);
        setStatus(statusId, 'Saved \u2014 updating your live articles (' + total + ' so far)\u2026');
        return api('blog-default-picture', { method: 'POST', body: JSON.stringify({ refreshOnly: true }) })
          .then(function (n) { if (n.ok && n.body) total += n.body.refreshed || 0; return more(n.ok ? n : r, n.ok ? rounds + 1 : 30); });
      }
      return more(res, 0).then(function (last) {
      var b = Object.assign({}, res.body || {}, { refreshed: total, left: last.body ? last.body.left : 0 });
      var live = b.refreshed ? ' ' + b.refreshed + (b.refreshed === 1 ? ' live article' : ' live articles') + ' updated. ' + LIVE_DELAY : '';
      if (b.left > 0) live += ' ' + b.left + (b.left === 1 ? ' article is' : ' articles are') + ' still on the old picture \u2014 save again to retry.';
      setStatus(statusId, (assetId ? 'Saved \u2014 articles without their own feature image now use this picture.' : 'Default removed \u2014 articles without their own feature image show a placeholder.') + live);
      renderDefaultPicture(b);
      document.dispatchEvent(new CustomEvent('blog:defaultPictureChanged', { detail: { assetId: assetId, source: 'studio' } }));
      });
    }).catch(function () { setStatus(statusId, 'Couldn\u2019t save it \u2014 please try again.'); });
  }
  // Images only; a click saves it. Its own small grid, because openLibrary() belongs to an open article.
  function openDefaultPicker() {
    var picker = el('bs-dfp-picker');
    picker.classList.remove('bs-hidden');
    picker.innerHTML = '<div class="bs-media-empty">Loading\u2026</div>';
    setStatus('bs-dfp-status', 'Click the picture you want every article without its own feature image to use.');
    api('content-assets', { method: 'GET' }).then(function (res) {
      if (!res.ok) { picker.innerHTML = '<div class="bs-media-empty">Could not load your library.</div>'; return; }
      var groups = res.body.assets || {};
      var images = [].concat(groups.pending || [], groups.scheduled || [], groups.posted || [])
        .filter(function (a) { return a.assetType === 'image' && (a.storageUrl || a.externalUrl); });
      if (!images.length) { picker.innerHTML = '<div class="bs-media-empty">No pictures in your library yet \u2014 upload one.</div>'; return; }
      picker.innerHTML = '';
      images.forEach(function (a) {
        var tile = document.createElement('div');
        tile.className = 'bs-tile';
        var node = mediaNodeFor({ type: 'image', url: a.storageUrl || a.externalUrl, name: a.name || '' });
        node.title = (a.name ? a.name + ' \u2014 ' : '') + 'Click to use this on every article without its own feature image';
        node.addEventListener('click', function () { picker.classList.add('bs-hidden'); saveDefaultPicture(a.id, 'bs-dfp-status'); });
        tile.appendChild(node);
        picker.appendChild(tile);
      });
    });
  }
  // Saved somewhere else (the chat card, or the other surface here): repaint what's open.
  document.addEventListener('blog:defaultPictureChanged', function (e) {
    if (e.detail && e.detail.source === 'studio') { if (state.postId && mediaEls) loadFeature(); return; }
    if (el('bs-dfp-current') && el('bs-dfp-current').isConnected) loadDefaultPicture();
    if (state.postId && mediaEls) loadFeature();
  });
  function loadKeywordManager() {
    var body = el('bs-kwm-body'); if (!body) return;
    kwm.editing = null; kwm.removing = null;
    setStatus('bs-kwm-status', '');
    body.textContent = 'Loading\u2026';
    api('blog-keywords', { method: 'GET' }).then(function (res) {
      if (!res.ok) { body.textContent = 'Couldn\u2019t load your keywords \u2014 try again in a moment.'; return; }
      kwm.rows = (res.body && res.body.keywords) || [];
      // Rename / remove change every article: owners' and admins' only (blog-settings-access.ts).
      kwm.canManage = !(res.body && res.body.canManageBlogSettings === false);
      renderKeywordManager();
    }).catch(function () { body.textContent = 'Couldn\u2019t load your keywords \u2014 try again in a moment.'; });
  }
  function articlesText(r) {
    var n = r.articles + (r.articles === 1 ? ' article' : ' articles');
    return r.published ? n + ' \u00B7 ' + r.published + ' live' : n;
  }
  function renderKeywordManager() {
    var body = el('bs-kwm-body'); if (!body) return;
    if (!kwm.rows.length) {
      body.innerHTML = '<span class="bs-status">No keywords yet. They\u2019re added to each article when it\u2019s written, and you can change them in the article\u2019s <strong>Keywords, SEO &amp; social preview</strong> section.</span>';
      return;
    }
    body.innerHTML = '<table class="bs-kw-table"><tbody>' + kwm.rows.map(function (r, i) {
      var k = esc(r.keyword);
      if (kwm.editing === r.keyword) {
        return '<tr><td colspan="3"><div class="bs-kw-edit">'
          + '<label class="bs-hidden" for="bs-kwm-input">New keyword for ' + k + '</label>'
          + '<input id="bs-kwm-input" maxlength="40" value="' + k + '" list="bs-kwm-suggest" autocomplete="off">'
          + '<button type="button" class="bs-btn bs-btn-primary bs-btn-sm" data-kwm="save" data-i="' + i + '">Save</button>'
          + '<button type="button" class="bs-linkbtn" data-kwm="cancel">Cancel</button></div>'
          + '<div id="bs-kwm-hint" class="bs-status" style="font-size:11px;margin-top:4px;">Changes \u201C' + k + '\u201D on ' + articlesText(r) + '.</div></td></tr>';
      }
      if (kwm.removing === r.keyword) {
        return '<tr><td colspan="3"><div class="bs-status" style="color:#374151;margin-bottom:6px;">Remove \u201C' + k + '\u201D from ' + articlesText(r) + '? The articles stay; only the keyword goes.</div>'
          + '<button type="button" class="bs-btn bs-btn-danger bs-btn-sm" data-kwm="confirm-remove" data-i="' + i + '">Remove keyword</button> '
          + '<button type="button" class="bs-linkbtn" data-kwm="cancel">Cancel</button></td></tr>';
      }
      if (kwm.canManage === false) return '<tr><td>' + k + '</td><td class="bs-kw-n">' + articlesText(r) + '</td><td></td></tr>';
      return '<tr><td>' + k + '</td><td class="bs-kw-n">' + articlesText(r) + '</td>'
        + '<td class="bs-kw-act"><button type="button" class="bs-linkbtn" data-kwm="rename" data-i="' + i + '" aria-label="Rename ' + k + '">Rename</button>'
        + ' \u00B7 <button type="button" class="bs-linkbtn" data-kwm="remove" data-i="' + i + '" aria-label="Remove ' + k + '">Remove</button></td></tr>';
    }).join('') + '</tbody></table>'
      + (kwm.canManage === false ? '<div class="bs-status" style="font-size:11px;margin-top:6px;">Only the workspace owner or an admin can rename or remove a keyword on every article. You can still change one article\u2019s keywords in Blog Studio.</div>' : '')
      + '<datalist id="bs-kwm-suggest">' + kwm.rows.map(function (r) { return '<option value="' + esc(r.keyword) + '"></option>'; }).join('') + '</datalist>';
    var input = el('bs-kwm-input');
    if (input) {
      input.focus(); input.select();
      input.addEventListener('input', syncRenameHint);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); var b = body.querySelector('[data-kwm="save"]'); if (b) b.click(); }
        if (e.key === 'Escape') { e.preventDefault(); kwm.editing = null; renderKeywordManager(); }
      });
    }
  }
  // Renaming onto a keyword the blog already uses merges the two — say so before the click, not after.
  function syncRenameHint() {
    var input = el('bs-kwm-input'), hint = el('bs-kwm-hint'), btn = el('bs-kwm-body').querySelector('[data-kwm="save"]');
    if (!input || !hint || !btn) return;
    var from = kwm.editing, to = cleanKeyword(input.value);
    var row = kwm.rows.filter(function (r) { return r.keyword === from; })[0];
    var target = kwm.rows.filter(function (r) { return r.keyword === to && to !== from; })[0];
    btn.textContent = target ? 'Merge' : 'Save';
    hint.textContent = !to ? 'Type the new keyword.'
      : target ? 'Merges \u201C' + from + '\u201D into \u201C' + to + '\u201D, which you already use \u2014 articles with both keep one.'
      : 'Changes \u201C' + from + '\u201D on ' + articlesText(row) + '.';
  }
  function keywordChange(payload, done) {
    setStatus('bs-kwm-status', 'Saving\u2026');
    api('blog-keywords', { method: 'POST', body: JSON.stringify(payload) }).then(function (res) {
      if (!res.ok) { setStatus('bs-kwm-status', (res.body && res.body.error) || 'Not saved \u2014 try again.'); return; }
      kwm.rows = res.body.keywords || [];
      kwm.editing = null; kwm.removing = null;
      renderKeywordManager();
      var n = res.body.articles || 0;
      setStatus('bs-kwm-status', done + ' on ' + n + (n === 1 ? ' article.' : ' articles.'));
    }).catch(function () { setStatus('bs-kwm-status', 'Not saved \u2014 try again.'); });
  }
  function onKeywordManagerClick(e) {
    var b = e.target.closest ? e.target.closest('[data-kwm]') : null;
    if (!b) return;
    var what = b.getAttribute('data-kwm'), row = kwm.rows[Number(b.getAttribute('data-i'))];
    if (what === 'cancel') { kwm.editing = null; kwm.removing = null; setStatus('bs-kwm-status', ''); renderKeywordManager(); return; }
    if (!row) return;
    if (what === 'rename') { kwm.editing = row.keyword; kwm.removing = null; renderKeywordManager(); return; }
    if (what === 'remove') { kwm.removing = row.keyword; kwm.editing = null; renderKeywordManager(); return; }
    if (what === 'confirm-remove') { keywordChange({ action: 'remove', keyword: row.keyword }, 'Removed \u201C' + row.keyword + '\u201D'); return; }
    if (what === 'save') {
      var to = cleanKeyword(el('bs-kwm-input').value);
      if (!to) { syncRenameHint(); return; }
      if (to === row.keyword) { kwm.editing = null; renderKeywordManager(); return; }
      var merging = kwm.rows.some(function (r) { return r.keyword === to; });
      keywordChange({ action: 'rename', from: row.keyword, to: to }, (merging ? 'Merged into \u201C' : 'Renamed to \u201C') + to + '\u201D');
    }
  }
  // "Blog setup › Keywords" from an article: open setup with the Keywords section open and in view.
  function revealKeywordsIfAsked() {
    if (!state.openKeywordsSetup) return;
    state.openKeywordsSetup = false;
    var sec = document.querySelector('[data-bs-sec="keywords"]');
    if (!sec) return;
    sec.open = true;
    setTimeout(function () { if (sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
  }

  // The two pure functions behind the "Where this post gets published" panel's copy.
  // tests/blog-destinations-panel-copy.test.ts calls them directly — the claims they make about
  // WHEN a post is sent and WHO releases it are the kind that render perfectly while being false.
  window._blogStudioCopy = { distributionTiming: distributionTiming, destinationNote: destinationNote };
  // Blog setup as a sub tab of Blogs (assistants.js _rqOpenBlogSetup): Search Console and the blog widget, the same
  // two sections and handlers as the studio's mode:'setup', moved into the tab's panel while it is open. They go
  // back whenever the tab closes or the studio opens, because opening an article reads and writes them by id.
  var setupTab = { host: null, assistantId: null, sections: null, home: null, before: null };
  function returnSetupSections() {
    if (!setupTab.sections) return;
    setupTab.sections.forEach(function (s) { if (s.parentNode !== setupTab.home) setupTab.home.insertBefore(s, setupTab.before); });
  }
  function mountBlogSetup(host, assistantId) {
    inject();
    if (!setupTab.sections) {
      var defaultPicture = document.querySelector('#bms-blog-backdrop [data-bs-sec="default-picture"]');
      var keywords = document.querySelector('#bms-blog-backdrop [data-bs-sec="keywords"]');
      var search = document.querySelector('#bms-blog-backdrop [data-bs-sec="search"]');
      var widget = document.querySelector('#bms-blog-backdrop [data-bs-sec="widget"]');
      if (!defaultPicture || !keywords || !search || !widget) return;
      setupTab.sections = [defaultPicture, keywords, search, widget];
      setupTab.home = widget.parentNode;
      setupTab.before = widget.nextSibling;
    }
    setupTab.host = host;
    setupTab.assistantId = assistantId;
    state.assistantId = assistantId != null ? assistantId : null;
    // Closed, like every other card on the assistant's tabs (fold.js): click a heading to open it. Fix pipeline #77 (owner,
    // 2026-11-17: "items within the tabs in the Blog Assistant details page should be expandable and collapsible") —
    // these three could fold but were forced open each time the tab opened. A "Blog setup › Keywords" link still opens
    // its own section (revealKeywordsIfAsked).
    setupTab.sections.forEach(function (s) { s.open = false; host.appendChild(s); });
    loadWidget();
    loadSearchConsole();
    loadKeywordManager();
    loadDefaultPicture();
    revealKeywordsIfAsked();
  }
  function unmountBlogSetup() {
    if (!setupTab.host) return;
    if (state.flushWidgetSettings) state.flushWidgetSettings();
    setupTab.host = null;
    returnSetupSections();
  }
  window.mountBlogSetup = mountBlogSetup;
  window.unmountBlogSetup = unmountBlogSetup;

  window.openBlogStudio = openBlogStudio;
  window.closeBlogStudio = closeBlogStudio;
  window.blogStudioAvailable = blogStudioAvailable;
  window.resolveBlogWriter = resolveBlogWriter;
})();
