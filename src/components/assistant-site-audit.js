// What work costs comes from Admin → Money → Task costs (/task-costs.js); this keeps a page that didn't load it working.
window.taskCost = window.taskCost || ((kind, fallback) => fallback || '1 task');
/**
 * src/components/assistant-site-audit.js
 * The Mystery Shopper's Website tab — docs/mystery-shopper-plan.md §4.
 *
 * Pages first (owner, 2026-12-03; docs/mystery-shopper-pages-first-plan.md, mock-up
 * docs/mockups/mystery-shopper-pages-mockup.html): a card per page it scores, plus "All pages" (compare them,
 * what's waiting on each, ideas, competitors). A page shows its score, three parts, what the shopper said and its
 * findings under five status filters, the old sub-tabs: To review · In progress · Done · Needs attention ·
 * Archived. With one page there are no cards: that page opens directly. "Check my site now" (several pages:
 * "Check all pages now") queues a check; checks run in the background (site-audit.ts) and this tab polls until
 * one ends.
 *
 * Backed by netlify/functions/site-audits.ts — the SAME actions the chat cards call
 * (chat-session.js → siteaudit:check / siteaudit:save / siteaudit:fix), so the two surfaces can never
 * disagree. Writes made from the chat dispatch `siteaudit:changed`, which reloads this tab.
 *
 * ── What this tab may not do ─────────────────────────────────────────────────
 * Spend without a click. "Check my site now" is the only button that can use a task, and it says so.
 * Mark a fix done: only a later check can, when the old wording has gone from the page.
 *
 * ── Briefs and History ────────────────────────────────────────────────────────
 * A "Brief <name>" click opens that assistant's chat with the brief typed in AND records the brief
 * (site-audits.ts `brief` → site_audit_briefs): the idea leaves "Ideas for your other assistants" (To review)
 * for In progress, and after 30 days Done. Fixes that went live are in Done, dismissed ones and
 * earlier checks' unactioned ideas in Archived. "Undo" puts a brief back.
 *
 * ── "I'll work on this" ────────────────────────────────────────────────────────
 * Each line of "Why your score isn't higher" can be taken on (site-audits.ts `check_work`, the same
 * action as the chat's site_audit_check_update card): In progress, then Done when a later check passes
 * it (site-audit-check-work.ts), or Needs attention after a week.
 *
 * ── "Check if this is done" ───────────────────────────────────────────────────
 * On every fix and score check in progress (`check_item`). Done moves it to Done; if not, the card says
 * what's still missing and offers "Ask <Website Assistant> to make this change" when we host the site
 * (`ask_website`), whose Publish starts the next check (site-audit-recheck.ts).
 *
 * Handlers are bound to `document` once, at load, never from render. Every server value is escaped.
 * ⚠️ The button and section names are quoted to the chat (chat-orchestrator.ts mysteryShopperSurfaces);
 * tests/mystery-shopper-wiring.test.ts fails if they drift apart.
 */
