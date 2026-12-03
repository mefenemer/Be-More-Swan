/**
 * src/components/assistant-lead-board.js
 * The Lead Generator's Leads board — docs/lead-board-plan.md, step 3. Feature request #82.
 *
 * ONE board grouped by stage — New, To approve, Emailed, Replied, Won, Closed — instead of the
 * separate All leads and Outreach tabs. Each group loads 25 leads at a time from the server
 * (netlify/functions/lead-board.ts), so a workspace with thousands of leads opens as fast as one
 * with ten. Search and filters run on the server across every lead.
 *
 * ⚠️ PREVIEW until step 5: the registry's `leadBoard.enabled` is false, so only a browser that opted
 * in (?leadBoard=1 → window.LeadBoardFlag) sees this tab, beside the old ones.
 *
 * ── What this file does NOT do ───────────────────────────────────────────────
 * It never re-implements a lead action. Approve & send goes through window.LeadBulkSend (the
 * single-lead path with every gate), delete through the existing DELETE with its reasons, outcomes
 * through the outcome modal, and so on — see assistant-lead-board-actions.js. "Select all N" asks
 * the server for the exact ids (POST select) and the same paths run over them in chunks.
 *
 * Vanilla IIFE assigning window.AssistantLeadBoard (+ window.LeadBoardFlag). Handlers are bound
 * ONCE to the host, never from render(). Every server value is escaped.
 */
