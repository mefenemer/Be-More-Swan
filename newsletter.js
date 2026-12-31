// newsletter.js — the Email Studio view controller (newsletter.html).
// IIFE like every other view controller: the router re-runs inline scripts on each view swap.
//
// TWO editors, one at a time, and plain Markdown is still the default. An email is not a web page:
// half the clients strip the styling a rich editor produces, so the thing worth investing in is the
// PREVIEW (what actually lands in an inbox). What changed is that "no layout at all" was not a
// choice either — a business that wants a picture and a button in its newsletter is not asking for
// much. So the Markdown box remains, and the Design Studio (src/components/newsletter-designer.js)
// is opted into per issue and can be left again without losing the words.
//
// ⚠️ The "before you send" findings are computed HERE, live, by the SAME module the server uses
// (src/public/newsletter-findings.js). They used to arrive only with the issue, so "there are only
// 0 words of text" sat under a finished draft until somebody reloaded the page.
(function () {

  const ISSUES_API = '/.netlify/functions/newsletter-issues';

  const esc = (s) => window.escapeHtml ? window.escapeHtml(s) : String(s ?? '');
  /** Who a flow goes to, lower case, for lists and pickers ('first_order': online shop slice 4b). */
  const flowWho = (t) => t === 'subscribed' ? 'everyone who subscribes' : t === 'first_order' ? 'shop buyers after their first order' : t === 'segment' ? 'people in a segment or tag' : 'people who fill in a linked form';
  const inGroup = (kind, name) => `people ${kind === 'tag' ? 'tagged' : 'in'} “${name}”`;
  /** Segment then tag <optgroup>s, for any picker of who an email reaches. */
  const segmentOptions = (list, selected, prefix = '') => ['Segments', 'Tags'].map((label) => {
    const items = (list || []).filter((s) => (s.kind === 'tag') === (label === 'Tags'));
    return items.length ? `<optgroup label="${label}">${items.map((s) => `<option value="${prefix}${s.id}" ${Number(selected) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const $ = (id) => document.getElementById(id);

  // `hidden` loses to any utility that sets display, so every toggle touches both.
  function show(el, display = 'flex') { if (el) { el.classList.remove('hidden'); el.style.display = display; } }
  function hide(el) { if (el) { el.classList.add('hidden'); el.style.display = 'none'; } }

  const state = {
    issues: [], segments: [], customFields: [], sendTimezone: '', current: null, dirty: false,
    // Config the server owns — purposes and templates are not duplicated in the browser.
    purposes: [], templates: [],
    // The email flow builder's starting shapes (src/config/email-campaign-cadences.ts), and the
    // campaign being built: its plan, then the emails the assistant wrote for it.
    campaignCadences: [], campaign: null,
    // The organisation's colours, resolved server-side from its brand kit (src/utils/brand-theme.ts)
    // and returned by the list GET. Null until the first load; the designer falls back to its own
    // default, which is what an org that has never set a brand gets anyway.
    brandTheme: null,
    // Who this Studio speaks for. ⚠️ Resolved once; '' records "we looked and there is no
    // Email Marketing Assistant", so an org without one does not refetch on every issue.
    assistant: { id: null, name: null },
    // Where the user came in from (window._previousView, set by the workspace router) and the
    // breadcrumb trail built from it — the Studio is a full view with no close button of its own.
    origin: null, crumbs: [],
    // The design currently mounted, and its controller. Null = this issue is plain Markdown.
    designer: null,
    // A revision the assistant has offered and nobody has accepted. Never written to the server.
    revision: null,
  };

  const STATUS = {
    draft:            { label: 'Draft',            cls: 'bg-gray-100 text-gray-600 border-gray-200' },
    pending_approval: { label: 'Awaiting approval', cls: 'bg-amber-100 text-amber-700 border-amber-200' },
    in_review:        { label: 'In review',        cls: 'bg-amber-100 text-amber-700 border-amber-200' },
    approved:         { label: 'Approved',         cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
    scheduled:        { label: 'Scheduled',        cls: 'bg-blue-100 text-blue-700 border-blue-200' },
    sending:          { label: 'Sending',          cls: 'bg-blue-100 text-blue-700 border-blue-200' },
    sent:             { label: 'Sent',             cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
    paused:           { label: 'Paused',           cls: 'bg-gray-100 text-gray-600 border-gray-200' },
    failed:           { label: 'Failed',           cls: 'bg-red-100 text-red-700 border-red-200' },
    rejected:         { label: 'Sent back',        cls: 'bg-red-100 text-red-700 border-red-200' },
    archived:         { label: 'Archived',         cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  };

  // Mirrors src/config/newsletter-merge-vars.ts. ⚠️ If you add one there, add it here — the whole
  // point of that module is that the editor, the prompt and the send worker agree.
  const VARS = [
    { key: 'contact.first_name', label: 'First name', fallback: 'there' },
    { key: 'contact.company', label: 'Company', fallback: 'your team' },
    { key: 'sender.name', label: 'Your name', fallback: '' },
  ];

  /**
   * The built-ins plus the org's own columns, which only the server knows.
   *
   * ⚠️ A custom tag is offered WITH a fallback already written in. The server strips a bare one and
   * warns, because there is no honest default for a field called "City" and an empty render is
   * "our new shop in ." in every inbox where we hold no value.
   */
  function allVars() {
    return VARS.concat((state.customFields || []).map((f) => ({
      key: `contact.custom.${f.key}`,
      label: f.label,
      fallback: '…',
    })));
  }

  const fmtDate = (v) => {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };

  async function api(url, opts) {
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* a non-JSON error page is still an error */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data || {};
  }

  // ── Naming the assistant on every button that asks it to do something ──────
  //
  // ⚠️ "The assistant" is nobody. The user hired this colleague, named it, and sees that name on
  // its detail page, in chat and on its calendar — and then the one surface where it does the
  // actual work called it "the assistant". Every label that refers to it carries
  // data-nl-assistant, and this is the only place that writes them.
  const ASSISTANT_LABELS = {
    draft: (n) => `Ask ${n} to draft`,
    improve: (n) => `Ask ${n} to improve`,
    name: (n) => n,
  };

  function assistantName() {
    return state.assistant.name || 'your assistant';
  }

  function applyAssistantNaming() {
    const name = assistantName();
    document.querySelectorAll('[data-nl-assistant]').forEach((el) => {
      const make = ASSISTANT_LABELS[el.getAttribute('data-nl-assistant')];
      if (make) el.textContent = make(name);
    });
    // The swan icons beside Subject / Preview line have no words, so their tooltip names the assistant.
    const SUGGEST = { subject: 'a subject line', preheader: 'a preview line' };
    document.querySelectorAll('[data-nl-suggest]').forEach((el) => {
      const what = SUGGEST[el.getAttribute('data-nl-suggest')];
      if (what) { el.title = `Ask ${name} to suggest ${what}`; el.setAttribute('aria-label', el.title); }
    });
    renderCrumbs();
  }

  /**
   * The way back to wherever the user opened the Studio from. Usually the Email Marketing Assistant's
   * page — and back to the TAB they were on, not the page's default — but the calendar and the
   * notifications open it too, and those should return there. A direct visit (?view=newsletter, a
   * reload) has no origin, so it falls back to the assistant this Studio speaks for.
   */
  function renderCrumbs() {
    const nav = $('nl-crumbs');
    if (!nav) return;
    const o = state.origin;
    const a = state.assistant;
    const named = (id) => (a.id && Number(a.id) === Number(id) && a.name) ? a.name : 'Email Marketing Assistant';
    let trail;
    if (o && o.key === 'assistant-detail' && o.assistantId) {
      trail = [{ label: 'Assistants', view: 'assistants' },
        { label: named(o.assistantId), assistantId: o.assistantId, tab: o.tab }];
    } else if (o && o.key && o.key !== 'newsletter') {
      trail = [{ label: o.title || o.key, view: o.key }];
    } else if (a.id) {
      trail = [{ label: 'Assistants', view: 'assistants' },
        { label: named(a.id), assistantId: a.id, tab: 'review-queue' }];
    } else {
      trail = [{ label: 'Assistants', view: 'assistants' }];
    }
    state.crumbs = trail;
    const sep = '<svg class="w-3.5 h-3.5 text-gray-300 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>';
    nav.innerHTML = trail.map((c, i) => `<button type="button" data-nl-crumb="${i}"
        class="font-semibold text-gray-500 hover:text-gray-900 hover:underline cursor-pointer">${esc(c.label)}</button>${sep}`).join('')
      + '<span class="font-semibold text-gray-900" aria-current="page">Email Studio</span>';
  }

  /** Leave the Studio by a breadcrumb. Same rule as switching issues: a pending edit lands first,
   *  and a write that failed keeps the user here rather than losing it on the way out. */
  async function followCrumb(c) {
    try { await flushPending(); }
    catch (err) { window.showToast(err.message); return; }
    [abSaver, localTimeSaver, domainSaver, seqSaver].forEach((sv) => { if (sv) sv.flush(); });
    if (c.assistantId && typeof window.routeToAssistantDetail === 'function') {
      if (c.tab) window._assistantDetailInitialTab = c.tab;
      window.routeToAssistantDetail(c.assistantId);
    } else {
      window.loadView?.(c.view || 'assistants');
    }
  }

  /**
   * Who is writing. The Studio is a VIEW, so unlike Blog Studio it is not handed an assistant when
   * it opens — the detail page sets window._newsletterAssistantId on its way here, and a direct
   * visit to ?view=newsletter has nothing at all. Falling back to the org's first live Newsletter
   * Assistant means the buttons still name somebody real.
   *
   * ⚠️ It also decides who OWNS the issues this Studio creates. Without an assistantId a new issue
   * is invisible on the assistant's own Issues tab, which filters by it.
   */
  async function resolveAssistant() {
    const hinted = Number(window._newsletterAssistantId || 0) || null;
    if (state.assistant.name != null && state.assistant.id === hinted) { applyAssistantNaming(); return; }
    try {
      const res = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants', { credentials: 'same-origin' }));
      const data = res.ok ? await res.json() : { assistants: [] };
      const all = data.assistants || [];
      const pick = (hinted && all.find((a) => Number(a.id) === hinted))
        || all.find((a) => a.roleKey === 'newsletter_editor' && a.status !== 'archived')
        || null;
      state.assistant = { id: pick ? Number(pick.id) : null, name: pick ? (pick.name || '') : '' };
    } catch {
      // A failed lookup must not stop anybody writing a newsletter. '' means "asked, found none",
      // and every label falls back to "your assistant".
      state.assistant = { id: null, name: '' };
    }
    applyAssistantNaming();
  }

  // ── Load and render ────────────────────────────────────────────────────────

  async function loadIssues(selectId) {
    try {
      const { issues, segments, customFields, purposes, templates, brandTheme, campaignCadences } = await api(ISSUES_API);
      state.issues = issues || [];
      state.segments = segments || [];
      state.customFields = customFields || [];
      state.purposes = purposes || [];
      state.templates = templates || [];
      state.campaignCadences = campaignCadences || [];
      // ⚠️ The organisation's colours, resolved by the server from its brand kit — the same answer
      // the server uses when IT mints a design. The browser must not compute its own: it used to
      // fall back to the designer's hardcoded default green, so a layout started here and a layout
      // started by the server disagreed about what colour the customer's newsletter is.
      if (brandTheme) state.brandTheme = brandTheme;
      renderList();
      loadAutoList();
      fillSegments();
      renderVarChips();
      const pick = selectId || (state.current && state.current.id);
      if (pick && state.issues.some((i) => i.id === pick)) await openIssue(pick);
      else if (!state.issues.length) { hide($('nl-editor')); show($('nl-empty'), 'block'); }
    } catch (err) {
      const list = $('nl-list');
      if (list) list.innerHTML = `<li class="p-6 text-center text-sm text-red-600">${esc(err.message)}</li>`;
    }
  }

  /**
   * Repaint the sidebar without touching the editor.
   *
   * ⚠️ Why this exists: calling loadIssues() after an action re-opens the issue from the server and
   * overwrites whatever is on screen. After a draft that is actively harmful — the generated copy
   * and the "we tidied this" warnings both vanish in the same tick they appear, and the author
   * never learns a tag was removed.
   */
  async function refreshList() {
    try {
      const { issues, segments, customFields, purposes, templates, brandTheme, campaignCadences } = await api(ISSUES_API);
      state.issues = issues || [];
      state.segments = segments || [];
      state.customFields = customFields || [];
      if (purposes) state.purposes = purposes;
      if (templates) state.templates = templates;
      if (campaignCadences) state.campaignCadences = campaignCadences;
      if (brandTheme) state.brandTheme = brandTheme;
      renderList();
      loadAutoList();
    } catch { /* the list is context, not the work — a failure here must not disturb the editor */ }
  }

  const findPurpose = (key) => state.purposes.find((p) => p.key === key)
    || state.purposes.find((p) => p.key === 'newsletter')
    || null;

  /** The kind-of-email chip. Nothing at all for an ordinary newsletter — that is the default, and a
   *  chip on every row that says "Newsletter" in a list of newsletters is noise. */
  function purposeChip(key) {
    const p = findPurpose(key);
    if (!p || p.key === 'newsletter') return '';
    return `<p class="mt-1"><span class="inline-flex px-1.5 py-0.5 text-[10px] font-bold rounded-full border ${esc(p.chipClass)}">${esc(p.label)}</span></p>`;
  }

  /** The automatic series card (welcome sequence + form-started campaigns). Best effort — it is context. */
  async function loadAutoList() {
    const host = $('nl-auto-list');
    if (!host) return;
    try {
      const data = await api('/.netlify/functions/newsletter-sequences');
      // Every campaign alike (2026-10-06): its own name, its id, its audience. Ones that are ON first.
      const list = (data.sequences || []).slice().sort((a, b) => Number(b.isEnabled) - Number(a.isEnabled));
      host.innerHTML = list.length ? list.map((x) => `<li>
          <button type="button" data-auto-seq="${x.id}" class="w-full text-left px-4 py-3 hover:bg-gray-50 cursor-pointer">
            <div class="flex items-start justify-between gap-2">
              <p class="text-sm font-bold text-gray-900 truncate">${esc(x.name)}</p>
              <span class="shrink-0 inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${x.isEnabled ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : 'bg-gray-100 text-gray-600 border-gray-200'}">${x.isEnabled ? 'On' : 'Off'}</span>
            </div>
            <p class="text-xs text-gray-500 mt-0.5">${esc(String(x.steps || 0))} email${x.steps === 1 ? '' : 's'} · ${x.triggerEvent === 'segment' && x.segmentName ? esc(inGroup(x.segmentKind, x.segmentName)) : flowWho(x.triggerEvent)}</p>
          </button></li>`).join('')
        : '<li class="px-4 py-4 text-xs text-gray-500">None yet. Use <span class="font-bold">New email flow</span> to create one.</li>';
    } catch { host.innerHTML = ''; }
  }

  function renderList() {
    const list = $('nl-list');
    if (!list) return;
    const live = state.issues.filter((i) => i.status !== 'archived');
    if (!live.length) {
      list.innerHTML = `<li class="p-6 text-center text-sm text-gray-500">No emails yet. Start one and ${esc(assistantName())} can draft it for you.</li>`;
      return;
    }
    list.innerHTML = live.map((i) => {
      const st = STATUS[i.status] || { label: i.status, cls: 'bg-gray-100 text-gray-600 border-gray-200' };
      const active = state.current && state.current.id === i.id;
      return `<li>
        <button type="button" data-issue="${i.id}" class="w-full text-left px-4 py-3 hover:bg-gray-50 cursor-pointer ${active ? 'bg-emerald-50' : ''}">
          <div class="flex items-start justify-between gap-2">
            <p class="text-sm font-bold text-gray-900 truncate">${esc(i.subject || 'Untitled email')}</p>
            <span class="shrink-0 inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${st.cls}">${esc(st.label)}</span>
          </div>
          ${purposeChip(i.purpose)}
          ${i.generationReason === 'blog_post_handoff'
            ? '<p class="text-[11px] font-bold text-sky-700 mt-0.5">From your blog</p>' : ''}
          ${i.resendOfIssueId
            ? '<p class="text-[11px] font-bold text-emerald-700 mt-0.5">Resend to non-openers</p>' : ''}
          <p class="text-xs text-gray-500 mt-0.5">
            ${i.sentAt ? `Sent ${esc(fmtDate(i.sentAt))} · ${Number(i.recipientCount || 0).toLocaleString()} recipients`
              : i.scheduledFor ? `Scheduled ${esc(fmtDate(i.scheduledFor))}`
              : `Edited ${esc(fmtDate(i.updatedAt))}`}
          </p>
        </button>
      </li>`;
    }).join('');
  }

  const NEW_SEGMENT = '__new_segment';

  /** The Audience page's segment builder, opened over whatever is on screen. */
  function createSegment(then) {
    window.AudienceSegmentBuilder.open({
      onSaved: (segment) => {
        if (!segment) return;
        state.segments = [...state.segments.filter((s) => s.id !== segment.id), segment];
        fillSegments();
        then(segment);
      },
    }).catch((err) => window.showToast(err.message || 'Could not open the segment builder.'));
  }

  function fillSegments() {
    const sel = $('nl-segment');
    if (!sel) return;
    // Grouped, because a tag and a segment are the same thing to the send but not to the person
    // choosing: an audience built to be sent to should not be buried among forty descriptive
    // labels. Both remain selectable — a tag IS a valid audience.
    const opt = (s) => `<option value="${s.id}">${esc(s.name)}</option>`;
    const segs = state.segments.filter((s) => s.kind !== 'tag');
    const tags = state.segments.filter((s) => s.kind === 'tag');
    sel.innerHTML = '<option value="">Everyone subscribed</option>'
      + (segs.length ? `<optgroup label="Segments">${segs.map(opt).join('')}</optgroup>` : '')
      + (tags.length ? `<optgroup label="Tags">${tags.map(opt).join('')}</optgroup>` : '')
      // Build the missing audience here instead of leaving the email for the Audience view.
      + (window.AudienceSegmentBuilder ? `<option value="${NEW_SEGMENT}">+ Create a new segment…</option>` : '');
  }

  function renderVarChips() {
    const host = $('nl-vars');
    if (!host) return;
    host.innerHTML = allVars().map((v) => `<button type="button" data-var="${esc(v.key)}"
      class="px-2 py-1 text-[11px] font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer">+ ${esc(v.label)}</button>`).join('');
  }

  /**
   * The text box a personalisation tag goes into: the one the person last clicked into.
   *
   * ⚠️ It used to ALWAYS be #nl-body — which a designed email hides, so the "+ First name" buttons
   * wrote into an invisible textarea and appeared to do nothing at all. The designer's own text boxes
   * (a heading, a paragraph, a button label) are ordinary inputs, so the tag goes into whichever was
   * focused last, and an `input` event tells the designer (and the autosave) that it changed.
   */
  let lastTextTarget = null;
  function insertTarget() {
    const ok = (el) => el && document.contains(el) && el.offsetParent !== null && !el.disabled;
    if (ok(lastTextTarget)) return lastTextTarget;
    const body = $('nl-body');
    return ok(body) ? body : null;
  }

  function insertVar(key) {
    const ta = insertTarget();
    if (!ta) {
      window.showToast('Click into the text where it should go — a heading, a paragraph or a button — then choose it again.');
      return;
    }
    insertVarInto(ta, key);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    scheduleSave();
  }

  /** ⚠️ Takes the textarea: the sequence step editor has its own, and there must be one insert. */
  function insertVarInto(ta, key) {
    const v = allVars().find((x) => x.key === key);
    if (!ta || !v) return;
    // Written WITH the fallback, so the author can see what a subscriber with no name on file
    // will actually read. A bare tag would render as nothing for them.
    const tag = v.fallback ? `{{${v.key} | "${v.fallback}"}}` : `{{${v.key}}}`;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    ta.value = ta.value.slice(0, start) + tag + ta.value.slice(end);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = start + tag.length;
    // ⚠️ Deliberately does NOT mark anything dirty: the sequence step editor shares this and has
    // its own Save. Each caller says which editor changed.
  }

  async function openIssue(id) {
    try {
      const { issue, audienceEstimate, sourcePost, resend, links, sendTimezone, scheduledForLocal, deliverability } = await api(`${ISSUES_API}?id=${encodeURIComponent(id)}`);
      state.current = issue;
      // ⚠️ Whatever was queued belonged to the issue being closed, and payload() reads
      // state.current — leaving the timer armed would write the old subject onto this issue.
      // The caller flushes BEFORE getting here; anything still pending is already stale.
      cancelPending();
      state.dirty = false;
      hide($('nl-empty'));
      show($('nl-editor'), 'block');

      hide($('nl-suggest-subject')); hide($('nl-suggest-preheader'));
      $('nl-subject').value = issue.subject || '';
      $('nl-preheader').value = issue.preheader || '';
      $('nl-body').value = issue.bodyMarkdown || '';
      $('nl-segment').value = issue.segmentId ? String(issue.segmentId) : '';
      $('nl-segment').dataset.prev = $('nl-segment').value;
      state.revision = null;
      hide($('nl-revision'));
      renderPurpose(issue);
      mountDesign(issue);
      // ⚠️ The wall-clock the SERVER worked out, in the business's zone — not this browser's idea of
      // it. Somebody editing from another country would otherwise see (and re-save) a different
      // time from the one the issue goes out at.
      state.sendTimezone = sendTimezone || '';
      $('nl-schedule').value = scheduledForLocal || '';
      renderScheduleZone();

      const st = STATUS[issue.status] || { label: issue.status, cls: 'bg-gray-100 text-gray-600 border-gray-200' };
      const badge = $('nl-status');
      badge.textContent = st.label;
      badge.className = `inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${st.cls}`;

      renderAudience(audienceEstimate);
      renderSource(issue, sourcePost);
      renderResend(issue, resend);
      renderAb(issue);
      renderSendMode(issue);
      // The server's findings are the starting point; every keystroke after this recomputes them
      // locally from the same module, so the panel never describes a draft that has moved on.
      renderDeliverability(issue, deliverability);
      renderWordCount();
      renderLinks(issue, links);
      hide($('nl-warnings'));
      renderFailure(issue);
      renderStats(issue);
      chat.away = false;
      chat.blockId = null;
      syncChat();

      // "Send now" only exists once a human has approved. The worker is what actually sends, so
      // this button only makes the issue due — there is one send path, scheduled or not.
      const sendable = ['approved', 'scheduled'].includes(issue.status) && !!issue.renderedPayload;
      if (sendable) show($('nl-send'), 'inline-flex'); else hide($('nl-send'));
      // Delete is offered for anything that has not gone out. Sending and sent emails are the record
      // of what people received; the server refuses those too.
      if (['sending', 'sent', 'archived'].includes(issue.status)) hide($('nl-delete')); else show($('nl-delete'), 'inline-flex');

      // A sent issue is a record of what people received, not a document. Lock the inputs rather
      // than letting someone type into a thing the server will refuse to save.
      const locked = ['sending', 'sent'].includes(issue.status);
      ['nl-subject', 'nl-preheader', 'nl-body', 'nl-segment', 'nl-schedule'].forEach((k) => { $(k).disabled = locked; });
      ['nl-generate', 'nl-improve', 'nl-approve', 'nl-send', 'nl-purpose',
        'nl-design-on', 'nl-design-off', 'nl-design-template'].forEach((k) => { const el = $(k); if (el) el.disabled = locked; });
      // ⚠️ The canvas is interactive HTML, so `disabled` means nothing to it. A sent issue's design
      // is unmounted entirely and shown as the plain prose it produced — a record, not an editor.
      if (locked && state.designer) { state.designer.destroy(); state.designer = null; hide($('nl-design-host')); show($('nl-body'), 'block'); $('nl-body').disabled = true; }
      // The same line carries both answers to "is my work safe?" — it cannot be edited, or it is
      // saved. Blank while nothing has been typed yet: "Saved" on an untouched issue is noise.
      if (locked) setSavedNote('This email has been sent and can no longer be edited.');
      else setSavedNote('');

      renderList();
    } catch (err) {
      window.showToast(err.message);
    }
  }

  // ── Purpose ────────────────────────────────────────────────────────────────

  function renderPurpose(issue) {
    const btn = $('nl-purpose');
    if (!btn) return;
    const p = findPurpose(issue.purpose);
    if (!p) { hide(btn); return; }
    btn.textContent = p.label;
    btn.className = `inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border cursor-pointer hover:brightness-95 ${p.chipClass}`;
    btn.title = `${p.description} Click to change what kind of email this is.`;
    show(btn, 'inline-flex');
  }

  async function changePurpose() {
    if (!state.current || !state.purposes.length) return;
    const chosen = await window.promptModal
      ? await pickFromList('What kind of email is this?', state.purposes.map((p) => ({
        value: p.key, label: p.label, description: p.description,
      })), state.current.purpose)
      : null;
    if (!chosen || chosen === state.current.purpose) return;
    try {
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update', id: state.current.id, purpose: chosen }),
      });
      state.current = res.issue;
      renderPurpose(res.issue);
      await refreshList();
      // Said out loud, because it is the whole point of the setting and is otherwise invisible: the
      // purpose does not change a word of what is already written, only what happens next.
      window.showToast(`Saved. ${assistantName()} will write the next draft as ${findPurpose(chosen).label.toLowerCase()}.`);
    } catch (err) { window.showToast(err.message); }
  }

  /** A tiny radio-list dialog. Built here rather than in dialogs.js: it is the only caller. */
  function pickFromList(title, options, current) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'fixed inset-0 z-[60] flex items-center justify-center p-4';
      back.innerHTML = `<div class="absolute inset-0 bg-black/40"></div>
        <div class="relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 max-h-[85vh] overflow-auto">
          <h2 class="text-lg font-extrabold text-gray-900 mb-4">${esc(title)}</h2>
          <div class="space-y-2">${options.map((o) => `
            <button type="button" data-pick="${esc(o.value)}"
              class="w-full text-left px-3 py-2.5 rounded-xl border ${o.value === current ? 'border-emerald-500 bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'} cursor-pointer">
              <p class="text-sm font-bold text-gray-900">${esc(o.label)}</p>
              <p class="text-xs text-gray-500 mt-0.5">${esc(o.description || '')}</p>
            </button>`).join('')}</div>
          <div class="flex justify-end mt-5">
            <button type="button" data-cancel class="px-4 py-2 text-sm font-bold text-gray-600 hover:text-gray-800 cursor-pointer">Cancel</button>
          </div>
        </div>`;
      document.body.appendChild(back);
      const done = (v) => { back.remove(); resolve(v); };
      back.querySelector('[data-cancel]').addEventListener('click', () => done(null));
      back.firstElementChild.addEventListener('click', () => done(null));
      back.querySelectorAll('[data-pick]').forEach((el) =>
        el.addEventListener('click', () => done(el.getAttribute('data-pick'))));
    });
  }

  // ── The design canvas ──────────────────────────────────────────────────────

  function mountDesign(issue) {
    const host = $('nl-design-host');
    const body = $('nl-body');
    if (state.designer) { state.designer.destroy(); state.designer = null; }

    const design = issue.design && Array.isArray(issue.design.blocks) && issue.design.blocks.length
      ? issue.design : null;

    if (!design || !window.NewsletterDesigner) {
      hide(host);
      show(body, 'block');
      show($('nl-design-on'), 'inline-flex');
      hide($('nl-design-off'));
      hide($('nl-design-template'));
      const note = $('nl-body-note');
      if (note) note.textContent = "Markdown. The unsubscribe line and your address are added automatically — don't write them here.";
      return;
    }

    hide(body);
    show(host, 'block');
    hide($('nl-design-on'));
    show($('nl-design-off'), 'inline-flex');
    show($('nl-design-template'), 'inline-flex');
    const note = $('nl-body-note');
    if (note) note.textContent = 'Click a block to edit it. What you see here is close — press Preview email to see exactly what will arrive.';

    state.designer = window.NewsletterDesigner.mount({
      host,
      design,
      defaultTheme: state.brandTheme || null,
      assistantName: assistantName(),
      onChange: () => {
        scheduleSave();
        // ⚠️ The word count and the findings read the DESIGN's prose now, not the textarea, or a
        // designed issue would report zero words while being full of them.
        renderWordCount();
        recomputeFindings();
      },
    });
  }

  /** The prose inside a design, mirroring designToMarkdown on the server closely enough to count. */
  function designProse(design) {
    if (!design || !Array.isArray(design.blocks)) return '';
    const one = (b) => {
      if (b.type === 'heading') return b.text || '';
      if (b.type === 'text') return b.markdown || '';
      if (b.type === 'button') return b.label || '';
      if (b.type === 'image') return b.caption || b.alt || '';
      if (b.type === 'columns') return [].concat(b.columns[0] || [], b.columns[1] || []).map(one).join('\n\n');
      return '';
    };
    return design.blocks.map(one).filter((t) => String(t).trim()).join('\n\n');
  }

  /** The counts the image-heavy and link-dense findings read, built the same way the server does. */
  function designHtmlHint(design) {
    if (!design || !Array.isArray(design.blocks)) return '';
    let images = 0, links = 0;
    const walk = (blocks) => blocks.forEach((b) => {
      if (b.type === 'columns') { walk(b.columns[0] || []); walk(b.columns[1] || []); return; }
      if (b.type === 'image') { if (b.assetId) images++; if (b.href) links++; return; }
      if (b.type === 'button') { if (b.href) links++; return; }
      if (b.type === 'text') links += (String(b.markdown || '').match(/\]\(\s*(https?:|mailto:)/gi) || []).length;
    });
    walk(design.blocks);
    return '<img>'.repeat(images) + '<a href="#"></a>'.repeat(links);
  }

  /** What the reader actually gets, whichever editor is in use. */
  function currentProse() {
    return state.designer ? designProse(state.designer.getDesign()) : ($('nl-body') ? $('nl-body').value : '');
  }

  function renderWordCount() {
    const el = $('nl-wordcount');
    if (!el) return;
    const n = window.NewsletterFindings
      ? window.NewsletterFindings.countWords(currentProse())
      : (currentProse().trim().match(/\S+/g) || []).length;
    el.textContent = `${n.toLocaleString()} ${n === 1 ? 'word' : 'words'}`;
  }

  /**
   * Re-run the structural findings against what is on screen right now.
   *
   * ⚠️ Only the STRUCTURAL ones. The warm-up finding depends on the size of the audience and the
   * age of the sending domain, neither of which this page can recompute — so it is carried over
   * from the last server answer rather than dropped, which would make a real warning flicker away
   * the moment somebody typed.
   */
  let serverOnlyFindings = [];
  function recomputeFindings() {
    if (!state.current || !window.NewsletterFindings) return;
    if (['sending', 'sent'].includes(state.current.status)) return;
    const design = state.designer ? state.designer.getDesign() : null;
    const findings = window.NewsletterFindings.contentFindings({
      subject: $('nl-subject') ? $('nl-subject').value : '',
      text: currentProse(),
      html: design ? designHtmlHint(design) : '',
    });
    paintDeliverability(window.NewsletterFindings.sortFindings(findings.concat(serverOnlyFindings)));
  }

  function renderAudience(n) {
    const el = $('nl-audience');
    if (!el) return;
    if (n == null) { el.textContent = ''; return; }
    // "About", always. The per-address opt-out and suppression checks run at send time, so the
    // real number can only be lower — promising an exact figure creates a support conversation.
    el.textContent = `About ${Number(n).toLocaleString()} ${n === 1 ? 'person' : 'people'} will receive this.`;
  }

  function renderSource(issue, sourcePost) {
    const el = $('nl-source');
    if (!el) return;
    if (issue.generationReason !== 'blog_post_handoff') { hide(el); return; }
    // Named, and linked. "Drafted automatically" on its own invites the reader to hunt for what it
    // was drafted FROM, and the answer is one click away.
    const title = sourcePost && sourcePost.title ? sourcePost.title : 'a post you published';
    const link = sourcePost && sourcePost.canonicalUrl
      ? ` <a href="${esc(sourcePost.canonicalUrl)}" target="_blank" rel="noopener" class="font-bold underline">Read it</a>.`
      : '';
    el.innerHTML = `<p>Drafted from your blog post <span class="font-bold">${esc(title)}</span>.${link}</p>
      <p class="text-[11px] text-sky-700 mt-1">The link at the end of the email points there. Nothing is sent until you approve it.</p>`;
    show(el, 'block');
  }

  function renderFailure(issue) {
    const el = $('nl-failure');
    if (!el) return;
    if (issue.status !== 'failed' || !issue.failureReason) { hide(el); return; }
    // The reason verbatim: it is written for the tenant and usually names the fix.
    el.innerHTML = `<p class="font-bold mb-1">This email did not send</p><p>${esc(issue.failureReason)}</p>`;
    show(el, 'block');
  }

  // The cheapest reach increase in email, and the easiest to turn into spam — so the panel states
  // who it would go to before it offers the button, and every refusal says what would make it
  // possible instead of hiding.
  function renderResend(issue, verdict) {
    const el = $('nl-resend');
    if (!el) return;
    if (!verdict || issue.status !== 'sent') { hide(el); return; }

    if (!verdict.canResend) {
      // 'not_sent' on a sent issue cannot happen; the rest are worth explaining. A resend of a
      // resend says nothing at all — the panel would just be noise on every second issue.
      if (verdict.reason === 'is_resend') { hide(el); return; }
      el.className = 'mt-3 px-4 py-3 rounded-xl border text-sm bg-gray-50 border-gray-200 text-gray-600';
      const when = verdict.availableAt
        ? `<p class="text-[11px] text-gray-500 mt-1">Available from ${esc(fmtDate(verdict.availableAt))}.</p>` : '';
      el.innerHTML = `<p class="font-bold mb-1 text-gray-700">Resend to people who didn't open it</p>
        <p>${esc(verdict.message || '')}</p>${when}`;
      show(el, 'block');
      return;
    }

    const n = Number(verdict.unopened || 0);
    el.className = 'mt-3 px-4 py-3 rounded-xl border text-sm bg-emerald-50 border-emerald-200 text-emerald-900';
    el.innerHTML = `<p class="font-bold mb-1">Resend to people who didn't open it</p>
      <p>${n.toLocaleString()} ${n === 1 ? 'person was' : 'people were'} sent this and never opened it.
      The email stays exactly as it was approved — only the subject line changes.</p>
      <div class="flex flex-wrap items-end gap-2 mt-3">
        <div class="flex-1 min-w-[14rem]">
          <label class="block text-[11px] font-bold text-emerald-800 uppercase tracking-wide mb-1">New subject line</label>
          <input type="text" id="nl-resend-subject" maxlength="200" value="${esc(issue.subject || '')}"
            class="w-full px-3 py-2 rounded-lg border border-emerald-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        </div>
        <button type="button" id="nl-resend-go"
          class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Resend</button>
      </div>
      <p class="text-[11px] text-emerald-700 mt-2">A different subject line is the whole point — the same one arriving twice reads as a mistake.</p>`;
    show(el, 'block');

    $('nl-resend-go')?.addEventListener('click', async () => {
      const subject = $('nl-resend-subject').value.trim();
      if (!subject) { window.showToast('Give the resend a subject line.'); return; }
      const ok = await window.confirmModal(
        `This sends to ${n.toLocaleString()} ${n === 1 ? 'person' : 'people'} who did not open the original. It goes out straight away, and an email can only be resent once.`,
        { title: 'Resend this email?', confirmLabel: 'Resend now', confirmColor: '#059669' });
      if (!ok) return;
      const btn = $('nl-resend-go');
      btn.disabled = true;
      try {
        const res = await api(ISSUES_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'resend', id: issue.id, subject }),
        });
        window.showToast(`Resending to ${Number(res.recipients || 0).toLocaleString()} people.`);
        // Open the RESEND, not the original: the thing that is now sending is the thing the user
        // should be looking at.
        await loadIssues(res.issue.id);
      } catch (err) {
        btn.disabled = false;
        window.showToast(err.message);
      }
    });
  }

  // ── A/B subject test ───────────────────────────────────────────────────────

  function renderSendMode(issue) {
    const el = $('nl-sendmode');
    if (!el) return;
    localTimeSaver?.cancel();
    localTimeSaver = null;
    if (['sending', 'sent'].includes(issue.status)) {
      // After the fact this is a statement about what happened, not a control.
      el.innerHTML = issue.sendMode === 'recipient_local'
        ? `<p class="text-[11px] text-gray-500">Sent at ${esc(issue.sendLocalTime || '')} in each subscriber's own timezone, where we knew it.</p>`
        : '';
      return;
    }

    const local = issue.sendMode === 'recipient_local';
    el.innerHTML = `<div class="px-4 py-3 rounded-xl border ${local ? 'bg-sky-50 border-sky-200' : 'bg-gray-50 border-gray-200'} text-sm">
      <label class="flex items-start gap-2 cursor-pointer">
        <input type="checkbox" id="nl-local-on" ${local ? 'checked' : ''} class="mt-0.5">
        <span>
          <span class="font-bold text-gray-900">Send at each subscriber's local time</span>
          <span class="block text-[11px] text-gray-500">Instead of everyone at once. We only know a timezone for people who signed up through a form — everyone else gets it at your time.</span>
        </span>
      </label>
      ${local ? `
        <div class="flex items-center gap-2 mt-3">
          <label class="text-xs text-gray-700">Their local time
            <input type="time" id="nl-local-time" value="${esc(issue.sendLocalTime || '09:00')}"
              class="ml-1 px-2 py-1.5 rounded-lg border border-sky-300 text-sm">
          </label>
          <span id="nl-local-status" class="ml-auto"></span>
        </div>
        <p id="nl-local-known" class="text-[11px] text-sky-700 mt-2"></p>` : ''}
    </div>`;

    // Turning the mode on or off changes the SHAPE of this panel, so those two re-render it. The
    // time itself does not, and must not — see saveSendMode.
    $('nl-local-on')?.addEventListener('change', async (e) => {
      localTimeSaver?.cancel();
      try {
        if (!e.target.checked) {
          await api(ISSUES_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'sendTime', id: issue.id, mode: 'at_once' }),
          });
          await openIssue(issue.id);
          return;
        }
        await saveSendMode(issue, '09:00', true);
      } catch (err) { window.showToast(err.message); }
    });

    localTimeSaver = makeAutosaver({
      note: panelNote('nl-local-status'),
      write: () => {
        const t = $('nl-local-time') ? $('nl-local-time').value : '';
        if (!isWallClock(t)) return null;
        return saveSendMode(issue, t, false);
      },
    });
    $('nl-local-time')?.addEventListener('input', () => localTimeSaver.schedule());
    $('nl-local-time')?.addEventListener('change', () => localTimeSaver.now());
    $('nl-local-time')?.addEventListener('blur', () => localTimeSaver.flush());
  }

  /**
   * ⚠️ THROWS. The caller decides whether that is a toast (the checkbox) or the panel's own status
   * line (the time field) — swallowing it here is how a refused write becomes an invisible one.
   */
  async function saveSendMode(issue, localTime, reopen) {
    const res = await api(ISSUES_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'sendTime', id: issue.id, mode: 'recipient_local', localTime }),
    });
    // ⚠️ ONLY when the panel changes shape. Re-opening the issue after a time change would replace
    // the input somebody is still typing into — which is exactly what the Save button used to make
    // safe, and what has to be handled some other way now there isn't one.
    if (reopen) await openIssue(issue.id);
    else if (state.current) {
      state.current.sendMode = 'recipient_local';
      state.current.sendLocalTime = localTime;
    }
    // ⚠️ The honest number, shown after saving rather than promised before it: on most lists we
    // know a timezone for a minority, and everyone else is sent at the sender's own time.
    const known = Number(res.knownTimezones || 0), total = Number(res.subscribers || 0);
    const el = $('nl-local-known');
    if (el) {
      el.textContent = total
        ? `We know a timezone for ${known.toLocaleString()} of your ${total.toLocaleString()} subscribers. The other ${(total - known).toLocaleString()} will get it at ${localTime} your time.`
        : '';
    }
    return res;
  }

  function renderScheduleZone() {
    const el = $('nl-schedule-zone');
    if (!el) return;
    // Named, always. "9:00" with no zone beside it is the ambiguity this whole feature exists to
    // remove, and a label costs nothing.
    el.textContent = state.sendTimezone ? `Times are ${state.sendTimezone.replace(/_/g, ' ')}.` : '';
  }

  function renderAb(issue) {
    const el = $('nl-ab');
    if (!el) return;
    abSaver?.cancel();
    abSaver = null;
    const locked = ['sending', 'sent'].includes(issue.status);

    // A finished test shows what it found, in the words the server wrote — including "too close to
    // call", which is often the honest answer and which a bare winner would hide.
    if (issue.abState === 'decided' || (locked && issue.abState === 'testing')) {
      const waiting = issue.abState === 'testing';
      el.innerHTML = `<div class="px-4 py-3 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-700">
        <p class="font-bold mb-1">Subject line test</p>
        <p class="text-gray-600"><span class="font-bold">A:</span> ${esc(issue.subject || '')}</p>
        <p class="text-gray-600"><span class="font-bold">B:</span> ${esc(issue.subjectB || '')}</p>
        ${waiting
          ? `<p class="mt-2 text-gray-500">The sample has gone out. The winner goes to everyone else about ${Number(issue.abDecideAfterHours || 4)} hours later.</p>`
          : `<p class="mt-2">${esc(issue.abNote || '')}</p>`}
      </div>`;
      return;
    }
    if (locked) { el.innerHTML = ''; return; }

    if (issue.abState !== 'testing') {
      el.innerHTML = `<button type="button" id="nl-ab-on"
        class="text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer">+ Test a second subject line</button>`;
      $('nl-ab-on')?.addEventListener('click', () => {
        // Rendered as though it were already on, so the form appears without a round trip. Nothing
        // is saved until there is a second subject line to save, and the issue's own state is what
        // the next load reads — so abandoning a half-opened form leaves no test behind.
        renderAbForm({ ...issue, abState: 'testing' });
      });
      return;
    }
    renderAbForm(issue);
  }

  function renderAbForm(issue) {
    const el = $('nl-ab');
    el.innerHTML = `<div class="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm">
      <div class="flex items-center justify-between mb-2">
        <p class="font-bold text-emerald-900">Test a second subject line</p>
        <button type="button" id="nl-ab-off" class="text-xs font-bold text-emerald-800 hover:text-emerald-900 cursor-pointer">Remove</button>
      </div>
      <input type="text" id="nl-ab-subject" maxlength="200" value="${esc(issue.subjectB || '')}"
        placeholder="The other subject line"
        class="w-full px-3 py-2.5 rounded-lg border border-emerald-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm mb-2">
      <div class="flex flex-wrap items-end gap-3">
        <label class="text-xs text-emerald-900">Send to
          <select id="nl-ab-percent" class="ml-1 px-2 py-1.5 rounded-lg border border-emerald-300 text-sm">
            ${[10, 20, 30, 40, 50].map((p) => `<option value="${p}" ${Number(issue.abSamplePercent || 30) === p ? 'selected' : ''}>${p}%</option>`).join('')}
          </select>
        </label>
        <label class="text-xs text-emerald-900">Decide after
          <select id="nl-ab-hours" class="ml-1 px-2 py-1.5 rounded-lg border border-emerald-300 text-sm">
            ${[1, 2, 4, 8, 24, 48].map((h) => `<option value="${h}" ${Number(issue.abDecideAfterHours || 4) === h ? 'selected' : ''}>${h} ${h === 1 ? 'hour' : 'hours'}</option>`).join('')}
          </select>
        </label>
        <span id="nl-ab-status" class="ml-auto"></span>
      </div>
      <p class="text-[11px] text-emerald-700 mt-2">Half the sample gets each subject. Whichever more people OPEN is sent to everyone held back — and if the difference is too small to mean anything, we say so and send the first one.</p>
      <!-- ⚠️ Painted, never toasted. With no Save button this writes while somebody types, and one
           toast per keystroke would bury the one thing worth reading here. -->
      <p id="nl-ab-warn" class="hidden text-[11px] font-bold text-amber-800 mt-2" style="display:none"></p>
    </div>`;

    $('nl-ab-off')?.addEventListener('click', async () => {
      abSaver?.cancel();
      try {
        await api(ISSUES_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'abTest', id: issue.id, enabled: false }),
        });
        await openIssue(issue.id);
      } catch (err) { window.showToast(err.message); }
    });

    abSaver = makeAutosaver({
      note: panelNote('nl-ab-status'),
      write: async () => {
        const subjectB = ($('nl-ab-subject') ? $('nl-ab-subject').value : '').trim();
        // ⚠️ Nothing is written until there IS a second subject line. The server refuses an empty
        // one, and a red refusal under a field nobody has filled in yet is not a message, it is
        // nagging somebody for not having finished typing.
        if (!subjectB) return null;
        const res = await api(ISSUES_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'abTest',
            id: issue.id,
            subjectB,
            samplePercent: Number($('nl-ab-percent').value),
            decideAfterHours: Number($('nl-ab-hours').value),
          }),
        });
        // The warning is the whole reason this returns anything: without a verified domain the test
        // cannot be decided, and that is worth knowing now rather than in four hours.
        const warn = $('nl-ab-warn');
        if (warn) {
          warn.textContent = res.warning || '';
          if (res.warning) show(warn, 'block'); else hide(warn);
        }
        // ⚠️ Patched in place, NOT re-opened. openIssue() re-runs renderAb, which replaces the
        // field being typed into — the reason this panel had a Save button.
        if (state.current) {
          state.current.abState = 'testing';
          state.current.subjectB = subjectB;
          state.current.abSamplePercent = Number($('nl-ab-percent').value);
          state.current.abDecideAfterHours = Number($('nl-ab-hours').value);
        }
        return res;
      },
    });
    $('nl-ab-subject')?.addEventListener('input', () => abSaver.schedule());
    $('nl-ab-subject')?.addEventListener('blur', () => abSaver.flush());
    // A picked value is a decision, not a burst of typing — there is nothing to debounce.
    ['nl-ab-percent', 'nl-ab-hours'].forEach((k) => $(k)?.addEventListener('change', () => abSaver.now()));
  }

  /**
   * Seed the panel from the server's answer, and remember the findings the browser cannot recompute.
   *
   * ⚠️ THE SPLIT MATTERS. Everything structural — the word count, the subject, how many pictures —
   * is recomputed here on every keystroke by the same module the server ran. The warm-up warning is
   * not: it depends on the audience size and how old the sending domain is, which this page does
   * not know. Dropping it on the first keystroke would make a real warning vanish as soon as
   * somebody started typing, which is precisely when they would stop believing the panel.
   */
  const STRUCTURAL_CODES = new Set([
    'subject_shouting', 'subject_punctuation', 'subject_long', 'subject_missing',
    'thin_text', 'image_heavy', 'link_dense',
  ]);

  function renderDeliverability(issue, findings) {
    const list = findings || [];
    serverOnlyFindings = list.filter((f) => !STRUCTURAL_CODES.has(f.code));
    if (['sending', 'sent'].includes(issue.status)) { hide($('nl-deliver')); return; }
    // Recomputed rather than painted as received: the fields on screen have already been filled in
    // by openIssue, so this is the same answer plus anything the server's copy was stale about.
    recomputeFindings();
  }

  function paintDeliverability(list) {
    const el = $('nl-deliver');
    if (!el) return;
    // Nothing to say is worth saying nothing about — an always-present empty panel trains people to
    // ignore the place the real warnings appear.
    if (!list || !list.length) { hide(el); return; }

    const worst = list[0].severity;
    const cls = worst === 'blocker' ? 'bg-red-50 border-red-200 text-red-900'
      : worst === 'warning' ? 'bg-amber-50 border-amber-200 text-amber-900'
      : 'bg-gray-50 border-gray-200 text-gray-700';
    el.className = `mt-3 px-4 py-3 rounded-xl border text-sm ${cls}`;
    // ⚠️ NO FOOTNOTE UNDER THE LIST, and do not reinstate one. It used to end with a paragraph
    // explaining what these findings are not, and why no number is offered. All true — and an
    // answer to a question the reader had not asked: somebody looking at "your subject line is all
    // capitals" wants to fix the subject line, not to be told what we have decided not to build.
    // That reasoning belongs where it stops the next developer adding one, which is
    // src/public/newsletter-findings.js, and it is written out in full there.
    el.innerHTML = `<p class="font-bold mb-1">Before you send</p>
      <ul class="list-disc pl-5 space-y-1">
        ${list.map((f) => `<li>${esc(f.message)}</li>`).join('')}
      </ul>`;
    show(el, 'block');
  }

  function renderLinks(issue, links) {
    const el = $('nl-links');
    if (!el) return;
    if (!issue.sentAt) { hide(el); return; }

    if (!issue.engagementTracked) {
      // The same distinction the numbers above make: no clicks recorded and no clicks MEASURABLE
      // are different facts, and only one of them is about the reader.
      el.innerHTML = '<p class="font-bold mb-1">Which link worked</p>'
        + '<p class="text-gray-500">This email was sent from your connected mailbox, which does not rewrite links — so clicks could not be measured.</p>';
      show(el, 'block');
      return;
    }
    if (!links || !links.length) {
      // ⚠️ TWO DIFFERENT FACTS, and the issue's own click count is what tells them apart. An issue
      // sent before per-link recording existed has clicks but no links, and saying "nobody clicked"
      // there would be the same lie as reporting 0% opens on a mailbox send — a statement about our
      // instrumentation dressed up as one about the reader.
      const clicked = Number(issue.clickedCount || 0);
      el.innerHTML = '<p class="font-bold mb-1">Which link worked</p>'
        + (clicked
          ? `<p class="text-gray-500">${clicked.toLocaleString()} ${clicked === 1 ? 'person' : 'people'} clicked something in this email, but it was sent before we started recording which link. Emails from now on will show it.</p>`
          : '<p class="text-gray-500">Nobody has clicked a link in this email.</p>');
      show(el, 'block');
      return;
    }

    const rows = links.map((l) => {
      const label = l.isUnsubscribe ? 'Unsubscribe link' : l.url;
      return `<tr class="border-t border-gray-200">
        <td class="py-1.5 pr-3 ${l.isUnsubscribe ? 'text-gray-500 italic' : ''}">
          ${l.isUnsubscribe ? esc(label) : `<a href="${esc(l.url)}" target="_blank" rel="noopener" class="text-emerald-700 hover:underline break-all">${esc(l.url)}</a>`}
        </td>
        <td class="py-1.5 pr-3 text-right font-bold whitespace-nowrap">${Number(l.people).toLocaleString()}</td>
        <td class="py-1.5 text-right text-gray-500 whitespace-nowrap">${Number(l.clicks).toLocaleString()}</td>
      </tr>`;
    }).join('');

    el.innerHTML = `<p class="font-bold mb-1">Which link worked</p>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead><tr class="text-left text-[11px] uppercase tracking-wide text-gray-500">
            <th class="pb-1 font-bold">Link</th>
            <th class="pb-1 font-bold text-right">People</th>
            <th class="pb-1 font-bold text-right">Clicks</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="text-[11px] text-gray-400 mt-2">“People” counts each subscriber once, however many times they clicked.</p>`;
    show(el, 'block');
  }

  function renderStats(issue) {
    const el = $('nl-stats');
    if (!el) return;
    if (!issue.sentAt && !issue.recipientCount) { hide(el); return; }
    const n = (v) => Number(v || 0).toLocaleString();
    // Bounces, complaints and unsubscribes shown alongside the good numbers, always. A dashboard
    // that reports only deliveries is how a list quietly degrades for months.
    // Opens and clicks are shown only when the issue could report them. An issue sent from a
    // connected mailbox rewrites no links and embeds no pixel, so "0 opened" there would be a
    // statement about our instrumentation dressed up as a statement about the reader.
    const engagement = issue.engagementTracked
      ? ` · ${n(issue.openedCount)} opened · ${n(issue.clickedCount)} clicked`
      : '';
    el.innerHTML = `<p class="font-bold mb-1">Results</p>
      <p>${n(issue.recipientCount)} sent · ${n(issue.deliveredCount)} delivered${engagement} · ${n(issue.bouncedCount)} bounced ·
      ${n(issue.complainedCount)} marked as spam · ${n(issue.unsubscribedCount)} unsubscribed</p>
      ${issue.engagementTracked
        ? '<p class="text-[11px] text-gray-400 mt-1">Opens are indicative — Apple Mail loads the tracking image whether or not anyone reads it.</p>'
        : issue.sentAt ? '<p class="text-[11px] text-gray-400 mt-1">Opens and clicks were not measurable on this send.</p>' : ''}`;
    show(el, 'block');
  }

  function renderWarnings(warnings) {
    const el = $('nl-warnings');
    if (!el) return;
    if (!warnings || !warnings.length) { hide(el); return; }
    el.innerHTML = `<p class="font-bold mb-1">We tidied the draft before showing it to you</p><ul class="list-disc pl-5 space-y-0.5">${
      warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`;
    show(el, 'block');
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function payload() {
    // ⚠️ EITHER a design OR body markdown, never both. When a design is mounted it is authoritative
    // and the server derives body_markdown from it (src/utils/newsletter-design.ts); sending the
    // stale textarea alongside it would overwrite the prose the blocks just produced.
    const design = state.designer ? state.designer.getDesign() : null;
    return {
      id: state.current.id,
      subject: $('nl-subject').value,
      preheader: $('nl-preheader').value,
      ...(design ? { design } : { bodyMarkdown: $('nl-body').value }),
      segmentId: Number($('nl-segment').value || '') || null,
      // Sent as typed. The server reads it in the issue's own zone — converting here would use
      // this browser's clock, which is the bug rather than the fix.
      scheduledFor: $('nl-schedule').value || null,
    };
  }

  /** The one write. Everything that saves goes through here — never `api(update)` directly. */
  async function save() {
    if (!state.current) return null;
    const res = await api(ISSUES_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update', ...payload() }),
    });
    // The sidebar reads the stored row. It comes back with this response, so keep the list in step
    // from the answer we already have rather than a second GET per burst of typing — refreshList()
    // on every autosave would be one round trip a second while somebody writes a subject line.
    if (res.issue) {
      state.current = { ...state.current, ...res.issue };
      const i = state.issues.findIndex((x) => x.id === res.issue.id);
      if (i >= 0) state.issues[i] = { ...state.issues[i], ...res.issue };
      renderList();
    }
    setSavedNote('Saved');
    // The server drops approval when the words change. ⚠️ With no Save button this happens while
    // somebody types, so it is not enough to say it — the badge and the Send button have to STOP
    // describing an approved issue in the same tick, or the page keeps offering to send something
    // the server has already put back into draft.
    if (res.approvalCleared) {
      if (res.issue) renderStatusBadge(res.issue);
      hide($('nl-send'));
      window.showToast('Edited after approval, so this needs approving again.');
    }
    return res;
  }

  // ── Auto-save ──────────────────────────────────────────────────────────────
  //
  // ⚠️ THERE IS NO SAVE BUTTON. Every field in the editor writes itself back, which moves a job
  // that used to be the author's — press Save before you preview, before you approve, before you
  // click another issue — onto the code. Three rules make that safe:
  //
  //   · A short debounce, so a burst of typing is one write and not one per keystroke.
  //   · ONE write in flight at a time. Two overlapping updates can land out of order and leave
  //     the older text on the server, which is the failure nobody notices until it is sent.
  //   · flushPending() before anything that reads the STORED row — preview, approve, drafting,
  //     refining, sending, opening another issue. The server works from the row, not the screen,
  //     so "the debounce has not fired yet" would mean previewing the paragraph before last.
  //
  // A failed write leaves the issue dirty and SAYS SO. Clearing dirty on failure would mean the
  // next keystroke saves happily and the missing sentence never comes back.

  const AUTOSAVE_DELAY = 900;
  let autosaveTimer = null;
  let saving = null;
  let leaveWired = false;

  function setSavedNote(text, cls) {
    const el = $('nl-saved');
    if (!el) return;
    el.textContent = text;
    el.className = `text-xs ${cls || 'text-gray-400'}`;
  }

  /** An issue is open and the server would accept a write for it. A sent issue is a record. */
  function editable() {
    return !!state.current && !['sending', 'sent'].includes(state.current.status);
  }

  function cancelPending() { clearTimeout(autosaveTimer); autosaveTimer = null; }

  /** Something changed on screen. Called by every input, the designer, and the merge-tag chips. */
  function scheduleSave() {
    if (!editable()) return;
    state.dirty = true;
    setSavedNote('Saving…');
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => { autosaveTimer = null; runSave(); }, AUTOSAVE_DELAY);
  }

  /** The background writer. Never rejects — it reports failure in the note and a toast. */
  function runSave() {
    if (saving) return saving;
    saving = (async () => {
      try {
        // Loops rather than fires once: a keystroke landing mid-write sets dirty again, and that
        // edit must not sit until the next debounce.
        while (state.dirty && editable()) {
          state.dirty = false;
          try {
            await save();
          } catch (err) {
            state.dirty = true;
            setSavedNote('Not saved — we will try again.', 'text-amber-700 font-bold');
            window.showToast(err.message);
            return;
          }
        }
      } finally { saving = null; }
    })();
    return saving;
  }

  /**
   * Write anything outstanding, now, and let the caller know if it failed.
   *
   * ⚠️ This one THROWS. Preview, approve, draft and send all read the stored row, and running any
   * of them on top of a write that did not land is how somebody approves the previous draft.
   */
  async function flushPending() {
    cancelPending();
    if (saving) await saving;
    if (!state.dirty || !editable()) return;
    state.dirty = false;
    try {
      await save();
    } catch (err) {
      state.dirty = true;
      setSavedNote('Not saved — we will try again.', 'text-amber-700 font-bold');
      throw err;
    }
  }

  /** Flushing where nobody is waiting on the result — leaving a field, hiding the tab. */
  const backgroundFlush = () => flushPending().catch((err) => window.showToast(err.message));

  // ── Auto-save for the panels that write through their own action ───────────
  //
  // The issue editor above is one row and one payload, so it has one saver. The A/B test, the
  // send-time mode, the sending domain and a sequence step each POST a DIFFERENT server action with
  // its own validation, so each gets its own — but they all need the same three things: a debounce,
  // one write in flight, and somewhere to say what happened.
  //
  // ⚠️ Each keeps its OWN status line rather than sharing #nl-saved. A failure here is about that
  // panel ("the two subject lines are the same"), not about whether the issue is safe, and putting
  // the two in one place makes both unreadable.
  //
  // ⚠️ And none of them re-open the issue or re-render their own panel on a successful write, which
  // is the thing the Save buttons used to make safe: re-rendering replaces the input somebody is
  // still typing into. Only a change that alters the SHAPE of a panel re-renders it.

  /**
   * @param opts.write  Does the write and returns the response, or `null` for "not enough typed
   *                    yet" — a quiet state, not an error. Nothing else may call the endpoint.
   * @param opts.note   Paints the panel's status line.
   */
  function makeAutosaver(opts) {
    const delay = opts.delay || AUTOSAVE_DELAY;
    let timer = null;
    let inFlight = null;
    let dirty = false;
    const say = (text, tone) => { if (opts.note) opts.note(text, tone); };

    function run() {
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          // Loops for the same reason the issue editor's does: an edit landing mid-write must not
          // wait out another debounce.
          while (dirty) {
            dirty = false;
            let res;
            try {
              res = await opts.write();
            } catch (err) {
              // ⚠️ Left dirty so the next edit retries, and the message is the SERVER'S. On these
              // panels the refusal is the useful part — "the two subject lines are the same, so
              // there would be nothing to compare" is the whole feature talking.
              dirty = true;
              say(err.message, 'error');
              return;
            }
            if (res === null) say('', 'idle');
            else say(opts.savedNote ? opts.savedNote(res) : 'Saved', 'ok');
          }
        } finally { inFlight = null; }
      })();
      return inFlight;
    }

    return {
      schedule() {
        dirty = true;
        say('Saving…', 'busy');
        clearTimeout(timer);
        timer = setTimeout(() => { timer = null; run(); }, delay);
      },
      /**
       * Write NOW, whether or not a keystroke marked this dirty.
       *
       * ⚠️ For controls where the change IS the decision — a select, a time picker. `flush()` only
       * writes what is already outstanding, and a `change` event does not always arrive behind an
       * `input` one, so binding a select to flush() silently dropped the value it was picked for.
       */
      now() {
        dirty = true;
        clearTimeout(timer);
        timer = null;
        say('Saving…', 'busy');
        return run();
      },
      /** Write anything OUTSTANDING — leaving a field, closing the modal, hiding the tab. */
      flush() {
        clearTimeout(timer);
        timer = null;
        if (!dirty && !inFlight) return Promise.resolve();
        return run();
      },
      cancel() { clearTimeout(timer); timer = null; dirty = false; },
    };
  }

  /** The status line inside a panel. Three states everywhere: busy, saved, what went wrong. */
  function panelNote(id, cls) {
    return (text, tone) => {
      const el = $(id);
      if (!el) return;
      el.textContent = text || '';
      el.className = `text-[11px] ${cls || ''} ${tone === 'error' ? 'text-red-700 font-bold' : 'text-gray-500'}`;
    };
  }

  /** ⚠️ Cancelled when their panel re-renders, or a stale timer writes over the fresh form. */
  let abSaver = null;
  let localTimeSaver = null;
  let domainSaver = null;
  let seqSaver = null;

  /** Type=time reports '' until both halves are set — an unfinished time is not a value. */
  const isWallClock = (v) => /^\d{2}:\d{2}$/.test(String(v || ''));

  async function generate(topic, notes) {
    const go = $('nl-brief-go');
    if (go) { go.disabled = true; go.textContent = 'Writing…'; }
    try {
      // Save first: the server drafts from the stored row, so an unsaved subject would be ignored.
      await flushPending();
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate', id: state.current.id, topic, notes,
          // The issue already carries its purpose; sending it makes the brief dialog's choice
          // authoritative for THIS run without a second round trip to save it first.
          purpose: state.current.purpose,
        }),
      });
      $('nl-subject').value = res.subject || '';
      $('nl-preheader').value = res.preheader || '';
      $('nl-body').value = res.bodyMarkdown || '';
      // Two different things arrive as `design`, and they need different handling:
      //  · the issue already HAD a layout — the server re-flowed the new copy into it, keeping the
      //    pictures and buttons where they were, so take its version rather than the one on screen;
      //  · the issue had none and the assistant DESIGNED one (src/utils/layout-ir.ts) — there is no
      //    canvas mounted yet, so mounting it is what makes the layout visible at all. Without this
      //    the author gets the derived Markdown in the textarea and never sees the layout they were
      //    just written.
      if (res.design) {
        if (state.current) state.current.design = res.design;
        if (state.designer) state.designer.setDesign(res.design);
        else if (state.current) mountDesign(state.current);
      }
      renderWarnings(res.warnings);
      renderWordCount();
      recomputeFindings();
      hide($('nl-brief-modal'));
      window.showToast(`Draft ready — read it before you approve it.`);
      // List only. Re-opening the issue here would replace the draft that was just written into
      // the fields, and would hide the warnings the author has not read yet.
      // ⚠️ The server wrote these words, so the fields already match the stored row — cancel the
      // debounce rather than letting it fire and write the same thing back.
      cancelPending();
      state.dirty = false;
      setSavedNote('Saved');
      await refreshList();
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (go) { go.disabled = false; go.textContent = 'Write the draft'; }
    }
  }

  // ── "Ask <name> to improve" ────────────────────────────────────────────────
  //
  // ⚠️ THE REVISION IS OFFERED, NOT APPLIED. The draft on screen is copy a person has read and
  // usually edited; a rewrite written straight over it is a change they cannot see and cannot undo,
  // and nobody re-reads a draft they have already read. So the server returns and this shows.

  const REFINE_MODES = [
    ['shorter', 'Make it shorter'],
    ['warmer', 'Make it warmer'],
    ['sharper', 'Make it clearer'],
    ['subject', 'Better subject line'],
    ['cta', 'Add a clear next step'],
  ];

  function openImprove() {
    if (!state.current) return;
    if (!currentProse().trim()) {
      window.showToast(`There is nothing written yet — ask ${assistantName()} to draft it first.`);
      return;
    }
    const title = $('nl-improve-title');
    if (title) title.textContent = `What should ${assistantName()} change?`;
    const host = $('nl-improve-modes');
    if (host) {
      host.innerHTML = REFINE_MODES.map(([key, label]) =>
        `<button type="button" data-nl-mode="${key}" class="btn-secondary px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">${esc(label)}</button>`).join('');
      host.querySelectorAll('[data-nl-mode]').forEach((el) =>
        el.addEventListener('click', () => refine(el.getAttribute('data-nl-mode'), '')));
    }
    $('nl-improve-text').value = '';
    show($('nl-improve-modal'), 'flex');
  }

  async function refine(mode, instruction) {
    if (!state.current) return;
    const go = $('nl-improve-go');
    if (go) { go.disabled = true; go.textContent = 'Thinking…'; }
    try {
      // Saved first, for the same reason drafting is: the server rewrites the STORED copy, so an
      // unsaved edit would be revised out of existence.
      await flushPending();
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'refine', id: state.current.id, mode, instruction }),
      });
      hide($('nl-improve-modal'));
      state.revision = res;
      renderRevision();
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (go) { go.disabled = false; go.textContent = 'Ask for the change'; }
    }
  }

  function renderRevision() {
    const el = $('nl-revision');
    if (!el) return;
    const r = state.revision;
    if (!r) { hide(el); return; }

    const subjectChanged = (r.subject || '') !== ($('nl-subject').value || '');
    el.innerHTML = `<div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="font-bold mb-1">${esc(assistantName())} suggests a change</p>
          <p>${esc(r.summary || 'Revised.')}</p>
        </div>
      </div>
      ${subjectChanged ? `<p class="mt-2 text-[12px]"><span class="font-bold">New subject:</span> ${esc(r.subject)}</p>` : ''}
      <details class="mt-2">
        <summary class="text-xs font-bold cursor-pointer">Read the whole thing first</summary>
        <pre class="mt-2 p-3 rounded-lg bg-white/70 border border-sky-200 text-[12px] whitespace-pre-wrap font-mono max-h-64 overflow-auto">${esc(r.bodyMarkdown || '')}</pre>
      </details>
      ${r.warnings && r.warnings.length
        ? `<ul class="list-disc pl-5 mt-2 text-[11px] space-y-0.5">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <div class="flex flex-wrap gap-2 mt-3">
        <button type="button" id="nl-rev-keep" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Use this version</button>
        <button type="button" id="nl-rev-drop" class="btn-secondary px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Keep mine</button>
      </div>
      ${state.designer
        ? '<p class="text-[11px] text-sky-700 mt-2">Your pictures, buttons and spacing stay exactly where they are — only the words change.</p>' : ''}`;
    show(el, 'block');

    $('nl-rev-keep')?.addEventListener('click', async () => {
      const r2 = state.revision;
      if (!r2) return;
      $('nl-subject').value = r2.subject || $('nl-subject').value;
      $('nl-preheader').value = r2.preheader || $('nl-preheader').value;
      $('nl-body').value = r2.bodyMarkdown || '';
      try {
        // ⚠️ Sent as bodyMarkdown even when a design is mounted. The server re-flows it into the
        // layout (applyProseToDesign) — the browser must not attempt that itself, or the two would
        // disagree about where a paragraph belongs.
        const res = await api(ISSUES_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update', id: state.current.id,
            subject: $('nl-subject').value, preheader: $('nl-preheader').value,
            bodyMarkdown: r2.bodyMarkdown,
          }),
        });
        state.revision = null;
        hide($('nl-revision'));
        if (res.issue && res.issue.design && state.designer) state.designer.setDesign(res.issue.design);
        cancelPending();
        state.dirty = false;
        setSavedNote('Saved');
        renderWordCount();
        recomputeFindings();
        if (res.approvalCleared) window.showToast('Edited after approval, so this needs approving again.');
        else window.showToast('Applied.');
        await refreshList();
      } catch (err) { window.showToast(err.message); }
    });
    $('nl-rev-drop')?.addEventListener('click', () => { state.revision = null; hide($('nl-revision')); });
  }

  // ── Turning the layout on and off ──────────────────────────────────────────

  async function setDesign(mode, template) {
    if (!state.current) return;
    try {
      // Saved first so "convert" builds blocks from what is on screen, not from what was last saved.
      await flushPending();
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'design', id: state.current.id, mode, template }),
      });
      state.current = res.issue;
      mountDesign(res.issue);
      $('nl-body').value = res.issue.bodyMarkdown || '';
      renderWordCount();
      recomputeFindings();
      if (res.issue.status === 'draft') renderStatusBadge(res.issue);
      window.showToast(mode === 'off' ? 'Back to plain text — your words are all still here.' : 'Ready to design.');
      await refreshList();
    } catch (err) { window.showToast(err.message); }
  }

  function renderStatusBadge(issue) {
    const st = STATUS[issue.status] || { label: issue.status, cls: 'bg-gray-100 text-gray-600 border-gray-200' };
    const badge = $('nl-status');
    if (!badge) return;
    badge.textContent = st.label;
    badge.className = `inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${st.cls}`;
  }

  function openTemplateModal() {
    const host = $('nl-template-list');
    if (!host) return;
    const purpose = (state.current && state.current.purpose) || 'newsletter';
    host.innerHTML = state.templates.filter((t) => templateFits(t.key, purpose)).map((t) => `
      <button type="button" data-nl-tpl="${esc(t.key)}"
        class="btn-secondary text-left px-3 py-2.5 rounded-xl border cursor-pointer">
        <p class="text-sm font-bold text-gray-900">${esc(t.label)}</p>
        <p class="text-xs text-gray-500 mt-0.5">${esc(t.description)}</p>
      </button>`).join('');
    host.querySelectorAll('[data-nl-tpl]').forEach((el) => el.addEventListener('click', async () => {
      const ok = await window.confirmModal(
        'Everything currently in this email is replaced by the template. Your subject line and preview line are kept.',
        { title: 'Start again from this template?', confirmLabel: 'Replace it' });
      if (!ok) return;
      hide($('nl-template-modal'));
      await setDesign('template', el.getAttribute('data-nl-tpl'));
    }));
    show($('nl-template-modal'), 'flex');
  }

  // ── New issue ──────────────────────────────────────────────────────────────

  let newIssueChoice = { purpose: 'newsletter', template: '' };

  /** Whether a layout may start this kind of email. The server sends `purposes` only for limited ones (Top 5). */
  function templateFits(key, purpose) {
    const t = state.templates.find((x) => x.key === key);
    return !t || !Array.isArray(t.purposes) || t.purposes.includes(purpose);
  }

  function openNewIssue() {
    newIssueChoice = { purpose: 'newsletter', template: '' };
    $('nl-new-subject').value = '';
    renderNewIssueChoices();
    show($('nl-newissue-modal'), 'flex');
    $('nl-new-subject').focus();
  }

  function renderNewIssueChoices() {
    const pHost = $('nl-new-purposes');
    const tHost = $('nl-new-templates');
    const tile = (active, title, sub, attr) => `
      <button type="button" ${attr}
        class="text-left px-3 py-2.5 rounded-xl border cursor-pointer ${active ? 'border-emerald-500 bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'}">
        <p class="text-sm font-bold text-gray-900">${esc(title)}</p>
        <p class="text-xs text-gray-500 mt-0.5">${esc(sub)}</p>
      </button>`;

    if (pHost) {
      pHost.innerHTML = state.purposes.map((p) =>
        tile(newIssueChoice.purpose === p.key, p.label, p.description, `data-np="${esc(p.key)}"`)).join('');
      pHost.querySelectorAll('[data-np]').forEach((el) => el.addEventListener('click', () => {
        newIssueChoice.purpose = el.getAttribute('data-np');
        // The purpose SUGGESTS a layout rather than imposing one — a notice starts plain, an
        // announcement starts with a picture — and the author can override it in the row below.
        const p = state.purposes.find((x) => x.key === newIssueChoice.purpose);
        if (p && newIssueChoice.template) newIssueChoice.template = p.defaultTemplate;
        // A layout this purpose can't use (the "Top 5" list is newsletters only) can't stay chosen.
        if (newIssueChoice.template && !templateFits(newIssueChoice.template, newIssueChoice.purpose)) newIssueChoice.template = '';
        renderNewIssueChoices();
      }));
    }
    if (tHost) {
      const suggested = (state.purposes.find((x) => x.key === newIssueChoice.purpose) || {}).defaultTemplate;
      tHost.innerHTML = tile(!newIssueChoice.template, 'Plain text',
        'Just words, in Markdown. What the assistant writes, and what most newsletters should be.', 'data-nt=""')
        + state.templates.filter((t) => templateFits(t.key, newIssueChoice.purpose)).map((t) =>
          tile(newIssueChoice.template === t.key, t.label + (t.key === suggested ? ' · suggested' : ''), t.description, `data-nt="${esc(t.key)}"`)).join('');
      tHost.querySelectorAll('[data-nt]').forEach((el) => el.addEventListener('click', () => {
        newIssueChoice.template = el.getAttribute('data-nt');
        renderNewIssueChoices();
      }));
    }
  }

  async function createIssue() {
    const subject = ($('nl-new-subject').value || '').trim();
    if (!subject) { window.showToast('Give this email a working subject line — it can be rewritten later.'); return; }
    const go = $('nl-new-go');
    if (go) { go.disabled = true; go.textContent = 'Creating…'; }
    try {
      const { issue } = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          subject,
          purpose: newIssueChoice.purpose,
          template: newIssueChoice.template || undefined,
          // ⚠️ Without this the issue belongs to no assistant, and the Issues tab on the very page
          // the user came from — which filters by assistantId — would not show it.
          assistantId: state.assistant.id || undefined,
        }),
      });
      hide($('nl-newissue-modal'));
      await loadIssues(issue.id);
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (go) { go.disabled = false; go.textContent = 'Create'; }
    }
  }

  /**
   * Put a rendered email in the preview modal.
   *
   * ⚠️ A `data:` URL, NOT `srcdoc`, and do not change it back. The frame is fully sandboxed
   * (`sandbox` with no value — no scripts, no forms, no top-level navigation), and a sandboxed
   * frame is exactly the case where `srcdoc` is not reliably honoured: in Edge it left the iframe
   * laid out at the right size with no document in it, so the modal opened onto a white box. A
   * `data:` URL is an ordinary navigation to an always-opaque origin, so the isolation is the same
   * or stronger, and every browser loads it.
   *
   * It is also the more honest preview. `srcdoc` inherits the app's own URL as its base, so a
   * relative image src would quietly resolve here and break in the inbox — which is the one thing
   * this modal exists to catch. A `data:` URL has no base, so a relative src breaks in BOTH places.
   */
  function showPreview(html) {
    const frame = $('nl-preview-frame');
    if (frame) {
      // Nothing rendered is a real answer, not a blank screen to interpret: an issue whose blocks
      // are all still empty has nothing to show, and the modal should say so.
      const doc = (html && html.trim())
        ? html
        : `<!DOCTYPE html><html><body style="margin:0;padding:32px;font:15px/1.6 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#6b7280;background:#f6f7f9;text-align:center;">There is nothing to preview yet \u2014 this email has no words in it.</body></html>`;
      frame.src = `data:text/html;charset=utf-8,${encodeURIComponent(doc)}`;
    }
    show($('nl-preview-modal'), 'flex');
  }

  async function preview() {
    if (!state.current) return;
    try {
      await flushPending();
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', id: state.current.id }),
      });
      showPreview(res.html);
    } catch (err) { window.showToast(err.message); }
  }

  async function approve() {
    if (!state.current) return;
    const when = $('nl-schedule').value;
    const audience = $('nl-audience').textContent || '';
    const ok = await window.confirmModal(
      `${audience ? esc(audience) + ' ' : ''}${when ? 'It will send at the time you set.' : 'It will be ready to send.'} Approving records that you have read it.`,
      { title: when ? 'Approve and schedule?' : 'Approve this email?', confirmLabel: 'Approve', confirmColor: '#059669' },
    );
    if (!ok) return;
    try {
      await flushPending();
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve',
          id: state.current.id,
          scheduledFor: when ? new Date(when).toISOString() : null,
        }),
      });
      window.showToast(res.issue && res.issue.status === 'scheduled' ? 'Approved and scheduled.' : 'Approved.');
      await loadIssues(state.current.id);
    } catch (err) { window.showToast(err.message); }
  }

  async function sendNow() {
    if (!state.current) return;
    const audience = $('nl-audience').textContent || '';
    const ok = await window.confirmModal(
      `${audience ? esc(audience) + ' ' : ''}This cannot be undone once it starts — emails that have gone out cannot be recalled.`,
      { title: 'Send this email now?', confirmLabel: 'Send now', confirmColor: '#059669' },
    );
    if (!ok) return;
    try {
      const res = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', id: state.current.id }),
      });
      // Honest about the delay: the worker picks it up on its next tick rather than sending here.
      window.showToast(res.queued ? 'Queued — sending starts within a few minutes.' : 'Queued.');
      await openIssue(state.current.id);
      await refreshList();
    } catch (err) { window.showToast(err.message); }
  }

  // ── Sending setup ──────────────────────────────────────────────────────────

  const DOMAIN_API = '/.netlify/functions/newsletter-sending-domain';

  async function openSendingModal() {
    const modal = $('nl-sending-modal');
    const body = $('nl-sending-body');
    if (!modal || !body) return;
    show(modal, 'flex');
    body.innerHTML = '<p class="text-sm text-gray-500">Loading…</p>';
    try {
      const { domains, needsSetup } = await api(DOMAIN_API);
      if (needsSetup) {
        body.innerHTML = '<p class="text-sm text-gray-600">Sending setup is not available on this environment yet — the database migration has not been applied.</p>';
        return;
      }
      renderSending(domains || []);
      // Loaded after the panel is on screen: the DMARC lookup is a DNS round trip, and holding the
      // whole modal for it would make setup feel broken.
      loadDeliverabilityHealth();
    } catch (err) {
      body.innerHTML = `<p class="text-sm text-red-600">${esc(err.message)}</p>`;
    }
  }

  async function loadDeliverabilityHealth() {
    const host = $('nl-sending-body');
    if (!host) return;
    const slot = document.createElement('div');
    slot.className = 'mt-5 pt-4 border-t border-gray-100';
    slot.innerHTML = '<p class="text-sm text-gray-400">Checking how your sending is doing…</p>';
    host.appendChild(slot);

    try {
      // A GET: it is a report, and any role in the org may read it.
      const res = await api(`${DOMAIN_API}?action=health`);
      const rows = [];
      for (const f of res.listHealth || []) rows.push({ severity: f.severity, message: f.message });
      if (res.dmarc && res.dmarc.advice) rows.push({ severity: res.dmarc.advice.severity, message: res.dmarc.advice.message });
      if (res.warmupLimit) {
        rows.push({
          severity: 'note',
          message: `This domain is still new, so around ${Number(res.warmupLimit).toLocaleString()} emails a day is a sensible ceiling for now. It rises on its own as the domain ages.`,
        });
      }

      const colour = (sev) => sev === 'blocker' ? 'text-red-700' : sev === 'warning' ? 'text-amber-700' : 'text-gray-600';
      slot.innerHTML = `<p class="text-sm font-bold text-gray-900 mb-2">How your sending is doing</p>
        <ul class="space-y-1.5">
          ${rows.map((r) => `<li class="text-sm ${colour(r.severity)}">${esc(r.message)}</li>`).join('')}
        </ul>
        <p class="text-[11px] text-gray-400 mt-2">Rates cover ${esc(res.window || 'recent sends')}.</p>`;
    } catch {
      // A failed health check must not make the sending setup look broken — the setup above it is
      // what the tenant came here for.
      slot.remove();
    }
  }

  // ── DNS records: copy, full names, provider help ────────────────────────────
  //
  // Found 2026-10-05 setting up Be More Swan's own sending domain, i.e. exactly what a customer does:
  //   1. no way to copy a value — people retyped a ~200-character DKIM key, where one wrong
  //      character fails verification;
  //   2. Netlify pre-fills Name with "@" (the bare domain) — saving an MX record there would have
  //      put a second mail server on the customer's MAIN domain, next to their real inbox;
  //   3. no help for "what goes in Name" per provider — some append the domain, some want it whole.

  /** Records currently on screen, so a copy button carries an index, not a 200-character value. */
  let dnsRowsOnScreen = [];

  /**
   * The zone the provider's record names are relative to. Resend names records relative to the
   * registrable domain ("resend._domainkey.mail" for mail.example.com), so the zone is the sending
   * domain minus the labels the names already end with. No overlap → the domain IS the zone.
   */
  function dnsZoneFor(domain, records) {
    const labels = String(domain || '').toLowerCase().split('.');
    for (const r of records) {
      const name = String(r.name || '').toLowerCase().split('.');
      for (let k = Math.min(name.length, labels.length - 2); k >= 1; k--) {
        if (name.slice(-k).join('.') === labels.slice(0, k).join('.')) return labels.slice(k).join('.');
      }
    }
    return labels.join('.');
  }

  /** Per-record state from the provider after a check: present it only when it says something. */
  function dnsRowBadge(status) {
    const st = String(status || '').toLowerCase();
    if (st === 'verified') return '<span class="whitespace-nowrap inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700">Found</span>';
    if (st === 'failed' || st === 'failure') return '<span class="whitespace-nowrap inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">Wrong value</span>';
    if (st === 'pending' || st === 'not_started') return '<span class="whitespace-nowrap inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700">Not found yet</span>';
    return '';
  }

  const DNS_PROVIDER_HELP = [
    ['Netlify', 'Domains ▸ your domain ▸ DNS settings ▸ Add new record. Netlify fills Name with “@” — replace it with the Name shown here. For the MX record, enter the Priority in its own box.'],
    ['Cloudflare', 'Your domain ▸ DNS ▸ Records ▸ Add record. Enter the Name shown here. For the CNAME record, set Proxy status to “DNS only” (grey cloud) — a proxied record will not verify.'],
    ['GoDaddy', 'My Products ▸ your domain ▸ DNS ▸ Add New Record. Enter the Name shown here in the Name box — GoDaddy adds your domain itself.'],
    ['Anyone else', 'Look for “DNS settings”, “DNS records” or “Zone editor”. If the domain appears after the Name box, enter the short Name shown here. If it does not, use the full name underneath. Paste each value as one line, without adding quotes.'],
  ];

  // Bound once, at load, on document — never from renderSending(), which rebuilds the panel.
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-nl-dns-copy]');
    if (!btn) return;
    const [i, field] = String(btn.getAttribute('data-nl-dns-copy')).split(':');
    const row = dnsRowsOnScreen[Number(i)];
    if (!row) return;
    const text = field === 'full' ? row.fullName : field === 'name' ? row.name : row.value;
    try {
      await navigator.clipboard.writeText(text);
      const was = btn.textContent;
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = was; }, 1500);
    } catch { window.promptModal('Copy this:', { title: 'Copy', value: text, confirmLabel: 'Done' }); }
  });

  function renderSending(domains) {
    const body = $('nl-sending-body');
    const domain = domains[0] || null;
    domainSaver?.cancel();
    domainSaver = null;

    if (!domain) {
      body.innerHTML = `
        <div class="rounded-xl border border-gray-200 p-4 mb-4">
          <p class="text-sm font-bold text-gray-900 mb-1">Right now: your connected mailbox</p>
          <p class="text-sm text-gray-600">Emails send from the mailbox you connected, and are capped at a small list — a personal mailbox has daily limits and gives no delivery feedback.</p>
        </div>
        <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">Send from your own domain</label>
        <input type="text" id="nl-domain-input" placeholder="mail.yourbusiness.com"
          class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        <p class="text-[11px] text-gray-400 mt-1">Use a subdomain such as <span class="font-mono">mail.</span> — it keeps your marketing separate from your everyday business email.</p>
        <div class="flex justify-end mt-4">
          <button type="button" id="nl-domain-create" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Get my DNS records</button>
        </div>`;
      $('nl-domain-create')?.addEventListener('click', async () => {
        const value = ($('nl-domain-input')?.value || '').trim();
        if (!value) { window.showToast('Enter the domain you want to send from.'); return; }
        try {
          const res = await api(DOMAIN_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'create', domain: value }),
          });
          if (res.warning) window.showToast(res.warning, { duration: 8000 });
          renderSending([res.domain]);
        } catch (err) { window.showToast(err.message); }
      });
      return;
    }

    const verified = domain.status === 'verified';
    const records = Array.isArray(domain.dnsRecords) ? domain.dnsRecords : [];
    const zone = dnsZoneFor(domain.domain, records);
    dnsRowsOnScreen = records.map((r) => {
      const name = String(r.name || '');
      return {
        type: String(r.type || ''), name, value: String(r.value || ''),
        priority: r.priority ?? null, status: r.status || '',
        fullName: name ? `${name}.${zone}` : zone,
      };
    });

    body.innerHTML = `
      <div class="flex items-center gap-2 mb-4">
        <span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${verified
          ? 'bg-emerald-100 text-emerald-700 border-emerald-200'
          : 'bg-amber-100 text-amber-700 border-amber-200'}">${verified ? 'Verified' : 'Waiting for DNS'}</span>
        <span class="text-sm font-bold text-gray-900 font-mono">${esc(domain.domain)}</span>
      </div>

      ${verified ? '' : `
        <p class="text-sm text-gray-600 mb-3">Add these ${records.length || ''} records at whoever manages your DNS, then check again. It usually takes a few minutes, occasionally a few hours.</p>
        <div class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 mb-3 text-sm text-amber-900">
          <p class="font-bold mb-1">Put the Name in exactly as shown — never “@”.</p>
          <p>“@” means your main domain. A record saved there, especially the MX one, can interfere with the email you already receive. Most providers add <span class="font-mono">${esc(zone)}</span> themselves; if yours asks for the whole name, use the full name under each one.</p>
        </div>
        <div class="overflow-x-auto rounded-xl border border-gray-200 mb-3">
          <table class="min-w-full text-xs">
            <thead class="bg-gray-50 border-b border-gray-200"><tr>
              <th class="px-3 py-2 text-left font-bold text-gray-500 uppercase">Type</th>
              <th class="px-3 py-2 text-left font-bold text-gray-500 uppercase">Name</th>
              <th class="px-3 py-2 text-left font-bold text-gray-500 uppercase">Value</th>
            </tr></thead>
            <tbody class="divide-y divide-gray-100">
              ${records.length ? dnsRowsOnScreen.map((r, i) => `<tr class="align-top">
                <td class="px-3 py-2 font-mono">${esc(r.type)}${r.priority != null ? `<div class="text-[10px] text-gray-500 font-sans mt-1">Priority ${esc(String(r.priority))}</div>` : ''}<div class="mt-1">${dnsRowBadge(r.status)}</div></td>
                <td class="px-3 py-2" style="min-width:13rem">
                  <div class="flex items-start gap-2"><span class="font-mono font-bold">${esc(r.name)}</span>
                    <button type="button" data-nl-dns-copy="${i}:name" class="shrink-0 text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer">Copy</button></div>
                  <div class="text-[10px] text-gray-400 mt-1 break-all">Full name: <span class="font-mono">${esc(r.fullName)}</span>
                    <button type="button" data-nl-dns-copy="${i}:full" class="text-[10px] font-bold text-emerald-700 hover:underline cursor-pointer">Copy</button></div>
                </td>
                <td class="px-3 py-2">
                  <div class="flex items-start gap-2"><span class="font-mono break-all">${esc(r.value)}</span>
                    <button type="button" data-nl-dns-copy="${i}:value" class="shrink-0 btn-utility px-2 py-1 text-[11px] font-bold border rounded-lg cursor-pointer">Copy</button></div>
                </td>
              </tr>`).join('') : '<tr><td colspan="3" class="px-3 py-4 text-center text-gray-500">No records returned yet — check again in a moment.</td></tr>'}
            </tbody>
          </table>
        </div>
        <details class="rounded-xl border border-gray-200 px-4 py-3 mb-4 text-sm text-gray-700">
          <summary class="font-bold text-gray-900 cursor-pointer">Step-by-step for your DNS provider</summary>
          <ul class="mt-3 space-y-2">
            ${DNS_PROVIDER_HELP.map(([who, how]) => `<li><span class="font-bold">${esc(who)}:</span> ${esc(how)}</li>`).join('')}
          </ul>
          <p class="text-[11px] text-gray-500 mt-3">Not sure who manages your DNS? It is usually where you bought the domain, or wherever your website is hosted.</p>
        </details>
        </div>`}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">From name</label>
          <input type="text" id="nl-from-name" value="${esc(domain.fromName || '')}"
            class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        </div>
        <div>
          <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">From address</label>
          <div class="flex items-center gap-1">
            <input type="text" id="nl-from-local" value="${esc(domain.fromLocalPart || 'hello')}"
              class="w-28 px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
            <span class="text-sm text-gray-500 font-mono">@${esc(domain.domain)}</span>
          </div>
        </div>
      </div>
      <div class="mt-4">
        <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1" for="nl-reply-to">Replies go to</label>
        <input type="email" id="nl-reply-to" value="${esc(domain.replyTo || '')}" placeholder="you@yourbusiness.com"
          class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        <p class="text-[11px] text-gray-400 mt-1">An inbox you read. Without one, replies go to the From address above — which only receives mail if you have set that up.</p>
      </div>

      <div class="flex flex-wrap items-center justify-end gap-2 mt-6">
        <button type="button" id="nl-domain-remove" class="btn-destructive px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Remove</button>
        <span id="nl-domain-status" class="flex-1"></span>
        ${verified ? '' : '<button type="button" id="nl-domain-check" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Check DNS</button>'}
      </div>`;

    $('nl-domain-check')?.addEventListener('click', async () => {
      const btn = $('nl-domain-check');
      if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
      try {
        const res = await api(DOMAIN_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'check', id: domain.id }),
        });
        window.showToast(res.verified
          ? 'Verified — your newsletter now sends from your own domain.'
          : 'Not verified yet — each row says which records are still pending. We have asked the mail provider to check again: click Check DNS in a minute or two for the result.', { duration: 8000 });
        renderSending([res.domain]);
      } catch (err) { window.showToast(err.message); }
      finally { if (btn) { btn.disabled = false; btn.textContent = 'Check DNS'; } }
    });

    domainSaver = makeAutosaver({
      note: panelNote('nl-domain-status'),
      write: async () => {
        // The server strips everything but letters, numbers, dots, dashes and underscores, then
        // refuses what is left if it is empty. Mid-word that is a real state, not a mistake.
        const local = ($('nl-from-local') ? $('nl-from-local').value : '').replace(/[^a-z0-9._-]/gi, '');
        if (!local) return null;
        // Half-typed addresses are not saved (and not complained about) — same rule as the mailbox part.
        const replyTo = ($('nl-reply-to') ? $('nl-reply-to').value : '').trim();
        if (replyTo && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(replyTo)) return null;
        const res = await api(DOMAIN_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update', id: domain.id,
            fromName: $('nl-from-name') ? $('nl-from-name').value : '',
            fromLocalPart: local,
            replyTo,
          }),
        });
        // ⚠️ NOT renderSending(res.domain) — that rebuilds this whole panel, including the field
        // being typed into. Keep the local copy in step instead; the next open reads the server.
        if (res.domain) { domain.fromName = res.domain.fromName; domain.fromLocalPart = res.domain.fromLocalPart; domain.replyTo = res.domain.replyTo; }
        return res;
      },
    });
    ['nl-from-name', 'nl-from-local', 'nl-reply-to'].forEach((k) => {
      $(k)?.addEventListener('input', () => domainSaver.schedule());
      $(k)?.addEventListener('blur', () => domainSaver.flush());
      $(k)?.addEventListener('change', () => domainSaver.flush());
    });

    $('nl-domain-remove')?.addEventListener('click', async () => {
      domainSaver?.cancel();
      const ok = await window.confirmModal(
        'Remove this sending domain? New emails will fall back to your connected mailbox, which is capped at a small list.',
        { title: 'Remove the domain?', confirmLabel: 'Remove' });
      if (!ok) return;
      try {
        const res = await api(DOMAIN_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', id: domain.id }),
        });
        if (res.note) window.showToast(res.note, { duration: 7000 });
        renderSending([]);
      } catch (err) { window.showToast(err.message); }
    });
  }

  // ── Welcome sequence ───────────────────────────────────────────────────────

  const SEQ_API = '/.netlify/functions/newsletter-sequences';
  // `editing` is the step form's own working copy — the design, and the revision waiting to be
  // accepted, live here rather than in the DOM so switching between steps cannot leak one into
  // the other.
  let seqState = {
    sequence: null, steps: [], enrolments: {},
    // Which automatic series the dialog shows: null = the welcome sequence, or the id of an email
    // campaign a sign-up form starts (db/form-builder.sql). Every call below goes through seqApi(),
    // which addresses that one.
    selectedId: null, sequences: [],
    editing: { stepNumber: 1, design: null, revision: null },
    designer: null,
    // Is the step form showing? Only while there is something to write: always when the series has
    // no emails yet, otherwise only after "Add another email" or an email's Edit. A blank form
    // permanently under the list read as "your email is empty" when it was saved in the list above.
    formOpen: false,
  };

  /** The sequences endpoint, addressed at the series the dialog is showing. */
  function seqApi(opts) {
    const id = seqState.selectedId;
    if (!opts) return api(SEQ_API + (id ? `?sequenceId=${encodeURIComponent(id)}` : ''));
    if (id && opts.body) {
      const b = JSON.parse(opts.body);
      // 'create' makes a NEW welcome sequence; it never targets an existing series.
      if (b.action !== 'create') opts = { ...opts, body: JSON.stringify({ ...b, sequenceId: id }) };
    }
    return api(SEQ_API, opts);
  }

  /** The campaign picker above the dialog — every campaign, by name and audience, when there are two or more. */
  function renderSeqPicker() {
    const host = $('nl-seq-picker');
    if (!host) return;
    if (seqState.sequences.length < 2) { host.innerHTML = ''; return; }
    const current = String(seqState.selectedId || (seqState.sequence && seqState.sequence.id) || '');
    const opt = (x) => `<option value="${esc(x.id)}" ${current === String(x.id) ? 'selected' : ''}>${esc(`${x.name} — ${flowWho(x.triggerEvent)} · ${x.isEnabled ? 'On' : 'Off'}`)}</option>`;
    host.innerHTML = `
      <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1" for="nl-seq-pick">Showing</label>
      <select id="nl-seq-pick" class="w-full sm:w-auto px-3 py-2 rounded-lg border border-gray-300 text-sm mb-4">
        ${seqState.sequences.map(opt).join('')}
      </select>`;
  }

  async function openWelcomeModal() {
    const modal = $('nl-welcome-modal');
    const body = $('nl-welcome-body');
    if (!modal || !body) return;
    show(modal, 'flex');
    body.innerHTML = '<p class="text-sm text-gray-500">Loading…</p>';
    try {
      const data = await seqApi();
      if (data.needsSetup) {
        body.innerHTML = '<p class="text-sm text-gray-600">Welcome sequences are not set up on this environment yet — the database migration has not been applied.</p>';
        return;
      }
      // ⚠️ Assign the fields rather than replacing the object: `editing` and `designer` carry the
      // step form's working copy, and a fresh literal here silently dropped a design somebody had
      // just built (openWelcomeModal is also how the modal reloads after every save).
      if (seqState.designer) { seqState.designer.destroy(); seqState.designer = null; }
      seqState.sequence = data.sequence;
      // Every campaign is addressed by its id from here on — the welcome sequence included.
      if (data.sequence) seqState.selectedId = data.sequence.id;
      seqState.sequences = data.sequences || [];
      renderSeqPicker();
      loadAutoList();   // the Studio's card shows On/Off and counts — keep it in step
      seqState.steps = data.steps || [];
      seqState.enrolments = data.enrolments || {};
      seqState.forms = data.forms || [];
      seqState.segments = data.segments || [];
      seqState.segmentWaiting = data.segmentWaiting ?? null;
      seqState.stats = data.stats || null;
      if (!seqState.editing) seqState.editing = { stepNumber: 1, design: null, revision: null };
      seqState.editing.stepNumber = seqState.steps.length + 1;
      seqState.editing.design = null;
      seqState.editing.revision = null;
      seqState.formOpen = false;
      renderWelcome();
    } catch (err) {
      body.innerHTML = `<p class="text-sm text-red-600">${esc(err.message)}</p>`;
    }
  }

  /**
   * The list of emails in the sequence, on its own.
   *
   * ⚠️ Separate from renderWelcome() because the step editor autosaves: adding an email has to show
   * up in the list WITHOUT repainting the form underneath the person still writing it. Nothing here
   * may touch #nl-seq-step-number either — that is what decides whether the next write updates this
   * email or creates another one.
   */
  function renderSeqList() {
    const host = $('nl-seq-list');
    if (!host) return;
    host.innerHTML = seqState.steps.length ? seqState.steps.map((st) => `
      <div class="flex items-start gap-3 rounded-xl border border-gray-200 p-3">
        <div class="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center text-xs font-bold text-gray-600 shrink-0">${st.stepNumber}</div>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold text-gray-900 truncate">${esc(st.subject)}</p>
          <p class="text-[11px] text-gray-500">${st.delayDays === 0 ? 'Straight away' : `${st.delayDays} day${st.delayDays === 1 ? '' : 's'} after the previous email`}</p>
        </div>
        <button type="button" data-seq-edit="${st.stepNumber}" class="text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer">Edit</button>
        <button type="button" data-seq-delete="${st.stepNumber}" class="text-xs font-bold text-red-600 hover:text-red-700 cursor-pointer">Delete</button>
      </div>`).join('')
      : '<p class="text-sm text-gray-400 py-4 text-center">No emails yet. Add the first one below.</p>';

    host.querySelectorAll('[data-seq-edit]').forEach((btn) => btn.addEventListener('click', async () => {
      const n = Number(btn.getAttribute('data-seq-edit'));
      // ⚠️ Flush BEFORE loading another step: the form is the only copy of what is typed into it,
      // and #nl-seq-step-number is about to point somewhere else.
      if (seqSaver) await seqSaver.flush();
      const st = seqState.steps.find((x) => x.stepNumber === n);
      if (!st) return;
      seqState.formOpen = true;
      show($('nl-seq-editor'), 'block');
      hide($('nl-seq-add'));
      $('nl-seq-form-title').textContent = `Edit email ${n}`;
      $('nl-seq-step-number').value = String(n);
      $('nl-seq-subject').value = st.subject || '';
      $('nl-seq-preheader').value = st.preheader || '';
      $('nl-seq-body').value = st.bodyMarkdown || '';
      $('nl-seq-delay').value = String(st.delayDays ?? 0);
      seqState.editing = { stepNumber: n, design: st.design || null, revision: null };
      hide($('nl-seq-revision'));
      mountSeqDesign(st.design || null);
      renderSeqWordCount();
      recomputeSeqFindings();
      show($('nl-seq-cancel'), 'inline-flex');
      $('nl-seq-subject').focus();
    }));

    host.querySelectorAll('[data-seq-delete]').forEach((btn) => btn.addEventListener('click', async () => {
      const n = Number(btn.getAttribute('data-seq-delete'));
      const ok = await window.confirmModal(
        'Delete this email from the sequence? Anyone who has already received it keeps it — this only affects people who have not reached it yet.',
        { title: `Delete email ${n}?`, confirmLabel: 'Delete' });
      if (!ok) return;
      // ⚠️ Deleting the email that is open in the form: a queued write would recreate it a second
      // later. Any OTHER step's pending edit is still owed a save.
      if (seqSaver) {
        if (Number($('nl-seq-step-number').value || 0) === n) seqSaver.cancel();
        else await seqSaver.flush();
      }
      try {
        await seqApi({
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'deleteStep', stepNumber: n }),
        });
        await openWelcomeModal();
      } catch (err) { window.showToast(err.message); }
    }));

  }

  // ── Campaign settings + performance (2026-10-06) ─────────────────────────────────────────────
  // Editing a flow used to show only its emails: nothing said WHO it reaches (which sign-up
  // forms start it, and the segment each form adds people to), when it was switched on, or how it
  // was performing. Settings are read-only here because linking is done on the form itself.
  function renderSeqSettings(seq) {
    const forms = seqState.forms || [];
    const since = seq.enabledAt ? new Date(seq.enabledAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
    const formLine = (f) => `<li class="flex items-center justify-between gap-2 py-1.5">
        <span class="min-w-0"><span class="font-semibold text-gray-900">${esc(f.name)}</span>${f.status !== 'active' ? ' <span class="text-[11px] text-amber-700">(switched off)</span>' : ''}
          <span class="block text-[11px] text-gray-500">${f.segmentName ? `Adds people to the segment <strong>${esc(f.segmentName)}</strong>` : 'Does not add people to a segment'}</span></span>
        <button type="button" data-seq-open-forms class="link text-xs font-semibold shrink-0">Edit form</button>
      </li>`;
    const isSeg = seq.triggerEvent === 'segment';
    const seg = isSeg ? seqState.segments.find((s) => s.id === seq.segmentId) : null;
    const who = isSeg
      ? (seg
        ? `<p class="text-sm text-gray-700">Starts when someone who can be emailed ${seg.kind === 'tag' ? `is tagged <strong>${esc(seg.name)}</strong>` : `joins the segment <strong>${esc(seg.name)}</strong>`}, whether that happens as they sign up or months later, and including people you add by hand or import. New people are picked up within about 15 minutes, and each person gets this flow once.</p>${forms.length ? `<p class="text-[11px] text-gray-500 mt-2">Sign-up forms that add people to it:</p><ul class="divide-y divide-gray-100">${forms.map(formLine).join('')}</ul>` : ''}`
        : '<p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">The segment or tag this flow was for has been deleted, so nobody will receive it. Choose another above.</p>')
      : seq.triggerEvent === 'first_order'
      ? '<p class="text-sm text-gray-700">Starts when someone pays for their <strong>first order</strong> in your online shop, having ticked “Send me news” at checkout. Buyers who don’t tick the box never receive it. It replaces the “everyone who subscribes” flow for them, so nobody gets two series at once.</p>'
      : seq.triggerEvent === 'form'
      ? (forms.length
        ? `<p class="text-sm text-gray-700">Starts when someone fills in ${forms.length === 1 ? 'this sign-up form' : 'any of these sign-up forms'}:</p><ul class="mt-1 divide-y divide-gray-100">${forms.map(formLine).join('')}</ul>`
        : `<p class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">No sign-up form starts this flow yet, so nobody will receive it. Link one in <button type="button" data-seq-open-forms class="link font-semibold">Audience ▸ Sign-up forms</button> (the form's "Email flow" setting).</p>`)
      : `<p class="text-sm text-gray-700">Starts when someone joins your list through a form that is not linked to a flow of its own${forms.length ? ':' : '.'}</p>${forms.length ? `<ul class="mt-1 divide-y divide-gray-100">${forms.map(formLine).join('')}</ul>` : ''}`;
    return `<div class="rounded-xl border border-gray-200 p-4 mb-4">
      <p class="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">Flow settings</p>
      <dl class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm mb-3">
        <div><dt class="text-[11px] text-gray-500">Who receives it</dt><dd>
          <select id="nl-seq-trigger" class="mt-0.5 w-full px-2 py-1.5 rounded-lg border border-gray-300 text-sm font-semibold text-gray-900 bg-white cursor-pointer">
            <option value="subscribed" ${seq.triggerEvent === 'subscribed' ? 'selected' : ''}>Everyone who subscribes</option>
            <option value="form" ${seq.triggerEvent === 'form' ? 'selected' : ''}>People who fill in a linked form</option>
            <option value="first_order" ${seq.triggerEvent === 'first_order' ? 'selected' : ''}>Shop buyers, after their first order</option>
            ${isSeg && !seg ? '<option value="segment:" selected>A deleted segment or tag</option>' : ''}
            ${segmentOptions(seqState.segments, isSeg ? seq.segmentId : null, 'segment:')}
            ${window.AudienceSegmentBuilder ? `<option value="${NEW_SEGMENT}">+ Create a new segment…</option>` : ''}
          </select></dd></div>
        <div><dt class="text-[11px] text-gray-500">Status</dt><dd class="font-semibold text-gray-900">${seq.isEnabled ? `On${since ? ` since ${esc(since)}` : ''}` : 'Off'}</dd></div>
        <div><dt class="text-[11px] text-gray-500">Emails</dt><dd class="font-semibold text-gray-900">${seqState.steps.length} · over ${seqState.steps.reduce((a, s) => a + Number(s.delayDays || 0), 0)} days</dd></div>
      </dl>
      <p class="text-[11px] text-gray-500 mb-1">Who receives it</p>
      ${who}
      ${renderSeqStop(seq, seg)}
    </div>`;
  }

  /** Who stops receiving it part way: "a free player who started paying". Any kind of flow can have one. */
  function renderSeqStop(seq, seg) {
    const others = seqState.segments.filter((s) => !seg || s.id !== seg.id);
    if (!others.length && !seg) return '';
    return `<div class="border-t border-gray-100 mt-3 pt-3">
      <p class="text-[11px] text-gray-500 mb-1">Stop early</p>
      ${seg ? `<label class="flex items-start gap-2 text-sm text-gray-700 cursor-pointer mb-2">
        <input type="checkbox" id="nl-seq-stop-leave" class="mt-1" ${seq.stopOnLeave !== false ? 'checked' : ''}>
        <span>Stop sending to anyone who ${seg.kind === 'tag' ? 'loses this tag' : 'leaves this segment'} before the last email.</span></label>` : ''}
      ${others.length ? `<label class="block text-sm text-gray-700" for="nl-seq-stop">Stop sending to anyone who joins</label>
      <select id="nl-seq-stop" class="mt-1 w-full sm:w-auto px-2 py-1.5 rounded-lg border border-gray-300 text-sm text-gray-900 bg-white cursor-pointer">
        <option value="">Nothing: keep sending</option>${segmentOptions(others, seq.stopSegmentId)}</select>
      <p class="text-[11px] text-gray-500 mt-1">For example, end the emails for free customers when they become paying ones.</p>` : ''}
    </div>`;
  }

  function renderSeqStats(stats) {
    if (!stats) {
      return `<div class="rounded-xl border border-gray-200 p-4 mb-4 text-sm text-gray-500">Performance figures start with the next email this flow sends.</div>`;
    }
    const t = stats.totals;
    const pct = (v) => (v == null ? '—' : `${v}%`);
    const tile = (label, value, sub, title) => `<div class="rounded-lg bg-gray-50 border border-gray-100 p-3" ${title ? `title="${esc(title)}"` : ''}>
        <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">${label}</p>
        <p class="text-xl font-extrabold text-gray-900 mt-0.5">${value}</p>
        ${sub ? `<p class="text-[11px] text-gray-500">${sub}</p>` : ''}</div>`;
    const untracked = t.sent - t.trackedSends;
    return `<div class="rounded-xl border border-gray-200 p-4 mb-4">
      <p class="text-xs font-bold text-gray-500 uppercase tracking-wide mb-3">Performance</p>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
        ${tile('Enrolled', t.enrolled.toLocaleString(), `${t.inProgress.toLocaleString()} in progress · ${t.completed.toLocaleString()} finished`)}
        ${tile('Emails sent', t.sent.toLocaleString(), `${pct(t.deliveryRate)} delivered`)}
        ${tile('Open rate', pct(t.openRate), `${t.opened.toLocaleString()} unique opens`, 'Unique opens ÷ delivered')}
        ${tile('Click rate', pct(t.clickRate), `${t.clicked.toLocaleString()} unique clicks · ${pct(t.clickToOpenRate)} of openers`, 'Unique clicks ÷ delivered. The second figure is click-to-open.')}
        ${tile('Unsubscribed', t.unsubscribed.toLocaleString(), pct(t.unsubscribeRate) + ' of enrolled')}
        ${tile('Bounced', t.bounced.toLocaleString(), pct(t.bounceRate) + ' of sent')}
        ${tile('Spam reports', t.complained.toLocaleString(), pct(t.complaintRate) + ' of sent')}
        ${tile('Completed', pct(t.completionRate), 'reached the last email')}
      </div>
      ${untracked > 0 ? `<p class="text-[11px] text-amber-700 mb-2">${untracked.toLocaleString()} email${untracked === 1 ? ' was' : 's were'} sent from a connected mailbox, which cannot report opens or clicks — verify a sending domain in Sending to track them.</p>` : ''}
      ${stats.steps.length ? `<div class="overflow-x-auto"><table class="w-full text-xs mt-1">
        <thead><tr class="text-left text-gray-500"><th class="py-1 font-semibold">Email</th><th class="py-1 font-semibold text-right">Sent</th><th class="py-1 font-semibold text-right">Opens</th><th class="py-1 font-semibold text-right">Clicks</th><th class="py-1 font-semibold text-right">Bounced</th></tr></thead>
        <tbody>${stats.steps.map((r) => {
          const st = seqState.steps.find((x) => x.stepNumber === r.stepNumber);
          return `<tr class="border-t border-gray-100"><td class="py-1.5 pr-2 text-gray-900 truncate" style="max-width:14rem">${r.stepNumber}. ${esc(st ? st.subject : '(removed)')}</td>
            <td class="py-1.5 text-right">${r.sent.toLocaleString()}</td>
            <td class="py-1.5 text-right">${pct(r.openRate)}</td>
            <td class="py-1.5 text-right">${pct(r.clickRate)}</td>
            <td class="py-1.5 text-right">${r.bounced.toLocaleString()}</td></tr>`;
        }).join('')}</tbody></table></div>` : ''}
    </div>`;
  }

  // "Edit form" / "Sign-up forms" — the forms live on the Audience view.
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-seq-open-forms]')) return;
    if (seqSaver) seqSaver.flush();
    hide($('nl-welcome-modal'));
    window.loadView && window.loadView('audience');
  });

  function renderWelcome() {
    const body = $('nl-welcome-body');
    const seq = seqState.sequence;
    seqSaver?.cancel();
    seqSaver = null;

    if (!seq) {
      body.innerHTML = `
        <div class="text-center py-8">
          <p class="text-sm text-gray-600 mb-1">You do not have a flow for everyone who subscribes yet.</p>
          <p class="text-xs text-gray-400 mb-4">Right now a new subscriber hears nothing until your next email.</p>
          <button type="button" id="nl-seq-create"
            class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Create a welcome flow</button>
        </div>`;
      $('nl-seq-create')?.addEventListener('click', async () => {
        try {
          const { sequence } = await seqApi({
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            // ⚠️ The assistant is recorded on the sequence, not looked up at send time: these
            // emails are drafted in its voice, and the org may hire a second one later.
            body: JSON.stringify({ action: 'create', assistantId: state.assistant.id || undefined }),
          });
          seqState.sequence = sequence;
          renderWelcome();
        } catch (err) { window.showToast(err.message); }
      });
      return;
    }

    const active = Number(seqState.enrolments.active || 0);
    const completed = Number(seqState.enrolments.completed || 0);
    const formOpen = !seqState.steps.length || seqState.formOpen;

    const isFormSeq = seq.triggerEvent === 'form';
    body.innerHTML = `
      <div class="mb-4">
        <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1" for="nl-seq-name">Flow name</label>
        <div class="flex items-center gap-2">
          <input type="text" id="nl-seq-name" maxlength="80" value="${esc(seq.name || '')}"
            class="flex-1 px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm font-bold">
          <span id="nl-seq-name-status" class="text-xs text-gray-500 shrink-0"></span>
        </div>
        <p class="text-[11px] text-gray-400 mt-1">Only you see this.${isFormSeq ? ' Who receives these emails is set by the sign-up form you link it to.' : ''}</p>
      </div>
      ${isFormSeq || seq.triggerEvent === 'first_order' ? '' : seq.triggerEvent === 'segment' ? '' : `<div class="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 mb-4 text-sm text-sky-900">
        <p class="font-bold">This flow goes to everyone who subscribes.</p>
        <p>It goes to <strong>everyone who joins your list</strong>, from any sign-up form that is not linked to a flow of its own. For one group only — such as beta testers — create a separate flow with <strong>New email flow</strong> and choose <strong>People in a segment or tag</strong> or <strong>People who fill in a form</strong>. Only one flow for everyone can be on at a time — switching another on offers to swap them.</p>
      </div>`}
      <div class="flex items-center justify-between rounded-xl border border-gray-200 p-4 mb-4">
        <div>
          <span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${seq.isEnabled
            ? 'bg-emerald-100 text-emerald-700 border-emerald-200'
            : 'bg-gray-100 text-gray-600 border-gray-200'}">${seq.isEnabled ? 'On' : 'Off'}</span>
          <p class="text-sm text-gray-600 mt-2">${seq.isEnabled
            ? `${active.toLocaleString()} part way through · ${completed.toLocaleString()} finished`
            : 'Nothing is sent while this is off. New subscribers are not enrolled either.'}</p>
        </div>
        <button type="button" id="nl-seq-toggle"
          class="px-4 py-2 text-sm font-bold rounded-lg cursor-pointer ${seq.isEnabled
            ? 'btn-secondary border'
            : 'btn-primary'}">${seq.isEnabled ? 'Switch off' : 'Switch on'}</button>
      </div>

      ${renderSeqSettings(seq)}
      ${renderSeqStats(seqState.stats)}

      <p class="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">The emails</p>
      <div class="space-y-2 mb-4" id="nl-seq-list"></div>

      <button type="button" id="nl-seq-add"
        class="${formOpen ? 'hidden ' : ''}w-full px-4 py-3 text-sm font-bold text-emerald-700 hover:bg-gray-50 rounded-xl border border-dashed border-gray-300 cursor-pointer"
        ${formOpen ? 'style="display:none"' : ''}>+ Add another email</button>

      <div id="nl-seq-editor" class="${formOpen ? '' : 'hidden '}rounded-xl border border-gray-200 p-4" ${formOpen ? '' : 'style="display:none"'}>
        <p class="text-sm font-bold text-gray-900 mb-3" id="nl-seq-form-title">${seqState.steps.length ? 'Add another email' : 'Add an email'}</p>
        <input type="hidden" id="nl-seq-step-number" value="${seqState.steps.length + 1}">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
          <div class="sm:col-span-2">
            <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">Subject</label>
            <input type="text" id="nl-seq-subject" class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">Send after</label>
            <select id="nl-seq-delay" class="w-full px-3 py-2.5 rounded-lg border border-gray-300 text-sm text-gray-700 focus:ring-2 focus:ring-emerald-600 outline-none cursor-pointer">
              <option value="0">Straight away</option>
              <option value="1">1 day</option>
              <option value="2">2 days</option>
              <option value="3">3 days</option>
              <option value="7">1 week</option>
              <option value="14">2 weeks</option>
            </select>
          </div>
        </div>

        <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">Preview line</label>
        <input type="text" id="nl-seq-preheader" maxlength="200" placeholder="The line the inbox shows next to the subject"
          class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm mb-3">

        <div class="flex items-center justify-between gap-2 mb-1">
          <label class="block text-xs font-bold text-gray-500 uppercase tracking-wide">Email</label>
          <div class="flex items-center gap-1 flex-wrap justify-end" id="nl-seq-vars"></div>
        </div>
        <textarea id="nl-seq-body" rows="8" class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm font-mono"></textarea>
        <div id="nl-seq-design-host" class="hidden" style="display:none"></div>

        <div class="flex items-center justify-between gap-3 mt-1 flex-wrap">
          <p class="text-[11px] text-gray-400">Markdown. The unsubscribe line and your address are added automatically.</p>
          <p id="nl-seq-wordcount" class="text-[11px] text-gray-400 shrink-0"></p>
        </div>

        <!-- ⚠️ The same findings an email gets, on the email nobody will be watching when it sends. -->
        <div id="nl-seq-deliver" class="hidden mt-3 px-4 py-3 rounded-xl border text-sm" style="display:none"></div>
        <div id="nl-seq-revision" class="hidden mt-3 px-4 py-3 rounded-xl bg-sky-50 border border-sky-200 text-sm text-sky-900" style="display:none"></div>

        <div class="flex flex-wrap items-center gap-2 mt-3">
          <button type="button" id="nl-seq-generate" data-nl-assistant="draft"
            class="btn-assistant px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Ask your assistant to draft</button>
          <button type="button" id="nl-seq-improve" data-nl-assistant="improve"
            class="btn-assistant px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Ask your assistant to improve</button>
          <button type="button" id="nl-seq-design-on"
            class="btn-secondary px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Design this email</button>
          <button type="button" id="nl-seq-design-off"
            class="hidden btn-secondary px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer" style="display:none">Back to plain text</button>
          <button type="button" id="nl-seq-preview"
            class="btn-utility px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Preview email</button>
        </div>

        <div class="flex items-center justify-end gap-3 mt-3">
          <!-- ⚠️ Was "Cancel", and it cannot be any more: this form saves itself, so by the time
               somebody reaches this button the email is already in the sequence. It means "leave
               this one alone and start a new one", and it says that. Deleting is the row above. -->
          <span id="nl-seq-status" class="mr-auto"></span>
          <button type="button" id="nl-seq-cancel" class="hidden px-4 py-2 text-sm font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer" style="display:none">Add another email</button>
          ${seqState.steps.length ? '<button type="button" id="nl-seq-done" class="btn-secondary px-4 py-2 text-sm font-bold border rounded-lg cursor-pointer">Done</button>' : ''}
        </div>
      </div>
      <div class="flex justify-end mt-4">
        <button type="button" data-seq-delete-all
          class="btn-destructive px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Delete this flow</button>
      </div>`;

    // Every label that names the assistant, including the two just rendered into this modal.
    applyAssistantNaming();
    renderSeqList();
    renderSeqVarChips();
    mountSeqDesign(seqState.editing.design);
    renderSeqWordCount();
    recomputeSeqFindings();

    // Rename on blur / Enter. Bound per render like the rest of this form (the input is new each time).
    const nameInput = $('nl-seq-name');
    const saveName = async () => {
      const name = (nameInput.value || '').trim();
      if (!name || name === seq.name) { nameInput.value = seq.name || ''; return; }
      const status = $('nl-seq-name-status');
      if (status) status.textContent = 'Saving…';
      try {
        const res = await seqApi({
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rename', name }),
        });
        seq.name = res.sequence?.name || name;
        const listed = seqState.sequences.find((x) => x.id === seq.id);
        if (listed) listed.name = seq.name;
        renderSeqPicker();
        loadAutoList();   // the Studio's campaign list shows the name
        if (status) { status.textContent = 'Saved ✓'; setTimeout(() => { if (status) status.textContent = ''; }, 1500); }
      } catch (err) {
        if (status) status.textContent = '';
        nameInput.value = seq.name || '';
        window.showToast(err.message);
      }
    };
    nameInput?.addEventListener('blur', saveName);
    nameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameInput.blur(); } });

    $('nl-seq-cancel')?.addEventListener('click', async () => {
      if (seqSaver) await seqSaver.flush();
      seqState.editing = { stepNumber: seqState.steps.length + 1, design: null, revision: null };
      seqState.formOpen = true;
      renderWelcome();
      $('nl-seq-subject')?.focus();
    });
    $('nl-seq-add')?.addEventListener('click', () => {
      seqState.editing = { stepNumber: seqState.steps.length + 1, design: null, revision: null };
      seqState.formOpen = true;
      renderWelcome();
      $('nl-seq-subject')?.focus();
    });
    // Saving is automatic; Done just puts the form away once what is written is safely saved.
    $('nl-seq-done')?.addEventListener('click', async () => {
      if (seqSaver) await seqSaver.flush();
      seqState.editing = { stepNumber: seqState.steps.length + 1, design: null, revision: null };
      seqState.formOpen = false;
      renderWelcome();
    });

    ['nl-seq-subject', 'nl-seq-body'].forEach((k) => {
      $(k)?.addEventListener('input', () => { renderSeqWordCount(); recomputeSeqFindings(); });
    });
    $('nl-seq-vars')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-var]');
      if (!btn) return;
      insertVarInto($('nl-seq-body'), btn.getAttribute('data-var'));
      seqSaver?.schedule();
    });

    $('nl-seq-generate')?.addEventListener('click', seqGenerate);
    $('nl-seq-improve')?.addEventListener('click', seqImprove);
    $('nl-seq-preview')?.addEventListener('click', seqPreview);
    $('nl-seq-design-on')?.addEventListener('click', () => {
      // Converts what is written, exactly as the issue editor does — nobody's words are discarded
      // to gain a layout.
      const md = $('nl-seq-body').value || '';
      const design = {
        version: 1, template: 'custom',
        // ⚠️ The org's colours, exactly as the server would build them for an issue converted the
        // same way. The designer's own DEFAULT_THEME is the last resort behind it, not the answer.
        theme: state.brandTheme
          || (window.NewsletterDesigner && window.NewsletterDesigner.DEFAULT_THEME)
          || {},
        blocks: blocksFromMarkdownClient(md),
      };
      seqState.editing.design = design;
      mountSeqDesign(design);
      seqSaver?.schedule();
      renderSeqWordCount();
      recomputeSeqFindings();
    });
    $('nl-seq-design-off')?.addEventListener('click', async () => {
      const ok = await window.confirmModal(
        'Your words are kept — the pictures, buttons and spacing are not.',
        { title: 'Go back to plain text?', confirmLabel: 'Back to plain text' });
      if (!ok) return;
      $('nl-seq-body').value = seqProse();
      seqState.editing.design = null;
      mountSeqDesign(null);
      seqSaver?.schedule();
      renderSeqWordCount();
      recomputeSeqFindings();
    });

    // ⚠️ This form CREATES as well as edits, so its autosave has a threshold rather than a
    // debounce alone: the server needs a subject and a body, and half a subject line typed into a
    // blank form is not an email somebody meant to add to a live welcome sequence. Below the
    // threshold nothing is written and nothing is complained about — walk away and there is no
    // step. Above it, the step exists from that moment on and the list says so.
    seqSaver = makeAutosaver({
      note: panelNote('nl-seq-status'),
      write: async () => {
        const subject = ($('nl-seq-subject') ? $('nl-seq-subject').value : '').trim();
        if (!subject || !seqProse().trim()) return null;
        const design = seqState.designer ? seqState.designer.getDesign() : null;
        const stepNumber = Number($('nl-seq-step-number').value || 1);
        const { step } = await seqApi({
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'saveStep',
            stepNumber,
            subject,
            preheader: $('nl-seq-preheader').value,
            // Either/or, for the same reason an issue sends one or the other: the design is
            // authoritative when it exists, and the server derives the prose from it.
            ...(design ? { design } : { bodyMarkdown: $('nl-seq-body').value }),
            delayDays: Number($('nl-seq-delay').value || 0),
          }),
        });
        // ⚠️ The LIST only. openWelcomeModal() rebuilds the form, which would take the words out
        // from under whoever is writing them — and it would also renumber #nl-seq-step-number,
        // so the next keystroke would add a SECOND email instead of updating this one.
        if (step) {
          const i = seqState.steps.findIndex((x) => x.stepNumber === step.stepNumber);
          if (i >= 0) seqState.steps[i] = step; else seqState.steps.push(step);
          seqState.steps.sort((x, y) => x.stepNumber - y.stepNumber);
          renderSeqList();
        }
        // Now that this email exists, there is somewhere to go from here.
        show($('nl-seq-cancel'), 'inline-flex');
        return step || {};
      },
    });

    ['nl-seq-subject', 'nl-seq-preheader', 'nl-seq-body'].forEach((k) => {
      $(k)?.addEventListener('input', () => seqSaver.schedule());
      $(k)?.addEventListener('blur', () => seqSaver.flush());
    });
    $('nl-seq-delay')?.addEventListener('change', () => seqSaver.now());

    $('nl-seq-toggle')?.addEventListener('click', async () => {
      const turningOn = !seq.isEnabled;
      let includeExisting = false;
      const group = seq.triggerEvent === 'segment' ? seqState.segments.find((s) => s.id === seq.segmentId) : null;
      if (turningOn && seq.triggerEvent === 'segment' && !group) { window.showToast('Choose who receives this flow first.'); return; }
      const waiting = Number(seqState.segmentWaiting || 0);
      let ok;
      if (turningOn && group && waiting) {
        // People are already in it: whether THEY get the emails is a real choice, never a default.
        const pick = await window.choiceModal(
          `${waiting.toLocaleString()} ${waiting === 1 ? 'person is' : 'people are'} already ${group.kind === 'tag' ? 'tagged' : 'in'} “${esc(group.name)}”. Once this is on, the emails go out automatically, without anyone reading them again first.`,
          [
            { value: 'new', label: 'Only people who join from now on', description: `Nobody already ${group.kind === 'tag' ? 'tagged' : 'in it'} is emailed.` },
            { value: 'all', label: `Also send it to the ${waiting.toLocaleString()} already there`, description: waiting > 25 ? 'They start in small groups, up to 100 people an hour.' : 'They start within about 15 minutes.' },
          ],
          { title: `Switch on "${esc(seq.name)}"?` });
        ok = !!pick;
        includeExisting = pick === 'all';
      } else ok = await window.confirmModal(
        turningOn
          ? (seq.triggerEvent === 'form'
            ? 'From now on, everyone who fills in a sign-up form linked to this flow (and confirms) will receive these emails automatically, without anyone reading them again first.'
            : group
            ? `From now on, everyone who ${group.kind === 'tag' ? 'is tagged' : 'joins'} “${esc(group.name)}” will receive these emails automatically, without anyone reading them again first.`
            : seq.triggerEvent === 'first_order'
            ? 'From now on, every shop buyer who ticks “Send me news” at checkout will receive these emails automatically after their first order, without anyone reading them again first.'
            : 'From now on, everyone who confirms their subscription will receive these emails automatically, without anyone reading them again first.')
          : `Switch off "${seq.name}"? ${active.toLocaleString()} ${active === 1 ? 'person is' : 'people are'} part way through and will not receive the rest.`,
        {
          title: turningOn ? `Switch on "${seq.name}"?` : 'Switch it off?',
          confirmLabel: turningOn ? 'Switch on' : 'Switch off',
          confirmColor: turningOn ? '#059669' : '#dc2626',
        });
      if (!ok) return;
      try {
        const send = (takeOver) => fetch(SEQ_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ action: 'enable', enabled: turningOn, sequenceId: seq.id, ...(takeOver ? { takeOver: true } : {}), ...(includeExisting ? { includeExisting: true } : {}) }),
        });
        let r = await send(false);
        let res = await r.json().catch(() => ({}));
        // Only one "everyone who subscribes" campaign can be on — offer the swap (2026-10-06).
        if (r.status === 409 && (res.code === 'ANOTHER_EVERYONE_ON' || res.code === 'ANOTHER_FIRST_ORDER_ON')) {
          const swap = await window.confirmModal(
            `"${res.otherName}" is on and already goes to ${res.code === 'ANOTHER_FIRST_ORDER_ON' ? 'shop buyers after their first order' : 'everyone who subscribes'}. Only one such flow can be on at a time. Switch "${res.otherName}" off and this one on? People part way through "${res.otherName}" will not receive the rest of it.`,
            { title: 'Swap flows?', confirmLabel: 'Swap', cancelLabel: 'Keep as it is' });
          if (!swap) return;
          r = await send(true);
          res = await r.json().catch(() => ({}));
        }
        if (!r.ok) throw new Error(res.error || `Could not switch it ${turningOn ? 'on' : 'off'}.`);
        if (res.note) window.showToast(res.note, { duration: res.sendBlocked ? 12000 : 7000, ...(res.sendBlocked ? { icon: '⚠️' } : {}) });
        await openWelcomeModal();
      } catch (err) { window.showToast(err.message); }
    });

    // Who receives it — the welcome sequence is just a flow with the "everyone" audience.
    const triggerValue = seq.triggerEvent === 'segment' ? `segment:${seq.segmentId ?? ''}` : seq.triggerEvent;
    const setTrigger = async (value) => {
      const [to, segId] = value.split(':');
      const picked = to === 'segment' ? seqState.segments.find((s) => s.id === Number(segId)) : null;
      try {
        await seqApi({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setTrigger', trigger: to, ...(to === 'segment' ? { segmentId: Number(segId) } : {}) }) });
        window.showToast(to === 'segment' ? `This flow now goes to ${picked ? inGroup(picked.kind, picked.name) : 'that segment'}.` : to === 'subscribed' ? 'This flow now goes to everyone who subscribes.' : to === 'first_order' ? 'This flow now goes to shop buyers who ask for news, after their first order.' : 'This flow now goes to people who fill in a linked sign-up form.');
        loadAutoList();
        await openWelcomeModal();
      } catch (err) { window.showToast(err.message); $('nl-seq-trigger').value = triggerValue; }
    };
    $('nl-seq-trigger')?.addEventListener('change', (e) => {
      if (e.target.value !== NEW_SEGMENT) { setTrigger(e.target.value); return; }
      e.target.value = triggerValue;
      createSegment((segment) => { seqState.segments = [...seqState.segments, segment]; return setTrigger(`segment:${segment.id}`); });
    });
    const saveStop = async () => {
      try {
        const { sequence } = await seqApi({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          action: 'setStop', stopOnLeave: $('nl-seq-stop-leave') ? $('nl-seq-stop-leave').checked : seq.stopOnLeave !== false,
          stopSegmentId: Number($('nl-seq-stop')?.value || '') || null,
        }) });
        Object.assign(seq, { stopOnLeave: sequence.stopOnLeave, stopSegmentId: sequence.stopSegmentId });
        window.showToast('Saved.', { icon: '✓' });
      } catch (err) {
        window.showToast(err.message);
        if ($('nl-seq-stop-leave')) $('nl-seq-stop-leave').checked = seq.stopOnLeave !== false;
        if ($('nl-seq-stop')) $('nl-seq-stop').value = String(seq.stopSegmentId || '');
      }
    };
    $('nl-seq-stop-leave')?.addEventListener('change', saveStop);
    $('nl-seq-stop')?.addEventListener('change', saveStop);
  }

  // ── The step editor's own copies of what the issue editor does ─────────────
  //
  // ⚠️ Same modules, same behaviour, deliberately. A welcome email is an email; the only real
  // difference is that nobody is watching when it sends, which argues for MORE of this, not less.

  function renderSeqVarChips() {
    const host = $('nl-seq-vars');
    if (!host) return;
    host.innerHTML = allVars().map((v) => `<button type="button" data-var="${esc(v.key)}"
      class="px-2 py-1 text-[11px] font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer">+ ${esc(v.label)}</button>`).join('');
  }

  function seqProse() {
    return seqState.designer ? designProse(seqState.designer.getDesign()) : ($('nl-seq-body') ? $('nl-seq-body').value : '');
  }

  function renderSeqWordCount() {
    const el = $('nl-seq-wordcount');
    if (!el) return;
    const n = window.NewsletterFindings
      ? window.NewsletterFindings.countWords(seqProse())
      : (seqProse().trim().match(/\S+/g) || []).length;
    el.textContent = `${n.toLocaleString()} ${n === 1 ? 'word' : 'words'}`;
  }

  function recomputeSeqFindings() {
    const el = $('nl-seq-deliver');
    if (!el || !window.NewsletterFindings) return;
    const design = seqState.designer ? seqState.designer.getDesign() : null;
    const list = window.NewsletterFindings.sortFindings(window.NewsletterFindings.contentFindings({
      subject: $('nl-seq-subject') ? $('nl-seq-subject').value : '',
      text: seqProse(),
      html: design ? designHtmlHint(design) : '',
    }));
    if (!list.length) { hide(el); return; }
    const worst = list[0].severity;
    el.className = `mt-3 px-4 py-3 rounded-xl border text-sm ${worst === 'blocker' ? 'bg-red-50 border-red-200 text-red-900'
      : worst === 'warning' ? 'bg-amber-50 border-amber-200 text-amber-900'
      : 'bg-gray-50 border-gray-200 text-gray-700'}`;
    el.innerHTML = `<p class="font-bold mb-1">Before you switch this on</p>
      <ul class="list-disc pl-5 space-y-1">${list.map((f) => `<li>${esc(f.message)}</li>`).join('')}</ul>`;
    show(el, 'block');
  }

  function mountSeqDesign(design) {
    const host = $('nl-seq-design-host');
    const body = $('nl-seq-body');
    if (seqState.designer) { seqState.designer.destroy(); seqState.designer = null; }
    if (!host || !body) return;

    const live = design && Array.isArray(design.blocks) && design.blocks.length ? design : null;
    if (!live || !window.NewsletterDesigner) {
      hide(host); show(body, 'block');
      show($('nl-seq-design-on'), 'inline-flex'); hide($('nl-seq-design-off'));
      return;
    }
    hide(body); show(host, 'block');
    hide($('nl-seq-design-on')); show($('nl-seq-design-off'), 'inline-flex');
    seqState.editing.design = live;
    seqState.designer = window.NewsletterDesigner.mount({
      host, design: live, defaultTheme: state.brandTheme || null, assistantName: assistantName(),
      onChange: () => { seqSaver?.schedule(); renderSeqWordCount(); recomputeSeqFindings(); },
    });
  }

  /**
   * Markdown → blocks, in the browser.
   *
   * ⚠️ A knowing duplicate of blocksFromMarkdown in src/utils/newsletter-design.ts, and the ONLY
   * one: an issue converts on the server (it has a row to update), a sequence step has no row until
   * it is saved, so the conversion has to happen here. Kept to the same three rules — headings,
   * rules, paragraph groups — because a step designed here and re-opened after a save must not
   * rearrange itself.
   */
  function blocksFromMarkdownClient(markdown) {
    const src = String(markdown || '').replace(/\r\n/g, '\n');
    const out = [];
    let buffer = [];
    const bid = () => `b_${Math.random().toString(36).slice(2, 10)}`;
    const flush = () => {
      const text = buffer.join('\n').trim();
      buffer = [];
      if (text) out.push({ id: bid(), type: 'text', markdown: text, align: 'left' });
    };
    src.split('\n').forEach((line) => {
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) { flush(); out.push({ id: bid(), type: 'heading', text: h[2].trim(), level: h[1].length, align: 'left' }); return; }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { flush(); out.push({ id: bid(), type: 'divider' }); return; }
      if (!line.trim() && buffer.length) { flush(); return; }
      if (line.trim() || buffer.length) buffer.push(line);
    });
    flush();
    // An empty step still needs something to click on, or "Design this email" produces a blank box.
    return out.length ? out : [{ id: bid(), type: 'text', markdown: 'Start writing.', align: 'left' }];
  }

  async function seqGenerate() {
    const btn = $('nl-seq-generate');
    if (btn) { btn.disabled = true; btn.textContent = 'Writing…'; }
    try {
      const res = await seqApi({
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          stepNumber: Number($('nl-seq-step-number').value || 1),
          delayDays: Number($('nl-seq-delay').value || 0),
          notes: $('nl-seq-body').value,
          // ⚠️ A step being written has no row yet, so the server cannot read its layout from
          // anywhere but here. With it, the new copy flows INTO the layout (pictures and buttons
          // stay put); without it, the assistant is free to design one.
          design: (seqState.designer && seqState.designer.getDesign()) || seqState.editing.design || null,
        }),
      });
      // The subject is only overwritten when the author has not written one — they usually have,
      // and it is the field they are most attached to.
      if (!($('nl-seq-subject').value || '').trim()) $('nl-seq-subject').value = res.subject || '';
      if (!($('nl-seq-preheader').value || '').trim()) $('nl-seq-preheader').value = res.preheader || '';
      $('nl-seq-body').value = res.bodyMarkdown || '';
      // Two things arrive as `design`, exactly as on the issue editor: the layout this step already
      // had with the new copy re-flowed into it, or a layout the assistant designed for a step that
      // had none. The second needs a canvas mounting — without it the author gets the derived
      // Markdown in the textarea and never sees the email they were just written.
      //
      // ⚠️ What used to be here rebuilt the blocks from the Markdown in the BROWSER, which deleted
      // every picture and button in the step. The server re-flows now (applyProseToDesign), so take
      // its answer rather than making our own.
      if (res.design) {
        seqState.editing.design = res.design;
        if (seqState.designer) seqState.designer.setDesign(res.design);
        else mountSeqDesign(res.design);
      }
      if (res.warnings && res.warnings.length) window.showToast(res.warnings[0], { duration: 8000 });
      seqSaver?.schedule();
      renderSeqWordCount();
      recomputeSeqFindings();
      window.showToast('Drafted — read it before you switch the sequence on.');
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (btn) { btn.disabled = false; applyAssistantNaming(); }
    }
  }

  async function seqImprove() {
    if (!seqProse().trim()) { window.showToast(`There is nothing written yet — ask ${assistantName()} to draft it first.`); return; }
    const instruction = await window.promptModal(
      `What should ${assistantName()} change? For example: make it shorter, warmer, or add a clear next step.`,
      { title: 'Ask for a change', placeholder: 'Make it shorter and warmer', confirmLabel: 'Ask' });
    if (!instruction) return;
    const btn = $('nl-seq-improve');
    if (btn) { btn.disabled = true; btn.textContent = 'Thinking…'; }
    try {
      const res = await seqApi({
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'refine',
          mode: 'custom',
          instruction,
          subject: $('nl-seq-subject').value,
          preheader: $('nl-seq-preheader').value,
          bodyMarkdown: seqProse(),
          // So the server can flow the revision into the layout instead of the browser rebuilding
          // it — see the draft path above.
          design: (seqState.designer && seqState.designer.getDesign()) || seqState.editing.design || null,
        }),
      });
      seqState.editing.revision = res;
      renderSeqRevision();
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (btn) { btn.disabled = false; applyAssistantNaming(); }
    }
  }

  function renderSeqRevision() {
    const el = $('nl-seq-revision');
    const r = seqState.editing.revision;
    if (!el) return;
    if (!r) { hide(el); return; }
    el.innerHTML = `<p class="font-bold mb-1">${esc(assistantName())} suggests a change</p>
      <p>${esc(r.summary || 'Revised.')}</p>
      <details class="mt-2"><summary class="text-xs font-bold cursor-pointer">Read the whole thing first</summary>
        <pre class="mt-2 p-3 rounded-lg bg-white/70 border border-sky-200 text-[12px] whitespace-pre-wrap font-mono max-h-64 overflow-auto">${esc(r.bodyMarkdown || '')}</pre>
      </details>
      <div class="flex flex-wrap gap-2 mt-3">
        <button type="button" id="nl-seq-rev-keep" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Use this version</button>
        <button type="button" id="nl-seq-rev-drop" class="btn-secondary px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Keep mine</button>
      </div>
      <p class="text-[11px] text-sky-700 mt-2">Choosing a version saves it. Keeping yours changes nothing.</p>`;
    show(el, 'block');

    $('nl-seq-rev-keep')?.addEventListener('click', () => {
      $('nl-seq-subject').value = r.subject || $('nl-seq-subject').value;
      $('nl-seq-preheader').value = r.preheader || $('nl-seq-preheader').value;
      $('nl-seq-body').value = r.bodyMarkdown || '';
      // ⚠️ The server flowed the revision into the layout, keeping the pictures and buttons where
      // the author put them. Rebuilding the blocks from the Markdown here — which is what this used
      // to do — deleted every one of them.
      if (r.design) {
        seqState.editing.design = r.design;
        if (seqState.designer) seqState.designer.setDesign(r.design);
      }
      seqState.editing.revision = null;
      hide(el);
      seqSaver?.schedule();
      renderSeqWordCount();
      recomputeSeqFindings();
    });
    $('nl-seq-rev-drop')?.addEventListener('click', () => { seqState.editing.revision = null; hide(el); });
  }

  async function seqPreview() {
    try {
      const design = seqState.designer ? seqState.designer.getDesign() : null;
      const res = await seqApi({
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          preheader: $('nl-seq-preheader').value,
          ...(design ? { design } : { bodyMarkdown: $('nl-seq-body').value }),
        }),
      });
      showPreview(res.html);
    } catch (err) { window.showToast(err.message); }
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────


  // ── New email flow ─────────────────────────────────────────────────────
  //
  // The chat card's job, for people who do not use the chat: plan a series, have the assistant
  // write every email, read them, save. It saves through the SAME two endpoints the card does —
  // the welcome sequence for "everyone who subscribes" (the one trigger that can start a series by
  // itself), one draft email each otherwise — so there is one save behaviour to reason about.
  //
  // ⚠️ Handlers are bound ONCE in wire() with delegation on the containers. The rows and tiles are
  // re-rendered on every change, and a handler bound from a render path is how a button ends up
  // rendering and doing nothing.

  const MAX_CAMPAIGN_STEPS = 7;

  function openCampaignModal() {
    const first = state.campaignCadences[0];
    if (!first) { window.showToast('Could not load the flow shapes — refresh the page and try again.'); return; }
    state.campaign = { stage: 'plan', type: '', who: 'subscribed', segmentId: null, steps: [], draft: null };
    $('nl-cmp-facts').value = '';
    $('nl-cmp-avoid').value = '';
    $('nl-cmp-audience').value = '';
    pickCampaignKind(first.type);
    showCampaignPane('plan');
    show($('nl-campaign-modal'), 'flex');
  }

  function pickCampaignKind(type) {
    const c = state.campaignCadences.find((x) => x.type === type);
    if (!c) return;
    state.campaign.type = type;
    state.campaign.steps = c.steps.map((st) => ({ day: st.day, role: st.role }));
    state.campaign.who = c.suggestsSubscribed ? 'subscribed' : 'custom';
    $('nl-cmp-name').value = c.type === 'custom' ? '' : c.label.replace(/ \/.*$/, '');
    $('nl-cmp-goal').value = c.goal || '';
    renderCampaignPlan();
  }

  function renderCampaignPlan() {
    const cmp = state.campaign;
    const tile = (active, title, sub, attr) => `
      <button type="button" ${attr}
        class="text-left px-3 py-2.5 rounded-xl border cursor-pointer ${active ? 'border-emerald-500 bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'}">
        <p class="text-sm font-bold text-gray-900">${esc(title)}</p>
        <p class="text-xs text-gray-500 mt-0.5">${esc(sub)}</p>
      </button>`;
    $('nl-cmp-kinds').innerHTML = state.campaignCadences
      .map((c) => tile(cmp.type === c.type, c.label, c.description, `data-cmp-kind="${esc(c.type)}"`)).join('');
    $('nl-cmp-who').innerHTML =
      tile(cmp.who === 'subscribed', 'Everyone who subscribes',
        'Starts by itself the moment someone joins your list. Saved as a new flow, switched off until you turn it on.', 'data-cmp-who="subscribed"')
      + tile(cmp.who === 'segment', 'People in a segment or tag',
        'Starts by itself when someone joins the segment or gets the tag you choose, as they sign up or later — free players, paying members. Switched off until you turn it on.', 'data-cmp-who="segment"')
      + tile(cmp.who === 'form', 'People who fill in a form',
        'Starts by itself when someone fills in a sign-up form you link it to — a guide download, a waitlist, a purchase registration. Switched off until you turn it on.', 'data-cmp-who="form"')
      + tile(cmp.who === 'first_order', 'Shop buyers, after their first order',
        'Starts by itself when someone pays for their first order in your online shop and ticks “Send me news” at checkout — a thank-you and welcome. Switched off until you turn it on.', 'data-cmp-who="first_order"')
      + tile(cmp.who === 'custom', 'A group I choose',
        'Does not start by itself — each email is saved as a draft, and you send it to the right people on its day.', 'data-cmp-who="custom"');
    const aud = $('nl-cmp-audience');
    if (cmp.who === 'custom') show(aud, 'block'); else hide(aud);
    const segSel = $('nl-cmp-segment');
    segSel.innerHTML = `<option value="">${state.segments.length ? 'Choose a segment or tag…' : 'No segments or tags yet'}</option>${segmentOptions(state.segments, cmp.segmentId)}${window.AudienceSegmentBuilder ? `<option value="${NEW_SEGMENT}">+ Create a new segment…</option>` : ''}`;
    if (cmp.who === 'segment') show(segSel, 'block'); else hide(segSel);

    $('nl-cmp-steps').innerHTML = cmp.steps.map((st, i) => `
      <div class="flex items-center gap-2">
        <span class="shrink-0 text-xs font-bold text-gray-500 w-14">Email ${i + 1}</span>
        <label class="shrink-0 flex items-center gap-1 text-xs font-bold text-gray-500">Day
          <input type="number" min="1" max="365" value="${esc(String(st.day))}" data-cmp-day="${i}"
            class="w-16 px-2 py-1.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        </label>
        <input type="text" maxlength="120" value="${esc(st.role)}" data-cmp-role="${i}" placeholder="What this email does"
          class="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm">
        <button type="button" data-cmp-remove="${i}" aria-label="Remove email ${i + 1}" ${cmp.steps.length <= 1 ? 'disabled' : ''}
          class="shrink-0 p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-gray-100 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>`).join('');
    const add = $('nl-cmp-add');
    if (cmp.steps.length >= MAX_CAMPAIGN_STEPS) hide(add); else show(add, 'inline');
    applyAssistantNaming();
  }

  function showCampaignPane(which) {
    if (which === 'plan') { show($('nl-cmp-plan'), 'block'); hide($('nl-cmp-review')); }
    else { hide($('nl-cmp-plan')); show($('nl-cmp-review'), 'block'); }
    $('nl-cmp-title').textContent = which === 'plan' ? 'New email flow' : 'Read your emails';
  }

  async function writeCampaign() {
    const cmp = state.campaign;
    // Days are taken as typed but sorted, so "Email 3" is always the third to arrive — the server's
    // normaliser holds the same rule, and the plan on screen should not disagree with it.
    const steps = cmp.steps
      .map((st) => ({ day: Math.max(1, Math.round(Number(st.day) || 1)), role: String(st.role || '').trim() }))
      .sort((a, b) => a.day - b.day);
    if (steps.some((st) => !st.role)) { window.showToast('Say what each email is for — it is what the assistant writes to.'); return; }
    const group = cmp.who === 'segment' ? state.segments.find((s) => s.id === cmp.segmentId) : null;
    if (cmp.who === 'segment' && !group) { window.showToast('Choose the segment or tag that receives this flow.'); return; }
    cmp.steps = steps;
    const btn = $('nl-cmp-write');
    btn.disabled = true;
    btn.textContent = `Writing ${steps.length} emails…`;
    try {
      const { campaign } = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'draftCampaign',
          assistantId: state.assistant.id,
          name: $('nl-cmp-name').value,
          campaignType: cmp.type,
          goal: $('nl-cmp-goal').value,
          audience: cmp.who === 'subscribed' ? 'Everyone who subscribes' : cmp.who === 'form' ? 'People who fill in a sign-up form' : cmp.who === 'first_order' ? 'Shop buyers who asked for news, after their first order' : group ? `The people ${group.kind === 'tag' ? 'tagged' : 'in the group'} "${group.name}"` : $('nl-cmp-audience').value,
          triggerEvent: cmp.who,
          ...(group ? { segmentId: group.id } : {}),
          facts: $('nl-cmp-facts').value,
          avoid: $('nl-cmp-avoid').value,
          steps,
        }),
      });
      cmp.draft = campaign;
      renderCampaignReview();
      showCampaignPane('review');
    } catch (err) {
      window.showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Write the emails';
    }
  }

  function renderCampaignReview() {
    const d = state.campaign.draft;
    const automatic = d.trigger && d.trigger.startsAutomatically;
    const isForm = d.trigger && d.trigger.event === 'form';
    const n = d.newsletters.length;
    const group = d.trigger && d.trigger.event === 'segment' ? state.segments.find((s) => s.id === d.trigger.segmentId) : null;
    $('nl-cmp-review-note').textContent = group
      ? `${n} emails over ${d.newsletters[n - 1].sendDay} days. Edit anything, then save — it becomes a flow for ${inGroup(group.kind, group.name)}, switched off until you turn it on under Email Flows. Nobody is emailed by saving.`
      : d.trigger && d.trigger.event === 'first_order'
      ? `${n} emails over ${d.newsletters[n - 1].sendDay} days. Edit anything, then save — it becomes a first-order email flow under Email Flows, switched off until you turn it on. Nobody is emailed by saving.`
      : isForm
      ? `${n} emails over ${d.newsletters[n - 1].sendDay} days. Edit anything, then save — it becomes an email flow under Email Flows, switched off. Link it to a sign-up form in Audience → Sign-up forms, then turn it on. Nobody is emailed by saving.`
      : automatic
      ? `${n} emails over ${d.newsletters[n - 1].sendDay} days. Edit anything, then save — it becomes a flow for everyone who subscribes, switched off until you turn it on under Email Flows. Nobody is emailed by saving.`
      : `${n} emails over ${d.newsletters[n - 1].sendDay} days. Edit anything, then save — each email becomes a draft you send to the right people on its day. Nothing is sent by saving.`;
    const warn = $('nl-cmp-warnings');
    if (d.warnings && d.warnings.length) {
      warn.innerHTML = `<p class="font-bold mb-1">We tidied this before showing it</p><ul class="list-disc pl-5">${d.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`;
      show(warn, 'block');
    } else hide(warn);
    $('nl-cmp-emails').innerHTML = d.newsletters.map((e, i) => `
      <div class="rounded-xl border border-gray-200 p-4">
        <div class="flex items-center gap-2 mb-2">
          <span class="text-[11px] font-black px-2 py-0.5 rounded bg-emerald-600 text-white">Day ${esc(String(e.sendDay))}</span>
          <span class="text-xs font-bold text-gray-500 uppercase tracking-wide">Email ${i + 1}${e.role ? ` · ${esc(e.role)}` : ''}</span>
        </div>
        <input type="text" maxlength="120" value="${esc(e.subject)}" data-cmp-subject="${i}" aria-label="Email ${i + 1} subject"
          class="w-full px-3 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm font-bold mb-2">
        <input type="text" maxlength="160" value="${esc(e.preheader)}" data-cmp-preheader="${i}" aria-label="Email ${i + 1} preview line" placeholder="Preview line"
          class="w-full px-3 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-xs mb-2">
        <textarea rows="8" data-cmp-body="${i}" aria-label="Email ${i + 1} body"
          class="w-full px-3 py-2 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-600 outline-none text-sm font-mono">${esc(e.bodyMarkdown)}</textarea>
        ${e.callToAction ? `<p class="text-xs text-gray-600 mt-1">Asks them to: <span class="font-bold">${esc(e.callToAction.label)}</span>${e.callToAction.url ? '' : ' <span class="text-amber-700 font-bold">· needs a link — add it to the copy</span>'}</p>` : ''}
      </div>`).join('');
    $('nl-cmp-save').textContent = isForm ? 'Save as form email flow' : automatic ? 'Save as email flow' : `Save as ${n} draft ${n === 1 ? 'email' : 'emails'}`;
  }

  async function saveCampaign() {
    const d = state.campaign.draft;
    const emails = d.newsletters.map((e) => ({
      subject: e.subject, preheader: e.preheader, bodyMarkdown: e.bodyMarkdown, delayDays: e.delayDaysAfterPrevious,
    }));
    if (emails.some((e) => !e.subject.trim() || !e.bodyMarkdown.trim())) {
      window.showToast('Every email needs a subject and some copy before it can be saved.');
      return;
    }
    const automatic = d.trigger && d.trigger.startsAutomatically;
    const btn = $('nl-cmp-save');
    btn.disabled = true;
    try {
      const res = await fetch(automatic ? SEQ_API : ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(automatic
          ? { action: 'importCampaign', assistantId: state.assistant.id, name: d.name, steps: emails, trigger: d.trigger.event, ...(d.trigger.event === 'segment' ? { segmentId: d.trigger.segmentId } : {}) }
          : { action: 'createCampaign', assistantId: state.assistant.id, emails }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Could not save (HTTP ${res.status}).`);
      hide($('nl-campaign-modal'));
      state.campaign = null;
      loadAutoList();
      if (d.trigger.event === 'first_order') {
        window.showToast(data.deduped ? 'Already saved — it is under Email Flows.' : 'Saved as a first-order email flow, switched off. Turn it on under Email Flows when you are ready.');
      } else if (d.trigger.event === 'segment') {
        window.showToast(data.deduped ? 'Already saved — it is under Email Flows.' : 'Saved as an email flow for that segment, switched off. Turn it on under Email Flows when you are ready.');
      } else if (d.trigger.event === 'form') {
        window.showToast(data.deduped ? 'Already saved — it is under Email Flows.' : 'Saved as an email flow, switched off. Link it to a sign-up form in Audience → Sign-up forms, then turn it on under Email Flows.');
      } else if (automatic) {
        window.showToast(data.deduped ? 'Already saved — it is under Email Flows.' : 'Saved as an email flow for everyone who subscribes, switched off. Turn it on under Email Flows when you are ready.');
      } else {
        window.showToast(data.deduped ? 'Already saved — these are in your list.' : `Saved ${data.created} draft ${data.created === 1 ? 'email' : 'emails'}. Send each one on its day.`);
        await refreshList();
      }
    } catch (err) {
      window.showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  // Edits in the review pane go straight into the draft, so Save sends what is on screen.
  function onCampaignReviewInput(e) {
    const d = state.campaign && state.campaign.draft;
    if (!d) return;
    const t = e.target;
    const at = (attr) => (t.hasAttribute(attr) ? d.newsletters[Number(t.getAttribute(attr))] : null);
    let row;
    if ((row = at('data-cmp-subject'))) row.subject = t.value;
    else if ((row = at('data-cmp-preheader'))) row.preheader = t.value;
    else if ((row = at('data-cmp-body'))) row.bodyMarkdown = t.value;
  }


  async function deleteCurrent() {
    const issue = state.current;
    if (!issue) return;
    const scheduled = ['approved', 'scheduled'].includes(issue.status);
    const ok = await window.confirmModal(
      scheduled
        ? `Delete "${issue.subject || 'Untitled email'}"? It is approved to send — deleting it cancels that, and nobody will receive it.`
        : `Delete "${issue.subject || 'Untitled email'}"? It has not been sent to anyone.`,
      { title: 'Delete this email?', confirmLabel: 'Delete', confirmColor: '#dc2626' });
    if (!ok) return;
    // ⚠️ Drop any queued autosave first: it would write to the row a second after it was archived.
    cancelPending();
    state.dirty = false;
    try {
      await api(`${ISSUES_API}?id=${encodeURIComponent(issue.id)}`, { method: 'DELETE' });
      state.current = null;
      if (state.designer) { state.designer.destroy(); state.designer = null; }
      hide($('nl-editor'));
      show($('nl-empty'), 'block');
      window.showToast('Email deleted.');
      await refreshList();
    } catch (err) {
      window.showToast(err.message);
    }
  }


  /**
   * Delete the series the dialog is showing. Refused by the server while it is switched on — the
   * person is told to switch it off first, which is where the app explains who is part way through.
   */
  async function deleteSequence() {
    const seq = seqState.sequence;
    if (!seq) return;
    const isForm = seq.triggerEvent === 'form';
    if (seq.isEnabled) {
      window.showToast('Switch this flow off first — then you can delete it.');
      return;
    }
    const ok = await window.confirmModal(
      `Delete "${seq.name}" and its ${seqState.steps.length} ${seqState.steps.length === 1 ? 'email' : 'emails'}? This cannot be undone.${isForm ? ' Any sign-up form linked to it will send new sign-ups to your "everyone who subscribes" flow instead.' : ''}`,
      { title: 'Delete this flow?', confirmLabel: 'Delete', confirmColor: '#dc2626' });
    if (!ok) return;
    if (seqSaver) seqSaver.cancel();
    try {
      await seqApi({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'deleteSequence' }) });
      seqState.selectedId = null;
      hide($('nl-welcome-modal'));
      window.showToast('Flow deleted.');
      loadAutoList();
    } catch (err) {
      window.showToast(err.message);
    }
  }


  // ── "Ask your assistant to suggest" — subject and preview line ─────────────
  async function suggestLine(field, btn) {
    const issue = state.current;
    if (!issue) return;
    const host = $(field === 'subject' ? 'nl-suggest-subject' : 'nl-suggest-preheader');
    const img = btn && btn.querySelector('img');
    if (btn) btn.disabled = true;
    img?.classList.add('is-casting');
    try {
      // What is on screen, not what was last saved — and the designed body's prose when there is one.
      const bodyText = state.designer ? designProse(state.designer.getDesign ? state.designer.getDesign() : issue.design) : $('nl-body').value;
      const { suggestions } = await api(ISSUES_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'suggest', id: issue.id, field,
          subject: $('nl-subject').value, preheader: $('nl-preheader').value, bodyMarkdown: bodyText,
        }),
      });
      host.innerHTML = `<div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-2">
          <p class="text-[11px] font-bold text-emerald-800 px-1 mb-1">Pick one — or keep yours</p>
          ${suggestions.map((t) => `<button type="button" data-nl-pick="${field}" data-value="${esc(t)}" class="block w-full text-left px-2 py-1.5 rounded-lg text-sm text-gray-900 hover:bg-gray-50 cursor-pointer">${esc(t)}</button>`).join('')}
          <button type="button" data-nl-pick-close="${field}" class="text-[11px] font-bold text-gray-500 hover:text-gray-800 px-2 py-1 cursor-pointer">Close</button>
        </div>`;
      show(host, 'block');
    } catch (err) {
      window.showToast(err.message);
    } finally {
      if (btn) btn.disabled = false;
      img?.classList.remove('is-casting');
    }
  }

  function wire() {
    $('nl-seq-picker')?.addEventListener('change', async (e) => {
      if (e.target.id !== 'nl-seq-pick') return;
      // The form underneath is the only copy of what is being typed — save it before switching.
      if (seqSaver) await seqSaver.flush();
      seqState.selectedId = Number(e.target.value) || null;
      openWelcomeModal();
    });
    // New email flow — bound once per view mount, delegated, never from a render path.
    $('nl-campaign')?.addEventListener('click', openCampaignModal);
    // Opened IN PLACE — closing it leaves the person in the Studio, where they were.
    $('nl-forms')?.addEventListener('click', () => window.SignupForms?.open());
    document.querySelectorAll('[data-nl-campaign-close]').forEach((el) => el.addEventListener('click', () => { hide($('nl-campaign-modal')); state.campaign = null; }));
    $('nl-cmp-kinds')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmp-kind]');
      if (b) pickCampaignKind(b.getAttribute('data-cmp-kind'));
    });
    $('nl-cmp-who')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmp-who]');
      if (b && state.campaign) { state.campaign.who = b.getAttribute('data-cmp-who'); renderCampaignPlan(); }
    });
    $('nl-cmp-segment')?.addEventListener('change', (e) => {
      if (!state.campaign) return;
      if (e.target.value !== NEW_SEGMENT) { state.campaign.segmentId = Number(e.target.value) || null; return; }
      e.target.value = String(state.campaign.segmentId || '');
      createSegment((segment) => { if (state.campaign) { state.campaign.segmentId = segment.id; renderCampaignPlan(); } });
    });
    $('nl-cmp-steps')?.addEventListener('input', (e) => {
      const cmp = state.campaign;
      if (!cmp) return;
      const t = e.target;
      if (t.hasAttribute('data-cmp-day')) cmp.steps[Number(t.getAttribute('data-cmp-day'))].day = t.value;
      if (t.hasAttribute('data-cmp-role')) cmp.steps[Number(t.getAttribute('data-cmp-role'))].role = t.value;
    });
    $('nl-cmp-steps')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmp-remove]');
      if (!b || !state.campaign || state.campaign.steps.length <= 1) return;
      state.campaign.steps.splice(Number(b.getAttribute('data-cmp-remove')), 1);
      renderCampaignPlan();
    });
    $('nl-cmp-add')?.addEventListener('click', () => {
      const cmp = state.campaign;
      if (!cmp || cmp.steps.length >= MAX_CAMPAIGN_STEPS) return;
      const last = cmp.steps[cmp.steps.length - 1];
      cmp.steps.push({ day: (Number(last && last.day) || 0) + 3, role: '' });
      renderCampaignPlan();
      const inputs = document.querySelectorAll('[data-cmp-role]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
    $('nl-cmp-write')?.addEventListener('click', writeCampaign);
    $('nl-cmp-back')?.addEventListener('click', () => showCampaignPane('plan'));
    $('nl-cmp-save')?.addEventListener('click', () => saveCampaign(false));
    $('nl-cmp-emails')?.addEventListener('input', onCampaignReviewInput);

    $('nl-crumbs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nl-crumb]');
      const c = btn && state.crumbs[Number(btn.getAttribute('data-nl-crumb'))];
      if (c) followCrumb(c);
    });

    // ⚠️ A dialog rather than a one-line prompt. Two decisions belong at creation because both get
    // harder afterwards: what KIND of email this is (it changes how the assistant is briefed) and
    // whether it has a layout (adding one later means re-flowing the copy).
    $('nl-new')?.addEventListener('click', openNewIssue);
    $('nl-new-go')?.addEventListener('click', createIssue);
    document.querySelectorAll('[data-nl-newissue-close]').forEach((el) => el.addEventListener('click', () => hide($('nl-newissue-modal'))));
    $('nl-new-subject')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') createIssue(); });

    $('nl-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-issue]');
      if (!btn) return;
      // ⚠️ Flush BEFORE switching, and do not switch if the flush failed. payload() reads
      // state.current, so a pending write has to land against the issue it was typed into — and
      // moving off an issue whose last edit never reached the server loses it silently.
      try { await flushPending(); }
      catch (err) { window.showToast(err.message); return; }
      openIssue(Number(btn.getAttribute('data-issue')));
    });

    // Remember where the person was typing, so a personalisation tag lands there (see insertVar).
    // Several events, not just focus: focus events are not raised in every situation (a window that
    // is not the active one, a field focused by script), and a click or a keystroke always means it.
    const rememberText = (e) => {
      const t = e.target;
      const text = t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && (t.type === 'text' || t.type === '')));
      if (text && (t.id === 'nl-body' || t.closest('#nl-design-host'))) lastTextTarget = t;
    };
    ['focusin', 'pointerdown', 'keyup', 'input'].forEach((ev) => $('nl-editor')?.addEventListener(ev, rememberText));
    $('nl-delete')?.addEventListener('click', deleteCurrent);
    // The Swan icons and the options they produce — delegated on the editor, bound once.
    $('nl-editor')?.addEventListener('click', (e) => {
      const ask = e.target.closest('[data-nl-suggest]');
      if (ask) { suggestLine(ask.getAttribute('data-nl-suggest'), ask); return; }
      const pick = e.target.closest('[data-nl-pick]');
      if (pick) {
        const field = pick.getAttribute('data-nl-pick');
        const input = $(field === 'subject' ? 'nl-subject' : 'nl-preheader');
        input.value = pick.getAttribute('data-value');
        // The fields autosave on input — fire it so the choice is saved like anything typed.
        input.dispatchEvent(new Event('input', { bubbles: true }));
        hide($(field === 'subject' ? 'nl-suggest-subject' : 'nl-suggest-preheader'));
        return;
      }
      const shut = e.target.closest('[data-nl-pick-close]');
      if (shut) hide($(shut.getAttribute('data-nl-pick-close') === 'subject' ? 'nl-suggest-subject' : 'nl-suggest-preheader'));
    });
    // Delegated, bound once: the dialog's body is re-rendered on every open and save.
    $('nl-welcome-body')?.addEventListener('click', (e) => { if (e.target.closest('[data-seq-delete-all]')) deleteSequence(); });
    $('nl-auto-list')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-auto-seq]');
      if (!b) return;
      seqState.selectedId = Number(b.getAttribute('data-auto-seq')) || null;
      openWelcomeModal();
    });
    $('nl-vars')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-var]');
      if (btn) insertVar(btn.getAttribute('data-var'));
    });

    // Every field that payload() sends. Typing debounces; leaving a field writes immediately,
    // because clicking from the subject line straight into Preview must not outrun the timer.
    ['nl-subject', 'nl-preheader', 'nl-body', 'nl-segment', 'nl-schedule'].forEach((k) => {
      $(k)?.addEventListener('input', scheduleSave);
      // nl-segment has its own change handler (it re-asks for the audience estimate) and flushes
      // there — a second listener would write the same row twice.
      // ⚠️ scheduleSave() first: a `change` does not always arrive behind an `input`, and
      // flushPending() only writes what is already outstanding — binding a picker straight to it
      // drops the value it was picked for.
      if (k !== 'nl-segment') $(k)?.addEventListener('change', () => { scheduleSave(); backgroundFlush(); });
      $(k)?.addEventListener('blur', () => { backgroundFlush(); });
    });
    // The two inputs the findings actually read. Recomputed on every keystroke — see
    // recomputeFindings for why the warm-up warning is carried over rather than recomputed.
    ['nl-subject', 'nl-body'].forEach((k) => {
      $(k)?.addEventListener('input', () => { renderWordCount(); recomputeFindings(); });
    });

    $('nl-purpose')?.addEventListener('click', changePurpose);
    // "Design this email" CONVERTS: it keeps every word and adds structure around it. Starting from
    // a template is the other button, and it says out loud that it replaces things.
    $('nl-design-on')?.addEventListener('click', () => setDesign('convert'));
    $('nl-design-template')?.addEventListener('click', openTemplateModal);
    $('nl-design-off')?.addEventListener('click', async () => {
      const ok = await window.confirmModal(
        'Your words are kept — the pictures, buttons and spacing are not. You can design it again afterwards, but the layout will have to be rebuilt.',
        { title: 'Go back to plain text?', confirmLabel: 'Back to plain text' });
      if (ok) await setDesign('off');
    });
    document.querySelectorAll('[data-nl-template-close]').forEach((el) => el.addEventListener('click', () => hide($('nl-template-modal'))));

    $('nl-improve')?.addEventListener('click', openImprove);
    $('nl-improve-go')?.addEventListener('click', () => {
      const text = ($('nl-improve-text').value || '').trim();
      if (!text) { window.showToast('Say what you would like changed, or pick one of the buttons.'); return; }
      refine('custom', text);
    });
    document.querySelectorAll('[data-nl-improve-close]').forEach((el) => el.addEventListener('click', () => hide($('nl-improve-modal'))));

    $('nl-segment')?.addEventListener('change', async () => {
      const sel = $('nl-segment');
      if (sel.value === NEW_SEGMENT) {
        // Put the old choice back while the builder is open: cancelling must leave the email
        // addressed exactly as it was, and nothing may save the sentinel as an audience.
        sel.value = sel.dataset.prev || '';
        window.AudienceSegmentBuilder.open({
          onSaved: (segment) => {
            if (!segment) return;
            state.segments = [...state.segments.filter((s) => s.id !== segment.id), segment];
            fillSegments();
            sel.value = String(segment.id);
            sel.dispatchEvent(new Event('change'));
            window.showToast(`Segment “${segment.name}” created — this email now goes to it.`);
          },
        }).catch((err) => window.showToast(err.message || 'Could not open the segment builder.'));
        return;
      }
      sel.dataset.prev = sel.value;
      // Re-ask the server rather than counting locally: the number depends on contact status,
      // which this page does not hold.
      try {
        state.dirty = true;
        await flushPending();
        const { audienceEstimate } = await api(`${ISSUES_API}?id=${encodeURIComponent(state.current.id)}`);
        renderAudience(audienceEstimate);
      } catch { /* the estimate is a nicety; a failure here must not block editing */ }
    });

    $('nl-preview')?.addEventListener('click', preview);
    $('nl-send')?.addEventListener('click', sendNow);
    $('nl-sending')?.addEventListener('click', openSendingModal);
    $('nl-welcome')?.addEventListener('click', () => { seqState.selectedId = null; openWelcomeModal(); });
    // ⚠️ Flush on the way out. Closing a modal is the one moment these forms lose their only copy
    // of what was typed, and there is no Save button left to have caught it on the way past.
    document.querySelectorAll('[data-nl-welcome-close]').forEach((el) => el.addEventListener('click', () => {
      if (seqSaver) seqSaver.flush();
      hide($('nl-welcome-modal'));
    }));
    document.querySelectorAll('[data-nl-sending-close]').forEach((el) => el.addEventListener('click', () => {
      if (domainSaver) domainSaver.flush();
      hide($('nl-sending-modal'));
    }));
    $('nl-approve')?.addEventListener('click', approve);

    $('nl-generate')?.addEventListener('click', () => {
      $('nl-brief-topic').value = '';
      $('nl-brief-notes').value = '';
      show($('nl-brief-modal'), 'flex');
    });
    document.querySelectorAll('[data-nl-brief-close]').forEach((el) => el.addEventListener('click', () => hide($('nl-brief-modal'))));
    $('nl-brief-go')?.addEventListener('click', () => generate($('nl-brief-topic').value, $('nl-brief-notes').value));

    document.querySelectorAll('[data-nl-preview-close]').forEach((el) => el.addEventListener('click', () => hide($('nl-preview-modal'))));

    // ── Leaving before the debounce fires ────────────────────────────────────
    //
    // ⚠️ Registered ONCE, not per wire(). wire() runs on every view swap, and a listener added
    // each time would send the same write four times over on the fourth visit.
    //
    // Hiding the tab is an ordinary flush — there is time for a response. Closing the page is not,
    // so that one rides `keepalive`: the request outlives the document and nobody reads the answer.
    if (!leaveWired) {
      leaveWired = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'hidden') return;
        backgroundFlush();
        [abSaver, localTimeSaver, domainSaver, seqSaver].forEach((sv) => { if (sv) sv.flush(); });
      });
      window.addEventListener('pagehide', () => {
        [abSaver, localTimeSaver, domainSaver, seqSaver].forEach((sv) => { if (sv) sv.flush(); });
        if (!state.dirty || !editable()) return;
        cancelPending();
        state.dirty = false;
        fetch(ISSUES_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update', ...payload() }),
          keepalive: true,
        }).catch(() => { /* the page is going; there is nowhere to report this */ });
      });
    }
  }

  // ── The chat docked beside the email (chat-pane.js) ───────────────────────────────────────────
  // Owner, 2026-11-05: the Website tab's pane, for the Email Marketing assistant. One conversation per
  // email, remembered in this browser. Every turn says which email it is about (forIssueId), and every
  // change is a card (chat-email-parts.ts) that these handlers apply through the Studio's own writer.
  const CHAT_ON_KEY = 'bms-email-chat-on';
  const chat = { pane: null, key: null, selecting: false, away: false, blockId: null };
  const chatIsOn = () => $('nl-chat-toggle')?.getAttribute('aria-pressed') === 'true';
  function chatWanted() {
    try { const v = localStorage.getItem(CHAT_ON_KEY); if (v === '1' || v === '0') return v === '1'; } catch { /* private window */ }
    return window.innerWidth >= 1440;   // on by default where the email keeps its room beside it
  }
  function chatDestroy() {
    if (chat.pane) { try { chat.pane.destroy(); } catch { /* gone */ } }
    chat.pane = null; chat.key = null;
  }
  async function chatAssistantFor(issue) {
    try {
      const res = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants', { credentials: 'same-origin' }));
      const all = (res.ok ? await res.json() : { assistants: [] }).assistants || [];
      const id = Number(issue.assistantId || window._newsletterAssistantId || 0);
      const a = (id && all.find((x) => Number(x.id) === id))
        || (!issue.assistantId && all.find((x) => x.roleKey === 'newsletter_editor' && x.status !== 'archived')) || null;
      return a && a.roleKey === 'newsletter_editor' && a.status !== 'archived' ? a : null;
    } catch { return null; }
  }
  function setBtn(id, on) { const b = $(id); if (!b) return; if (on) show(b, 'inline-flex'); else hide(b); }
  async function syncChat() {
    const issue = state.current;
    const page = $('nl-page');
    if (!page) return;
    const assistant = issue && window.ChatPane?.available?.() ? await chatAssistantFor(issue) : null;
    if (issue !== state.current) return;   // they moved on while that loaded
    const can = !!assistant;
    const on = can && chatWanted() && !chat.away;
    setBtn('nl-chat-toggle', can);
    setBtn('nl-select', can && editable());
    if (!can || !editable()) setChatSelecting(false);
    $('nl-chat-toggle')?.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (assistant) $('nl-chat-toggle-label').textContent = `Chat with ${assistant.name || 'your assistant'}`;
    page.classList.toggle('nl-chat-on', on);
    if (!on) return;
    const key = `${assistant.id}:${issue.id}`;
    if (chat.key === key && chat.pane && $('nl-chat-host')?.firstChild) return;
    chatDestroy();
    chat.key = key;
    chat.pane = window.ChatPane.mount($('nl-chat-host'), {
      assistantId: Number(assistant.id), assistantName: assistant.name, roleKey: assistant.roleKey,
      rememberKey: `bms-email-chat:${key}`,
      placeholder: 'Ask for a change to this email…',
      starterPrompts: editable()
        ? ['Make this email shorter and easier to read.', 'Give me a stronger subject line.', 'What would make more people click?']
        : null,
      composerRows: 3,
      turnContext: () => (state.current ? { forIssueId: state.current.id } : {}),
      // Over the page on a narrower screen, and it covers its own toggle there.
      onClose: () => chatToggle(),
    });
  }
  function chatToggle() {
    const on = !chatIsOn();
    try { localStorage.setItem(CHAT_ON_KEY, on ? '1' : '0'); } catch { /* private window */ }
    chat.away = false;
    syncChat().then(() => { if (on && chat.pane) chat.pane.focus(); });
  }

  // "Select": click the subject, the preview line or a part of the email to talk about it in the chat.
  // Taken in the capture phase, so the click never reaches the field or the designer.
  function setChatSelecting(on) {
    chat.selecting = !!on;
    $('nl-select')?.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = $('nl-select-label');
    if (label) label.textContent = on ? 'Click a part… (Esc to stop)' : 'Select';
    $('nl-editor')?.classList.toggle('nl-selecting', !!on);
    $('nl-chat-col')?.classList.toggle('nl-chat-aside', !!on);   // over the email on a narrow screen
  }
  function chatPartAt(target) {
    const block = target.closest?.('[data-nld-block]');
    if (block) return { kind: 'block', id: block.getAttribute('data-nld-block') };
    const field = target.closest?.('#nl-subject, #nl-preheader, #nl-body');
    return field ? { kind: field.id } : null;
  }
  function onChatPick(ev) {
    if (!chat.selecting) return;
    const part = chatPartAt(ev.target);
    if (!part) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.type !== 'click' || !state.current) return;
    setChatSelecting(false);
    const n = state.current.id;
    const short = (t) => { const f = String(t).replace(/\s+/g, ' ').trim(); return f.length > 44 ? `${f.slice(0, 43)}…` : f; };
    let ref = null;
    chat.blockId = null;
    if (part.kind === 'nl-subject') {
      const t = $('nl-subject').value.trim();
      ref = { label: t ? `Subject “${short(t)}”` : 'The subject line', message: `About this part of my email #${n}: the subject line “${t}”.` };
    } else if (part.kind === 'nl-preheader') {
      const t = $('nl-preheader').value.trim();
      ref = { label: t ? `Preview line “${short(t)}”` : 'The preview line', message: `About this part of my email #${n}: the preview line “${t}”.` };
    } else if (part.kind === 'nl-body') {
      ref = { label: 'The whole email', message: `About this part of my email #${n}: all of its words.` };
    } else {
      const info = state.designer?.blockInfo(part.id);
      if (!info) return;
      chat.blockId = part.id;
      const noun = { heading: 'heading', text: 'paragraph', button: 'button', image: 'picture', divider: 'divider', spacer: 'space', columns: 'two columns' }[info.type] || 'block';
      ref = info.text.trim()
        ? { label: `${noun[0].toUpperCase()}${noun.slice(1)} “${short(info.text)}”`, message: `About this part of my email #${n}: the ${noun} “${info.text.trim().slice(0, 2500)}”.` }
        : { label: `The ${noun}`, message: `About this part of my email #${n}: the ${noun}.` };
    }
    if (!chatIsOn()) { try { localStorage.setItem(CHAT_ON_KEY, '1'); } catch { /* private window */ } chat.away = false; }
    syncChat().then(() => chat.pane?.setReference(ref));
  }

  // The cards (disruptive-ui-registry.js). Only for the email open here, and one that can still change.
  const chatFor = (d) => !!state.current && Number(d.issueId) === Number(state.current.id) && !!$('nl-editor');
  const landed = async (d, message) => {
    try { await flushPending(); d.respond({ ok: true, message }); }
    catch (err) { d.respond({ ok: false, error: `It’s changed on screen, but couldn’t be saved just now: ${err.message}` }); }
  };
  const flatText = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  function typeInto(el, value) { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }
  document.addEventListener('email:partEdit', (e) => {
    const d = e.detail || {};
    if (!chatFor(d)) return;
    d.handled = true;
    if (!editable()) { d.respond({ ok: false, error: 'This email has gone out, so it can’t be changed.' }); return; }
    const stale = { ok: false, error: 'That part has changed since — select it again and ask once more.' };
    if (d.part === 'subject' || d.part === 'preheader') {
      const el = $(d.part === 'subject' ? 'nl-subject' : 'nl-preheader');
      if (flatText(el.value) !== flatText(d.find)) { d.respond(stale); return; }
      typeInto(el, d.replace);
      landed(d);
      return;
    }
    if (state.designer) {
      if (!state.designer.replaceWords(d.find, d.replace, chat.blockId)) { d.respond(stale); return; }
      landed(d);
      return;
    }
    // Plain text: exactly one place, matched whitespace-blind, the rest of the text left as it is.
    const body = $('nl-body');
    const part = new RegExp(flatText(d.find).split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g');
    if ((body.value.match(part) || []).length !== 1) { d.respond(stale); return; }
    typeInto(body, body.value.replace(part, () => d.replace));
    landed(d);
  });
  document.addEventListener('email:blockAdd', (e) => {
    const d = e.detail || {};
    if (!chatFor(d)) return;
    d.handled = true;
    if (!editable()) { d.respond({ ok: false, error: 'This email has gone out, so it can’t be changed.' }); return; }
    if (!state.designer) { d.respond({ ok: false, error: 'This email is plain text. Press “Design this email” under it first, then press this again.' }); return; }
    if (!state.designer.insertBlock(d.kind, d.text, chat.blockId)) { d.respond({ ok: false, error: 'That is as many blocks as one email can hold.' }); return; }
    landed(d, d.kind === 'button' ? 'Added. Now give it a link, in the panel beside the email.' : undefined);
  });
  document.addEventListener('email:pictureAsk', (e) => {
    const d = e.detail || {};
    if (!chatFor(d)) return;
    d.handled = true;
    const info = chat.blockId && state.designer?.blockInfo(chat.blockId);
    if (!info || info.type !== 'image') { d.respond({ ok: false, error: 'Press 🎯 Select and click the picture first, then press this again.' }); return; }
    state.designer.openPicker(chat.blockId);
    d.respond({ ok: true, message: 'Your library is open. Pick one, or upload your own.' });
  });
  document.addEventListener('email:refineAsk', async (e) => {
    const d = e.detail || {};
    if (!chatFor(d)) return;
    d.handled = true;
    if (!editable()) { d.respond({ ok: false, error: 'This email has gone out, so it can’t be changed.' }); return; }
    await refine('custom', d.instruction);
    if (state.revision) d.respond({ ok: true, message: 'The new version is under the email. Press “Use it” there if you like it.' });
    else d.respond({ ok: false, error: 'That didn’t work this time. Your email is unchanged.' });
  });
  // Approve, book or send back from a card: unsaved words land first (flushPending throws, which stops
  // the card rather than approving the version before them), then the page shows what is now true.
  document.addEventListener('email:actionStarting', (e) => {
    const d = e.detail || {};
    if (chatFor(d)) d.ready = flushPending();
  });
  document.addEventListener('email:actionFinished', (e) => {
    const d = e.detail || {};
    if (chatFor(d)) { refreshList(); openIssue(d.issueId); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && chat.selecting) { e.preventDefault(); e.stopPropagation(); setChatSelecting(false); }
  }, true);

  window.initNewsletter = async function initNewsletter() {
    chatDestroy();
    chat.selecting = false; chat.away = false; chat.blockId = null;
    $('nl-chat-toggle')?.addEventListener('click', chatToggle);
    $('nl-select')?.addEventListener('click', () => setChatSelecting(!chat.selecting));
    $('nl-all-emails')?.addEventListener('click', () => { chat.away = true; syncChat(); });
    ['pointerdown', 'mousedown', 'click'].forEach((t) => $('nl-editor')?.addEventListener(t, onChatPick, true));
    state.current = null;
    // The view was swapped out and back: nothing on the new page belongs to the old issue.
    cancelPending();
    state.dirty = false;
    state.revision = null;
    if (state.designer) { state.designer.destroy(); state.designer = null; }
    state.origin = window._previousView || null;
    wire();
    renderCrumbs();
    renderVarChips();
    // Not awaited before the list loads — the labels read "your assistant" for a fraction of a
    // second rather than the whole page waiting on a lookup that only changes wording.
    resolveAssistant();
    // Deep link from the Review Queue ("Open in Studio"). Consumed on read so a later visit to the
    // Studio does not silently reopen an issue the user has moved on from.
    const wanted = window._newsletterInitialIssueId;
    window._newsletterInitialIssueId = null;
    await loadIssues(wanted || undefined);
    // From the assistant page's Campaigns tab: open that flow, or start a new one. Consumed on
    // read, like the issue deep link above. The welcome sequence is addressed by its id too —
    // seqApi() passes ?sequenceId=, which the GET resolves for either kind.
    const wantedSeq = window._newsletterInitialSequenceId;
    window._newsletterInitialSequenceId = null;
    const newCampaign = window._newsletterOpenNewCampaign;
    window._newsletterOpenNewCampaign = false;
    if (wantedSeq) { seqState.selectedId = wantedSeq; openWelcomeModal(); }
    else if (newCampaign) openCampaignModal();
  };
})();