(function () {
  const API = '/.netlify/functions/site-audits';
  const POLL_MS = 5000;
  const HISTORY_PAGE = 20;

  const LENSES = [
    ['clarity', 'First impression', 'A sceptical first-time visitor with five seconds to spare.'],
    ['compete', 'Against competitors', 'A buyer with your competitors open in the next tabs.'],
    ['ai', 'AI search readiness', 'How an AI assistant is likely to read the page — a simulation, not a live search.'],
  ];
  const RUN_WORDS = {
    queued: 'Waiting to start', running: 'Checking now', done: 'Scored', unchanged: 'Nothing had changed — score kept',
    unreadable: 'Could not read the page', failed: 'Did not complete',
  };
  const KIND_WORDS = { baseline: 'First check', weekly: 'Weekly check', manual: 'You asked', public_taster: 'Taster' };
  const IMPACT = { high: ['High impact', 'bg-red-50 text-red-700'], medium: ['Medium impact', 'bg-amber-50 text-amber-700'], low: ['Low impact', 'bg-gray-100 text-gray-600'] };

  const state = {
    assistantId: null,
    assistantName: null,
    data: null,
    loaded: false,
    loadError: null,
    rendered: false,
    settingsOpen: false,
    range: 'month',        // the Results tab's score chart: month | quarter | year
    chartShow: new Set(['overall']),   // the chart's lines with several pages: 'overall' and/or page keys (Results tab)
    pastOpen: false,       // "View past checks"
    whyOpen: false,        // "Why your score isn't higher" expanded
    watching: new Set(),   // "kind:id" of items a "Check if this is done" click is waiting on
    tab: 'review',         // the status filter inside a page: review | progress | done | attention | archived
    page: 'all',           // pages first (2026-12-03): 'all' (the overview) or one page's URL; one page = that page
    pollGrace: 0,          // polls left after a check ends: an extra page's check starts a moment later (FR#76 gap)
    historyShown: 20,      // client-paged: "Show more" adds HISTORY_PAGE
    selected: new Set(),   // tick boxes in a status list: item keys (statusList), cleared on a page / filter change
    folded: new Set(),     // "<filter>|<page key>" of page groups folded shut; open by default
    selectable: new Map(), // key → item, for the list on screen now (its bulk actions)
    bulkBusy: false,       // a bulk action is running: its buttons stay disabled
    note: null,          // { text, tone }
    suggesting: null,      // Settings: 'pages' | 'competitors' while its "Suggest" button waits on the server
    suggestNote: {},       // Settings: what the last "Suggest" click found, by kind: { text, tone, items }
    suggestSeq: 0,         // bumped on every init (assistant switch): a "Suggest" answer from before it is dropped
    pollTimer: null,
  };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  const when = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u || ''; } };
  /** "northgate.example/pricing" — host plus path: for a brief another assistant reads, or a site that isn't theirs. */
  const fullPageName = (u) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, '')}${x.pathname === '/' ? '' : x.pathname.replace(/\/$/, '')}`; } catch { return u || ''; } };
  /**
   * A page of THEIR site named by its path — "/pricing", or "Homepage" — without the site name: they know their own
   * site, and "bemoreswan.com/" on every line took the room (owner, 2026-12-04). Another site keeps its name.
   */
  const pageName = (u) => {
    try {
      const x = new URL(u);
      const main = state.data?.audit?.url ? new URL(state.data.audit.url) : null;
      if (!main || x.hostname.replace(/^www\./, '') !== main.hostname.replace(/^www\./, '')) return fullPageName(u);
      const path = x.pathname.replace(/\/+$/, '');
      return path ? decodeURI(path) : 'Homepage';
    } catch { return u || ''; }
  };
  const dayName = (ymd) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
  const ROLE_FALLBACK = { social_media_manager: 'Social Media Assistant', blog_writer: 'Blog Writing Assistant', campaign_orchestrator: 'Campaign Assistant' };
  const roleLabel = (k) => (window.RoleLabels && window.RoleLabels.get && window.RoleLabels.get(k)) || ROLE_FALLBACK[k] || 'assistant';
  const teamFor = (roleKey) => (state.data?.team || []).find((a) => a.roleKey === roleKey) || null;
  // site_audit_briefs holds briefs sent AND ideas the user rejected (source 'rejected_idea'): both take
  // an idea off To review. Only real briefs are "with your other assistants".
  const allBriefs = () => state.data?.briefs || [];
  const briefs = () => allBriefs().filter((b) => b.source !== 'rejected_idea');
  /** The recorded brief for one of a check's ideas, or for a fix's "say it meanwhile" nudge. */
  const ideaBrief = (runId, i) => allBriefs().find((b) => (b.source === 'idea' || b.source === 'rejected_idea') && b.runId === runId && b.handoffIndex === i) || null;
  const fixBrief = (fixId) => briefs().find((b) => b.source === 'stalled_fix' && b.fixId === fixId) || null;
  /** Same words as src/utils/site-audit-briefs.ts stalledFixBrief — what History records as briefed. */
  const stalledFixBrief = (afterText) => `Please draft a post that leads with this message: "${afterText}". It is how we now describe what we do, and our website will say the same soon. Keep any [placeholders] for me to fill in.`;
  const ideaDraft = (h, page) => `From ${state.assistantName || 'my Mystery Shopper'}'s check of ${fullPageName(page || state.data.audit.url)}: ${h.brief}`;
  /**
   * The check behind an idea: its ideas and the page it read. Each page's newest check (`latestRunIds`, FR#76)
   * has its ideas on To review — only the main page's did, so an extra page's went straight to Archived.
   */
  function ideaRun(runId) {
    const latest = state.data?.latest;
    if (latest && runId === latest.id) return { runId, handoffs: latest.report?.handoffs || [], page: state.data.audit.url };
    const r = (state.data?.pastIdeas || []).find((x) => x.runId === runId);
    return r ? { runId, handoffs: r.handoffs || [], page: r.page || null } : null;
  }
  const latestRunIdSet = () => new Set([...(state.data?.latestRunIds || []).map((x) => x.runId), ...(state.data?.latest ? [state.data.latest.id] : [])]);

  // ── Server ─────────────────────────────────────────────────────────────────
  async function post(payload) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data && data.error) || `Request failed (HTTP ${res.status}).`);
    return data;
  }

  async function load() {
    if (!state.assistantId) return;
    try {
      state.data = await post({ action: 'get', assistantId: state.assistantId });
      state.loadError = null;
      if (state.note?.whileRunning && !inFlight()) state.note = null;
      reportWatched();
    } catch (err) {
      console.error('[AssistantSiteAudit] load failed:', err);
      state.loadError = err.message;
    }
    state.loaded = true;
    rerender();
    schedulePoll();
  }

  const inFlight = () => (state.data?.runs || []).find((r) => r.status === 'queued' || r.status === 'running') || null;

  const itemCheck = (kind, id) => (state.data?.itemChecks || []).find((c) => c.kind === kind && c.itemId === id) || null;
  const itemStillOpen = (kind, id) => (kind === 'fix' ? state.data?.fixes : state.data?.checkWork)?.some((x) => x.id === id && x.status === 'accepted');

  /** The check they asked for has ended: say how it went, once. */
  function reportWatched() {
    if (inFlight() || !state.watching.size) return;
    const open = [...state.watching].filter((k) => { const [kind, id] = k.split(':'); return itemStillOpen(kind, Number(id)); });
    const finished = state.watching.size - open.length;
    state.watching.clear();
    if (finished && !open.length) state.note = { text: "That's done — a check confirmed it, so it's moved to Done." };
    else if (open.length) state.note = { text: "Not done yet. The card in In progress says what's still missing.", tone: 'error' };
  }

  /**
   * Poll only while a check is in flight. The server ends a stuck one, so this always stops. With several pages
   * the next page's check is queued a moment after one ends (FR#76), so a couple more polls follow the end.
   */
  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (inFlight()) { state.pollGrace = multiPage() ? 2 : 0; state.pollTimer = setTimeout(load, POLL_MS); return; }
    if (state.pollGrace > 0) { state.pollGrace -= 1; state.pollTimer = setTimeout(load, POLL_MS); }
  }

  // ── Tab badge + Needs you: everything in To review, across every page ─────
  // Was the undecided suggested fixes only, each named "A suggested fix" (fixes have no title) and opening
  // nothing (owner, 2026-12-03). Now the same items as To review, named by what is wrong, each opening its card.
  const clip = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
  function updateBadge() {
    const el = document.getElementById('site-audit-badge');
    const b = state.data?.audit ? buckets(null) : null;
    const n = b ? counts(b).review : 0;
    if (el) {
      el.textContent = n ? String(n) : '';
      // `hidden` loses to inline-flex in style.css — set style.display too.
      el.classList.toggle('hidden', !n);
      el.style.display = n ? '' : 'none';
    }
    // The page by its path only ("/pricing"), and what waits in words that don't sound like a mistake: it was
    // "missed check …" — the check isn't missed, it is still there, waiting for them (owner, 2026-12-04).
    const where = (page) => (multiPage() && page ? `${pageName(page)} · ` : '');
    const items = !b ? [] : [
      ...b.review.failed.map((x) => ({ key: `failed:${x.page}|${x.o.id}`, page: x.page, label: clip(x.o.label, 80), sub: `${where(x.page)}${x.fx ? 'suggested fix ready to review' : 'how to fix it, ready to review'}` })),
      ...b.review.fixes.map((f) => ({ key: `fix:${f.id}`, page: fixPage(f), label: clip(f.whyItMatters || f.problem || f.location || 'Suggested change', 80), sub: `${where(fixPage(f))}suggested change ready to review` })),
      ...b.review.ideas.map((x) => ({ key: `idea:${x.runId}:${x.i}`, page: x.page || mainUrl(), label: clip(x.h.title, 80), sub: `${where(x.page)}idea for another assistant` })),
    ].slice(0, 4).map((x) => ({ id: x.key, label: x.label, sub: x.sub, open: () => openReviewItem(x.key, x.page) }));
    window._setNeedsYouItems?.(items);
    window._setNeedsYouCount?.(n);
  }

  /** Needs you → this item's card in To review, on its page, opened and briefly marked. */
  function openReviewItem(key, page) {
    state.settingsOpen = false;
    state.tab = 'review';
    state.historyShown = HISTORY_PAGE;
    if (multiPage()) {
      state.page = pageView(page)?.url || 'all';
      state.folded.delete(`review|${groupOf(page)}`);
    }
    render();
    document.getElementById('maintab-btn-website')?.click();
    let tries = 0;
    const find = () => {
      const li = document.querySelector(`#site-audit-host [data-sa-item="${CSS.escape(key)}"]`);
      if (!li) { if (++tries < 20) setTimeout(find, 100); return; }
      li.scrollIntoView({ behavior: 'smooth', block: 'center' });
      li.classList.add('ny-flash');
      setTimeout(() => li.classList.remove('ny-flash'), 1800);
    };
    setTimeout(find, 50);
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  function card(inner, extra = '') {
    return `<div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 ${extra}">${inner}</div>`;
  }

  function noteHtml() {
    if (!state.note) return '';
    return `<p class="text-xs font-semibold ${state.note.tone === 'error' ? 'text-red-600' : 'text-emerald-800'} mt-3">${esc(state.note.text)}</p>`;
  }

  /**
   * Settings. The pages it scores sit together in one section (owner, 2026-12-04), as do the competitors; each has a
   * "Suggest" button that fills only the EMPTY boxes (site-audits.ts suggest_pages / suggest_competitors). Nothing is
   * saved until "Save settings", so a suggestion they don't want is just deleted from its box.
   */
  function settingsForm(audit) {
    const v = state.data?.vocab || { conversionGoals: [], weekdays: [], maxCompetitors: 5 };
    const comps = audit?.competitorUrls || [];
    const extras = audit?.extraPages || [];
    const maxExtra = v.maxExtraPages || 8;
    const goal = audit?.conversionGoal || '';
    const goals = v.conversionGoals.includes(goal) || !goal ? v.conversionGoals : [goal, ...v.conversionGoals];
    const inputCls = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm';
    const box = 'rounded-xl border border-gray-200 bg-gray-50/60 p-4 space-y-3';
    const busy = (k) => state.suggesting === k;
    const suggestBtn = (k, label) => `<button type="button" data-sa-suggest="${k}" ${busy(k) ? 'disabled' : ''} class="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 border text-xs font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-wait"><span aria-hidden="true">✨</span>${busy(k) ? 'Looking…' : esc(label)}</button>`;
    const note = (k) => {
      const n = state.suggestNote?.[k];
      if (!n) return `<p data-sa-suggest-note="${k}" class="hidden" aria-live="polite"></p>`;
      return `<div data-sa-suggest-note="${k}" aria-live="polite" class="text-xs ${n.tone === 'error' ? 'text-amber-800' : 'text-emerald-800'}">${esc(n.text)}${(n.items || []).length ? `<ul class="mt-1 space-y-0.5 text-gray-600">${n.items.map((x) => `<li><span class="font-semibold text-gray-800">${esc(x.name)}</span>${x.why ? ` — ${esc(x.why)}` : ''}</li>`).join('')}</ul>` : ''}</div>`;
    };
    return `
      <form data-sa-settings class="space-y-4">
        <section class="${box}" data-sa-settings-pages>
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 class="text-sm font-black text-gray-900">Pages it scores</h4>
              <p class="text-xs text-gray-500 mt-0.5">${audit ? `Your main page, and up to ${esc(maxExtra)} more pages of your own site. Each gets its own score every week; the overall score is the average.` : 'Your homepage, or the page most visitors land on. You can add more pages later.'}</p>
            </div>
            ${audit ? suggestBtn('pages', 'Suggest pages') : ''}
          </div>
          ${audit ? note('pages') : ''}
          <div>
            <label class="block text-xs font-bold text-gray-700 mb-1">Main page <span class="text-red-500">*</span></label>
            <input name="url" type="text" required class="${inputCls}" placeholder="yourbusiness.co.uk" value="${esc(audit?.url || '')}">
            ${audit ? '<p class="text-xs text-gray-500 mt-1">Your homepage or any other page of your site. Change it to score a different page: that page gets its own score, starting with a first check.</p>' : ''}
          </div>
          ${audit ? `<div>
            <label class="block text-xs font-bold text-gray-700 mb-1">Other pages (optional)</label>
            <div class="grid gap-2 sm:grid-cols-2">
              ${Array.from({ length: maxExtra }, (_, i) => `<input name="extraPage" type="text" class="${inputCls}" placeholder="${esc(host(audit.url))}/${['pricing', 'how-it-works', 'about', 'contact', 'services', 'faq', 'reviews', 'book'][i] || 'page'}" value="${esc(extras[i] || '')}">`).join('')}
            </div>
            <p class="text-xs text-gray-500 mt-1">Each page's check that re-scores uses ${window.taskCost('site_audit')}; a page that hasn't changed keeps its score for free.</p>
          </div>` : ''}
        </section>
        <div>
          <label class="block text-xs font-bold text-gray-700 mb-1">Who is it for?</label>
          <textarea name="icp" rows="2" class="${inputCls}" placeholder="e.g. Owners of 10–50 person service firms who are drowning in admin">${esc(audit?.icp || '')}</textarea>
        </div>
        <div>
          <label class="block text-xs font-bold text-gray-700 mb-1">What should a visitor do?</label>
          <select name="conversionGoal" class="${inputCls}">
            <option value="">Choose…</option>
            ${goals.map((g) => `<option value="${esc(g)}" ${g === goal ? 'selected' : ''}>${esc(g)}</option>`).join('')}
          </select>
        </div>
        <section class="${box}" data-sa-settings-competitors>
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 class="text-sm font-black text-gray-900">Competitors (up to ${esc(v.maxCompetitors)})</h4>
              <p class="text-xs text-gray-500 mt-0.5">We read their homepage and up to two more pages (pricing, about), and respect any site that asks crawlers to stay out.</p>
            </div>
            ${suggestBtn('competitors', 'Suggest competitors')}
          </div>
          ${note('competitors')}
          <div class="grid gap-2 sm:grid-cols-2">
            ${Array.from({ length: v.maxCompetitors }, (_, i) => `<input name="competitor" type="text" class="${inputCls}" placeholder="competitor${i + 1}.co.uk" value="${esc(comps[i] || '')}">`).join('')}
          </div>
        </section>
        <div>
          <label class="block text-xs font-bold text-gray-700 mb-1">Weekly check day</label>
          <select name="checkWeekday" class="${inputCls}">
            ${v.weekdays.map((d, i) => `<option value="${i}" ${i === (audit ? audit.checkWeekday : 1) ? 'selected' : ''}>${esc(d)}</option>`).join('')}
          </select>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="submit" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50">${audit ? 'Save settings' : 'Save and check my site'}</button>
          ${audit ? '<button type="button" data-sa-settings-close class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition">Back without saving</button>' : ''}
        </div>
        ${audit ? '' : '<p class="text-xs text-gray-500">Saving starts your first check straight away. It uses ' + window.taskCost('site_audit') + ' from your monthly allowance.</p>'}
      </form>`;
  }

  // Trend colours for the three bars (validated: dataviz validate_palette, light surface). Never the
  // only cue: each bar also says ▲/▼ and by how much, in text.
  const TREND = { up: '#15803d', down: '#dc2626', flat: '#9ca3af' };

  // ── Pages first (2026-12-03) ───────────────────────────────────────────────
  /** Each page's latest check (site-audits.ts `pages`, site-audit-pages.ts), main page first. */
  const pageList = () => state.data?.pages || [];
  /** FR#76: it scores several pages — the main page and up to eight more. */
  const multiPage = () => pageList().length > 1;
  const mainUrl = () => state.data?.audit?.url || null;
  const sameUrl = (a, b) => !!a && !!b && pageKey(a) === pageKey(b);
  const pageView = (u) => pageList().find((p) => sameUrl(p.url, u)) || null;
  /** The page shown now: one of its pages, or null for "All pages". One page only: always that page. */
  function currentPage() {
    if (!multiPage()) return mainUrl();
    if (state.page === 'all') return null;
    return pageView(state.page)?.url || null;
  }
  /** Which page an item belongs to (null: the whole site, e.g. a brief written in chat). */
  const fixPage = (f) => (f && f.pageUrl) || mainUrl();
  const runPage = (r) => (r && r.pageUrl) || mainUrl();
  function briefPage(b) {
    if (b.source === 'stalled_fix') return fixPage((state.data?.fixes || []).find((f) => f.id === b.fixId));
    if (b.runId) return ideaRun(b.runId)?.page || null;
    return null;
  }
  /** Score colours against the TARGET (owner, 2026-12-03), always with the words beside them. */
  function band(score) {
    const t = state.data?.audit?.targetScore ?? 75;
    if (score === null || score === undefined) return ['Not scored yet', 'bg-gray-100 text-gray-600', '#9ca3af'];
    if (score >= t) return ['On target', 'bg-green-50 text-green-700', '#15803d'];
    if (score >= t - 10) return ['Close', 'bg-amber-50 text-amber-800', '#b45309'];
    return ['Needs work', 'bg-red-50 text-red-700', '#dc2626'];
  }
  const changeWords = (now, before) => (now === null || now === undefined ? '' : before === null || before === undefined ? 'first check'
    : now === before ? 'no change' : `${now > before ? '▲ +' : '▼ '}${Math.abs(now - before)}`);
  const changeColour = (now, before) => (now === null || now === undefined || before === null || before === undefined || now === before ? TREND.flat : now > before ? TREND.up : TREND.down);
  function ring(score, size) {
    const r = 18, c = 2 * Math.PI * r, col = band(score)[2], v = score === null || score === undefined ? 0 : Math.max(0, Math.min(100, score));
    return `<svg width="${size}" height="${size}" viewBox="0 0 46 46" aria-hidden="true" class="shrink-0"><circle cx="23" cy="23" r="${r}" fill="none" stroke="#f3f4f6" stroke-width="5"/><circle cx="23" cy="23" r="${r}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${((v / 100) * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 23 23)"/></svg>`;
  }
  /** A page's recent scores as a tiny line (Results tab "Your pages"), oldest first; nothing with under two. */
  function sparkline(url, colour) {
    const k = pageKey(url);
    const pts = (state.data?.scoreHistory || []).filter((h) => h.score !== null && h.score !== undefined && pageKey(h.page || mainUrl()) === k).slice(-12);
    if (pts.length < 2) return '<span class="inline-block w-[72px] text-[10px] text-gray-400">—</span>';
    const W = 72, H = 22;
    // Scaled to its own range (at least 10 points tall), so a page going from 60 to 70 reads as a rise.
    const vals = pts.map((p) => p.score);
    const mid = (Math.max(...vals) + Math.min(...vals)) / 2, span = Math.max(10, Math.max(...vals) - Math.min(...vals));
    const lo = mid - span / 2;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * (W - 4) + 2).toFixed(1)},${(H - 2 - ((p.score - lo) / span) * (H - 4)).toFixed(1)}`).join(' ');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true" class="shrink-0"><path d="${d}" fill="none" stroke="${colour}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }
  /**
   * Results tab, several pages (owner 2026-12-03: "confusing"): one row per page, weakest first — its score, the
   * band in words, the change since its last check and a small line of its recent scores. A row opens that page on
   * the Website tab, where its findings are.
   */
  function pagesBlock() {
    const order = pageList().slice().sort((x, y) => (x.score ?? -1) - (y.score ?? -1));
    const rows = order.map((p) => {
      const has = p.score !== null && p.score !== undefined;
      const [words, pillCls, col] = band(p.score);
      const change = changeWords(p.score, p.previousScore);
      return `
      <li><button type="button" data-sa-results-page="${esc(p.url)}" class="w-full text-left rounded-lg px-3 py-2.5 hover:bg-gray-50 transition flex items-center gap-3 flex-wrap sm:flex-nowrap">
        <span class="flex-1 min-w-[140px]">
          <span class="block text-sm font-semibold text-gray-900 break-all">${esc(pageName(p.url))}</span>
          ${p.main ? '<span class="block text-[11px] text-gray-500">Main page</span>' : ''}
        </span>
        ${sparkline(p.url, col)}
        <span class="w-[64px] text-right text-sm font-black text-gray-900 whitespace-nowrap">${has ? `${esc(p.score)}<span class="text-[11px] font-bold text-gray-400">/100</span>` : '—'}</span>
        <span class="w-[96px]"><span class="text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${pillCls}">${esc(words)}</span></span>
        <span class="w-[72px] text-xs whitespace-nowrap" style="color:${changeColour(p.score, p.previousScore)}">${esc(change || '')}</span>
        <span class="text-xs font-bold text-emerald-800 whitespace-nowrap" aria-hidden="true">Open →</span>
        <span class="sr-only"> — open it on the Website tab</span>
      </button></li>`;
    }).join('');
    return `
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-sm font-black text-gray-900">Your pages</h3>
        <p class="text-[11px] text-gray-500">Weakest first · open a page to see what the shopper found</p>
      </div>
      <ul class="mt-2 divide-y divide-gray-100" data-sa-page-scores>${rows}</ul>`;
  }
  function scoreBlock(audit, latest) {
    // Several pages (FR#76): the headline is the overall score — the average of each page's latest score,
    // the number the target is set against — then each page as a bar. One page: its three parts.
    const multi = multiPage();
    const score = multi ? (audit.overallScore ?? null) : audit.currentScore;
    const main = pageList()[0] || null;
    const lenses = main?.lenses || latest?.scores?.lenses || {};
    const prev = main?.previousLenses || null;
    const delta = (!multi && score !== null && audit.baselineScore !== null && score !== audit.baselineScore)
      ? `${score > audit.baselineScore ? '+' : ''}${score - audit.baselineScore} since your first check` : '';
    const bars = LENSES.map(([k, label, help]) => {
      const l = lenses[k];
      const v = l && l.score !== null && l.score !== undefined ? l.score : null;
      const p = prev && prev[k] && prev[k].score !== null && prev[k].score !== undefined ? prev[k].score : null;
      // Up green, down red, unchanged (or nothing to compare with) grey — against the check before.
      const d = v !== null && p !== null ? v - p : null;
      const dir = d === null || d === 0 ? 'flat' : d > 0 ? 'up' : 'down';
      const change = d === null ? 'first check' : d === 0 ? 'no change' : `${d > 0 ? '▲ +' : '▼ '}${Math.abs(d)} since last check`;
      return `
        <div title="${esc(help)}">
          <div class="flex justify-between gap-2 text-xs"><span class="font-bold text-gray-700">${esc(label)}</span><span class="text-gray-600 whitespace-nowrap">${v === null ? 'not scored' : esc(v)}${l && l.partial ? ' · partly checked' : ''} <span class="text-gray-500">· ${esc(change)}</span></span></div>
          <div class="h-2 bg-gray-100 rounded-full mt-1"><div class="h-2 rounded-full" style="background:${TREND[dir]};width:${v === null ? 0 : Math.max(2, Math.min(100, v))}%"></div></div>
        </div>`;
    }).join('');
    const head = `
        <div>
          <p class="text-xs font-bold text-gray-500 uppercase tracking-wider">${multi ? 'Overall website score' : 'Website score'}</p>
          <p class="text-4xl font-black text-gray-900 mt-1" data-sa-headline-score>${score === null ? '—' : esc(score)}<span class="text-base font-bold text-gray-400">/100</span></p>
          <p class="text-xs text-gray-500 mt-1">${multi ? `Average of ${esc(pageList().length)} pages · ` : ''}Target ${esc(audit.targetScore)}${delta ? ` · ${esc(delta)}` : ''}</p>
        </div>`;
    if (multi) {
      const pages = pageList();
      const scored = pages.filter((p) => p.score !== null && p.score !== undefined);
      const t = audit.targetScore ?? 75;
      const onTarget = scored.filter((p) => p.score >= t).length;
      const [words, pillCls] = band(score);
      const gap = score === null ? null : t - score;
      return `
        <div class="flex flex-wrap items-center gap-5">
          ${ring(score, 76)}
          <div class="flex-1 min-w-[180px]">
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wider">Overall website score</p>
            <p class="mt-0.5"><span class="text-4xl font-black text-gray-900" data-sa-headline-score>${score === null ? '—' : esc(score)}</span><span class="text-base font-bold text-gray-400">/100</span>
              ${score === null ? '' : `<span class="ml-2 align-middle text-[11px] font-bold px-2 py-0.5 rounded-full ${pillCls}">${esc(words)}</span>`}</p>
            <p class="text-xs text-gray-600 mt-1">${scored.length === pages.length ? `The average of your ${esc(pages.length)} pages' latest scores.` : `The average of the ${esc(scored.length)} of your ${esc(pages.length)} pages scored so far.`} ${gap === null ? '' : gap > 0 ? `${esc(gap)} below your target of ${esc(t)}.` : `At or above your target of ${esc(t)}.`}</p>
          </div>
          <dl class="grid grid-cols-2 gap-3 text-center">
            <div class="rounded-xl bg-gray-50 px-4 py-2"><dt class="text-[11px] text-gray-500">Pages on target</dt><dd class="text-lg font-black text-gray-900">${esc(onTarget)}<span class="text-xs font-bold text-gray-400"> of ${esc(pages.length)}</span></dd></div>
            <div class="rounded-xl bg-gray-50 px-4 py-2"><dt class="text-[11px] text-gray-500">Target</dt><dd class="text-lg font-black text-gray-900">${esc(t)}</dd></div>
          </dl>
        </div>`;
    }
    return `
      <div class="flex flex-wrap items-end gap-6">${head}
        <div class="flex-1 min-w-[200px] space-y-3">${bars}</div>
      </div>
      <p class="text-[11px] text-gray-500 mt-3"><span style="color:${TREND.up}">▲</span> green: up since the last check · <span style="color:${TREND.down}">▼</span> red: down · grey: no change</p>`;
  }

  // ── Score over time (the Results tab) ──────────────────────────────────────
  // One line per page (Slice 3, 2026-12-03), never one line joining pages (#110: a home page at 90 and a new
  // page's first 55 read as a drop). Several pages: a bold overall line too. Lines 2px, points r=4 with a 2px
  // surface ring, hairline grid, the target as a reference line; a crosshair snaps to the nearest check and a
  // tooltip reads it. A legend names every line (two or more); a table view carries every value.
  const RANGES = [['month', 'Month', 31], ['quarter', 'Quarter', 92], ['year', 'Year', 366]];
  const LINE = '#d6006b';   // one line only: the brand colour, as before
  // Categorical slots in fixed order, by page (dataviz palette; validate_palette light: all checks pass, contrast
  // WARN → the legend and the table view carry identity and values). A page keeps its colour across ranges.
  const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647', '#0e7c86'];
  const OVERALL = '#1f1e1b';
  const fmtDay = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  // Same normalising as site-audit.ts samePage.
  const pageKey = (u) => String(u || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

  /**
   * The chart's lines for the last `days`: every page it scores now (list order), then pages it used to score
   * (faded, "no longer scored"), at most eight; and, with several pages, the overall score after each check —
   * the average of each listed page's latest score up to then, worked out the way site-audit.ts overallScoreOf is.
   * A check that recorded no page is the main page's.
   */
  function chartData(days) {
    const now = mainUrl();
    const listed = (pageList().length ? pageList().map((p) => p.url) : now ? [now] : []);
    const listedKeys = listed.map(pageKey);
    const keyOf = (h) => pageKey(h.page || now);
    const hist = (state.data?.scoreHistory || []).filter((h) => h.score !== null && h.score !== undefined);
    const urls = new Map(listed.map((u) => [pageKey(u), u]));
    for (const h of hist) if (h.page && !urls.has(pageKey(h.page))) urls.set(pageKey(h.page), h.page);
    const one = urls.size === 1;
    const series = [...urls.entries()].slice(0, SERIES.length).map(([key, url], i) => ({
      key, url, colour: one ? LINE : SERIES[i], gone: !listedKeys.includes(key), pts: [],
    }));
    const byKey = new Map(series.map((s) => [s.key, s]));
    const multi = listed.length > 1;
    const from = Date.now() - days * 864e5;
    const last = new Map();
    const events = [];
    for (const h of hist) {
      const k = keyOf(h);
      const isListed = listedKeys.includes(k);
      if (isListed) last.set(k, h.score);
      if (new Date(h.at).getTime() < from) continue;
      const s = byKey.get(k);
      if (!s) continue;
      const vals = [...last.values()];
      const ev = { at: h.at, score: h.score, s, overall: multi && isListed ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null };
      events.push(ev);
      s.pts.push(ev);
    }
    // The overall line takes one point per round of checks: a week's pages are checked minutes apart, and a point
    // after each would draw a staircase. The table keeps the overall after every check.
    const overall = [];
    for (const e of events) {
      if (e.overall === null) continue;
      const prev = overall[overall.length - 1];
      if (prev && new Date(e.at).getTime() - new Date(prev.at).getTime() < 3 * 3600e3) overall[overall.length - 1] = e;
      else overall.push(e);
    }
    // Several pages: only the lines picked above the chart (the overall score by default, owner 2026-12-03 — a
    // line per page at once read as a tangle). The table keeps every check.
    const show = (s) => !multi || state.chartShow.has(s.key);
    const all = series.filter((s) => s.pts.length);
    return {
      series: all.filter(show), allSeries: all, allEvents: events,
      overall: !multi || state.chartShow.has('overall') ? overall : [],
      events: events.filter((e) => show(e.s)), multi,
    };
  }

  function trendCardHtml(audit) {
    const range = RANGES.find((r) => r[0] === state.range) || RANGES[0];
    const { series, overall, events, multi, allSeries, allEvents } = chartData(range[2]);
    const lines = series.length + (overall.length ? 1 : 0);
    const swatch = (colour, bold, gone) => `<span aria-hidden="true" style="display:inline-block;width:16px;height:0;border-top:${bold ? 3 : 2}px ${gone ? 'dashed' : 'solid'} ${colour};opacity:${gone ? 0.5 : 1};vertical-align:middle"></span>`;
    // Several pages: a button per line (overall + each page), on or off; its swatch is the line's key.
    const chip = (key, label, colour, bold, gone) => {
      const on = state.chartShow.has(key);
      return `<button type="button" data-sa-line="${esc(key)}" aria-pressed="${on}" class="flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs transition ${on ? 'border-gray-400 bg-white text-gray-900 font-bold' : 'border-gray-200 bg-gray-50 text-gray-500'}">${swatch(colour, bold, gone)}<span class="break-all">${esc(label)}</span></button>`;
    };
    const picker = multi ? `<div class="flex flex-wrap gap-1.5 mt-2" role="group" aria-label="Lines on the chart" data-sa-chart-legend>
        ${chip('overall', 'Overall', OVERALL, true)}
        ${allSeries.map((s) => chip(s.key, `${pageName(s.url)}${s.gone ? ' (no longer scored)' : ''}`, s.colour, false, s.gone)).join('')}
      </div>` : '';
    const legend = multi ? picker : lines > 1 ? `<ul class="flex flex-wrap mt-2 text-xs text-gray-700" style="column-gap:16px;row-gap:4px" data-sa-chart-legend>
        ${overall.length ? `<li class="flex items-center gap-1.5 font-bold">${swatch(OVERALL, true)} Overall</li>` : ''}
        ${series.map((s) => `<li class="flex items-center gap-1.5">${swatch(s.colour, false, s.gone)} ${esc(pageName(s.url))}${s.gone ? ' <span class="text-gray-500">(no longer scored)</span>' : ''}</li>`).join('')}
      </ul>` : '';
    const what = series.length === 1 && !overall.length
      ? `Every check of <span class="font-semibold text-gray-700">${esc(pageName(series[0].url))}</span>${series[0].gone ? ' (no longer scored)' : ''}`
      : multi ? 'Pick the lines to show: the overall score, and any page you want to follow' : 'Every check of each page';
    const first = events[0], lastEv = events[events.length - 1];
    const label = `Website score over the last ${range[1].toLowerCase()}: ${events.length} check${events.length === 1 ? '' : 's'} of ${series.length} page${series.length === 1 ? '' : 's'}${overall.length ? `, overall from ${overall[0].overall} to ${overall[overall.length - 1].overall}` : first ? `, from ${first.score} to ${lastEv.score}` : ''}`;
    return `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-black text-gray-900">Website score over time</h3>
        <div class="flex items-center gap-0.5 p-0.5 rounded-lg bg-gray-100" role="group" aria-label="Time range">${RANGES.map(([k, l]) => `
          <button type="button" data-sa-range="${k}" aria-pressed="${state.range === k}" class="metrics-period-btn px-2.5 py-1 text-xs font-bold rounded-md transition ${state.range === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}">${l}</button>`).join('')}</div>
      </div>
      <p class="text-xs text-gray-500 mt-1">${what} in the last ${esc(range[1].toLowerCase())}, out of 100.${overall.length ? ' The bold line is the overall score: the average of each page’s latest score.' : ''} The line across is your target (${esc(audit.targetScore)}).</p>
      ${legend}
      ${events.length || overall.length
        ? `<div data-sa-chart class="relative mt-3" style="height:220px" tabindex="0" aria-label="${esc(label)}"></div>
           ${events.length === 1 ? '<p class="text-xs text-gray-500 mt-1">One check so far in this range — the line appears from the next one.</p>' : ''}
           <details class="mt-2"><summary class="text-xs text-gray-500 cursor-pointer">Show as a table</summary>
             <table class="mt-2 text-xs w-full"><thead><tr class="text-left text-gray-500"><th class="py-1 font-semibold">Check</th>${(allSeries || series).length > 1 ? '<th class="py-1 font-semibold">Page</th>' : ''}<th class="py-1 font-semibold">Score</th>${multi ? '<th class="py-1 font-semibold">Overall after it</th>' : ''}</tr></thead>
             <tbody>${(allEvents || events).slice().reverse().map((e) => `<tr class="border-t border-gray-100"><td class="py-1 text-gray-700">${esc(when(e.at))}</td>${(allSeries || series).length > 1 ? `<td class="py-1 text-gray-700 break-all">${esc(pageName(e.s.url))}${e.s.gone ? ' (no longer scored)' : ''}</td>` : ''}<td class="py-1 text-gray-900 font-semibold">${esc(e.score)}</td>${multi ? `<td class="py-1 text-gray-700">${e.overall === null ? '–' : esc(e.overall)}</td>` : ''}</tr>`).join('')}</tbody></table></details>`
        : `<p class="text-sm text-gray-500 mt-3">No checks in the last ${esc(range[1].toLowerCase())}. Run one from the Website tab.</p>`}`;
  }

  let chartObserver = null;
  /** Draw into the chart box at its real width (it is 0 while the Results tab is hidden). */
  function drawChart(box) {
    const range = RANGES.find((r) => r[0] === state.range) || RANGES[0];
    const { series, overall, events: pageEvents } = chartData(range[2]);
    // With only the overall line picked, the pointer reads the overall points.
    const events = pageEvents.length ? pageEvents : overall.map((e) => ({ ...e, score: e.overall, overallOnly: true }));
    const W = box.clientWidth;
    if (!W || !events.length) return;
    const H = 220, L = 30, R = 12, T = 12, B = 26;
    const t0 = Date.now() - range[2] * 864e5, t1 = Date.now();
    const x = (d) => L + ((new Date(d).getTime() - t0) / (t1 - t0)) * (W - L - R);
    const y = (v) => T + (1 - v / 100) * (H - T - B);
    const target = state.data?.audit?.targetScore;
    const grid = [0, 25, 50, 75, 100].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#eceae4" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end" font-size="10" fill="#787263">${v}</text>`).join('');
    const ticks = [t0, (t0 + t1) / 2, t1].map((t, i) => `<text x="${x(t)}" y="${H - 8}" text-anchor="${['start', 'middle', 'end'][i]}" font-size="10" fill="#787263">${esc(fmtDay(t))}</text>`).join('');
    const tgt = Number.isFinite(target) ? `<line x1="${L}" x2="${W - R}" y1="${y(target)}" y2="${y(target)}" stroke="${LINE}" stroke-opacity="0.35" stroke-width="1"/><text x="${L + 4}" y="${y(target) - 4}" text-anchor="start" font-size="10" fill="#5c564b">Target ${esc(target)}</text>` : '';
    const pathOf = (pts, val) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)},${y(val(p)).toFixed(1)}`).join(' ');
    // Pages it no longer scores first (faded, dashed), so the pages it scores now sit on top.
    const ordered = series.filter((s) => s.gone).concat(series.filter((s) => !s.gone));
    const pageLines = ordered.map((s) => `<g opacity="${s.gone ? 0.45 : 1}">
        ${s.pts.length > 1 ? `<path d="${pathOf(s.pts, (p) => p.score)}" fill="none" stroke="${s.colour}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${s.gone ? ' stroke-dasharray="4 3"' : ''}/>` : ''}
        ${s.pts.map((p) => `<circle cx="${x(p.at)}" cy="${y(p.score)}" r="4" fill="${s.colour}" stroke="#ffffff" stroke-width="2"/>`).join('')}</g>`).join('');
    // One round of checks so far: a point, so the legend's "Overall" and its number mark something (review of #1043).
    const overallLine = overall.length > 1
      ? `<path d="${pathOf(overall, (p) => p.overall)}" fill="none" stroke="${OVERALL}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`
      : overall.length === 1 ? `<circle data-sa-overall-point cx="${x(overall[0].at)}" cy="${y(overall[0].overall)}" r="5" fill="${OVERALL}" stroke="#ffffff" stroke-width="2"/>` : '';
    // One direct label: the newest value of the line that matters most (overall, or the one page).
    const head = overall.length ? { at: overall[overall.length - 1].at, v: overall[overall.length - 1].overall } : series.length === 1 ? { at: events[events.length - 1].at, v: events[events.length - 1].score } : null;
    const endLabel = head ? `<text x="${Math.min(x(head.at) + 8, W - R)}" y="${y(head.v) - 8}" text-anchor="${x(head.at) + 40 > W - R ? 'end' : 'start'}" font-size="11" font-weight="700" fill="#1f1e1b">${esc(head.v)}</text>` : '';
    box.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-hidden="true" style="display:block;overflow:visible">${grid}${tgt}${ticks}
        ${pageLines}${overallLine}${endLabel}
        <line data-x-hair x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#787263" stroke-width="1" visibility="hidden"/></svg>
      <div data-tip class="absolute pointer-events-none bg-white border border-gray-200 rounded-lg shadow-sm px-2 py-1 text-xs" style="display:none"></div>`;
    const hair = box.querySelector('[data-x-hair]');
    const tip = box.querySelector('[data-tip]');
    const show = (i) => {
      const p = events[i];
      const px = x(p.at);
      hair.setAttribute('x1', px); hair.setAttribute('x2', px); hair.setAttribute('visibility', 'visible');
      tip.textContent = '';
      const strong = document.createElement('strong'); strong.textContent = `${p.overallOnly ? 'Overall ' : ''}${p.score}/100`;
      tip.append(strong, document.createTextNode(`${!p.overallOnly && series.length > 1 ? ` · ${pageName(p.s.url)}` : ''} · ${when(p.at)}`));
      if (p.overall !== null && !p.overallOnly) tip.append(document.createElement('br'), document.createTextNode(`Overall after it: ${p.overall}/100`));
      tip.style.display = '';
      tip.style.left = `${Math.max(0, Math.min(W - tip.offsetWidth, px - tip.offsetWidth / 2))}px`;
      tip.style.top = `${Math.max(0, y(p.score) - 44)}px`;
      box.dataset.at = String(i);
    };
    // Nearest check to the pointer, across every line (y breaks ties between pages checked together).
    const nearest = (cx, cy) => events.reduce((best, p, i) => {
      const d = Math.hypot(x(p.at) - cx, (y(p.score) - cy) / 4);
      return d < best[1] ? [i, d] : best;
    }, [0, Infinity])[0];
    box.onpointermove = (e) => { const r = box.getBoundingClientRect(); show(nearest(e.clientX - r.left, e.clientY - r.top)); };
    box.onpointerleave = () => { hair.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; };
    // Keyboard: arrows step through the checks in time order (the table view has them all too).
    box.onkeydown = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const cur = box.dataset.at ? Number(box.dataset.at) : events.length - 1;
      show(Math.max(0, Math.min(events.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1))));
    };
    box.onblur = box.onpointerleave;
  }

  /**
   * The Results tab's Mystery Shopper cards: the score (its three parts, or with several pages each page as a
   * bar that opens it on the Website tab), then the score over time, a line per page. They live in the main
   * Results tab (owner, 2026-10-21). The host is made at the top of the Results panel the first time.
   */
  function renderResults(audit, latest) {
    // Only on this assistant's own page: a poll that lands after navigating away must not paint
    // into another assistant's Results tab.
    if (String(window._currentAssistantId) !== String(state.assistantId)) return;
    const panel = document.getElementById('maintab-goals');
    if (!panel) return;
    let host = document.getElementById('site-audit-results-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'site-audit-results-host';
      host.className = 'space-y-4 mb-8';
      panel.prepend(host);
    }
    // "Goals & Metrics" (owner, 2026-12-04; assistants.js _layoutGoalsAndMetrics): these cards are the Metrics.
    const metricsBox = document.getElementById('results-gm-metrics');
    if (metricsBox && host.parentElement !== metricsBox) { metricsBox.prepend(host); host.classList.remove('mb-8'); }
    if (!audit) { host.innerHTML = ''; return; }
    host.innerHTML = card(scoreBlock(audit, latest)) + (multiPage() ? card(pagesBlock()) : '') + card(trendCardHtml(audit)) + card(competitorsCard(audit));
    const box = host.querySelector('[data-sa-chart]');
    if (chartObserver) chartObserver.disconnect();
    if (box) {
      drawChart(box);
      if (typeof ResizeObserver === 'function') {
        chartObserver = new ResizeObserver(() => drawChart(box));
        chartObserver.observe(box);
      }
    }
  }

  function statusLine(audit, latest) {
    const run = inFlight();
    if (run) return `<p class="text-sm font-semibold text-emerald-800">Checking ${esc(multiPage() ? pageName(run.pageUrl || audit.url) : host(audit.url))} now — this takes a minute or two${multiPage() ? ' a page, and your other pages follow' : ''}. You can leave this page.</p>`;
    const newest = (state.data?.runs || [])[0];
    if (!newest) return '<p class="text-sm text-gray-600">No check has run yet.</p>';
    if (newest.status === 'failed' || newest.status === 'unreadable') {
      const why = newest.status === 'unreadable'
        ? 'Your page shows almost no text until JavaScript runs, so there was nothing to read — and many AI crawlers see the same blank page. Ask whoever built the site about server-side rendering.'
        : (newest.error || 'The check did not complete.');
      return `<p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">${esc(when(newest.createdAt))}: ${esc(why)}</p>`;
    }
    const last = (latest ? `Last scored ${esc(when(latest.finishedAt || latest.createdAt))}.` : '')
      + (state.data?.nextCheck ? ` Next weekly check: ${esc(dayName(state.data.nextCheck))}.` : '');
    const unchanged = newest.status === 'unchanged' ? ` Checked again ${esc(when(newest.finishedAt || newest.createdAt))} — nothing had changed, so the score stands.` : '';
    return `<p class="text-xs text-gray-500">${last}${unchanged}</p>`;
  }

  function fixCard(f) {
    const [impactLabel, impactCls] = IMPACT[f.impact] || IMPACT.medium;
    const lens = (LENSES.find((l) => l[0] === f.lens) || [null, ''])[1];
    const accepted = f.status === 'accepted';
    return `
      <div class="border border-gray-200 rounded-xl p-4" data-sa-fix-card="${esc(f.id)}">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold text-gray-900">${esc(f.location || 'Page')}</span>
          ${f.pageUrl && state.data?.audit && pageKey(f.pageUrl) !== pageKey(state.data.audit.url) ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700" data-sa-fix-page>${esc(pageName(f.pageUrl))}</span>` : ''}
          <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${impactCls}">${esc(impactLabel)}</span>
          <span class="text-[10px] text-gray-500">${esc(lens)}</span>
        </div>
        ${linkedLabel(f) ? `<p class="text-[11px] text-gray-500 mt-2" data-sa-fix-for>Puts right: ${esc(linkedLabel(f))}</p>` : ''}
        <p class="text-xs text-gray-700 mt-2">${esc(f.whyItMatters || f.problem)}</p>
        <div class="grid gap-2 mt-3 md:grid-cols-2">
          <div class="bg-gray-50 rounded-lg p-3"><p class="text-[10px] font-bold text-gray-500 uppercase">On your site now</p><p class="text-sm text-gray-700 mt-1 break-words">${esc(f.beforeText)}</p></div>
          <div class="bg-emerald-50 rounded-lg p-3"><p class="text-[10px] font-bold text-emerald-800 uppercase">Suggested</p><p class="text-sm text-gray-900 mt-1 break-words">${esc(f.afterText)}</p></div>
        </div>
        ${/\[[^\]]+\]/.test(f.afterText || '') ? '<p class="text-xs text-amber-700 mt-2">Fill in the parts in [square brackets] with your own real details before you use it.</p>' : ''}
        ${(state.data?.stalled || []).includes(f.id) ? stalledNudge(f) : ''}
        <div class="flex flex-wrap items-center gap-2 mt-3">
          ${accepted
            ? `<span class="text-xs font-semibold text-green-700">You said you'll make this change. Made it? Tell us here, or the next check will spot it.</span>
               <button type="button" data-sa-fix="${esc(f.id)}" data-status="done" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50">I've made this change</button>
               <button type="button" data-sa-fix="${esc(f.id)}" data-status="open" class="text-xs text-gray-500 underline">Undo</button>`
            : `<button type="button" data-sa-fix="${esc(f.id)}" data-status="accepted" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50">I'll make this change</button>
               <button type="button" data-sa-reject-fix="${esc(f.id)}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition disabled:opacity-50">Reject</button>`}
          <button type="button" data-sa-copy="${esc(f.id)}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Copy suggestion</button>
        </div>
        ${accepted ? completionBlock('fix', f.id, `Your page still says "${f.beforeText}", and the suggested wording isn't there yet.`) : ''}
      </div>`;
  }

  /**
   * "Check if this is done" on an item in progress, with what the check it asked for found, and who
   * can make the change. `missing` says, in words for this item, what's still not right.
   */
  function completionBlock(kind, id, missing) {
    if (state.data?.checkWorkAvailable === false) return '';
    const c = itemCheck(kind, id);
    const helper = state.data?.websiteHelper;
    const v = c?.verdict;
    const running = !!inFlight();
    const asked = !!c?.websiteAskedAt;
    let verdict = '';
    if (v === 'checking') verdict = '<p class="text-xs font-semibold text-gray-600 mt-3">Checking your site now…</p>';
    else if (v === 'not_checked') verdict = '<p class="text-xs text-amber-700 mt-3">That check couldn\'t read your page, so this hasn\'t been confirmed. Nothing was charged — try again.</p>';
    else if (v === 'incomplete' || v === 'nothing_changed') {
      verdict = `<div class="bg-amber-50 rounded-lg p-3 mt-3">
        <p class="text-xs font-bold text-amber-800">Not done yet</p>
        <p class="text-xs text-gray-800 mt-1">${esc(missing)}</p>
        ${v === 'nothing_changed' ? '<p class="text-xs text-gray-600 mt-1">Nothing on your page has changed since the last check, so that check was free.</p>' : ''}
        <p class="text-xs text-gray-800 mt-1">${helper ? `Make this change yourself, or ask ${esc(helper.name)} to make it for you. Then check again.` : 'Please make this change on your site, then check again.'}</p>
      </div>`;
    }
    return `${verdict}
      ${asked && helper ? `<p class="text-xs font-semibold text-green-700 mt-3">You've asked ${esc(helper.name)} to make this change. When you publish it, ${esc(state.assistantName || 'your Mystery Shopper')} checks again.</p>` : ''}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        <button type="button" data-sa-check-item="${esc(id)}" data-kind="${kind}" ${running ? 'disabled' : ''} title="A check that re-scores uses ${window.taskCost('site_audit')}. If nothing on your site or your competitors' sites has changed, it's free." class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${v ? 'Check again' : 'Check if this is done'}</button>
        ${helper ? `<button type="button" data-sa-ask-website="${esc(id)}" data-kind="${kind}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Ask ${esc(helper.name)} to make this change</button>` : ''}
      </div>`;
  }

  /** A week after "I'll make this change" and it is still not on the site: say it elsewhere meanwhile. */
  function stalledNudge(f) {
    const done = fixBrief(f.id);
    if (done) {
      return `<p class="mt-3 text-xs text-emerald-800">You briefed ${esc(done.targetName || 'your Social Media Assistant')} on ${esc(when(done.createdAt))} to post the new wording while this waits — it's in In progress.</p>`;
    }
    const social = teamFor('social_media_manager');
    return `
      <div class="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3">
        <p class="text-xs text-amber-800">It has been over a week and this isn't on your site yet. Until it is, ${social ? esc(social.name) : 'a Social Media Assistant'} could put the new wording in front of people in a post.</p>
        ${social
          ? `<button type="button" data-sa-stalled="${esc(f.id)}" class="mt-2 btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Brief ${esc(social.name)}</button>`
          : '<p class="text-xs text-gray-500 mt-1">You don\'t have a Social Media Assistant yet.</p>'}
      </div>`;
  }

  /** One idea for another assistant, with its Brief button (or why there isn't one). */
  function ideaCard(h, runId, i, page) {
    const who = teamFor(h.target);
    return `
      <div class="border border-gray-200 rounded-xl p-4">
        <div class="flex flex-wrap items-center gap-2"><p class="text-xs font-bold text-gray-900">${esc(h.title)}</p>${page && multiPage() && !currentPage() ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700" data-sa-idea-page>From ${esc(pageName(page))}</span>` : ''}</div>
        <p class="text-xs text-gray-700 mt-1">${esc(h.brief)}</p>
        ${who
          ? `<button type="button" data-sa-handoff="${i}" data-run="${esc(runId)}" class="mt-2 btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Brief ${esc(who.name)}</button>`
          : `<p class="text-xs text-gray-500 mt-2">For a ${esc(roleLabel(h.target))} — you don't have one yet.</p>`}
        <button type="button" data-sa-reject-idea="${i}" data-run="${esc(runId)}" class="mt-2 btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Reject</button>
      </div>`;
  }

  /** Target reached: the weekly checks carry on; offer the next page worth working on. */
  function goalBlock(audit) {
    if (audit.status !== 'goal_met') return '';
    const next = state.data?.nextPages || [];
    return `
      <div class="bg-green-50 border border-green-300 rounded-2xl p-5">
        <p class="text-sm font-black text-green-700">Target reached — ${esc(audit.currentScore)}/100</p>
        <p class="text-xs text-green-700 mt-1">${esc(state.assistantName || 'Your Mystery Shopper')} keeps checking ${esc(fullPageName(audit.url))} every week and will tell you if a competitor's change puts it at risk.</p>
        ${next.length ? `
          <p class="text-xs text-gray-700 mt-3">Ready for the next page? Moving on starts a fresh score for that page (its first check uses ${window.taskCost('site_audit')}), and this page stops being checked.</p>
          <div class="flex flex-wrap gap-2 mt-2">${next.map((u) => `<button type="button" data-sa-next-page="${esc(u)}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Work on ${esc(pageName(u))}</button>`).join('')}</div>` : ''}
      </div>`;
  }

  /**
   * "Why your score isn't higher" (was "What the score is missing", which listed the checks the page
   * failed and left the owner with nothing to do — owner, 2026-10-21). Each line now says how much it
   * matters and where to go: the suggested fix for that part of the score, or this assistant's chat
   * with the question typed in.
   */
  const WEIGHT_WORDS = { 3: IMPACT.high, 2: IMPACT.medium, 1: IMPACT.low };
  /** A fix's impact on the same scale as a check's weight, so the merged list sorts them together. */
  const IMPACT_RANK = { high: 3, medium: 2, low: 1 };
  /** What they've said about this line, on its own page (the main page when none is named). */
  const workFor = (checkId, page) => (state.data?.checkWork || []).find((w) => w.checkId === checkId && sameUrl(w.pageUrl, page || mainUrl())) || null;
  /**
   * How to put a score check right, beside it (site-audit-advice.ts via vocab.checkAdvice), with "Copy suggestion" for a
   * site we don't host. Replaced an "Ask <name>…" button that only opened the chat (owner, 2026-12-04).
   */
  const adviceFor = (checkId) => state.data?.vocab?.checkAdvice?.[checkId] || '';
  const adviceBlock = (checkId) => {
    const a = adviceFor(checkId);
    if (!a) return '';
    return `<div class="bg-emerald-50 rounded-lg p-3 mt-3" data-sa-advice>
      <p class="text-[10px] font-bold text-emerald-800 uppercase">How to fix it</p>
      <p class="text-sm text-gray-900 mt-1 break-words">${esc(a)}</p>
    </div>`;
  };
  const copyAdviceBtn = (checkId) => (adviceFor(checkId) ? `<button type="button" data-sa-copy-advice="${esc(checkId)}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Copy suggestion</button>` : '');

  /** Someone has taken this check on and it isn't settled: said they'll work on it, or marked it done and no check has
   *  confirmed it yet. A line a check once confirmed and the latest check found failing again is waiting again. */
  function takenOn(id, page) {
    const w = workFor(id, page);
    // Rejected (2026-12-03): decided, so it leaves To review for Archived.
    return !!w && (w.status === 'accepted' || w.status === 'dismissed' || (w.status === 'done' && w.verifiedRunId == null));
  }
  /** The commitment part of a line: the button, or where it has got to. */
  function checkCommitment(o, page, lastAt) {
    if (state.data?.checkWorkAvailable === false) return '';
    const pg = esc(page || mainUrl() || '');
    const btn = (status, label, primary) => `<button type="button" data-sa-check="${esc(o.id)}" data-page="${pg}" data-status="${status}" class="${primary ? 'btn-primary' : 'btn-secondary border'} px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50">${label}</button>`;
    const undo = (status, label) => `<button type="button" data-sa-check="${esc(o.id)}" data-page="${pg}" data-status="${status}" class="text-xs text-gray-500 underline">${label}</button>`;
    const w = workFor(o.id, page);
    if (w?.status === 'accepted') {
      return `<span class="text-xs font-semibold text-green-700">You said you'll work on this. It's in In progress.</span>${btn('done', "I've done this", true)}${undo('open', 'Undo')}`;
    }
    if (w?.status === 'done' && w.verifiedRunId == null) {
      const seenSince = !!lastAt && new Date(lastAt) > new Date(w.updatedAt);
      return `<span class="text-xs font-semibold ${seenSince ? 'text-amber-700' : 'text-green-700'}">${seenSince ? 'You marked this done, but the last check still found it.' : 'You marked this done. The next check will look for it.'}</span>${undo('accepted', 'Not done after all')}`;
    }
    return `${w ? '<span class="text-xs text-amber-700">This passed a check before, and the last check found it again.</span>' : ''}${btn('accepted', "I'll work on this", true)}${btn('dismissed', 'Reject', false)}`;
  }

  /** A line they took on, for In progress and Needs attention. */
  /** On "All pages" a score check names its page: the same check can be taken on for two pages (review of #1039). */
  const workPagePill = (w) => (multiPage() && !currentPage()
    ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700" data-sa-work-page>${esc(pageName(w.pageUrl || mainUrl()))}</span>` : '');
  function checkWorkCard(w) {
    const [impactLabel, impactCls] = WEIGHT_WORDS[w.weight] || IMPACT.medium;
    const lens = (LENSES.find((l) => l[0] === w.lens) || [null, ''])[1];
    return `
      <div class="border border-gray-200 rounded-xl p-4">
        <div class="flex flex-wrap items-center gap-2">
          ${workPagePill(w)}
          <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${impactCls}">${esc(impactLabel)}</span>
          <span class="text-[10px] text-gray-500">${esc(lens)}</span>
        </div>
        <p class="text-sm text-gray-800 mt-2">${esc(w.label)}</p>
        ${adviceBlock(w.checkId)}
        <div class="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" data-sa-check="${esc(w.checkId)}" data-page="${esc(w.pageUrl || '')}" data-status="done" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50">I've done this</button>
          ${copyAdviceBtn(w.checkId)}
          <button type="button" data-sa-check="${esc(w.checkId)}" data-page="${esc(w.pageUrl || '')}" data-status="open" class="text-xs text-gray-500 underline">Undo</button>
        </div>
        ${completionBlock('check', w.id, `The last check still found this: ${w.label}`)}
      </div>`;
  }

  /**
   * The score check a fix puts right (site_audit_fixes.check_id — the shopper names it and the server keeps it only
   * when the page failed that check), on the same page. Never guessed from the part of the score: an unlinked fix is
   * its own card (review of #1055).
   */
  const isLinked = (f, checkId, page) => !!f.checkId && f.checkId === checkId && sameUrl(fixPage(f), page || mainUrl());
  /** The words of the check a fix puts right, from its page's latest check or the work saved on it. '' when unknown. */
  function linkedLabel(f) {
    if (!f.checkId) return '';
    const o = (pageView(fixPage(f))?.failed || []).find((x) => x.id === f.checkId);
    const w = (state.data?.checkWork || []).find((x) => x.checkId === f.checkId && sameUrl(x.pageUrl || mainUrl(), fixPage(f)));
    return o?.label || w?.label || '';
  }

  /**
   * One failed check (a page's latest check) with what to do. With its own suggested fix (`fx`, linked by check_id),
   * the fix is shown right here — what the page says now and the suggested wording — with "I'll make this change"
   * (the fix, which stands for the check while it's in progress), "Reject" (the fix and the check) and "Copy" (owner,
   * 2026-12-03). Without one: "I'll work on this", "Reject" and "Ask".
   */
  function failedItem(o, page, lastAt, fx) {
    const pv = pageView(page);
    const [w, cls] = WEIGHT_WORDS[o.weight] || IMPACT.medium;
    const lens = (LENSES.find((l) => l[0] === o.lens) || [null, ''])[1];
    const pagePill = multiPage() && !currentPage() ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700" data-sa-work-page>${esc(pageName(page))}</span>` : '';
    const head = `<div class="flex flex-wrap items-center gap-2">${pagePill}<span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${cls}">${esc(w)}</span><span class="text-[10px] text-gray-500">${esc(lens)}</span></div>
      <p class="text-sm font-semibold text-gray-900 mt-2">${esc(o.label)}</p>`;
    if (fx) {
      const btn = 'px-3 py-1.5 text-xs font-bold rounded-lg transition disabled:opacity-50';
      return `<div class="border border-gray-200 rounded-xl p-4" data-sa-fix-card="${esc(fx.id)}" data-sa-linked>
        ${head}
        ${fx.whyItMatters ? `<p class="text-xs text-gray-600 mt-1">${esc(fx.whyItMatters)}</p>` : ''}
        <p class="text-[11px] font-bold text-gray-700 mt-3">Suggested fix${fx.location ? ` · ${esc(fx.location)}` : ''}</p>
        <div class="grid gap-2 mt-1.5 md:grid-cols-2">
          <div class="bg-gray-50 rounded-lg p-3"><p class="text-[10px] font-bold text-gray-500 uppercase">On your site now</p><p class="text-sm text-gray-700 mt-1 break-words">${esc(fx.beforeText)}</p></div>
          <div class="bg-emerald-50 rounded-lg p-3"><p class="text-[10px] font-bold text-emerald-800 uppercase">Suggested</p><p class="text-sm text-gray-900 mt-1 break-words">${esc(fx.afterText)}</p></div>
        </div>
        ${/\[[^\]]+\]/.test(fx.afterText || '') ? '<p class="text-xs text-amber-700 mt-2">Fill in the parts in [square brackets] with your own real details before you use it.</p>' : ''}
        <div class="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" data-sa-fix="${esc(fx.id)}" data-status="accepted" class="btn-primary ${btn}">I'll make this change</button>
          ${state.data?.checkWorkAvailable === false
            ? `<button type="button" data-sa-reject-fix="${esc(fx.id)}" class="btn-secondary border ${btn}">Reject</button>`
            : `<button type="button" data-sa-reject-linked="${esc(fx.id)}" data-check="${esc(o.id)}" data-page="${esc(page || mainUrl() || '')}" class="btn-secondary border ${btn}">Reject</button>`}
          <button type="button" data-sa-copy="${esc(fx.id)}" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Copy suggestion</button>
        </div>
      </div>`;
    }
    return `<div class="border border-gray-200 rounded-xl p-4">
      ${head}
      ${adviceBlock(o.id)}
      <div class="flex flex-wrap items-center gap-2 mt-3">
        ${checkCommitment(o, page, pv?.at || lastAt)}
        ${copyAdviceBtn(o.id)}
      </div>
    </div>`;
  }

  const SOURCE_WORDS = { idea: 'An idea from a check', stalled_fix: 'To post the new wording while your website change waits', chat: 'From your chat' };

  /** Marked done, no check has confirmed it, and the page's check since then still failed it. */
  function stillFound(w) {
    if (w.verifiedRunId != null) return false;
    const pv = pageView(w.pageUrl || mainUrl());
    return !!pv && !!pv.at && new Date(pv.at) > new Date(w.updatedAt) && (pv.failed || []).some((o) => o.id === w.checkId);
  }

  function historyItem(e) {
    const pill = (text, cls) => `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${cls}">${esc(text)}</span>`;
    if (e.kind === 'fix') {
      const f = e.f;
      const live = f.status === 'done';
      // Done by a check (verifiedRunId) or by the user's "I've made this change" — which the next
      // check that can see the change confirms.
      const confirmed = live && f.verifiedRunId != null;
      const mate = rejectedMate(f);
      // The wording found on the page (site-audit-live-text.ts). Not found, a suggestion with a
      // [placeholder] left in it is still only a suggestion: never call it what the site says now.
      const nowText = live ? f.liveText || f.afterText : f.afterText;
      const isNow = live && (!!f.liveText || !/\[[^\]]+\]/.test(f.afterText || ''));
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="flex flex-wrap items-center gap-2">
            ${confirmed ? pill('Live on your site', 'bg-green-50 text-green-700') : live ? pill('You marked this done', 'bg-green-50 text-green-700') : pill('Rejected', 'bg-gray-100 text-gray-600')}
            <span class="text-xs font-bold text-gray-900">${esc(mate ? mate.label : f.location || 'Page')}</span>
            <span class="text-[10px] text-gray-500">${confirmed ? `Confirmed by a check ${esc(when(f.updatedAt))}` : live ? `Marked done ${esc(when(f.updatedAt))}` : `Rejected ${esc(when(f.updatedAt))}`} · suggested ${esc(when(f.createdAt))}</span>
          </div>
          <div class="grid gap-2 mt-2 md:grid-cols-2">
            <div class="bg-gray-50 rounded-lg p-2"><p class="text-[10px] font-bold text-gray-500 uppercase">${live ? 'Was' : 'On your site'}</p><p class="text-xs text-gray-700 mt-0.5 break-words">${esc(f.beforeText)}</p></div>
            <div class="bg-emerald-50 rounded-lg p-2"><p class="text-[10px] font-bold text-emerald-800 uppercase">${isNow ? 'Now' : 'Suggested'}</p><p class="text-xs text-gray-900 mt-0.5 break-words">${esc(nowText)}</p></div>
          </div>
          ${confirmed ? '' : live
            ? `<button type="button" data-sa-fix="${esc(f.id)}" data-status="accepted" class="mt-2 text-xs text-gray-500 underline">Not done after all</button>`
            : `<button type="button" data-sa-fix="${esc(f.id)}" data-status="open"${mateToRestore(f) ? ` data-check="${esc(mate.checkId)}" data-page="${esc(mate.pageUrl || '')}"` : ''} class="mt-2 text-xs text-gray-500 underline">Bring back</button>`}
        </div>`;
    }
    if (e.kind === 'check' && e.w.status === 'dismissed') {
      const w = e.w;
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="flex flex-wrap items-center gap-2">
            ${pill('Rejected', 'bg-gray-100 text-gray-600')}
            ${workPagePill(w)}
            <span class="text-[10px] text-gray-500">Score check · rejected ${esc(when(w.updatedAt))}</span>
          </div>
          <p class="text-xs text-gray-700 mt-2">${esc(w.label)}</p>
          ${pageView(w.pageUrl || mainUrl()) ? `<button type="button" data-sa-check="${esc(w.checkId)}" data-page="${esc(w.pageUrl || '')}" data-status="open" class="mt-2 text-xs text-gray-500 underline">Bring back</button>` : '<p class="text-[11px] text-gray-500 mt-2">It no longer scores this page.</p>'}
        </div>`;
    }
    if (e.kind === 'check') {
      const w = e.w;
      const confirmed = w.verifiedRunId != null;
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="flex flex-wrap items-center gap-2">
            ${pill(confirmed ? 'Passed a check' : 'You marked this done', 'bg-green-50 text-green-700')}
            ${workPagePill(w)}
            <span class="text-[10px] text-gray-500">${confirmed ? `Confirmed by a check ${esc(when(w.updatedAt))}` : `Marked done ${esc(when(w.updatedAt))}`}</span>
          </div>
          <p class="text-xs text-gray-700 mt-2">${esc(w.label)}</p>
          ${stillFound(w) ? '<p class="text-xs font-semibold text-amber-700 mt-1" data-sa-still-found>You marked this done, but the last check still found it.</p>' : ''}
          ${confirmed || !pageView(w.pageUrl || mainUrl()) ? '' : `<button type="button" data-sa-check="${esc(w.checkId)}" data-page="${esc(w.pageUrl || '')}" data-status="accepted" class="mt-2 text-xs text-gray-500 underline">Not done after all</button>`}
        </div>`;
    }
    if (e.kind === 'rejected') {
      const b = e.b;
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="flex flex-wrap items-center gap-2">
            ${pill('Rejected', 'bg-gray-100 text-gray-600')}
            ${b.title ? `<span class="text-xs font-bold text-gray-900">${esc(b.title)}</span>` : ''}
            <span class="text-[10px] text-gray-500">Idea for a ${esc(roleLabel(b.targetRole))} · rejected ${esc(when(b.createdAt))}</span>
          </div>
          <p class="text-xs text-gray-700 mt-2">${esc(b.brief)}</p>
          <button type="button" data-sa-unbrief="${esc(b.id)}" class="mt-2 text-xs text-gray-500 underline">Bring back</button>
        </div>`;
    }
    if (e.kind === 'brief') {
      const b = e.b;
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="flex flex-wrap items-center gap-2">
            ${pill(`Briefed ${b.targetName || roleLabel(b.targetRole)}`, 'bg-emerald-50 text-emerald-800')}
            ${b.title ? `<span class="text-xs font-bold text-gray-900">${esc(b.title)}</span>` : ''}
            <span class="text-[10px] text-gray-500">${esc(when(b.createdAt))} · ${esc(SOURCE_WORDS[b.source] || '')}</span>
          </div>
          <p class="text-xs text-gray-700 mt-2">${esc(b.brief)}</p>
          <button type="button" data-sa-unbrief="${esc(b.id)}" class="mt-2 text-xs text-gray-500 underline">Undo — not briefed after all</button>
        </div>`;
    }
    const who = teamFor(e.h.target);
    return `
      <div class="border border-gray-200 rounded-xl p-4">
        <div class="flex flex-wrap items-center gap-2">
          ${pill('Not actioned', 'bg-gray-100 text-gray-600')}
          <span class="text-xs font-bold text-gray-900">${esc(e.h.title)}</span>
          <span class="text-[10px] text-gray-500">Idea from the ${esc(when(e.at))} check, for a ${esc(roleLabel(e.h.target))}</span>
        </div>
        <p class="text-xs text-gray-700 mt-2">${esc(e.h.brief)}</p>
        ${who ? `<button type="button" data-sa-handoff="${e.i}" data-run="${esc(e.runId)}" class="mt-2 btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Brief ${esc(who.name)}</button>` : ''}
      </div>`;
  }

  // ── Status filters (were the sub-tabs, owner 2026-10-21) ──────────────────────
  // They follow a suggestion from check to done, left to right. Since pages first (2026-12-03) they sit inside a
  // page, so you never lose which page you're on; "Checks" went — its buttons are the tab's header now. Arrow keys
  // move between them (assistants.js, .site-subtab).
  const SUBTABS = [['review', 'To review'], ['progress', 'In progress'], ['done', 'Done'], ['attention', 'Needs attention'], ['archived', 'Archived']];
  const BRIEF_SETTLE_DAYS = 30;   // a brief is "in progress" while the other assistant works on it

  /**
   * Every suggestion, sorted into the status it belongs in — for one page (`page`), or the whole site (null).
   * The page cards' counts come from here too, so a card's count and the list it opens always agree.
   */
  /**
   * The score check rejected WITH this rejected fix (Reject on a missed check with its own fix): linked by check_id and
   * rejected within two minutes of it — a check rejected on its own another time stays its own entry (review of #1056).
   */
  function rejectedMate(f) {
    if (!f || f.status !== 'dismissed' || !f.checkId) return null;
    const t = new Date(f.updatedAt).getTime();
    return (state.data?.checkWork || []).find((w) => w.status === 'dismissed' && isLinked(f, w.checkId, w.pageUrl)
      && Math.abs(new Date(w.updatedAt).getTime() - t) < 120e3) || null;
  }
  /** Bring back on a fix returns its check too — only while that check's page is still scored (review of #1056). */
  const mateToRestore = (f) => { const m = rejectedMate(f); return m && pageView(m.pageUrl || mainUrl()) ? m : null; };

  function buckets(page) {
    const on = (u) => !page || sameUrl(u, page);
    const fixes = (state.data?.fixes || []).filter((f) => on(fixPage(f)));
    const stalled = new Set(state.data?.stalled || []);
    const latest = state.data?.latest;
    const settled = (b) => Date.now() - new Date(b.createdAt).getTime() > BRIEF_SETTLE_DAYS * 864e5;
    // The page's newest check (the whole site's when no page): a failed or unreadable one needs attention.
    const newest = (state.data?.runs || []).find((r) => on(runPage(r)));
    const pastIdeas = [];
    const newestIds = latestRunIdSet();
    for (const r of state.data?.pastIdeas || []) {
      if (newestIds.has(r.runId) || !on(r.page || mainUrl())) continue;
      (r.handoffs || []).forEach((h, i) => { if (!ideaBrief(r.runId, i)) pastIdeas.push({ kind: 'idea', at: r.at, h, runId: r.runId, i, page: r.page || mainUrl() }); });
    }
    const byNew = (a, b) => new Date(b.at) - new Date(a.at);
    const work = (state.data?.checkWork || []).filter((w) => on(w.pageUrl));
    const stalledChecks = new Set(state.data?.stalledChecks || []);
    // Accepted on a page it no longer scores: no check will ever look at it again.
    const onPage = (w) => w.status === 'accepted' && !!pageView(w.pageUrl);
    const myBriefs = briefs().filter((b) => on(briefPage(b)));
    // Score checks the page failed that nobody has decided on yet ("Why your score isn't higher"), each with its own
    // suggested fix when the shopper linked one. A check whose own fix you said you'll make is handled by that fix (it's
    // in In progress); the fixes not shown inside a check are listed on their own.
    // A fix marked done stands for its check only until the page's next check: if that check still failed it, the check
    // is back in To review (review of #1056 — it would otherwise stay hidden while it kept failing).
    const shown = new Set();
    const handles = (f, page) => f.status === 'accepted' || (f.status === 'done' && f.verifiedRunId == null
      && !(pageView(page)?.at && new Date(pageView(page).at) > new Date(f.updatedAt)));
    const failedNow = pageList().filter((p) => on(p.url)).flatMap((p) => (p.failed || []).filter((o) => !takenOn(o.id, p.url)).map((o) => ({ o, page: p.url })));
    const review = {
      failed: failedNow.filter((x) => !fixes.some((f) => isLinked(f, x.o.id, x.page) && handles(f, x.page)))
        .map((x) => {
          const fx = fixes.find((f) => f.status === 'open' && !shown.has(f.id) && isLinked(f, x.o.id, x.page)) || null;
          if (fx) shown.add(fx.id);
          return { ...x, fx };
        }),
    };
    review.fixes = fixes.filter((f) => f.status === 'open' && !shown.has(f.id));
    return {
      review: {
        fixes: review.fixes,
        failed: review.failed,
        // Every page's newest check, main page first (FR#76).
        ideas: [...newestIds].map(ideaRun).filter((r) => r && on(r.page || mainUrl()))
          .flatMap((r) => r.handoffs.map((h, i) => ({ h, i, runId: r.runId, page: r.page })))
          .filter((x) => !ideaBrief(x.runId, x.i)),
      },
      progress: {
        fixes: fixes.filter((f) => f.status === 'accepted' && !stalled.has(f.id)),
        checks: work.filter((w) => onPage(w) && !stalledChecks.has(w.id)),
        briefs: myBriefs.filter((b) => !settled(b)).map((b) => ({ kind: 'brief', at: b.createdAt, b })).sort(byNew),
      },
      done: [
        ...fixes.filter((f) => f.status === 'done').map((f) => ({ kind: 'fix', at: f.updatedAt, f })),
        ...work.filter((w) => w.status === 'done').map((w) => ({ kind: 'check', at: w.updatedAt, w })),
        ...myBriefs.filter(settled).map((b) => ({ kind: 'brief', at: b.createdAt, b })),
      ].sort(byNew),
      attention: {
        fixes: fixes.filter((f) => f.status === 'accepted' && stalled.has(f.id)),
        checks: work.filter((w) => onPage(w) && stalledChecks.has(w.id)),
        run: newest && (newest.status === 'failed' || newest.status === 'unreadable') ? newest : null,
        // Competitors belong to the whole site: on "All pages", or the one page when there is only one.
        comps: page && multiPage() ? [] : latest?.report?.competitorsUnread || [],
      },
      archived: [
        ...fixes.filter((f) => f.status === 'dismissed').map((f) => ({ kind: 'fix', at: f.updatedAt, f })),
        ...work.filter((w) => w.status === 'dismissed' && !fixes.some((f) => rejectedMate(f) === w)).map((w) => ({ kind: 'check', at: w.updatedAt, w })),
        ...allBriefs().filter((x) => x.source === 'rejected_idea' && on(briefPage(x))).map((x) => ({ kind: 'rejected', at: x.createdAt, b: x })),
        ...pastIdeas,
      ].sort(byNew),
    };
  }

  function counts(b) {
    return {
      review: b.review.fixes.length + b.review.ideas.length + (b.review.failed || []).length,
      progress: b.progress.fixes.length + b.progress.checks.length + b.progress.briefs.length,
      done: b.done.length,
      attention: b.attention.fixes.length + b.attention.checks.length + (b.attention.run ? 1 : 0) + b.attention.comps.length,
      archived: b.archived.length,
    };
  }

  function subtabsHtml(n) {
    const tone = { review: 'bg-amber-100 text-amber-800', attention: 'bg-red-100 text-red-700' };
    return `<div class="tab-scroller border-b border-gray-200 overflow-x-auto overflow-y-hidden">
      <div class="flex gap-1" role="tablist" aria-label="Findings by status">${SUBTABS.map(([k, l]) => {
        const on = state.tab === k;
        const c = n[k] || 0;
        return `<button type="button" role="tab" id="sa-subtab-${k}" data-sa-subtab="${k}" aria-selected="${on}" tabindex="${on ? 0 : -1}"
          class="site-subtab px-3 py-2 text-sm whitespace-nowrap border-b-2 ${on ? 'font-bold text-emerald-800' : 'font-medium text-gray-500 hover:text-gray-700 border-transparent'}">${esc(l)}${c ? ` <span class="ml-1 text-[10px] font-black px-1.5 py-0.5 rounded-full ${tone[k] || 'bg-gray-100 text-gray-600'}">${c}</span>` : ''}</button>`;
      }).join('')}</div></div>`;
  }

  const empty = (text) => `<p class="text-sm text-gray-500">${text}</p>`;

  // ── Status lists, page by page (owner 2026-12-03) ────────────────────────────
  // Each filter lists its items under a heading per page that folds open and shut (several pages only), every item
  // has a tick box, and a bar above acts on the ticked ones with the same actions each item has on its own. Briefing
  // another assistant stays one at a time: it opens a chat.
  const BULK = {
    review: [['accept', "I'll work on these"], ['reject', 'Reject']],
    progress: [['done', "I've done these"], ['undo', 'Undo']],
    attention: [['done', "I've done these"]],
    done: [['notdone', 'Not done after all']],
    archived: [['back', 'Bring back']],
  };
  const fixAct = (f, status) => ({ action: 'fix', fixId: f.id, status, ...(status === 'dismissed' ? { reason: '' } : {}) });
  const checkAct = (checkId, page, status) => ({ action: 'check_work', assistantId: state.assistantId, checkId, status, ...(page ? { pageUrl: page } : {}) });
  // Items: { key, page, label, html, acts: { <bulk action>: request body } }. No acts = no tick box.
  const fixItem = (f, acts) => ({ key: `fix:${f.id}`, page: fixPage(f), label: f.location || f.whyItMatters || 'Suggested fix', html: fixCard(f), acts });
  const workItem = (w, acts) => ({ key: `check:${w.pageUrl || ''}|${w.checkId}`, page: w.pageUrl || mainUrl(), label: w.label, html: checkWorkCard(w), acts });
  function historyEntry(e) {
    if (e.kind === 'fix') {
      const f = e.f;
      const mate = mateToRestore(f);
      const acts = f.status === 'dismissed' ? { back: mate ? [fixAct(f, 'open'), checkAct(mate.checkId, mate.pageUrl, 'open')] : fixAct(f, 'open') }
        : f.verifiedRunId == null ? { notdone: fixAct(f, 'accepted') } : {};
      return { key: `fix:${f.id}`, page: fixPage(f), label: f.location || 'Suggested fix', html: historyItem(e), acts };
    }
    if (e.kind === 'check') {
      const w = e.w;
      const acts = w.status === 'dismissed' ? (pageView(w.pageUrl || mainUrl()) ? { back: checkAct(w.checkId, w.pageUrl, 'open') } : {})
        : w.verifiedRunId == null && pageView(w.pageUrl || mainUrl()) ? { notdone: checkAct(w.checkId, w.pageUrl, 'accepted') } : {};
      return { key: `check:${w.pageUrl || ''}|${w.checkId}`, page: w.pageUrl || mainUrl(), label: w.label, html: historyItem(e), acts };
    }
    if (e.kind === 'rejected') return { key: `brief:${e.b.id}`, page: briefPage(e.b), label: e.b.title || 'Idea', html: historyItem(e), acts: { back: { action: 'unbrief', briefId: e.b.id } } };
    if (e.kind === 'brief') {
      // In progress: "Undo". Done (sent over 30 days ago): each keeps its own Undo, nothing in bulk.
      const acts = state.tab === 'progress' ? { undo: { action: 'unbrief', briefId: e.b.id } } : {};
      return { key: `brief:${e.b.id}`, page: briefPage(e.b), label: e.b.title || 'Brief', html: historyItem(e), acts };
    }
    return { key: `idea:${e.runId}:${e.i}`, page: e.page || mainUrl(), label: e.h.title, html: historyItem(e), acts: {} };
  }

  /** What one filter lists: an intro, cards that aren't a page's (a check that failed, competitors), the sections. */
  function tabSpec(b, pv) {
    const multi = multiPage();
    const tab = state.tab;
    if (tab === 'progress') {
      return {
        intro: `Say you'll make a change or work on a score check and it waits here. The next check looks for it on your page: when it's there, it moves to Done; if it's still missing after a week, to Needs attention. Made one? "Check if this is done" looks now, and uses ${window.taskCost('site_audit')} if the score is worked out again. Briefs sent in the last ${BRIEF_SETTLE_DAYS} days are here too; older ones are in Done.`,
        extra: state.data?.briefsAvailable === false ? card('<p class="text-xs text-amber-700">Briefs to your other assistants aren’t being recorded yet, so they don’t appear here.</p>') : '',
        sections: [
          { title: "Changes you're making", items: b.progress.fixes.map((f) => fixItem(f, { done: fixAct(f, 'done'), undo: fixAct(f, 'open') })) },
          { title: "Score checks you're working on", items: b.progress.checks.map((w) => workItem(w, { done: checkAct(w.checkId, w.pageUrl, 'done'), undo: checkAct(w.checkId, w.pageUrl, 'open') })) },
          { title: 'Briefs with your other assistants', items: b.progress.briefs.map(historyEntry) },
        ],
        empty: 'Nothing in progress. Say “I’ll make this change” on a fix, or “I’ll work on this” on a score check, in To review.',
      };
    }
    if (tab === 'done') {
      return {
        intro: `Fixes a check confirmed are live on your site, score checks your page now passes, and briefs sent over ${BRIEF_SETTLE_DAYS} days ago.`,
        sections: [{ title: null, items: b.done.slice(0, state.historyShown).map(historyEntry) }],
        more: b.done.length > state.historyShown ? b.done.length - state.historyShown : 0,
        empty: 'Nothing yet — a fix lands here when a check finds the new wording on your site.',
      };
    }
    if (tab === 'attention') {
      const a = b.attention;
      const why = a.run && (a.run.status === 'unreadable'
        ? 'Your page shows almost no text until JavaScript runs, so there was nothing to read — and many AI crawlers see the same blank page. Ask whoever built the site about server-side rendering.'
        : (a.run.error || 'The check did not complete.'));
      return {
        intro: "Over a week since you said you'd make these changes or work on these score checks, and the last check didn't find them.",
        extra: [
          a.run ? card(`<h3 class="text-sm font-black text-gray-900">The last check${multi ? ` of ${esc(pageName(runPage(a.run)))}` : ''} didn't finish</h3><p class="text-xs text-gray-700 mt-1">${esc(when(a.run.createdAt))}: ${esc(why)}</p><p class="text-xs text-gray-500 mt-1">Nothing was charged. Try again with "${multi ? 'Check this page now' : 'Check my site now'}".</p>`) : '',
          a.comps.length ? card(`<h3 class="text-sm font-black text-gray-900">Competitors that couldn't be read</h3><ul class="mt-2 space-y-1">${a.comps.map((c) => `<li class="text-xs text-gray-700"><span class="font-bold">${esc(host(c.url))}</span> — ${esc(c.message)}</li>`).join('')}</ul><div class="mt-3"><button type="button" data-sa-edit-competitors class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Edit competitors</button></div>`) : '',
        ].join(''),
        sections: [
          { title: 'Promised, but not on your site yet', items: a.fixes.map((f) => fixItem(f, { done: fixAct(f, 'done') })) },
          { title: 'Score checks still not passing', items: a.checks.map((w) => workItem(w, { done: checkAct(w.checkId, w.pageUrl, 'done') })) },
        ],
        empty: a.run || a.comps.length ? '' : 'Nothing needs you right now.',
      };
    }
    if (tab === 'archived') {
      return {
        intro: `Fixes, score checks and ideas you rejected ("Bring back" returns one to To review), and ideas from earlier checks that nobody acted on. ${esc(state.assistantName || 'Your Mystery Shopper')} doesn't suggest what you rejected again.`,
        sections: [{ title: null, items: b.archived.slice(0, state.historyShown).map(historyEntry) }],
        more: b.archived.length > state.historyShown ? b.archived.length - state.historyShown : 0,
        empty: 'Nothing archived.',
      };
    }
    const anyIdeas = [...latestRunIdSet()].some((id) => (ideaRun(id)?.handoffs || []).length);
    // A server from before `pages` (Slice 1) sends no page list: the one page's missed checks come from its latest check.
    const failed = pv && !pageList().length ? (pv.failed || []).filter((o) => !takenOn(o.id, pv.url)).map((o) => ({ o, page: pv.url })) : (b.review.failed || []);
    // A check with its own fix: accepting takes on the fix (it stands for the check); rejecting rejects both.
    const failedActs = (x) => {
      if (state.data?.checkWorkAvailable === false) return x.fx ? { accept: fixAct(x.fx, 'accepted'), reject: fixAct(x.fx, 'dismissed') } : {};
      const c = (st) => checkAct(x.o.id, x.page, st);
      return x.fx ? { accept: fixAct(x.fx, 'accepted'), reject: [fixAct(x.fx, 'dismissed'), c('dismissed')] } : { accept: c('accepted'), reject: c('dismissed') };
    };
    return {
      intro: `What a buyer's eye looked for and didn't find, and the suggested fixes, most important first — each with its suggested fix or how to fix it ("Copy suggestion" puts it on your clipboard, to paste into your own site builder) — then ideas for your other assistants. A suggested fix shows the wording on your page now beside the suggested wording (every "on your site now" quote was read from your page). Say you'll make a change or work on one and it moves to In progress; "Reject" moves it to Archived; once a check finds it on your page, it moves to Done and the score goes up. An idea opens that assistant's chat with the brief typed in — nothing is sent until you send it.`,
      extra: pv && pv.latestRunId && !(pv.failed || []).length ? `<div data-no-fold>${card('<p class="text-xs text-gray-500">This page passed every check at the last look.</p>')}</div>` : '',
      sections: [
        // One list, most important first: the checks the page missed (each with its own fix, or how to fix it) and the
        // suggested fixes not tied to one — they were two sections, a scroll apart (owner, 2026-12-04).
        { title: multi ? 'Why this page’s score isn’t higher' : "Why your score isn't higher", items: [
          ...failed.map((x) => ({ rank: Number(x.o.weight) || 0, item: { key: `failed:${x.page}|${x.o.id}`, page: x.page, label: x.o.label, html: failedItem(x.o, x.page, pv?.at, x.fx), acts: failedActs(x) } })),
          ...b.review.fixes.map((f) => ({ rank: IMPACT_RANK[f.impact] || 2, item: fixItem(f, { accept: fixAct(f, 'accepted'), reject: fixAct(f, 'dismissed') }) })),
        ].map((x, i) => ({ ...x, i })).sort((p, q) => q.rank - p.rank || p.i - q.i).map((x) => x.item) },
        { title: 'Ideas for your other assistants', items: b.review.ideas.map((x) => ({ key: `idea:${x.runId}:${x.i}`, page: x.page || mainUrl(), label: x.h.title, html: ideaCard(x.h, x.runId, x.i, x.page), acts: { reject: { action: 'brief', assistantId: state.assistantId, source: 'rejected_idea', runId: x.runId, handoffIndex: x.i } } })) },
      ],
      empty: anyIdeas ? 'Nothing to review — you’ve dealt with everything from the last check.' : 'Nothing to review — the next check will look again.',
    };
  }

  /** Which page group an item's page falls in: a listed page's key, 'gone' (a page it no longer scores) or 'site' (no page,
   *  e.g. a brief written in chat). The group tick box uses the same rule. */
  const groupOf = (u) => (!u ? 'site' : pageView(u) ? pageKey(pageView(u).url) : 'gone');
  /** One filter's list: the bulk bar, then a group per page (several pages) or the sections (one page). */
  function statusList(b, pv) {
    const spec = tabSpec(b, pv);
    const multi = multiPage();
    const items = spec.sections.flatMap((x) => x.items);
    state.selectable = new Map(items.filter((x) => Object.keys(x.acts || {}).length).map((x) => [x.key, x]));
    for (const k of [...state.selected]) if (!state.selectable.has(k)) state.selected.delete(k);
    const sel = state.selected;
    const row = (x) => `<li class="flex items-start gap-2 rounded-xl" data-sa-item="${esc(x.key)}">${state.selectable.has(x.key)
      ? `<input type="checkbox" data-sa-sel="${esc(x.key)}" ${sel.has(x.key) ? 'checked' : ''} aria-label="Select: ${esc(x.label)}" class="mt-3.5 h-4 w-4 shrink-0">`
      : '<span class="w-4 shrink-0" aria-hidden="true"></span>'}<div class="flex-1 min-w-0">${x.html}</div></li>`;
    const sectionsOf = (mine) => spec.sections.map((sec) => {
      const these = sec.items.filter((x) => mine.includes(x));
      if (!these.length) return '';
      return `<div>${sec.title ? `<h4 class="text-xs font-black text-gray-700 mb-2">${esc(sec.title)} <span class="font-semibold text-gray-400">(${these.length})</span></h4>` : ''}<ul class="space-y-3">${these.map(row).join('')}</ul></div>`;
    }).join('');
    let body = '';
    if (multi) {
      const groups = [
        ...pageList().map((p) => ({ key: pageKey(p.url), title: pageName(p.url), score: p.score, has: (u) => sameUrl(u, p.url) })),
        { key: 'gone', title: 'Pages it no longer scores', score: null, has: (u) => groupOf(u) === 'gone' },
        { key: 'site', title: 'Whole site', score: null, has: (u) => groupOf(u) === 'site' },
      ];
      body = groups.map((g) => {
        const mine = items.filter((x) => g.has(x.page));
        if (!mine.length) return '';
        const open = !state.folded.has(`${state.tab}|${g.key}`);
        const pick = mine.filter((x) => state.selectable.has(x.key));
        const on = pick.filter((x) => sel.has(x.key)).length;
        return `<section class="bg-white border border-gray-200 rounded-2xl" data-sa-group="${esc(g.key)}">
          <div class="flex items-center gap-2 px-4 py-3">
            ${pick.length ? `<input type="checkbox" data-sa-sel-group="${esc(g.key)}" ${on && on === pick.length ? 'checked' : ''} ${on && on < pick.length ? 'data-sa-partial' : ''} aria-label="Select everything on ${esc(g.title)}" class="h-4 w-4 shrink-0">` : '<span class="w-4 shrink-0" aria-hidden="true"></span>'}
            <button type="button" data-sa-fold="${esc(g.key)}" aria-expanded="${open}" class="flex-1 min-w-0 flex items-center justify-between gap-2 text-left">
              <span class="text-sm font-black text-gray-900 break-all">${esc(g.title)}${g.score !== null && g.score !== undefined ? ` <span class="font-normal text-gray-500">· ${esc(g.score)}/100</span>` : ''}</span>
              <span class="flex items-center gap-1.5 text-xs text-gray-500 whitespace-nowrap">${esc(mine.length)} item${mine.length === 1 ? '' : 's'}<svg data-sa-fold-chevron aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:18px;height:18px;flex-shrink:0;color:#4b5563;transition:transform .15s;transform:rotate(${open ? 0 : -90}deg)"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 9l-7 7-7-7"/></svg></span>
            </button>
          </div>
          ${open ? `<div class="px-4 pb-4 space-y-4 border-t border-gray-100 pt-3">${sectionsOf(mine)}</div>` : ''}
        </section>`;
      }).join('');
    } else if (items.length) {
      body = card(`<div class="space-y-4">${sectionsOf(items)}</div>`);
    }
    const n = [...sel].length;
    const bar = state.selectable.size ? `<div class="flex flex-wrap items-center gap-2 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2" data-sa-bulk-bar>
      <label class="flex items-center gap-2 text-xs font-bold text-gray-700 mr-1"><input type="checkbox" data-sa-sel-all ${n && n === state.selectable.size ? 'checked' : ''} ${n && n < state.selectable.size ? 'data-sa-partial' : ''} class="h-4 w-4">${n ? `${esc(n)} selected` : 'Select all'}</label>
      ${(BULK[state.tab] || []).map(([a, label]) => {
        const c = [...sel].filter((k) => state.selectable.get(k)?.acts[a]).length;
        return `<button type="button" data-sa-bulk="${a}" ${c && !state.bulkBusy ? '' : 'disabled'} class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${esc(label)}${c ? ` (${esc(c)})` : ''}</button>`;
      }).join('')}
      ${n ? '<button type="button" data-sa-sel-clear class="text-xs text-gray-500 underline">Clear</button>' : ''}
    </div>` : '';
    const more = spec.more ? `<button type="button" data-sa-history-more class="text-xs text-gray-500 underline">Show more (${esc(spec.more)} older)</button>` : '';
    return `
      ${spec.extra || ''}
      <div data-no-fold class="space-y-3" data-sa-status-list>
        <p class="text-xs text-gray-500">${spec.intro}</p>
        ${bar}
        ${body || (spec.empty ? card(empty(spec.empty)) : '')}
        ${more}
      </div>`;
  }

  /**
   * "Your competitors" on the Results tab (2026-12-04). It replaced "What your competitors changed" at the foot of the
   * Website tab (#108), which showed the last check only — a rival that changed its headline on Monday read "no change
   * spotted" a week later, while the "Changes spotted" tile counted 30 days of changes nothing listed. Now: how your
   * main page and theirs compare at the last check, the checks you fail against them (each opens its card), and every
   * change in the last 30 days (site-audit-competitors.ts). Read-only: the addresses are edited in Settings.
   */
  function competitorsCard(audit) {
    const comps = audit?.competitorUrls || [];
    const edit = `<button type="button" data-sa-edit-competitors class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">${comps.length ? 'Edit competitors' : 'Add competitors'}</button>`;
    const head = `<div class="flex flex-wrap items-center justify-between gap-2" data-sa-competitors><h3 class="text-sm font-black text-gray-900">Your competitors</h3>${edit}</div>`;
    if (!comps.length) {
      return `${head}<p class="text-xs text-gray-500 mt-1">Add up to ${esc(state.data?.vocab?.maxCompetitors || 5)} and every check compares your main page with theirs side by side, and tells you when they change their headline, prices, proof or offer.</p>`;
    }
    const data = state.data?.competitors || null;
    const days = data?.days || 30;
    const views = data?.competitors || comps.map((url) => ({ url, changes: [], changeCount: 0, weekCount: 0, facts: null }));
    const unread = state.data?.latest?.report?.competitorsUnread || [];
    const total = views.reduce((n, c) => n + (c.changeCount || 0), 0);
    const intro = `<p class="text-xs text-gray-500 mt-1">${total ? `${esc(total)} change${total === 1 ? '' : 's'} spotted in the last ${esc(days)} days.` : `No changes spotted in the last ${esc(days)} days.`}${data?.readAt ? ` Side by side as your main page's last check read them, ${esc(when(data.readAt))}.` : ''}</p>`;

    // Side by side: you first, then each competitor. A page it couldn't read shows dashes and says why below.
    const cols = [{ name: 'You', you: true, f: data?.you || null }, ...views.map((c) => ({ name: host(c.url), f: c.facts }))];
    const cell = (f, fn) => (f ? fn(f) : '<span class="text-gray-400">–</span>');
    const many = (n, first, none) => (n ? `<span class="font-semibold text-gray-900">${esc(n)}</span>${first ? `<span class="block text-gray-500 break-words">“${esc(first)}”</span>` : ''}` : `<span class="text-gray-500">${none}</span>`);
    const rows = [
      ['Headline', (f) => (f.headline ? esc(f.headline) : '<span class="text-gray-500">None found</span>')],
      ['Main button', (f) => (f.button ? esc(f.button) : '<span class="text-gray-500">None near the top</span>')],
      ['Prices shown', (f) => many(f.priceCount, f.prices?.[0], 'None')],
      ['Proof shown', (f) => many(f.proofCount, f.proof?.[0], 'None')],
    ];
    const table = data && (data.you || views.some((c) => c.facts)) ? `
      <div class="overflow-x-auto mt-3"><table class="w-full text-xs align-top" data-sa-competitor-table>
        <thead><tr class="text-left text-[11px] uppercase tracking-wider text-gray-500"><th class="py-1 pr-3 font-bold"></th>${cols.map((c) => `<th class="py-1 pr-3 font-bold ${c.you ? 'text-gray-900' : ''} break-all">${esc(c.name)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(([label, fn]) => `<tr class="border-t border-gray-100"><th scope="row" class="py-2 pr-3 text-left font-semibold text-gray-600 whitespace-nowrap align-top">${label}</th>${cols.map((c) => `<td class="py-2 pr-3 text-gray-700 align-top min-w-[140px]">${cell(c.f, fn)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>` : '';

    // The checks this site fails against them, still waiting on To review — each opens its card on the Website tab.
    // A server from before `pages` (Slice 1) sends no page list: the main page's missed checks from its latest check,
    // as the Website tab does.
    const pv0 = !pageList().length && state.data?.latest ? mainFromLatest(audit, audit.url) : null;
    const failed = !state.data?.audit ? []
      : pv0 ? (pv0.failed || []).filter((o) => !takenOn(o.id, pv0.url)).map((o) => ({ o, page: pv0.url }))
      : (buckets(null).review.failed || []);
    const behind = failed.filter((x) => x.o && x.o.lens === 'compete');
    const ahead = behind.length ? `
      <div class="mt-4">
        <p class="text-xs font-bold text-gray-700">Where they're ahead of you</p>
        <ul class="mt-1 space-y-1" data-sa-competitor-behind>${behind.slice(0, 6).map((x) => `
          <li><button type="button" data-sa-open-item="${esc(`failed:${x.page}|${x.o.id}`)}" data-sa-open-page="${esc(x.page)}" class="text-left text-xs text-gray-800 hover:underline">${esc(x.o.label)}${multiPage() ? ` <span class="text-gray-500">· ${esc(pageName(x.page))}</span>` : ''} <span class="font-bold text-emerald-800 whitespace-nowrap">How to fix it →</span></button></li>`).join('')}
        </ul>
        ${behind.length > 6 ? `<p class="text-[11px] text-gray-500 mt-1">and ${esc(behind.length - 6)} more on the Website tab.</p>` : ''}
      </div>` : '';

    // What each one changed, newest first. A change in a field one of the checks above compares (server: checkId,
    // src/utils/site-audit-competitors.ts CHECK_FOR_CHANGE) names that check when your pages still miss it, and opens
    // it — the same check by id, never a guess at what the change "means".
    const fmt = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const missedBy = new Map();
    for (const x of behind) { const list = missedBy.get(x.o.id) || []; list.push(x); missedBy.set(x.o.id, list); }
    const linkFor = (x) => {
      const hits = x.checkId ? missedBy.get(x.checkId) : null;
      if (!hits || !hits.length) return '';
      const first = hits[0];
      const where = multiPage() ? `, missed on ${hits.length === 1 ? esc(pageName(first.page)) : `${esc(hits.length)} of your pages`}` : '';
      return ` <button type="button" data-sa-change-check="${esc(x.checkId)}" data-sa-open-item="${esc(`failed:${first.page}|${first.o.id}`)}" data-sa-open-page="${esc(first.page)}" class="text-left text-[11px] font-bold text-emerald-800 hover:underline">Compared in “${esc(first.o.label)}”${where} →</button>`;
    };
    const changes = `
      <div class="mt-4 space-y-3" data-sa-competitor-changes>
        <p class="text-xs font-bold text-gray-700">What they changed</p>
        ${views.map((c) => {
          const miss = unread.find((x) => x.url === c.url);
          // Saved after the last check of the main page: nothing read yet, so "no change" would be a claim (review of #987).
          const notYet = !c.changeCount && !c.facts && !(state.data?.latest?.report?.competitorChanges || []).some((x) => x.url === c.url);
          const status = miss ? `<span class="text-amber-700"> — not read at the last check: ${esc(miss.message)}</span>`
            : !data ? '<span class="text-gray-500"> — shown after the next check</span>'
            : notYet ? '<span class="text-gray-500"> — added since the last check; the next check reads it</span>'
            : c.changeCount ? `<span class="text-gray-500"> — ${esc(c.changeCount)} change${c.changeCount === 1 ? '' : 's'}</span>`
            : `<span class="text-gray-500"> — no change in the last ${esc(days)} days</span>`;
          return `<div><p class="text-xs text-gray-700"><span class="font-bold">${esc(host(c.url))}</span>${status}</p>
            ${c.changes?.length ? `<ul class="mt-1 space-y-1 pl-3 border-l-2 border-gray-100">${c.changes.map((x) => `<li class="text-xs text-gray-700"><span class="text-gray-500 whitespace-nowrap">${esc(fmt(x.at))}</span> · ${esc(x.text)}${linkFor(x)}</li>`).join('')}</ul>` : ''}
            ${c.changeCount > (c.changes?.length || 0) ? `<p class="text-[11px] text-gray-500 mt-1 pl-3">and ${esc(c.changeCount - c.changes.length)} earlier.</p>` : ''}</div>`;
        }).join('')}
      </div>`;
    return `${head}${intro}${table}${ahead}${changes}`;
  }

  /** The Website tab's pointer to that card, only when a competitor changed something in the last week. */
  function competitorNote() {
    const views = state.data?.competitors?.competitors || [];
    // weekCount is counted on the server before the 12-a-competitor cap (review of #1067).
    const recent = views.filter((c) => c.weekCount > 0);
    if (!recent.length) return '';
    const n = recent.reduce((k, c) => k + c.weekCount, 0);
    const who = recent.length === 1 ? host(recent[0].url) : `${host(recent[0].url)} and ${recent.length - 1} other competitor${recent.length === 2 ? '' : 's'}`;
    return `<p class="text-xs text-gray-600" data-sa-competitor-note>${esc(who)} made ${esc(n)} change${n === 1 ? '' : 's'} this week. <button type="button" data-sa-goto-competitors class="font-bold text-emerald-800 underline">See Your competitors on the Results tab →</button></p>`;
  }

  /** Results tab → the "Your competitors" card, opened and in view. */
  function openCompetitorsCard() {
    document.getElementById('maintab-btn-goals')?.click();
    let tries = 0;
    const find = () => {
      const el = document.querySelector('#site-audit-results-host [data-sa-competitors]');
      if (!el) { if (++tries < 20) setTimeout(find, 100); return; }
      window.Fold?.reveal(el);
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    setTimeout(find, 50);
  }

  /** The tab's header: run, Settings, past checks — and the open Settings / past checks cards (was "Checks"). */
  function headerBlock(audit) {
    const full = window._tabFullBtn?.('website') || '';
    // Settings replaces the review while it is open, with a plain way back (owner 2026-12-03: clicking Settings
    // again was the only way out).
    if (state.settingsOpen) {
      return `
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-sa-settings-close class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition">← Back to the review</button>
          ${full ? `<span class="ml-auto">${full}</span>` : ''}
        </div>
        <div data-fold-open data-no-fold>${card(`<h3 class="text-sm font-black text-gray-900 mb-3">Settings</h3>${settingsForm(audit)}`)}</div>`;
    }
    const run = inFlight();
    const runs = state.data?.runs || [];
    const multi = multiPage();
    return `
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-sa-run ${run ? 'disabled' : ''} title="A check that re-scores uses ${window.taskCost('site_audit')}${multi ? ` per page — each of your ${pageList().length} pages is checked in turn` : ''}. If nothing on ${multi ? 'a page' : 'your site'} or your competitors' sites has changed, its score stands and nothing is used." class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${multi ? 'Check all pages now' : 'Check my site now'}</button>
          <button type="button" data-sa-settings-open class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition">Settings</button>
          ${runs.length ? `<button type="button" data-sa-past-checks aria-expanded="${state.pastOpen}" class="btn-secondary px-4 py-2 border text-sm font-bold rounded-lg transition">${state.pastOpen ? 'Hide past checks' : 'View past checks'}</button>` : ''}
          ${full ? `<span class="ml-auto">${full}</span>` : ''}
        </div>
        ${run ? `<div class="mt-2">${statusLine(audit, state.data?.latest)}</div>` : ''}
      </div>
      ${goalBlock(audit)}
      ${competitorNote()}
      ${state.pastOpen && runs.length ? card(`<h3 class="text-sm font-black text-gray-900">Past checks</h3><ul class="mt-2 space-y-1 list-disc pl-5">${runs.map((r) => `
        <li class="text-xs text-gray-600">${esc(when(r.createdAt))}${multi && r.pageUrl ? ` · ${esc(pageName(r.pageUrl))}` : ''} · ${esc(KIND_WORDS[r.kind] || r.kind)} · ${esc(RUN_WORDS[r.status] || r.status)}${r.overallScore !== null && r.overallScore !== undefined ? ` · ${esc(r.overallScore)}/100` : ''}${r.error ? ` — ${esc(r.error)}` : ''}${scoreChangesLine(r.scoreChanges) ? `<span class="block text-gray-500">${esc(scoreChangesLine(r.scoreChanges))}</span>` : ''}</li>`).join('')}</ul>`) : ''}`;
  }

  /** One small bar per part of the score (the page cards and the compare table). */
  function miniBars(lenses) {
    return `<div class="space-y-0.5">${LENSES.map(([k, label]) => {
      const v = lenses?.[k]?.score;
      const has = v !== null && v !== undefined;
      return `<div class="grid items-center gap-1.5 text-[10px] text-gray-500" style="grid-template-columns:1fr 2.5fr 1.5rem" title="${esc(label)}"><span class="truncate">${esc(label.split(' ')[0])}</span><span class="h-1.5 rounded-full bg-gray-100 overflow-hidden"><span class="block h-full rounded-full" style="width:${has ? Math.max(2, Math.min(100, v)) : 0}%;background:${band(has ? v : null)[2]}"></span></span><span class="text-right">${has ? esc(v) : '–'}</span></div>`;
    }).join('')}</div>`;
  }

  /** The page cards: "Overall Website Score" (the whole row), one per page, then "Add a page" while there is room. */
  function pageStrip(audit) {
    const sel = currentPage();
    const all = buckets(null);
    const allN = counts(all);
    const maxExtra = state.data?.vocab?.maxExtraPages || 8;
    const room = (audit.extraPages || []).length < maxExtra;
    const pill = (text, cls) => `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${cls}">${esc(text)}</span>`;
    // The overall card (was "All pages") carries what the separate "Overall website score" card above it said — that
    // card went as a duplicate (owner, 2026-12-04). The full row, above the page cards.
    const pages0 = pageList();
    const scored = pages0.filter((p) => p.score !== null && p.score !== undefined);
    const below = scored.filter((p) => p.score < audit.targetScore);
    const worst = scored.slice().sort((a, b) => a.score - b.score)[0];
    const score = audit.overallScore ?? null;
    const cardCls = (on) => `text-left bg-white rounded-2xl border-2 p-3 flex flex-col gap-1.5 transition ${on ? '' : 'border-gray-200 hover:border-gray-400'}`;
    const onStyle = (on) => (on ? ' style="border-color:#ff007f;box-shadow:0 0 0 3px #fff0f5"' : '');
    const pages = pageList().map((p) => {
      const n = counts(buckets(p.url));
      const running = p.newestStatus === 'queued' || p.newestStatus === 'running';
      return `<button type="button" data-sa-page="${esc(p.url)}" aria-pressed="${sameUrl(sel, p.url)}" class="${cardCls(sameUrl(sel, p.url))}"${onStyle(sameUrl(sel, p.url))}>
        <span class="text-sm font-black text-gray-900 break-words">${esc(pageName(p.url))}</span>${p.main ? `<span>${pill('Main page', 'bg-gray-100 text-gray-600')}</span>` : ''}
        <span class="flex items-center gap-2">${ring(p.score, 40)}<span><span class="text-2xl font-black text-gray-900">${p.score === null || p.score === undefined ? '—' : esc(p.score)}</span><span class="text-xs text-gray-400">/100</span>
          <span class="block text-[11px] font-bold" style="color:${changeColour(p.score, p.previousScore)}">${esc(changeWords(p.score, p.previousScore))}</span></span></span>
        ${pill(band(p.score)[0], band(p.score)[1])}
        ${miniBars(p.lenses)}
        <span class="flex flex-wrap gap-1">${n.review ? pill(`${n.review} to review`, 'bg-amber-100 text-amber-800') : pill('Nothing to review', 'bg-green-50 text-green-700')}${n.attention ? pill(`${n.attention} needs attention`, 'bg-red-100 text-red-700') : ''}</span>
        <span class="text-[11px] text-gray-500">${running ? 'Checking now…' : p.at ? `Checked ${esc(fmtDay(p.at))}` : 'Not checked yet'}</span>
      </button>`;
    }).join('');
    return `<div data-no-fold>
      <div class="flex items-baseline justify-between gap-2 mb-2"><h3 class="text-sm font-black text-gray-900">Your pages</h3><span class="text-xs text-gray-500">Pick a page to see what the shopper found on it</span></div>
      <div class="grid gap-3" style="grid-template-columns:repeat(auto-fill,minmax(180px,1fr))" role="group" aria-label="Pages" data-sa-pages>
        <div class="${cardCls(sel === null)} relative" style="grid-column:1 / -1${sel === null ? ';border-color:#ff007f;box-shadow:0 0 0 3px #fff0f5' : ''}" data-sa-overall-card>
          <!-- The whole card opens "all pages" (the button's layer covers it); the weakest page's name sits above
               that layer as its own button, so it opens that page (review of #1061: a button can't hold a button). -->
          <button type="button" data-sa-page="all" aria-pressed="${sel === null}" class="text-left text-sm font-black text-gray-900 rounded-2xl"><span aria-hidden="true" class="absolute inset-0 rounded-2xl"></span>Overall Website Score</button>
          <span class="flex items-center gap-3" data-sa-all-score>${ring(score, 56)}<span><span class="text-3xl font-black text-gray-900" data-sa-headline-score>${score === null ? '—' : esc(score)}</span><span class="text-sm font-bold text-gray-400">/100</span>
            <span class="block text-[11px] text-gray-500">Average of ${esc(scored.length)} page${scored.length === 1 ? '' : 's'} · Target ${esc(audit.targetScore)}</span></span></span>
          <span>${pill(band(score)[0], band(score)[1])}</span>
          <span class="text-xs text-gray-700" data-sa-overall-line>${!scored.length ? 'No page has a score yet.'
            : !below.length ? 'Every scored page is on target.'
            : `<span class="font-bold">${esc(below.length)} of ${esc(pages0.length)} pages</span> ${below.length === 1 ? 'is' : 'are'} below your target. Weakest: <button type="button" data-sa-page="${esc(worst.url)}" data-sa-weakest class="relative z-10 font-bold text-gray-900 underline decoration-dotted underline-offset-2 hover:text-[#ff007f]" title="Open this page">${esc(pageName(worst.url))} (${esc(worst.score)})</button>.`}</span>
          <span class="flex flex-wrap gap-1 mt-auto">${allN.review ? pill(`${allN.review} to review`, 'bg-amber-100 text-amber-800') : ''}${allN.attention ? pill(`${allN.attention} needs attention`, 'bg-red-100 text-red-700') : ''}<span class="text-[11px] text-gray-500 self-center">Open to compare your pages and see everything waiting</span></span>
        </div>
        ${pages}
        ${room ? `<button type="button" data-sa-add-page class="${cardCls(false)} border-dashed items-center justify-center text-gray-500" style="min-height:140px"><span class="text-xl">＋</span><span class="text-sm font-bold">Add a page</span><span class="text-[11px]">${esc(maxExtra - (audit.extraPages || []).length)} more allowed</span></button>` : ''}
      </div></div>`;
  }

  /** One page: its score and three parts, what the shopper said, then its findings by status. */
  function pagePanel(audit, url) {
    const pv = pageView(url) || mainFromLatest(audit, url);
    const multi = multiPage();
    const b = buckets(multi ? pv.url : null);
    const [bl, bc] = band(pv.score);
    const bars = LENSES.map(([k, label, help]) => {
      const v = pv.lenses?.[k]?.score;
      const p = pv.previousLenses?.[k]?.score;
      const has = v !== null && v !== undefined;
      const words = has ? band(v)[0] : 'not scored';
      return `<div title="${esc(help)}">
        <div class="flex justify-between gap-2 text-xs"><span class="font-bold text-gray-700">${esc(label)}</span><span class="text-gray-600 whitespace-nowrap">${has ? esc(v) : '—'} · ${esc(words)}${pv.lenses?.[k]?.partial ? ' · partly checked' : ''}${has ? ` <span style="color:${changeColour(v, p)}">· ${esc(changeWords(v, p))}</span>` : ''}</span></div>
        <div class="h-2 bg-gray-100 rounded-full mt-1"><div class="h-2 rounded-full" style="background:${band(has ? v : null)[2]};width:${has ? Math.max(2, Math.min(100, v)) : 0}%"></div></div>
      </div>`;
    }).join('');
    const partial = (pv.partialLenses || []).length ? `<p class="text-xs text-amber-700 mt-2">The ${esc(pv.partialLenses.map((k) => (LENSES.find((l) => l[0] === k) || [k, k])[1]).join(' and '))} part didn't come back from the AI in a usable form this time, so it was scored on the automatic checks alone (the ones that don't need AI) and may read lower than it should. Nothing extra was charged, and the next check tries it again.</p>` : '';
    const running = pv.newestStatus === 'queued' || pv.newestStatus === 'running';
    const head = card(`
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>${multi ? `<p class="text-xs text-gray-500"><button type="button" data-sa-page="all" class="underline">Overall website score</button> › <span class="font-bold text-gray-900">${esc(pageName(pv.url))}</span>${pv.main ? ' · main page' : ''}</p>` : ''}
          <h3 class="text-base font-black text-gray-900 mt-0.5 break-all">${esc(pageName(pv.url))}</h3></div>
        <div class="flex flex-wrap items-center gap-2">
          <a href="${esc(pv.url)}" target="_blank" rel="noopener noreferrer" class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Open page ↗</a>
          ${multi ? `<button type="button" data-sa-run-page="${esc(pv.url)}" ${inFlight() ? 'disabled' : ''} title="Checks this page only. A check that re-scores uses ${window.taskCost('site_audit')}; if nothing on the page or your competitors' sites has changed, it's free." class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">${running ? 'Checking now…' : 'Check this page now'}</button>` : ''}
        </div>
      </div>
      <div class="flex flex-wrap items-start gap-6 mt-4">
        <div class="flex items-center gap-3">${ring(pv.score, 60)}<div>
          <p class="text-4xl font-black text-gray-900" data-sa-page-score>${pv.score === null || pv.score === undefined ? '—' : esc(pv.score)}<span class="text-base font-bold text-gray-400">/100</span></p>
          <p class="flex flex-wrap items-center gap-1.5 mt-1"><span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${bc}">${esc(bl)}</span><span class="text-xs font-bold" style="color:${changeColour(pv.score, pv.previousScore)}">${esc(changeWords(pv.score, pv.previousScore))}${pv.previousScore !== null && pv.previousScore !== undefined && pv.score !== null ? ' since the check before' : ''}</span></p>
          <p class="text-xs text-gray-500 mt-1">Target ${esc(audit.targetScore)}</p>
        </div></div>
        <div class="flex-1 min-w-[200px] space-y-3">${bars}</div>
      </div>
      <div class="mt-4 pt-3 border-t border-gray-100">
        <div class="flex flex-wrap items-baseline justify-between gap-2"><h3 class="text-sm font-black text-gray-900">What the shopper said about this page</h3>${pv.at ? `<span class="text-xs text-gray-500">${esc(when(pv.at))}</span>` : ''}</div>
        <p class="text-sm text-gray-700 mt-2">${pv.summary ? esc(pv.summary) : running ? 'Its first check is running now.' : 'No check of this page has finished yet.'}</p>
        ${partial}
      </div>`);
    const n = counts(b);
    return `
      <div data-no-fold>${head}</div>
      <div data-no-fold>${subtabsHtml(n)}</div>
      <div role="tabpanel" aria-labelledby="sa-subtab-${state.tab}" class="space-y-4">${statusList(b, pv)}</div>
      ${multi ? '' : `${room(audit) ? `<p class="text-xs text-gray-500"><button type="button" data-sa-add-page class="underline font-semibold">Add a page</button> — score up to ${esc(state.data?.vocab?.maxExtraPages || 8)} more pages of your site each week, each with its own findings.</p>` : ''}`}`;
  }
  const room = (audit) => (audit.extraPages || []).length < (state.data?.vocab?.maxExtraPages || 8);
  /** The main page from `latest`, for a server from before `pages` (Slice 1) — the same facts the tab showed then. */
  function mainFromLatest(audit, url) {
    const l = state.data?.latest || null;
    return {
      url, main: true, latestRunId: l?.id ?? null, at: l ? (l.finishedAt || l.createdAt) : null, score: audit.currentScore, previousScore: null,
      lenses: l?.scores?.lenses || null, previousLenses: null,
      failed: (l?.scores?.outcomes || []).filter((o) => o && o.result === 'fail').sort((a, b) => (b.weight || 0) - (a.weight || 0)),
      summary: l?.report?.summary || null, partialLenses: l?.report?.partialLenses || [], newestStatus: null,
    };
  }

  /** Several pages, the overview: compare them, what's waiting on each, then what belongs to the whole site. */
  function allPanel(audit) {
    const pages = pageList();
    const whole = buckets(null);
    const order = pages.slice().sort((a, b) => (a.score ?? 101) - (b.score ?? 101));
    const cell = (v) => (v === null || v === undefined ? '<span class="text-gray-400">–</span>' : `<span class="inline-block min-w-[2.25rem] text-center rounded-md px-1.5 py-0.5 text-xs font-black ${band(v)[1]}">${esc(v)}</span>`);
    const rows = order.map((p) => {
      const n = counts(buckets(p.url));
      return `<tr class="border-t border-gray-100 hover:bg-gray-50 cursor-pointer" data-sa-page="${esc(p.url)}">
        <td class="py-2 pr-2"><button type="button" data-sa-page="${esc(p.url)}" class="text-sm font-bold text-gray-900 text-left break-all">${esc(pageName(p.url))}</button>${p.main ? ' <span class="text-[11px] text-gray-500">main</span>' : ''}</td>
        <td class="py-2 text-center">${cell(p.score)}</td>
        ${LENSES.map(([k]) => `<td class="py-2 text-center">${cell(p.lenses?.[k]?.score)}</td>`).join('')}
        <td class="py-2 text-center text-xs font-bold" style="color:${changeColour(p.score, p.previousScore)}">${esc(changeWords(p.score, p.previousScore)) || '–'}</td>
        <td class="py-2 text-center text-sm font-bold">${n.review || '–'}</td>
      </tr>`;
    }).join('');
    const compare = `<div data-no-fold>${card(`
      <div class="flex flex-wrap items-baseline justify-between gap-2"><h3 class="text-sm font-black text-gray-900">How your pages compare</h3><span class="text-xs text-gray-500">Weakest first · pick a row to open it</span></div>
      <div class="overflow-x-auto mt-2"><table class="w-full text-sm" data-sa-compare>
        <thead><tr class="text-[11px] uppercase tracking-wider text-gray-500"><th class="py-1 text-left font-bold">Page</th><th class="py-1 font-bold">Score</th>${LENSES.map(([, l]) => `<th class="py-1 font-bold">${esc(l)}</th>`).join('')}<th class="py-1 font-bold">Change</th><th class="py-1 font-bold">To review</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`)}</div>`;
    const n = counts(whole);
    return `
      ${state.tab !== 'attention' && (whole.attention.run || whole.attention.comps.length) ? attentionBanner(whole.attention) : ''}
      ${compare}
      <div data-no-fold data-sa-all-filters><h3 class="text-sm font-black text-gray-900 mb-1">Everything, all pages</h3>${subtabsHtml(n)}</div>
      <div role="tabpanel" aria-labelledby="sa-subtab-${state.tab}" class="space-y-4">${statusList(whole, null)}</div>`;
  }

  /** All pages, any filter but Needs attention: a check that didn't finish, or competitors it couldn't read. */
  function attentionBanner(a) {
    const why = a.run && (a.run.status === 'unreadable' ? 'Your page shows almost no text until JavaScript runs, so there was nothing to read.' : (a.run.error || 'The check did not complete.'));
    return [
      a.run ? card(`<h3 class="text-sm font-black text-gray-900">The last check of ${esc(pageName(runPage(a.run)))} didn't finish</h3><p class="text-xs text-gray-700 mt-1">${esc(when(a.run.createdAt))}: ${esc(why)}</p><p class="text-xs text-gray-500 mt-1">Nothing was charged. Try again with "Check this page now".</p>`) : '',
      a.comps.length ? card(`<h3 class="text-sm font-black text-gray-900">Competitors that couldn't be read</h3><ul class="mt-2 space-y-1">${a.comps.map((c) => `<li class="text-xs text-gray-700"><span class="font-bold">${esc(host(c.url))}</span> — ${esc(c.message)}</li>`).join('')}</ul><div class="mt-3"><button type="button" data-sa-edit-competitors class="btn-secondary px-3 py-1.5 border text-xs font-bold rounded-lg transition">Edit competitors</button></div>`) : '',
    ].join('');
  }

  // Why a past check's score moved (site-audit-prompts.ts scoreChangesLine, same words; Fix pipeline #63).
  function scoreChangesLine(c) {
    if (!c || typeof c !== 'object') return '';
    const flipped = Array.isArray(c.flipped) ? c.flipped : [];
    const lensName = (k) => (LENSES.find((l) => l[0] === k) || [k, k])[1];
    const where = c.ownPageChanged ? 'Your page changed.' : c.competitorsChanged ? 'Your page didn’t change; a competitor’s did.' : 'Nothing on the pages changed.';
    if (!flipped.length) return c.ownPageChanged || c.competitorsChanged ? `${where} No check changed result.` : '';
    const one = (f) => `${lensName(f.lens)} — ${f.now === 'pass' ? 'now passes' : 'now fails'}: “${f.label}”`;
    return `${where} ${flipped.slice(0, 4).map(one).join('; ')}${flipped.length > 4 ? `; and ${flipped.length - 4} more` : ''}.`;
  }

  function render() {
    const el = document.getElementById('site-audit-host');
    if (!el) return;
    if (state.loadError && !state.data) {
      el.innerHTML = card(`<p class="text-sm font-bold text-gray-700 text-center">Could not load your website check</p><p class="text-xs text-gray-500 mt-2 text-center">${esc(state.loadError)}</p>`);
      return;
    }
    if (!state.loaded) { el.innerHTML = card('<p class="text-sm text-gray-400 text-center">Loading…</p>'); return; }

    // Keep what the user has typed across a re-render — an error message, a poll tick or a reload
    // from chat must never wipe a half-filled settings form. Restored by position, field by field.
    const typed = [...el.querySelectorAll('[data-sa-settings] [name]')].map((f) => f.value);

    const audit = state.data?.audit;
    renderResults(audit, state.data?.latest);
    if (!audit) {
      // The one thing to do here before the first check: not hidden behind a click.
      el.innerHTML = `<div class="mb-3 flex justify-end">${window._tabFullBtn?.('website') || ''}</div><div data-no-fold>` + card(`
        <h3 class="text-base font-black text-gray-900">Which website should ${esc(state.assistantName || 'your Mystery Shopper')} check?</h3>
        <p class="text-xs text-gray-600 mt-1 mb-4">It reads your homepage the way a buyer would and tells you what is costing you customers. You can also just tell it in chat.</p>
        ${settingsForm(null)}${noteHtml()}`) + '</div>';
      restoreTyped(el, typed);
      return;
    }

    // Pages first (2026-12-03): several pages → the overall score, a card per page, then "All pages" or one page.
    const multi = multiPage();
    const page = currentPage();
    el.innerHTML = `
      <div class="space-y-4">
        ${headerBlock(audit)}
        ${noteHtml()}
        ${state.settingsOpen ? '' : `${multi ? pageStrip(audit) : ''}
        ${multi && !page ? allPanel(audit) : pagePanel(audit, page || audit.url)}`}
      </div>`;
    restoreTyped(el, typed);
    // A tick box for a group or the whole list with some ticked shows as part-ticked.
    el.querySelectorAll('[data-sa-partial]').forEach((x) => { x.indeterminate = true; });
    if (state.refocus) {
      el.querySelector(state.refocus)?.focus({ preventScroll: true });
      state.refocus = null;
    }
  }

  function restoreTyped(el, typed) {
    if (!typed || !typed.length) return;
    const fields = [...el.querySelectorAll('[data-sa-settings] [name]')];
    if (fields.length !== typed.length) return;   // a different form (e.g. first-time vs settings)
    fields.forEach((f, i) => { f.value = typed[i]; });
  }

  function rerender() {
    updateBadge();
    if (state.rendered) render();
  }

  // `whileRunning`: a note about a check in flight ("Checking your site…") clears itself when the
  // check ends — it used to stay on screen above the finished results.
  function say(text, tone, whileRunning) { state.note = text ? { text, tone, whileRunning: !!whileRunning } : null; rerender(); }

  function readSettings(form) {
    const fd = new FormData(form);
    // The other pages (FR#76) are only on the Settings form, not the first-time one: send them only when shown.
    const extra = form.querySelector('[name="extraPage"]') ? { extraPages: fd.getAll('extraPage').map(String).filter((x) => x.trim()) } : {};
    return {
      ...extra,
      url: String(fd.get('url') || ''),
      icp: String(fd.get('icp') || ''),
      conversionGoal: String(fd.get('conversionGoal') || ''),
      competitorUrls: fd.getAll('competitor').map(String).filter((x) => x.trim()),
      checkWeekday: Number(fd.get('checkWeekday') ?? 1),
    };
  }

  // ── Events (bound once) ────────────────────────────────────────────────────
  document.addEventListener('submit', async (e) => {
    const form = e.target.closest && e.target.closest('[data-sa-settings]');
    if (!form || !state.assistantId) return;
    e.preventDefault();
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const data = await post({ action: 'save', assistantId: state.assistantId, ...readSettings(form) });
      state.settingsOpen = false;
      form.reset();
      say(data.started ? 'Saved. Your first check has started.' : 'Saved.');
    } catch (err) {
      say(err.message, 'error');
      form.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      return;
    }
    await load();
  });

  // The chart is drawn at its box's width, which is 0 while the Results tab is hidden. The resize
  // observer catches it opening; this catches it too, in case the observer is late or absent.
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('[data-maintab="goals"]')) return;
    setTimeout(() => { const box = document.querySelector('#site-audit-results-host [data-sa-chart]'); if (box) drawChart(box); }, 0);
  });

  // "Changes spotted" (Fixes and competitors card, assistants.js _loadSiteAuditMetrics) → the card that lists them.
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('#performance-metrics-card [data-sa-goto-competitors]')) return;
    if (String(window._currentAssistantId) !== String(state.assistantId)) return;
    openCompetitorsCard();
  });

  document.addEventListener('click', async (e) => {
    // The Website tab, and the cards this tab puts in the Results tab.
    if (!state.assistantId || !e.target.closest('#site-audit-host, #site-audit-results-host')) return;
    const t = (sel) => e.target.closest(sel);

    // Results tab chart: a line on or off (several pages). Never none: the overall line comes back.
    const line = t('[data-sa-line]');
    if (line) {
      const k = line.dataset.saLine;
      if (state.chartShow.has(k)) state.chartShow.delete(k); else state.chartShow.add(k);
      if (!state.chartShow.size) state.chartShow.add('overall');
      renderResults(state.data?.audit, state.data?.latest);
      document.querySelector(`#site-audit-results-host [data-sa-line="${CSS.escape(k)}"]`)?.focus();
      return;
    }
    const rng = t('[data-sa-range]');
    if (rng) { state.range = rng.dataset.saRange; renderResults(state.data?.audit, state.data?.latest); return; }
    // Results tab: a page's bar opens that page on the Website tab (pages first, Slice 3).
    const resPage = t('[data-sa-results-page]');
    if (resPage) {
      state.page = resPage.dataset.saResultsPage || 'all';
      state.tab = 'review';
      state.historyShown = HISTORY_PAGE;
      render();
      const btn = document.getElementById('maintab-btn-website');
      if (btn) btn.click();
      const hostEl = document.getElementById('site-audit-host');
      if (hostEl && hostEl.scrollIntoView) hostEl.scrollIntoView({ block: 'start' });
      return;
    }
    const sub = t('[data-sa-subtab]');
    if (sub) { state.tab = sub.dataset.saSubtab; state.historyShown = HISTORY_PAGE; state.selected.clear(); render(); return; }
    const pg = t('[data-sa-page]');
    if (pg) {
      state.page = pg.dataset.saPage || 'all';
      state.tab = 'review';
      state.historyShown = HISTORY_PAGE;
      state.selected.clear();
      render();
      // From further down (the overview, the overall line): bring the page cards into view.
      if (!pg.closest('[data-sa-pages]')) document.querySelector('#site-audit-host [data-sa-pages]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    if (t('[data-sa-add-page]')) {
      state.settingsOpen = true;
      state.suggestNote = {};   // every way into Settings starts without old Suggest notes (review of #1061)
      render();
      const free = [...document.querySelectorAll('[data-sa-settings] input[name="extraPage"]')].find((i) => !i.value);
      free?.scrollIntoView({ block: 'center' });
      free?.focus({ preventScroll: true });
      return;
    }
    if (t('[data-sa-past-checks]')) { state.pastOpen = !state.pastOpen; render(); return; }
    if (t('[data-sa-settings-open]')) { state.settingsOpen = true; state.suggestNote = {}; render(); el0()?.scrollIntoView({ block: 'start' }); return; }
    // Results tab "Your competitors": a check they're ahead on opens its card in To review.
    const openItem = t('[data-sa-open-item]');
    if (openItem) { openReviewItem(openItem.dataset.saOpenItem, openItem.dataset.saOpenPage); return; }
    if (t('[data-sa-goto-competitors]')) { openCompetitorsCard(); return; }
    if (t('[data-sa-edit-competitors]')) {
      // From the Results tab's card: Settings is on the Website tab.
      if (e.target.closest('#site-audit-results-host')) document.getElementById('maintab-btn-website')?.click();
      state.settingsOpen = true;
      state.suggestNote = {};   // every way into Settings starts without old Suggest notes (review of #1061)
      render();
      const first = document.querySelector('[data-sa-settings] input[name="competitor"]');
      first?.scrollIntoView({ block: 'center' });
      first?.focus({ preventScroll: true });
      return;
    }
    if (t('[data-sa-settings-close]')) { state.settingsOpen = false; render(); return; }
    // "Suggest pages" / "Suggest competitors": fill the EMPTY boxes only, in order; what they typed stays.
    const sug = t('[data-sa-suggest]');
    if (sug) {
      const kind = sug.dataset.saSuggest;
      const form = sug.closest('[data-sa-settings]');
      if (!form || state.suggesting) return;
      const field = kind === 'pages' ? 'extraPage' : 'competitor';
      const boxes = () => [...form.querySelectorAll(`input[name="${field}"]`)];
      const typed = boxes().map((i) => i.value.trim()).filter(Boolean);
      if (!boxes().some((i) => !i.value.trim())) {
        state.suggestNote[kind] = { text: 'Every box is full. Clear one to get a suggestion for it.', tone: 'error' };
        render();
        return;
      }
      state.suggesting = kind;
      state.suggestNote[kind] = null;
      const seq = state.suggestSeq;
      render();
      try {
        const fd = new FormData(form);
        const data = await post(kind === 'pages'
          ? { action: 'suggest_pages', assistantId: state.assistantId, listed: typed, url: String(fd.get('url') || '') }
          : { action: 'suggest_competitors', assistantId: state.assistantId, listed: typed, url: String(fd.get('url') || ''), icp: String(fd.get('icp') || '') });
        // They switched assistant while it waited: this answer belongs to the other one's form, so drop it.
        if (seq !== state.suggestSeq) return;
        const found = kind === 'pages' ? (data.pages || []).map((u) => ({ url: u })) : (data.competitors || []);
        // The form was re-drawn while it waited: fill the boxes on screen now.
        const live = document.querySelector('#site-audit-host [data-sa-settings]');
        const empty = live ? [...live.querySelectorAll(`input[name="${field}"]`)].filter((i) => !i.value.trim()) : [];
        const used = found.slice(0, empty.length);
        used.forEach((x, i) => { empty[i].value = kind === 'pages' ? x.url : x.url.replace(/^https:\/\//, ''); });
        // Settings was closed while it waited: nothing was filled, so say nothing (not "Nothing new", which is wrong:
        // suggestions came back). Opening Settings again starts clean (review of #1061).
        state.suggestNote[kind] = !live ? null : used.length
          ? { text: `Filled ${used.length} box${used.length === 1 ? '' : 'es'}. Check ${used.length === 1 ? 'it' : 'them'}, change or clear any you don't want, then Save settings.`, items: kind === 'competitors' ? used : [] }
          : { text: data.message || 'Nothing new to suggest.', tone: 'error' };
      } catch (err) {
        if (seq !== state.suggestSeq) return;
        state.suggestNote[kind] = document.querySelector('#site-audit-host [data-sa-settings]') ? { text: err.message, tone: 'error' } : null;
      }
      state.suggesting = null;
      render();
      return;
    }
    const fold = t('[data-sa-fold]');
    if (fold) {
      const k = `${state.tab}|${fold.dataset.saFold}`;
      if (state.folded.has(k)) state.folded.delete(k); else state.folded.add(k);
      state.refocus = `[data-sa-fold="${CSS.escape(fold.dataset.saFold)}"]`;
      render();
      return;
    }
    if (t('[data-sa-sel-clear]')) { state.selected.clear(); render(); return; }
    const bulk = t('[data-sa-bulk]');
    if (bulk) { await runBulk(bulk.dataset.saBulk); return; }
    if (t('[data-sa-history-more]')) { state.historyShown += HISTORY_PAGE; render(); return; }

    // "Check this page now": that page alone (site-audits.ts run { pageUrl }). A check already running is
    // said for what it is — which page it is reading — never passed off as this page's (review of #1038).
    const runPage1 = t('[data-sa-run-page]');
    if (runPage1) {
      runPage1.disabled = true;
      const want = runPage1.dataset.saRunPage;
      try {
        const data = await post({ action: 'run', assistantId: state.assistantId, pageUrl: want });
        if (data.alreadyRunning) {
          const busy = (state.data?.runs || []).find((r) => r.id === data.runId);
          const which = busy && busy.pageUrl ? pageName(busy.pageUrl) : null;
          say(`A check is already running${which ? ` (${which})` : ''}. Try this page again when it ends.`, 'error');
        } else say(`Checking ${pageName(want)}…`, null, true);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const run = t('[data-sa-run]');
    if (run) {
      run.disabled = true;
      try {
        const data = await post({ action: 'run', assistantId: state.assistantId });
        say(data.alreadyRunning ? 'A check is already running.' : 'Checking your site…', null, true);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const fix = t('[data-sa-fix]');
    if (fix) {
      fix.disabled = true;
      try {
        await post({ action: 'fix', fixId: Number(fix.dataset.saFix), status: fix.dataset.status });
        // "Bring back" on a fix rejected with its own score check (rejectedMate): the check comes back too.
        if (fix.dataset.check) await post({ action: 'check_work', assistantId: state.assistantId, checkId: fix.dataset.check, status: 'open', ...(fix.dataset.page ? { pageUrl: fix.dataset.page } : {}) });
        say(null);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const checkItem = t('[data-sa-check-item]');
    if (checkItem) {
      checkItem.disabled = true;
      try {
        await post({ action: 'check_item', assistantId: state.assistantId, kind: checkItem.dataset.kind, itemId: Number(checkItem.dataset.saCheckItem) });
        state.watching.add(`${checkItem.dataset.kind}:${checkItem.dataset.saCheckItem}`);
        say('Checking your site…', null, true);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }
    const askWebsite = t('[data-sa-ask-website]');
    if (askWebsite) {
      askWebsite.disabled = true;
      try {
        const data = await post({ action: 'ask_website', assistantId: state.assistantId, kind: askWebsite.dataset.kind, itemId: Number(askWebsite.dataset.saAskWebsite) });
        openChatWithBrief({ id: data.assistantId }, data.draft);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const chk = t('[data-sa-check]');
    if (chk) {
      chk.disabled = true;
      try {
        await post({ action: 'check_work', assistantId: state.assistantId, checkId: chk.dataset.saCheck, status: chk.dataset.status, ...(chk.dataset.page ? { pageUrl: chk.dataset.page } : {}) });
        say({ accepted: "It's in In progress. The next check will see whether your page passes it.", done: 'Marked as done. The next check will confirm it.', dismissed: "Rejected — it's in Archived. \"Bring back\" there returns it.", open: null }[chk.dataset.status]);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    // A missed check with its own fix (failedItem): Reject rejects the fix (a reason becomes a Rule) and the check.
    const rejectLinked = t('[data-sa-reject-linked]');
    if (rejectLinked) {
      const reason = typeof window.promptModal === 'function'
        ? await window.promptModal(`${esc(state.assistantName || 'Your Mystery Shopper')} won't suggest this change again. If you say why, it keeps that in mind for every future check too (it's added to its Rules, where you can change it).`, { title: 'Reject this suggestion?', confirmLabel: 'Reject', cancelLabel: 'Keep it', multiline: true, placeholder: 'Why not? (optional) e.g. we never show prices on the homepage' })
        : '';
      if (reason === null) return;   // "Keep it"
      rejectLinked.closest('[data-sa-linked]')?.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const res = await post({ action: 'fix', fixId: Number(rejectLinked.dataset.saRejectLinked), status: 'dismissed', reason: String(reason || '').trim() });
        // The fix is rejected either way; if the check's Reject fails, it stays in To review without its fix.
        let note = '';
        try { await post({ action: 'check_work', assistantId: state.assistantId, checkId: rejectLinked.dataset.check, status: 'dismissed', ...(rejectLinked.dataset.page ? { pageUrl: rejectLinked.dataset.page } : {}) }); } catch (err) { note = ` (${err.message})`; }
        say(`${res.ruleId ? 'Rejected — it\'s in Archived, and your reason is now one of its Rules.' : 'Rejected — it\'s in Archived.'}${note}`, note ? 'error' : null);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const rejectFix = t('[data-sa-reject-fix]');
    if (rejectFix) {
      // Why, optionally: a reason becomes one of this assistant's Rules, which every check reads —
      // so "we never show prices on the homepage" stops the whole kind of suggestion, not just this one.
      const reason = typeof window.promptModal === 'function'
        ? await window.promptModal(`${esc(state.assistantName || 'Your Mystery Shopper')} won't suggest this change again. If you say why, it keeps that in mind for every future check too (it's added to its Rules, where you can change it).`, { title: 'Reject this suggestion?', confirmLabel: 'Reject', cancelLabel: 'Keep it', multiline: true, placeholder: 'Why not? (optional) e.g. we never show prices on the homepage' })
        : '';
      if (reason === null) return;   // "Keep it"
      rejectFix.disabled = true;
      try {
        const res = await post({ action: 'fix', fixId: Number(rejectFix.dataset.saRejectFix), status: 'dismissed', reason: String(reason || '').trim() });
        say(res.ruleId ? 'Rejected — it\'s in Archived, and your reason is now one of its Rules.' : 'Rejected — it\'s in Archived.');
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }
    const rejectIdea = t('[data-sa-reject-idea]');
    if (rejectIdea) {
      rejectIdea.disabled = true;
      try {
        await post({ action: 'brief', assistantId: state.assistantId, source: 'rejected_idea', runId: Number(rejectIdea.dataset.run), handoffIndex: Number(rejectIdea.dataset.saRejectIdea) });
        say('Rejected — it\'s in Archived, and won\'t be suggested again.');
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const handoff = t('[data-sa-handoff]');
    if (handoff) {
      const i = Number(handoff.dataset.saHandoff);
      const runId = Number(handoff.dataset.run);
      const run = ideaRun(runId);
      const h = (run?.handoffs || [])[i];
      const who = h && teamFor(h.target);
      if (who) {
        handoff.disabled = true;
        await briefAndOpen(who, ideaDraft(h, run.page), { source: 'idea', runId, handoffIndex: i });
      }
      return;
    }

    const stalled = t('[data-sa-stalled]');
    if (stalled) {
      const f = (state.data?.fixes || []).find((x) => x.id === Number(stalled.dataset.saStalled));
      const who = teamFor('social_media_manager');
      if (f && who) {
        stalled.disabled = true;
        await briefAndOpen(who, stalledFixBrief(f.afterText), { source: 'stalled_fix', fixId: f.id });
      }
      return;
    }

    const unbrief = t('[data-sa-unbrief]');
    if (unbrief) {
      unbrief.disabled = true;
      try {
        await post({ action: 'unbrief', briefId: Number(unbrief.dataset.saUnbrief) });
        say(null);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const nextPage = t('[data-sa-next-page]');
    if (nextPage) {
      const url = nextPage.dataset.saNextPage;
      const ok = typeof window.confirmModal === 'function'
        ? await window.confirmModal(`${pageName(url)} gets its own score from scratch, starting with a first check now (${window.taskCost('site_audit')}). ${pageName(state.data.audit.url)} stops being checked — you can switch back in Settings.`, { title: `Work on ${pageName(url)}?`, confirmLabel: 'Start', cancelLabel: 'Not yet' })
        : true;
      if (!ok) return;
      try {
        const data = await post({ action: 'save', assistantId: state.assistantId, url });
        say(data.started ? `Now working on ${pageName(url)} — its first check has started.` : `Now working on ${pageName(url)}.`);
      } catch (err) { say(err.message, 'error'); }
      await load();
      return;
    }

    const copy = t('[data-sa-copy]');
    if (copy) {
      const f = (state.data?.fixes || []).find((x) => x.id === Number(copy.dataset.saCopy));
      if (!f) return;
      try {
        await navigator.clipboard.writeText(f.afterText);
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy suggestion'; }, 1500);
      } catch { say('Your browser blocked copying — select the suggested text and copy it by hand.', 'error'); }
      return;
    }
    const copyAdvice = t('[data-sa-copy-advice]');
    if (copyAdvice) {
      const a = adviceFor(copyAdvice.dataset.saCopyAdvice);
      if (!a) return;
      try {
        await navigator.clipboard.writeText(a);
        copyAdvice.textContent = 'Copied';
        setTimeout(() => { copyAdvice.textContent = 'Copy suggestion'; }, 1500);
      } catch { say('Your browser blocked copying — select the text and copy it by hand.', 'error'); }
    }
  });

  /**
   * A "Brief <name>" click: open their chat with the brief typed in, and record the brief so the
   * suggestion counts as actioned and moves to History. Where the chat opens in a modal it opens at
   * once and the record follows; where opening means leaving the page, the record is written first.
   * A failed record never stops the chat opening.
   */
  async function briefAndOpen(who, draft, what) {
    const record = post({ action: 'brief', assistantId: state.assistantId, ...what })
      .then(() => say(`Briefed ${who.name} — it's in In progress.`))
      .catch((err) => say(err.message, 'error'));
    if (typeof window.openAssistantChat === 'function') {
      openChatWithBrief(who, draft);
      await record;
      await load();
      return;
    }
    await record;
    openChatWithBrief(who, draft);
  }

  /**
   * Open another assistant's chat with a brief typed in (never sent — the user reads and sends it).
   * Where the chat modal is not on the page, the brief goes to the clipboard and the chat page opens.
   */
  async function openChatWithBrief(who, draft) {
    if (typeof window.openAssistantChat === 'function') { window.openAssistantChat({ assistantId: who.id, draft }); return; }
    try { await navigator.clipboard.writeText(draft); } catch { /* best effort */ }
    window.location.href = `assistant-chat.html?assistantId=${encodeURIComponent(who.id)}`;
  }

  // "Why your score isn't higher" opens and closes as a <details>; remember which, so a poll or a
  // click elsewhere that redraws the tab doesn't fold it back up. `toggle` doesn't bubble: capture it.
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.matches || !d.matches('#site-audit-host [data-sa-why]')) return;
    state.whyOpen = d.open;
    const label = d.querySelector('summary [aria-hidden]');
    if (label) label.textContent = d.open ? 'Hide' : 'Show';
  }, true);

  const el0 = () => document.getElementById('site-audit-host');
  // Tick boxes: one item, a page's group, or the whole list. The list redraws (the bar's counts) and the box keeps focus.
  document.addEventListener('change', (e) => {
    const x = e.target;
    if (!x.closest || !x.closest('#site-audit-host')) return;
    if (x.matches('[data-sa-sel]')) {
      if (x.checked) state.selected.add(x.dataset.saSel); else state.selected.delete(x.dataset.saSel);
      state.refocus = `[data-sa-sel="${CSS.escape(x.dataset.saSel)}"]`;
    } else if (x.matches('[data-sa-sel-group]')) {
      const g = x.dataset.saSelGroup;
      const inGroup = [...state.selectable.values()].filter((it) => groupOf(it.page) === g);
      inGroup.forEach((it) => { if (x.checked) state.selected.add(it.key); else state.selected.delete(it.key); });
      state.refocus = `[data-sa-sel-group="${CSS.escape(g)}"]`;
    } else if (x.matches('[data-sa-sel-all]')) {
      if (x.checked) state.selectable.forEach((_, k) => state.selected.add(k)); else state.selected.clear();
      state.refocus = '[data-sa-sel-all]';
    } else return;
    render();
  });

  /** A bulk action: the ticked items that take it, one request each (the same requests their own buttons send). */
  async function runBulk(action) {
    const label = ((BULK[state.tab] || []).find(([a]) => a === action) || [null, action])[1];
    const todo = [...state.selected].map((k) => state.selectable.get(k)).filter((x) => x && x.acts[action]);
    if (!todo.length || state.bulkBusy) return;
    if (action === 'reject' && typeof window.confirmModal === 'function') {
      const ok = await window.confirmModal(`${esc(state.assistantName || 'Your Mystery Shopper')} won't suggest ${todo.length === 1 ? 'it' : 'these'} again. ${todo.length === 1 ? 'It goes' : 'They go'} to Archived, where "Bring back" returns one. To say why, reject a fix on its own: a reason becomes one of its Rules.`, { title: `Reject ${todo.length} suggestion${todo.length === 1 ? '' : 's'}?`, confirmLabel: 'Reject', cancelLabel: 'Keep them' });
      if (!ok) return;
    }
    state.bulkBusy = true;
    render();
    let failed = 0;
    let lastError = '';
    for (const x of todo) {
      try { for (const body of [].concat(x.acts[action])) await post(body); } catch (err) { failed++; lastError = err.message; }
    }
    state.bulkBusy = false;
    state.selected.clear();
    const done = todo.length - failed;
    say(failed
      ? `${label}: ${done} of ${todo.length} done. ${failed} didn't go through${lastError ? ` (${lastError})` : ''} — try ${failed === 1 ? 'it' : 'them'} again.`
      : `${label}: done for ${todo.length} item${todo.length === 1 ? '' : 's'}.`, failed ? 'error' : null);
    await load();
  }

  document.addEventListener('siteaudit:changed', (e) => {
    const id = e.detail && e.detail.assistantId;
    if (!state.assistantId || Number(id) !== Number(state.assistantId)) return;
    load();
  });

  window.AssistantSiteAudit = {
    init({ assistantId, assistantName }) {
      clearTimeout(state.pollTimer);
      state.assistantId = assistantId;
      state.assistantName = assistantName || null;
      state.data = null;
      state.loaded = false;
      state.rendered = false;
      state.settingsOpen = false;
      state.suggestSeq += 1;
      state.suggesting = null;
      state.suggestNote = {};
      state.tab = 'review';
      state.page = 'all';
      state.chartShow = new Set(['overall']);
      state.pollGrace = 0;
      state.historyShown = HISTORY_PAGE;
      state.note = null;
      state.selected = new Set();
      state.folded = new Set();
      state.bulkBusy = false;
      // Eager: the count of undecided fixes drives the tab badge, visible from every tab.
      load();
    },
    /** Called on first activation of the tab. */
    /** The assistant was renamed: this tab says the new name (assistants.js _assistantRenamed). */
    rename(name) { state.assistantName = name || state.assistantName; if (state.rendered) render(); },
    activate() {
      if (state.rendered) return;
      state.rendered = true;
      render();
    },
  };
})();