(function () {
  'use strict';

  const API = '/.netlify/functions/lead-board';
  const STAGES = ['new', 'to_approve', 'emailed', 'replied', 'won', 'closed'];
  const STAGE = {
    new:        { label: 'New',        dot: 'bg-gray-400',   pill: 'bg-gray-100 text-gray-700',     hint: 'Found or added, not ready to email yet' },
    to_approve: { label: 'To approve', dot: 'bg-amber-500',  pill: 'bg-amber-100 text-amber-800',   hint: 'An email is written and waiting for your OK' },
    emailed:    { label: 'Emailed',    dot: 'bg-blue-500',   pill: 'bg-blue-100 text-blue-800',     hint: 'Sent; follow-ups stop the moment they reply' },
    replied:    { label: 'Replied',    dot: 'bg-violet-500', pill: 'bg-violet-100 text-violet-800', hint: 'They wrote back' },
    won:        { label: 'Won',        dot: 'bg-green-600',  pill: 'bg-green-100 text-green-800',   hint: 'Now a customer' },
    closed:     { label: 'Closed',     dot: 'bg-red-400',    pill: 'bg-red-50 text-red-800',        hint: 'Lost, no reply, opted out or not a fit' },
    deleted:    { label: 'Deleted',    dot: 'bg-gray-300',   pill: 'bg-gray-100 text-gray-600',     hint: 'Kept so later searches don’t suggest them again; send one back to work on it' },
  };
  // The Deleted section (the retention sweep and deleted leads) sits folded at the foot of the list,
  // as it did at the foot of All leads. Not a column in the Columns view: it is not a step.
  const LIST_STAGES = [...STAGES, 'deleted'];
  // The row's grey reason line: the outreach phase's own group names (lead-outreach-phase.ts).
  const GROUP_LABEL = {
    new: '', review: 'Waiting for your OK', send_yourself: 'Approved: send it yourself',
    queued: 'Approved: waiting to send (50 a day)',
    chasing: 'Follow-ups running', no_follow_ups: 'No follow-ups', outside_app: 'Contacted outside the app',
    replied: 'Replied', won: 'Won', lost: 'Lost', disqualified: 'Not a fit', no_reply: 'No reply',
    opted_out: 'Opted out', archived: 'Not a fit',
  };
  const CLOSED_FILTERS = [['', 'All'], ['no_reply', 'No reply'], ['lost', 'Lost'], ['opted_out', 'Opted out'], ['archived', 'Not a fit']];
  const RATING_FILTERS = [['', 'All'], ['hot', 'Hot'], ['warm', 'Warm'], ['cold', 'Cold']];

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const host = () => document.getElementById('leadboard-host');
  const store = {
    get(k) { try { return window.localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { if (v == null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  // ── The preview switch ────────────────────────────────────────────────────────
  // ?leadBoard=1 opts THIS browser in, ?leadBoard=0 out. Read once at load. The registry's
  // `enabled: true` (step 5) turns it on for everyone and makes the opt-in moot.
  const FLAG_KEY = 'bms.leadBoard';
  try {
    const p = new URLSearchParams(window.location.search).get('leadBoard');
    if (p === '1') store.set(FLAG_KEY, '1');
    if (p === '0') store.set(FLAG_KEY, null);
  } catch { /* no URL */ }
  window.LeadBoardFlag = {
    isOn(cfg) { return !!(cfg && cfg.enabled === true) || store.get(FLAG_KEY) === '1'; },
  };

  // ── State ─────────────────────────────────────────────────────────────────────
  const blankGroup = () => ({ rows: [], nextCursor: null, total: null, loading: false, error: null, loaded: false });
  const state = {
    assistantId: null,
    assistantName: '',
    active: false,
    counts: null,
    countsError: null,
    groups: Object.fromEntries(LIST_STAGES.map((s) => [s, blankGroup()])),
    collapsed: { won: true, closed: true, deleted: true },
    // Rows fetched one at a time (a lead opened from a notification that is not on a loaded page).
    extraRows: new Map(),
    pendingFocus: null,
    view: store.get('bms.leadBoard.view') === 'columns' ? 'columns' : 'list',
    q: '',
    rating: '',
    closedGroup: '',
    // Extra filters (the old All leads column filters) and "Also search emails".
    filters: { contact: '', source: '', whyNow: false, attention: false },
    inEmails: false,
    showFilters: false,
    // Can emails go out at all? (lead-generation outreach_readiness) — drives the can't-send banners.
    readiness: null,
    // The background "Approve & send" run, if any (lead-send-jobs.ts GET): drives the sending banner.
    sendJob: null,
    // Selected leads: id → stage. A Map so "Select all 1,240" can hold ids not loaded on screen.
    selected: new Map(),
    // Stages whose "Select all N" has been resolved (so the line can say "All N selected").
    allIn: new Set(),
    busy: null,
    openId: null,
    gen: 0, // bumps on every reload: a slow reply from an older search is dropped, not painted
  };

  function filterParams(extra) {
    const p = new URLSearchParams({ assistantId: String(state.assistantId) });
    if (state.q) p.set('q', state.q);
    if (state.q && state.inEmails) p.set('inEmails', '1');
    if (state.rating) p.set('rating', state.rating);
    const f = state.filters;
    if (f.contact) p.set('contact', f.contact);
    if (f.source) p.set('source', f.source);
    if (f.whyNow) p.set('whyNow', '1');
    if (f.attention) p.set('attention', '1');
    for (const [k, v] of Object.entries(extra || {})) if (v !== '' && v != null) p.set(k, String(v));
    return p;
  }

  async function getJson(params) {
    const res = await fetch(`${API}?${params}`, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `That didn’t load (HTTP ${res.status}).`);
    return data;
  }

  async function postJson(body) {
    const res = await fetch(API, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assistantId: state.assistantId, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `That didn’t work (HTTP ${res.status}).`);
    return data;
  }

  // ── Loading ───────────────────────────────────────────────────────────────────
  async function loadCounts() {
    const gen = state.gen;
    try {
      const c = await getJson(filterParams({ counts: 1 }));
      if (gen !== state.gen) return;
      state.counts = c;
      state.countsError = null;
    } catch (err) {
      if (gen !== state.gen) return;
      state.countsError = err.message;
    }
    setBadge();
    render();
  }

  async function loadGroup(stage, more) {
    const g = state.groups[stage];
    if (g.loading || (more && !g.nextCursor)) return;
    const gen = state.gen;
    g.loading = true;
    g.error = null;
    renderGroup(stage);
    try {
      const extra = { stage };
      if (stage === 'closed' && state.closedGroup) extra.group = state.closedGroup;
      if (more) extra.cursor = g.nextCursor;
      const data = await getJson(filterParams(extra));
      if (gen !== state.gen) return;
      const rows = Array.isArray(data.rows) ? data.rows : [];
      g.rows = more ? g.rows.concat(rows.filter((r) => !g.rows.some((x) => x.id === r.id))) : rows;
      g.nextCursor = data.nextCursor || null;
      if (typeof data.total === 'number') g.total = data.total;
      g.loaded = true;
    } catch (err) {
      if (gen !== state.gen) return;
      g.error = err.message;
    } finally {
      if (gen === state.gen) { g.loading = false; renderGroup(stage); }
    }
  }

  /** Reload everything visible: counts, then each open group's first page. */
  function reload() {
    state.gen++;
    for (const s of LIST_STAGES) state.groups[s] = blankGroup();
    state.extraRows.clear();
    loadCounts();
    for (const s of LIST_STAGES) if (state.view === 'columns' ? s !== 'deleted' : !state.collapsed[s]) loadGroup(s, false);
  }

  /** After an action changed some leads: re-read counts and the groups those leads were in. */
  function refreshAfter() {
    reload();
    loadSendJob();
    window.dispatchEvent(new CustomEvent('leadboard:changed'));
  }

  function setBadge() {
    const ny = state.counts?.needsYou || {};
    // Waiting on the user: emails to approve, replies to answer, and leads stuck until they fix
    // something (a disconnected inbox) — the board's own strip counts all three, so the card does too.
    const n = (ny.toApprove || 0) + (ny.replied || 0) + (ny.attention || 0);
    const b = document.getElementById('leadboard-badge');
    if (b) {
      b.textContent = n > 99 ? '99+' : String(n);
      b.classList.toggle('hidden', !n);
      b.style.display = n ? '' : 'none';
    }
    // The page's Needs-you card (assistants.js _renderNeedsYou, source 'module'): the board's own
    // count and words, so it says "waiting in To approve and Replies" and opens Leads.
    if (state.assistantId && typeof window._setNeedsYouCount === 'function') {
      // The card's sentence, in plain words ("2 emails to approve and 1 lead that needs fixing") —
      // the generic "N waiting in <labels>" read as "1 waiting in Needs fixing".
      const bits = [];
      if (ny.toApprove) bits.push(`${fmt(ny.toApprove)} ${ny.toApprove === 1 ? 'email' : 'emails'} to approve`);
      if (ny.replied) bits.push(`${fmt(ny.replied)} ${ny.replied === 1 ? 'reply' : 'replies'} to answer`);
      if (ny.attention) bits.push(`${fmt(ny.attention)} ${ny.attention === 1 ? 'lead that needs' : 'leads that need'} fixing`);
      window._detailNeedsYouSummary = bits.length ? bits.reduce((a, b, i, all) => (i === 0 ? b : i === all.length - 1 ? `${a} and ${b}` : `${a}, ${b}`), '') : null;
      window._detailNeedsYouItems = [
        { label: 'To approve', count: ny.toApprove || 0, tab: 'leadboard' },
        { label: 'Replies', count: ny.replied || 0, tab: 'leadboard' },
        { label: 'Needs fixing', count: ny.attention || 0, tab: 'leadboard' },
      ].filter((x) => x.count);
      window._setNeedsYouCount(n);
    }
  }

  // ── Small pieces ──────────────────────────────────────────────────────────────
  function when(iso) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return '';
    const mins = Math.round((Date.now() - t) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} h ago`;
    const days = Math.round(hrs / 24);
    if (days === 1) return 'Yesterday';
    if (days < 14) return `${days} days ago`;
    return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  function dayOf(iso) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return '';
    return new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  }
  const fmt = (n) => Number(n || 0).toLocaleString('en-GB');

  function ratingChip(rating) {
    const c = window.LeadRating?.chipFor ? window.LeadRating.chipFor(rating) : null;
    if (!rating) return `<span class="inline-block px-2 py-0.5 rounded-full border text-[11px] font-bold ${esc(c?.cls || 'bg-gray-100 text-gray-500 border-gray-200')}">Unrated</span>`;
    return `<span class="inline-block px-2 py-0.5 rounded-full border text-[11px] font-bold ${esc(c?.cls || '')}">${esc(c?.label || rating)}</span>`;
  }

  function metaLine(r) {
    const bits = [];
    if (r.contactName) bits.push(r.contactName);
    else if (r.contactEmail) bits.push(r.contactEmail);
    if (r.industry) bits.push(r.industry);
    else if (r.domain) bits.push(r.domain);
    return bits.join(' · ');
  }

  /** The one step a row offers. Text-only when nothing is for the user to do. */
  function nextStep(r) {
    const A = window.LeadBoardActions;
    if (r.needsAttention) return { label: 'Reconnect inbox', act: 'reconnect' };
    switch (r.stage) {
      case 'new':
        return A?.assistantStepFor ? A.assistantStepFor(r) : { label: 'Open', act: 'open' };
      case 'to_approve':
        return r.group === 'send_yourself' ? { label: 'Mark as sent', act: 'open' } : { label: 'Approve & send', act: 'approve' };
      case 'emailed':
        if (r.group === 'queued') return { text: 'Goes out on a working day' };
        if (r.group === 'chasing' && r.nextChaseAt) return { text: `Next chase ${dayOf(r.nextChaseAt)}` };
        return { text: GROUP_LABEL[r.group] || 'Sent' };
      case 'replied':
        return { label: 'Read reply', act: 'open' };
      case 'won':
        return { text: 'Customer' };
      case 'deleted':
        return { label: 'Send back for enrichment', act: 'restore' };
      default:
        if (r.group === 'archived') return { label: 'Restore', act: 'unarchive' };
        if (r.group === 'no_reply') {
          // Try again later: 90 days after the last email, once (lead-try-again.ts).
          if (Number(r.round || 1) >= 2) return { text: 'No reply, tried twice' };
          const from = A?.tryAgainFrom ? A.tryAgainFrom(r) : null;
          if (from && from.getTime() <= Date.now()) return { label: 'Try again later', act: 'tryagain' };
          if (from) return { text: `Try again from ${from.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` };
        }
        return { text: GROUP_LABEL[r.group] || 'Closed' };
    }
  }

  function nextStepHtml(r, wide) {
    const n = nextStep(r);
    if (!n.label) return `<span class="text-xs text-gray-500">${esc(n.text || '')}</span>`;
    const busy = state.busy === `row:${r.id}`;
    return `<button type="button" data-lb-act="${esc(n.act)}" data-lb-id="${r.id}" ${busy ? 'disabled' : ''}
      class="btn-secondary border ${wide ? 'w-full' : ''} min-h-[36px] px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition cursor-pointer disabled:opacity-60">${busy ? 'Working…' : esc(n.label)}</button>`;
  }

  // ── Render ────────────────────────────────────────────────────────────────────
  function headHtml() {
    const explain = 'Every lead in one place, grouped by where it is: new, waiting for your OK, emailed, replied, won or closed. Each group shows 25 at a time; search looks through all of them.';
    const tools = `<div class="relative">
        <button type="button" data-lb-tools aria-haspopup="menu" aria-expanded="${state.busy === 'tools' ? 'true' : 'false'}"
          class="btn-secondary border min-h-[44px] sm:min-h-0 px-3 py-2 text-sm font-bold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap">
          More
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"></path></svg>
        </button>
        ${state.busy === 'tools' ? `<div role="menu" class="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] bg-white border border-gray-200 rounded-xl shadow-lg p-1.5 z-30">
          ${[['import', 'Import a list (CSV)', 'Bring leads you already have.'],
             ['export', 'Export all leads', 'A CSV, or shaped for HubSpot or Salesforce.'],
             ['followup', 'Follow-up plan', 'The emails that chase a lead until they reply.'],
             ['offer', 'First email offer', 'What your first follow-up offers: a free download, an introductory offer, or just a reply.']]
            .map(([k, l, d]) => `<button type="button" role="menuitem" data-lb-tool="${k}" class="block w-full text-left px-3 py-2.5 rounded-lg hover:bg-gray-50 cursor-pointer">
              <span class="block text-sm font-bold text-gray-900">${l}</span><span class="block text-xs text-gray-600 mt-0.5">${d}</span></button>`).join('')}
        </div>` : ''}
      </div>`;
    // Order as every tab: other buttons, then Full screen, then the one pink button (tab-head.js).
    const full = typeof window._tabFullBtn === 'function' ? window._tabFullBtn('leadboard') : '';
    const right = `${tools}${window._tabSecBtn ? window._tabSecBtn('Add a lead', 'data-lb-add') : '<button type="button" data-lb-add>Add a lead</button>'}${full}
      <div class="relative">
        <button type="button" data-lb-more aria-haspopup="menu" aria-expanded="${state.busy === 'menu' ? 'true' : 'false'}"
          class="btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap">
          Find more leads
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"></path></svg>
        </button>
        ${state.busy === 'menu' ? moreMenuHtml() : ''}
      </div>`;
    if (typeof window._tabHead === 'function') {
      return window._tabHead({ title: 'Leads', emoji: '🎯', explain, right });
    }
    return `<div class="flex items-center justify-between gap-3"><h2 class="text-lg font-bold">Leads</h2><div class="flex gap-2">${right}</div></div>`;
  }

  // The tabs that FIND leads, behind one button (step 4). With the board on, their tab buttons are
  // tucked away (FINDER_TABS, by CSS so later toggles cannot bring them back) and each opens as it
  // always did, with a "Back to leads" bar on top. Old links to those tabs still land on them.
  const MORE = [
    ['signals', 'Searches', 'Describe who you want; the assistant finds and scores them.'],
    ['ideas', 'Lead ideas', 'Suggestions for where to look next.'],
    ['discussions', 'Discussions', 'Posts where people ask for what you sell.'],
    ['watchlist', 'Watch list', 'News about companies you follow.'],
    ['strategy', 'Strategy', 'What is working and what to change.'],
  ];
  // A finder tab is available when its role shows it (the registry/server gates it — Strategy needs
  // a plan feature, Discussions can be switched off). Hidden by the board's own CSS doesn't count:
  // that is only the tab BUTTON tucked away, which is the point of the menu.
  function finderAvailable(tab) {
    if (tab === 'ideas') return true;
    const b = document.getElementById(`maintab-btn-${tab}`);
    return !!b && !b.classList.contains('hidden') && b.style.display !== 'none';
  }
  // Each tucked tab's own badge (what it counts is that tab's business), shown beside its menu item.
  function finderBadge(tab) {
    const b = document.getElementById(FINDER_BADGE[tab] || '');
    if (!b || b.classList.contains('hidden') || b.style.display === 'none') return '';
    return (b.textContent || '').trim();
  }
  const FINDER_TABS = ['signals', 'discussions', 'watchlist', 'strategy'];
  // The tabs the board REPLACES (step 5b): tucked the same way, and any request for them goes to
  // Leads instead (redirectTab) — a notification, the dashboard, an inbox reconnect, old links.
  const REPLACED_TABS = ['datahub', 'review-queue', 'conversations'];
  const FINDER_BADGE = { signals: 'signals-attention-badge', discussions: 'discussions-badge', watchlist: 'watchlist-badge' };
  const FINDER_LABEL = { signals: 'Searches', discussions: 'Discussions', watchlist: 'Watch list', strategy: 'Strategy' };

  // Injected once: tuck the finder tab buttons away while the strip carries .lb-finders-tucked.
  function ensureTuckStyle() {
    if (document.getElementById('lb-tuck-style')) return;
    const st = document.createElement('style');
    st.id = 'lb-tuck-style';
    st.textContent = [...FINDER_TABS, ...REPLACED_TABS].map((t) => `.lb-finders-tucked #maintab-btn-${t}`).join(',\n') + ' { display: none !important; }';
    document.head.appendChild(st);
  }
  function setTucked(on) {
    const strip = document.getElementById('maintab-btn-leadboard')?.parentNode;
    if (on) ensureTuckStyle();
    if (strip) strip.classList.toggle('lb-finders-tucked', !!on);
    if (!on) document.querySelectorAll('[data-lb-backbar]').forEach((b) => b.remove());
  }

  /**
   * Called at the top of _activateMainTab: with the board on, a request for a tab it replaced lands
   * on Leads; a pending thread focus (a reply notification) opens that lead's panel.
   */
  function redirectTab(name) {
    if (!state.assistantId || !REPLACED_TABS.includes(name)) return name;
    window._assistantDetailInitialRqStatus = null;
    const t = window._assistantDetailFocusThreadId;
    if (t) { window._assistantDetailFocusThreadId = null; state.pendingFocus = { threadId: t }; }
    return 'leadboard';
  }

  /** Called on every tab switch (assistants.js _activateMainTab). */
  function onTab(name) {
    if (!state.assistantId || !FINDER_TABS.includes(name)) return;
    const panel = document.getElementById(`maintab-${name}`);
    if (panel && !panel.querySelector(':scope > [data-lb-backbar]')) {
      const bar = document.createElement('div');
      bar.setAttribute('data-lb-backbar', '');
      bar.className = 'flex items-center gap-3 mb-4';
      bar.innerHTML = `<button type="button" data-lb-back class="btn-secondary border min-h-[40px] px-3 rounded-lg text-sm font-bold cursor-pointer inline-flex items-center gap-1.5">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"></path></svg>
          Back to leads</button>
        <span class="text-sm text-gray-600">Finding more leads: <strong class="text-gray-900">${esc(FINDER_LABEL[name] || '')}</strong></span>`;
      bar.querySelector('[data-lb-back]').addEventListener('click', () => window._activateMainTab?.('leadboard'));
      panel.prepend(bar);
    }
    // The finder's own tab button is tucked away, so the strip shows Leads as where you are.
    // Selected for keyboard and screen reader too: the strip's one Tab stop moves to Leads, off the
    // hidden finder button _activateMainTab just gave it to.
    const lb = document.getElementById('maintab-btn-leadboard');
    if (lb) { lb.classList.add('active-tab'); lb.setAttribute('aria-selected', 'true'); lb.tabIndex = 0; }
    const own = document.getElementById(`maintab-btn-${name}`);
    if (own) { own.setAttribute('aria-selected', 'false'); own.tabIndex = -1; }
  }

  function moreMenuHtml() {
    const items = MORE.filter(([tab]) => finderAvailable(tab));
    return `<div role="menu" class="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-2rem)] bg-white border border-gray-200 rounded-xl shadow-lg p-1.5 z-30">
      ${items.map(([tab, label, desc]) => {
        const n = finderBadge(tab);
        return `<button type="button" role="menuitem" data-lb-goto="${tab}"
          class="block w-full text-left px-3 py-2.5 rounded-lg hover:bg-gray-50 cursor-pointer">
          <span class="flex items-center gap-2 text-sm font-bold text-gray-900">${esc(label)}${n ? `<span class="min-w-[1.25rem] h-5 px-1.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-black inline-flex items-center justify-center">${esc(n)}</span>` : ''}</span>
          <span class="block text-xs text-gray-600 mt-0.5">${esc(desc)}</span>
        </button>`;
      }).join('')}
    </div>`;
  }

  function needsYouHtml() {
    const n = state.counts?.needsYou;
    if (!n) return '';
    // The compact page header already shows a Needs-you card on every tab; one is enough. The
    // board's strip stays only where there is no such card.
    if (document.getElementById('detail-needs-you')?.parentNode?.id === 'detail-top-row') return '';
    const parts = [];
    if (n.toApprove) parts.push(`<button type="button" data-lb-focus="to_approve" class="min-h-[36px] px-3 rounded-full border border-amber-200 bg-amber-50 text-amber-800 text-xs font-bold cursor-pointer">${fmt(n.toApprove)} ${n.toApprove === 1 ? 'email' : 'emails'} to approve</button>`);
    if (n.replied) parts.push(`<button type="button" data-lb-focus="replied" class="min-h-[36px] px-3 rounded-full border border-violet-200 bg-violet-50 text-violet-800 text-xs font-bold cursor-pointer">${fmt(n.replied)} ${n.replied === 1 ? 'reply' : 'replies'} to answer</button>`);
    if (n.attention) parts.push(`<button type="button" data-lb-focus="emailed" class="min-h-[36px] px-3 rounded-full border border-red-200 bg-red-50 text-red-800 text-xs font-bold cursor-pointer">${fmt(n.attention)} need${n.attention === 1 ? 's' : ''} fixing</button>`);
    return `<section aria-label="Needs you" class="flex flex-wrap items-center gap-2 bg-white border border-gray-200 rounded-xl px-4 py-3">
      <span class="text-sm font-bold text-gray-900">Needs you</span>
      ${parts.length ? parts.join('') : '<span class="text-sm text-gray-600">Nothing right now. The assistant is handling everything else.</span>'}
    </section>`;
  }

  function toolbarHtml() {
    const chip = (key, label, on) => `<button type="button" data-lb-rating="${key}" aria-pressed="${on}"
      class="min-h-[40px] px-3 rounded-lg border text-sm font-semibold cursor-pointer ${on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-800 border-gray-300 hover:bg-gray-50'}">${label}</button>`;
    const viewBtn = (key, label) => `<button type="button" data-lb-view="${key}" aria-pressed="${state.view === key}"
      class="min-h-[36px] px-3 rounded-md text-sm font-semibold cursor-pointer ${state.view === key ? 'bg-white shadow-sm text-gray-900' : 'text-gray-600'}">${label}</button>`;
    return `<div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <label class="sr-only" for="lb-search">Search leads</label>
        <input id="lb-search" data-lb-search type="search" value="${esc(state.q)}" placeholder="Search all leads" autocomplete="off"
          class="min-h-[40px] w-60 max-w-[70vw] px-3 rounded-lg border border-gray-300 text-sm">
        <label class="inline-flex items-center gap-1.5 text-sm text-gray-700 cursor-pointer"><input type="checkbox" data-lb-inemails ${state.inEmails ? 'checked' : ''} class="h-4 w-4"> Also search emails</label>
        <div role="group" aria-label="Rating" class="flex flex-wrap gap-1.5">${RATING_FILTERS.map(([k, l]) => chip(k, l, state.rating === k)).join('')}</div>
        <button type="button" data-lb-filters aria-expanded="${state.showFilters}" class="min-h-[40px] px-3 rounded-lg border text-sm font-semibold cursor-pointer ${activeFilterCount() ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-800 border-gray-300 hover:bg-gray-50'}">Filters${activeFilterCount() ? ` (${activeFilterCount()})` : ''}</button>
      </div>
      <div role="group" aria-label="View" class="flex p-1 bg-gray-100 rounded-lg">${viewBtn('list', 'List')}${viewBtn('columns', 'Columns')}</div>
    </div>${state.showFilters ? filtersHtml() : ''}`;
  }

  function activeFilterCount() {
    const f = state.filters;
    return (f.contact ? 1 : 0) + (f.source ? 1 : 0) + (f.whyNow ? 1 : 0) + (f.attention ? 1 : 0);
  }

  // The old All leads column filters, as one row of plain choices.
  function filtersHtml() {
    const f = state.filters;
    const sel = (key, label, opts) => `<label class="flex flex-col gap-1 text-xs font-semibold text-gray-700">${label}
        <select data-lb-filter="${key}" class="min-h-[40px] px-2 rounded-lg border border-gray-300 text-sm font-normal bg-white">
          ${opts.map(([v, l]) => `<option value="${v}" ${f[key] === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>`;
    const tick = (key, label) => `<label class="inline-flex items-center gap-1.5 text-sm text-gray-800 cursor-pointer min-h-[40px]"><input type="checkbox" data-lb-filter="${key}" ${f[key] ? 'checked' : ''} class="h-4 w-4"> ${label}</label>`;
    return `<div class="flex flex-wrap items-end gap-3 bg-white border border-gray-200 rounded-xl px-4 py-3">
      ${sel('contact', 'Contact', [['', 'Any'], ['yes', 'Has an email address'], ['no', 'No email address yet']])}
      ${sel('source', 'Came from', [['', 'Anywhere'], ['agent', 'Found by a search'], ['manual', 'Added by you'], ['csv_import', 'Imported list'], ['chat', 'Added in chat'], ['integration', 'A connected app']])}
      ${tick('whyNow', 'Fresh “Why now” reason')}
      ${tick('attention', 'Needs fixing')}
      ${activeFilterCount() ? '<button type="button" data-lb-clearfilters class="min-h-[40px] px-3 text-sm font-semibold text-gray-600 underline cursor-pointer">Clear filters</button>' : ''}
    </div>`;
  }

  // "Can't send yet": the two things that stop every email (assistants.js _rqOutreachReadinessHtml).
  function bannersHtml() {
    const r = state.readiness;
    if (!r) return sendJobHtml();
    const waiting = (state.counts?.stages?.to_approve || 0) + (state.counts?.needsYou?.attention || 0);
    const out = [];
    if (r.postalAddress === false) {
      out.push(`<div role="status" class="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span class="font-semibold">No outreach can be sent yet.</span>
        <span>Add your business postal address in Business Information. Anti-spam law requires one in every outreach email.</span></div>`);
    }
    if (r.provider === 'none' && waiting) {
      out.push(`<div role="status" class="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span class="font-semibold">No inbox connected.</span>
        <span>Emails you approve can’t go out until you connect Gmail or Outlook. You can still copy each email and send it yourself.</span>
        <button type="button" data-lb-connect class="btn-primary min-h-[36px] px-3 rounded-lg text-sm font-bold cursor-pointer">Connect your inbox</button></div>`);
    }
    return out.join('') + sendJobHtml();
  }

  // The background run (Phase 1b): progress, why it paused, Stop / Resume. A finished run stays a few days.
  function sendJobHtml() {
    const g = state.sendJob;
    const j = g && g.job;
    const singles = (g && g.waitingSingles) || 0;
    const box = (tone, inner) => `<div role="status" class="flex flex-wrap items-center gap-3 rounded-xl border ${tone} px-4 py-3 text-sm">${inner}</div>`;
    const btn = (act, label) => `<button type="button" data-lb-sendjob="${act}" data-lb-jobid="${j ? j.id : ''}" ${state.busy === 'sendjob' ? 'disabled' : ''} class="btn-secondary border min-h-[36px] px-3 rounded-lg text-sm font-bold cursor-pointer disabled:opacity-60">${label}</button>`;
    if (!j) {
      if (!singles) return '';
      return box('border-sky-200 bg-sky-50 text-sky-900', `<span><span class="font-semibold">${fmt(singles)} approved ${singles === 1 ? 'email is' : 'emails are'} waiting to send.</span> You reached today’s limit of ${fmt(g.cap?.perDay || 50)} first emails, so ${singles === 1 ? 'it goes' : 'they go'} out on the next working day.</span>`);
    }
    if (j.status === 'running') {
      return box('border-sky-200 bg-sky-50 text-sky-900', `<span><span class="font-semibold">Sending in the background: ${fmt(j.sent)} of ${fmt(j.total)} sent</span>${j.skipped ? `, ${fmt(j.skipped)} skipped (back in To approve)` : ''}. ${j.waiting ? `${fmt(j.waiting)} to go, up to ${fmt(g.cap?.perDay || 50)} each working day between 9am and 5pm: about ${fmt(j.days)} working ${j.days === 1 ? 'day' : 'days'} left.` : 'Finishing the last ones.'}</span>${btn('stop', 'Stop sending')}`);
    }
    if (j.status === 'paused') {
      const why = { no_provider: 'No sending inbox is connected.', not_connected: 'Your sending inbox is disconnected.', no_postal_address: 'Your business postal address is missing.', task_limit: 'This month’s task allowance is used up.', approver_left: 'The person who approved these emails can no longer use this assistant.' }[j.pauseReason] || j.pauseDetail || 'Something needs your attention.';
      const connect = (j.pauseReason === 'not_connected' || j.pauseReason === 'no_provider') ? '<button type="button" data-lb-connect class="btn-primary min-h-[36px] px-3 rounded-lg text-sm font-bold cursor-pointer">Reconnect your inbox</button>' : '';
      return box('border-amber-300 bg-amber-50 text-amber-900', `<span><span class="font-semibold">Sending has paused: ${esc(why)}</span> ${fmt(j.sent)} of ${fmt(j.total)} sent, ${fmt(j.waiting)} waiting. Fix it, then resume.</span>${connect}${btn('resume', 'Resume sending')}${btn('stop', 'Stop sending')}`);
    }
    if (j.status === 'done') {
      return box('border-emerald-200 bg-emerald-50 text-emerald-900', `<span><span class="font-semibold">Background sending finished: ${fmt(j.sent)} sent.</span>${j.skipped ? ` ${fmt(j.skipped)} skipped and back in To approve.` : ''}</span>`);
    }
    return '';
  }

  let sendJobTimer = null;
  async function loadSendJob() {
    const forAssistant = state.assistantId;
    if (!forAssistant) return;
    let data = null;
    try {
      const res = await fetch(`/.netlify/functions/lead-send-jobs?assistantId=${encodeURIComponent(forAssistant)}`, { credentials: 'same-origin' });
      data = res.ok ? await res.json() : null;
    } catch { data = null; }
    if (state.assistantId !== forAssistant) return;
    state.sendJob = data;
    render();
    // While a run is going, look again every minute (only while the board is on the page).
    clearTimeout(sendJobTimer);
    if (data?.job?.status === 'running') sendJobTimer = setTimeout(() => { if (host()?.isConnected) loadSendJob(); }, 60_000);
  }

  async function loadReadiness() {
    const forAssistant = state.assistantId;
    let readiness = null;
    try {
      const res = await fetch('/.netlify/functions/lead-generation', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'outreach_readiness', assistantId: forAssistant }),
      });
      readiness = res.ok ? await res.json() : null;
    } catch { readiness = null; }
    if (state.assistantId !== forAssistant) return;   // switched assistants while it loaded
    state.readiness = readiness;
    render();
    loadSendJob();
  }

  function stageTotal(stage) {
    const g = state.groups[stage];
    if (typeof g.total === 'number') return g.total;
    if (stage === 'deleted') return state.counts?.deleted ?? null;
    return state.counts?.stages?.[stage] ?? null;
  }

  function selectAllLineHtml(stage) {
    const g = state.groups[stage];
    const total = stageTotal(stage) || 0;
    const loadedIds = g.rows.map((r) => r.id);
    const allLoaded = loadedIds.length > 0 && loadedIds.every((id) => state.selected.has(id));
    if (!allLoaded || total <= loadedIds.length) return '';
    const label = STAGE[stage].label;
    const all = state.allIn.has(stage);
    return `<div class="flex flex-wrap items-center gap-2 px-4 py-2 bg-blue-50 border-t border-blue-100 text-xs text-blue-900">
      <span>${all ? `All ${fmt(total)} leads in ${esc(label)} are selected.` : `${fmt(loadedIds.length)} selected in ${esc(label)}.`}</span>
      <button type="button" data-lb-selectall="${stage}" ${state.busy === `select:${stage}` ? 'disabled' : ''}
        class="font-bold underline cursor-pointer disabled:opacity-60">${all ? 'Clear selection' : state.busy === `select:${stage}` ? 'Selecting…' : `Select all ${fmt(total)} in ${esc(label)}`}</button>
    </div>`;
  }

  function rowHtml(r) {
    const s = STAGE[r.stage] || STAGE.new;
    const sel = state.selected.has(r.id);
    const reason = r.stage === 'deleted' ? ((window.LeadRetention?.REASON_LABELS || {})[r.retentionReason] || '')
      : r.stage === 'closed' || r.stage === 'emailed' ? (GROUP_LABEL[r.group] || '') : '';
    return `<tr class="border-t border-gray-100 ${sel ? 'bg-blue-50/60' : 'hover:bg-gray-50'}">
      <td class="pl-4 py-2.5 w-10 align-middle">
        <input type="checkbox" data-lb-select="${r.id}" data-lb-stage="${r.stage}" ${sel ? 'checked' : ''} aria-label="Select ${esc(r.title)}" class="h-4 w-4 cursor-pointer">
      </td>
      <td class="px-2 py-2.5 align-middle min-w-0">
        <button type="button" data-lb-open="${r.id}" class="block w-full text-left cursor-pointer group">
          <span class="block text-sm font-semibold text-gray-900 truncate group-hover:underline">${esc(r.title)}</span>
          <span class="block text-xs text-gray-600 truncate">${esc(metaLine(r)) || '&nbsp;'}</span>
        </button>
      </td>
      <td class="px-2 py-2.5 align-middle whitespace-nowrap">
        <span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold ${s.pill}">${esc(s.label)}</span>
        ${reason ? `<span class="block text-[11px] text-gray-500 mt-0.5">${esc(reason)}</span>` : ''}
      </td>
      <td class="px-2 py-2.5 align-middle">${ratingChip(r.rating)}</td>
      <td class="px-2 py-2.5 align-middle">${nextStepHtml(r)}</td>
      <td class="pl-2 pr-4 py-2.5 align-middle text-xs text-gray-500 whitespace-nowrap">${esc(when(r.updatedAt))}</td>
    </tr>`;
  }

  function groupBodyHtml(stage) {
    const g = state.groups[stage];
    if (g.error) return `<p class="px-4 py-3 text-sm text-red-700 border-t border-gray-100">${esc(g.error)} <button type="button" data-lb-retry="${stage}" class="underline font-bold cursor-pointer">Try again</button></p>`;
    if (!g.loaded && g.loading) return `<p class="px-4 py-3 text-sm text-gray-500 border-t border-gray-100">Loading…</p>`;
    if (g.loaded && !g.rows.length) {
      const msg = state.q || state.rating || activeFilterCount() || (stage === 'closed' && state.closedGroup) ? 'No matches.' : 'Nothing here right now.';
      return `<p class="px-4 py-3 text-sm text-gray-500 border-t border-gray-100">${msg}</p>`;
    }
    const total = stageTotal(stage);
    return `<div class="sm:hidden flex flex-col gap-2 p-3 border-t border-gray-100 bg-gray-50">${g.rows.map(cardHtml).join('')}</div>
      <div class="hidden sm:block overflow-x-auto border-t border-gray-100">
        <table class="w-full min-w-[760px] text-left">
          <thead><tr class="text-[11px] font-bold uppercase tracking-wide text-gray-500">
            <th scope="col" class="pl-4 py-2 w-10"><span class="sr-only">Select</span></th>
            <th scope="col" class="px-2 py-2">Lead</th><th scope="col" class="px-2 py-2">Stage</th>
            <th scope="col" class="px-2 py-2">Rating</th><th scope="col" class="px-2 py-2">Next step</th>
            <th scope="col" class="pl-2 pr-4 py-2">Updated</th>
          </tr></thead>
          <tbody>${g.rows.map(rowHtml).join('')}</tbody>
        </table>
      </div>
      <div class="flex flex-wrap items-center gap-3 px-4 py-2.5 border-t border-gray-100 text-xs text-gray-600">
        <span>Showing ${fmt(g.rows.length)}${total != null ? ` of ${fmt(total)}` : ''}</span>
        ${g.nextCursor ? `<button type="button" data-lb-moreof="${stage}" ${g.loading ? 'disabled' : ''} class="btn-secondary border min-h-[32px] px-3 rounded-lg font-bold cursor-pointer disabled:opacity-60">${g.loading ? 'Loading…' : 'Show 25 more'}</button>` : ''}
      </div>`;
  }

  function groupHtml(stage) {
    const s = STAGE[stage];
    const g = state.groups[stage];
    const collapsed = !!state.collapsed[stage];
    const total = stageTotal(stage);
    const loadedIds = g.rows.map((r) => r.id);
    const allLoaded = loadedIds.length > 0 && loadedIds.every((id) => state.selected.has(id));
    const closedChips = stage === 'closed' && !collapsed
      ? `<div role="group" aria-label="Closed filter" class="flex flex-wrap gap-1.5 px-4 pb-3">${CLOSED_FILTERS.map(([k, l]) => {
          const n = k ? (state.counts?.closedGroups?.[k] || 0) : null;
          const on = state.closedGroup === k;
          return `<button type="button" data-lb-closed="${k}" aria-pressed="${on}" class="min-h-[32px] px-2.5 rounded-full border text-xs font-semibold cursor-pointer ${on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'}">${l}${n != null ? ` <span class="opacity-70">${fmt(n)}</span>` : ''}</button>`;
        }).join('')}</div>`
      : '';
    return `<section data-lb-group="${stage}" class="bg-white border border-gray-200 rounded-xl overflow-hidden" data-no-fold>
      <div class="flex items-center gap-2 pl-4">
        <input type="checkbox" data-lb-selectloaded="${stage}" ${allLoaded ? 'checked' : ''} ${loadedIds.length ? '' : 'disabled'}
          aria-label="Select the loaded leads in ${esc(s.label)}" class="h-4 w-4 cursor-pointer">
        <button type="button" data-lb-toggle="${stage}" aria-expanded="${!collapsed}" class="flex-1 min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 py-3 pr-4 text-left cursor-pointer">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="text-gray-500 transition-transform ${collapsed ? '-rotate-90' : ''}"><path d="M6 9l6 6 6-6"></path></svg>
          <span aria-hidden="true" class="w-2.5 h-2.5 rounded-full ${s.dot}"></span>
          <span class="text-[15px] font-bold text-gray-900">${esc(s.label)}</span>
          <span class="text-sm text-gray-500 font-semibold">${total != null ? fmt(total) : ''}</span>
          <span class="text-xs text-gray-500">${esc(s.hint)}</span>
        </button>
      </div>
      ${closedChips}
      ${collapsed ? '' : `${selectAllLineHtml(stage)}<div data-lb-body="${stage}">${groupBodyHtml(stage)}</div>`}
    </section>`;
  }

  /** One lead as a card: the Columns view, and every group on a phone. */
  function cardHtml(r) {
      const sel = state.selected.has(r.id);
      return `<article class="bg-white border rounded-xl p-3 ${sel ? 'border-blue-300 bg-blue-50/60' : 'border-gray-200'}">
        <div class="flex items-start gap-2.5">
          <input type="checkbox" data-lb-select="${r.id}" data-lb-stage="${r.stage}" ${sel ? 'checked' : ''} aria-label="Select ${esc(r.title)}" class="mt-0.5 h-4 w-4 cursor-pointer">
          <button type="button" data-lb-open="${r.id}" class="flex-1 min-w-0 text-left cursor-pointer group">
            <span class="block text-sm font-semibold text-gray-900 group-hover:underline">${esc(r.title)}</span>
            <span class="block text-xs text-gray-600 truncate">${esc(metaLine(r))}</span>
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 mt-2.5">${ratingChip(r.rating)}${(r.stage === 'closed' && GROUP_LABEL[r.group]) ? `<span class="text-[11px] text-gray-500">${esc(GROUP_LABEL[r.group])}</span>` : ''}</div>
        <div class="mt-2.5">${nextStepHtml(r, true)}</div>
      </article>`;
  }

  function columnHtml(stage) {
    const s = STAGE[stage];
    const g = state.groups[stage];
    const total = stageTotal(stage);
    const cards = g.rows.map(cardHtml).join('');
    const body = g.error
      ? `<p class="text-sm text-red-700 px-1">${esc(g.error)} <button type="button" data-lb-retry="${stage}" class="underline font-bold cursor-pointer">Try again</button></p>`
      : (!g.loaded && g.loading) ? '<p class="text-sm text-gray-500 px-1">Loading…</p>'
      : (g.loaded && !g.rows.length) ? '<p class="text-sm text-gray-500 px-1">Nothing here.</p>'
      : cards;
    return `<section data-lb-group="${stage}" class="w-[17rem] shrink-0 bg-gray-100 rounded-xl p-2.5" data-no-fold>
      <div class="flex items-center gap-2 px-1 pb-2.5">
        <span aria-hidden="true" class="w-2.5 h-2.5 rounded-full ${s.dot}"></span>
        <span class="text-sm font-bold text-gray-900">${esc(s.label)}</span>
        <span class="text-sm text-gray-500">${total != null ? fmt(total) : ''}</span>
      </div>
      <div class="flex flex-col gap-2" data-lb-body="${stage}">${body}
        ${g.nextCursor ? `<button type="button" data-lb-moreof="${stage}" ${g.loading ? 'disabled' : ''} class="min-h-[36px] rounded-lg border border-dashed border-gray-400 text-sm font-semibold text-gray-800 cursor-pointer disabled:opacity-60">${g.loading ? 'Loading…' : `Load more (${fmt(Math.max(0, (total || 0) - g.rows.length))} left)`}</button>` : ''}
      </div>
    </section>`;
  }

  function bulkBarHtml() {
    if (!state.selected.size) return '';
    const A = window.LeadBoardActions;
    const actions = A?.bulkActionsFor ? A.bulkActionsFor(selectionStages()) : [];
    const mixed = selectionStages().size > 1;
    return `<div role="region" aria-label="Bulk actions" class="fixed left-1/2 -translate-x-1/2 bottom-4 z-40 w-[min(1080px,calc(100vw-2rem))] bg-gray-900 text-white rounded-2xl shadow-2xl px-3 py-2.5 flex flex-wrap items-center gap-2">
      <span class="text-sm font-bold px-1.5">${fmt(state.selected.size)} selected</span>
      ${actions.map((a) => `<button type="button" data-lb-bulk="${esc(a.key)}" ${state.busy && state.busy.startsWith('bulk') ? 'disabled' : ''}
        class="min-h-[36px] px-3 rounded-lg text-sm font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60 ${a.primary ? 'bg-white text-gray-900' : a.danger ? 'border border-red-300/60 text-red-100' : 'border border-white/30'}">${esc(a.label)}</button>`).join('')}
      ${mixed ? '<span class="text-xs text-gray-300">Pick leads from one stage for more actions.</span>' : ''}
      <span data-lb-bulkstatus class="text-xs text-gray-200" role="status"></span>
      <button type="button" data-lb-clear class="ml-auto min-h-[36px] px-3 rounded-lg text-sm font-semibold text-gray-300 cursor-pointer">Clear</button>
    </div>`;
  }

  function selectionStages() {
    return new Set(state.selected.values());
  }

  function render() {
    const el = host();
    if (!el || !state.active) return;
    const keepFocus = document.activeElement && document.activeElement.id === 'lb-search' ? document.activeElement.selectionStart : null;
    // A redraw replaces the side panel too: remember which of its buttons had focus, to restore it.
    const panelFocusKey = document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-lb-panel-host]')
      ? document.activeElement.getAttribute('data-lbp') : null;
    const groups = state.view === 'columns'
      ? `<div class="overflow-x-auto pb-2"><div class="flex gap-3 min-w-min">${STAGES.map(columnHtml).join('')}</div></div>`
      : `<div class="flex flex-col gap-3">${LIST_STAGES.map(groupHtml).join('')}</div>`;
    el.innerHTML = `<div class="flex flex-col gap-4 ${state.selected.size ? 'pb-24' : ''}">
      ${headHtml()}
      ${state.countsError ? `<p class="text-sm text-red-700">${esc(state.countsError)}</p>` : ''}
      ${needsYouHtml()}
      ${bannersHtml()}
      ${toolbarHtml()}
      ${groups}
      <div data-lb-panel-host></div>
      ${bulkBarHtml()}
    </div>`;
    if (keepFocus !== null) {
      const input = document.getElementById('lb-search');
      if (input) { input.focus(); try { input.setSelectionRange(keepFocus, keepFocus); } catch { /* type=search */ } }
    }
    if (state.openId) window.LeadBoardActions?.renderPanel?.(state.openId, { ...panelContext(), focusKey: panelFocusKey });
  }

  /** Repaint one group in place (loading a page must not reset the search box or other groups). */
  function renderGroup(stage) {
    const el = host();
    const section = el && el.querySelector(`[data-lb-group="${stage}"]`);
    if (!section) { render(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = state.view === 'columns' ? columnHtml(stage) : groupHtml(stage);
    section.replaceWith(tmp.firstElementChild);
    const bar = el.querySelector('[aria-label="Bulk actions"]');
    const fresh = bulkBarHtml();
    if (bar && !fresh) bar.remove();
    else if (fresh) {
      const t2 = document.createElement('div'); t2.innerHTML = fresh;
      if (bar) bar.replaceWith(t2.firstElementChild); else el.firstElementChild?.appendChild(t2.firstElementChild);
    }
  }

  // ── Follow-up plan (borrowed from the Outreach tab) ──────────────────────────
  // The editor (assistant-follow-up-plan.js) paints into #lead-follow-up-plan, which lives inside the
  // Outreach tab's panel. With that tab hidden, the board lends the element to a pop-up while it is
  // open and puts it back where it came from on close — same editor, same saves.
  function openFollowUpPlan() {
    const el = document.getElementById('lead-follow-up-plan');
    const fup = window.LeadFollowUpPlan;
    if (!el || !fup) { window.showToast?.('The follow-up plan isn’t available here. Ask the chat to show it.', { icon: '⚠️' }); return; }
    const home = { parent: el.parentNode, next: el.nextSibling };
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 bg-gray-900/40 flex items-start justify-center p-4 overflow-y-auto';
    overlay.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Follow-up plan" class="bg-white rounded-2xl shadow-2xl w-full max-w-3xl my-8 p-5">
        <div class="flex items-center justify-between gap-3 mb-3"><h2 class="text-lg font-bold text-gray-900">Follow-up plan</h2>
        <button type="button" data-fup-x aria-label="Close" class="w-10 h-10 rounded-lg hover:bg-gray-100 flex items-center justify-center cursor-pointer">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>
        <div data-fup-slot></div></div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('[data-fup-slot]').appendChild(el);
    if (!fup.isOpen()) fup.toggle();
    const close = () => {
      if (fup.isOpen()) fup.toggle();
      if (home.parent) home.parent.insertBefore(el, home.next);
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      document.querySelector('[data-lb-tools]')?.focus();
    };
    const onKey = (e) => { if (e.key === 'Escape' && !document.getElementById('aura-confirm-modal')) { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('[data-fup-x]').addEventListener('click', close);
    overlay.querySelector('[data-fup-x]').focus();
  }

  // ── Opening one lead from a link (a reply notification, a deep link) ─────────
  async function openLead({ recordId, threadId } = {}) {
    try {
      let id = Number(recordId) || null;
      if (!id && threadId) {
        const res = await fetch('/.netlify/functions/lead-threads', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get', assistantId: state.assistantId, threadId: Number(threadId) }),
        });
        const data = await res.json().catch(() => ({}));
        id = Number(data?.thread?.assistantRecordId) || null;
      }
      if (!id) return;
      const data = await getJson(new URLSearchParams({ assistantId: String(state.assistantId), row: String(id) }));
      if (!data.row) return;
      state.extraRows.set(id, data.row);
      state.openId = id;
      render();
    } catch {
      window.showToast?.('Couldn’t open that lead. It may have been removed.', { icon: '⚠️' });
    }
  }

  // ── Finding a row ─────────────────────────────────────────────────────────────
  function rowById(id) {
    if (state.extraRows.has(id)) return state.extraRows.get(id);
    for (const s of LIST_STAGES) {
      const r = state.groups[s].rows.find((x) => x.id === id);
      if (r) return r;
    }
    return null;
  }

  function panelContext() {
    return {
      assistantId: state.assistantId,
      assistantName: state.assistantName,
      row: rowById(state.openId),
      close: () => { state.openId = null; render(); },
      changed: refreshAfter,
    };
  }

  // ── Events (bound once PER HOST ELEMENT) ───────────────────────────────────────
  // ⚠️ The assistant page is re-injected whenever the user leaves an assistant and comes back (and
  // sometimes twice on one load), which REPLACES #leadboard-host. Wiring "once" globally left the new
  // host with no click handling at all — nothing on the board responded (found on staging,
  // 2026-12-02). So the handlers follow the element: a new host is wired again; the old one is gone.
  let boundEl = null;
  let docBound = false;
  let searchTimer = null;
  function bind() {
    const el = host();
    if (!el || el === boundEl) return;
    boundEl = el;

    el.addEventListener('input', (e) => {
      if (!e.target.matches('[data-lb-search]')) return;
      clearTimeout(searchTimer);
      const v = e.target.value;
      searchTimer = setTimeout(() => {
        state.q = v.trim();
        state.allIn.clear();
        reload();
      }, 300);
    });

    el.addEventListener('change', async (e) => {
      if (e.target.matches('[data-lb-inemails]')) {
        state.inEmails = e.target.checked;
        if (state.q) { state.allIn.clear(); reload(); }
        return;
      }
      const fk = e.target.getAttribute && e.target.getAttribute('data-lb-filter');
      if (fk) {
        state.filters[fk] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        state.allIn.clear();
        reload(); render();
        return;
      }
      const one = e.target.closest('[data-lb-select]');
      if (one) {
        const id = Number(one.getAttribute('data-lb-select'));
        const stage = one.getAttribute('data-lb-stage');
        if (one.checked) state.selected.set(id, stage); else { state.selected.delete(id); state.allIn.delete(stage); }
        renderGroup(stage);
        return;
      }
      const loaded = e.target.closest('[data-lb-selectloaded]');
      if (loaded) {
        const stage = loaded.getAttribute('data-lb-selectloaded');
        const rows = state.groups[stage].rows;
        if (loaded.checked) rows.forEach((r) => state.selected.set(r.id, stage));
        else { rows.forEach((r) => state.selected.delete(r.id)); state.allIn.delete(stage); }
        renderGroup(stage);
      }
    });

    el.addEventListener('click', async (e) => {
      const t = e.target.closest('button');
      if (!t || !el.contains(t)) {
        if ((state.busy === 'menu' || state.busy === 'tools') && !e.target.closest('[role="menu"]')) { state.busy = null; render(); }
        return;
      }
      if (t.matches('[data-lb-more]')) { state.busy = state.busy === 'menu' ? null : 'menu'; render(); return; }
      if (t.matches('[data-lb-tools]')) { state.busy = state.busy === 'tools' ? null : 'tools'; render(); return; }
      if ((state.busy === 'menu' || state.busy === 'tools') && !t.closest('[role="menu"]')) { state.busy = null; }
      const tool = t.getAttribute('data-lb-tool');
      if (tool) {
        state.busy = null; render();
        if (tool === 'import') window.AssistantDataHub?.importLeads?.();
        if (tool === 'export') window.AssistantDataHub?.exportLeads?.();
        if (tool === 'followup') openFollowUpPlan();
        if (tool === 'offer') { await window.LeadBoardActions?.chooseOffer?.(state.assistantId); loadReadiness(); }
        return;
      }

      const goto = t.getAttribute('data-lb-goto');
      if (goto) {
        state.busy = null;
        if (goto === 'ideas') window.LeadBoardActions?.openLeadIdeas?.(state.assistantId);
        else window._activateMainTab?.(goto);
        render();
        return;
      }
      if (t.matches('[data-lb-filters]')) { state.showFilters = !state.showFilters; render(); return; }
      if (t.matches('[data-lb-clearfilters]')) { state.filters = { contact: '', source: '', whyNow: false, attention: false }; state.allIn.clear(); reload(); render(); return; }
      const sj = t.getAttribute('data-lb-sendjob');
      if (sj) {
        state.busy = 'sendjob'; render();
        try {
          const out = await window.LeadBoardActions.sendJobAction(state.assistantId, sj, Number(t.getAttribute('data-lb-jobid')));
          if (out && out.message) window.showToast?.(out.message, { icon: '✅' });
          if (out && !out.cancelled) refreshAfter();
        } catch (err) {
          window.showToast?.(err.message || 'That didn’t work.', { icon: '⚠️' });
        } finally {
          state.busy = null; render();
        }
        return;
      }
      if (t.matches('[data-lb-connect]')) {
        if (typeof window._rqOfferOutreachConnect === 'function') await window._rqOfferOutreachConnect();
        loadReadiness();
        return;
      }
      if (t.matches('[data-lb-add]')) { window.LeadBoardActions?.addLead?.(state.assistantId, refreshAfter); return; }

      const toggle = t.getAttribute('data-lb-toggle');
      if (toggle) {
        state.collapsed[toggle] = !state.collapsed[toggle];
        if (!state.collapsed[toggle] && !state.groups[toggle].loaded) loadGroup(toggle, false);
        render();
        return;
      }
      const moreOf = t.getAttribute('data-lb-moreof');
      if (moreOf) { loadGroup(moreOf, true); return; }
      const retry = t.getAttribute('data-lb-retry');
      if (retry) { loadGroup(retry, false); return; }

      const rating = t.getAttribute('data-lb-rating');
      if (rating !== null) { state.rating = rating; state.allIn.clear(); reload(); render(); return; }
      const closed = t.getAttribute('data-lb-closed');
      if (closed !== null) { state.closedGroup = closed; state.groups.closed = blankGroup(); state.allIn.delete('closed'); loadGroup('closed', false); render(); return; }
      const view = t.getAttribute('data-lb-view');
      if (view) {
        state.view = view; store.set('bms.leadBoard.view', view);
        // Columns show every stage, so load any group that was folded in the list.
        if (view === 'columns') for (const s of STAGES) if (!state.groups[s].loaded) loadGroup(s, false);
        render();
        return;
      }
      const focus = t.getAttribute('data-lb-focus');
      if (focus) {
        for (const s of LIST_STAGES) state.collapsed[s] = s !== focus;
        state.view = 'list';
        if (!state.groups[focus].loaded) loadGroup(focus, false);
        render();
        el.querySelector(`[data-lb-group="${focus}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      const selAll = t.getAttribute('data-lb-selectall');
      if (selAll) {
        if (state.allIn.has(selAll)) {
          for (const [id, st] of [...state.selected]) if (st === selAll) state.selected.delete(id);
          state.allIn.delete(selAll);
          renderGroup(selAll);
          return;
        }
        state.busy = `select:${selAll}`; renderGroup(selAll);
        try {
          const extra = selAll === 'closed' && state.closedGroup ? { group: state.closedGroup } : {};
          const f = state.filters;
          const res = await postJson({ action: 'select', stages: [selAll], q: state.q || undefined, inEmails: state.q && state.inEmails ? true : undefined, rating: state.rating || undefined,
            contact: f.contact || undefined, source: f.source || undefined, whyNow: f.whyNow || undefined, attention: f.attention || undefined, ...extra });
          for (const id of res.ids || []) state.selected.set(Number(id), selAll);
          state.allIn.add(selAll);
          if (res.capped) window.showToast?.(`Selected the first ${fmt(res.ids.length)} of ${fmt(res.total)}. Narrow the search to act on the rest.`, { icon: '⚠️' });
        } catch (err) {
          window.showToast?.(err.message, { icon: '⚠️' });
        } finally {
          state.busy = null; renderGroup(selAll);
        }
        return;
      }
      if (t.matches('[data-lb-clear]')) { state.selected.clear(); state.allIn.clear(); render(); return; }

      const bulk = t.getAttribute('data-lb-bulk');
      if (bulk) {
        const ids = [...state.selected.keys()];
        const status = el.querySelector('[data-lb-bulkstatus]');
        state.busy = `bulk:${bulk}`;
        renderGroupAll();
        try {
          const out = await window.LeadBoardActions.runBulk(bulk, ids, {
            assistantId: state.assistantId,
            stages: selectionStages(),
            progress: (done, total) => { const s = host()?.querySelector('[data-lb-bulkstatus]'); if (s) s.textContent = `${fmt(done)} of ${fmt(total)}…`; },
          });
          if (out && out.cancelled) return;
          if (out && out.message) window.showToast?.(out.message, { icon: out.ok === false ? '⚠️' : '✅' });
          // Leads that were skipped stay ticked so the user can deal with each one.
          const keep = new Set((out && out.skippedIds) || []);
          for (const id of [...state.selected.keys()]) if (!keep.has(id)) state.selected.delete(id);
          // An action that changed nothing (Export CSV) keeps the selection and skips the re-read.
          if (out && out.changed === false) return;
          state.allIn.clear();
          refreshAfter();
        } catch (err) {
          if (status) status.textContent = '';
          window.showToast?.(err.message || 'That didn’t work.', { icon: '⚠️' });
        } finally {
          state.busy = null;
          render();
        }
        return;
      }

      const openId = t.getAttribute('data-lb-open');
      if (openId) { state.openId = Number(openId); render(); return; }

      const act = t.getAttribute('data-lb-act');
      if (act) {
        const id = Number(t.getAttribute('data-lb-id'));
        const row = rowById(id);
        if (act === 'open' || !row) { state.openId = id; render(); return; }
        state.busy = `row:${id}`; renderGroup(row.stage);
        try {
          const out = await window.LeadBoardActions.runRow(act, row, { assistantId: state.assistantId });
          if (out && out.message) window.showToast?.(out.message, { icon: out.ok === false ? '⚠️' : '✅' });
          if (out && out.openPanel) { state.openId = id; }
          if (!out || out.changed !== false) refreshAfter();
        } catch (err) {
          window.showToast?.(err.message || 'That didn’t work.', { icon: '⚠️' });
        } finally {
          state.busy = null; render();
        }
      }
    });

    if (docBound) return;       // the page-wide Escape handler is wired once, not once per host
    docBound = true;
    document.addEventListener('keydown', (e) => {
      if (!state.active || e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]:not([inert]):not(.hidden)')) return; // a pop-up handles its own Esc
      if (state.busy === 'menu' || state.busy === 'tools') { state.busy = null; render(); return; }
      if (state.selected.size && !state.openId) { state.selected.clear(); state.allIn.clear(); render(); }
    });
  }

  function renderGroupAll() { for (const s of LIST_STAGES) renderGroup(s); }

  // ── Public ────────────────────────────────────────────────────────────────────
  window.AssistantLeadBoard = {
    init({ assistantId, assistantName } = {}) {
      const same = state.assistantId === assistantId;
      state.assistantId = assistantId;
      state.assistantName = assistantName || '';
      if (!same) {
        state.selected.clear(); state.allIn.clear(); state.openId = null; state.q = ''; state.rating = ''; state.closedGroup = '';
        state.filters = { contact: '', source: '', whyNow: false, attention: false }; state.inEmails = false; state.showFilters = false;
        state.counts = null; state.readiness = null; state.sendJob = null;
      }
      loadReadiness();
      bind();
      setTucked(true);
      // A reply notification names its thread; LeadThreads.init (called later) would take it.
      if (window._assistantDetailFocusThreadId) {
        state.pendingFocus = { threadId: window._assistantDetailFocusThreadId };
        window._assistantDetailFocusThreadId = null;
      }
      // Counts load eagerly: "waiting on you" is the tab badge, visible from every tab.
      state.gen++;
      for (const s of LIST_STAGES) state.groups[s] = blankGroup();
      loadCounts();
    },
    activate() {
      state.active = true;
      bind();
      render();
      if (state.pendingFocus) { const f = state.pendingFocus; state.pendingFocus = null; openLead(f); }
      for (const s of LIST_STAGES) if ((state.view === 'columns' ? s !== 'deleted' : !state.collapsed[s]) && !state.groups[s].loaded) loadGroup(s, false);
    },
    reset() {
      setTucked(false);
      state.active = false;
      state.assistantId = null;
      state.selected.clear(); state.allIn.clear(); state.openId = null;
      const b = document.getElementById('leadboard-badge');
      if (b) { b.classList.add('hidden'); b.style.display = 'none'; }
    },
    onTab,
    redirectTab,
    openLead,
    /** True while the board is on for the assistant on screen. */
    isOn() { return !!state.assistantId; },
    /** "Needs you" as the board counts it (to approve + replies), or null before the first count. */
    needsYouCount() { const ny = state.counts?.needsYou; return ny ? (ny.toApprove || 0) + (ny.replied || 0) + (ny.attention || 0) : null; },
    /** Emails to approve + replies to answer (not "needs fixing"): for messages about approving. */
    waitingCount() { const ny = state.counts?.needsYou; return ny ? (ny.toApprove || 0) + (ny.replied || 0) : null; },
    /** Re-read everything (another tab or the chat changed leads). */
    refresh() { if (state.assistantId) reload(); },
    _state: state,
  };

  // Another surface changed leads (the chat, the old tabs): re-read if this board is showing.
  for (const ev of ['leads:changed', 'lead:changed', 'records:changed']) {
    window.addEventListener(ev, () => { if (state.active && state.assistantId) reload(); });
  }
})();
