// audience.js — the shared Audience view controller (audience.html).
// IIFE, like every other view controller here: the router re-runs inline scripts on each view swap,
// so anything at top-level scope would redeclare on the second visit.
//
// ⚠️ ORG-WIDE. Nothing in this file reads window._currentAssistantId. The audience belongs to the
// organisation — the server resolves it from the session — and a view that inherited an assistant
// id would show a different list depending on which workspace was opened first.
(function () {

  const CONTACTS_API = '/.netlify/functions/audience-contacts';
  const SEGMENTS_API = '/.netlify/functions/audience-segments';
  const PAGE_SIZE = 25;
  /** Rows per request during an import. Matches IMPORT_CHUNK_MAX on the server. */
  const IMPORT_CHUNK = 500;

  const esc = (s) => window.escapeHtml ? window.escapeHtml(s) : String(s ?? '');
  // Everything the toolbar can narrow by. All of it is applied by the SERVER (see filterParams).
  function emptyFilters() {
    return { q: '', status: '', segmentId: '', source: '', from: '', to: '', field: '', fieldValue: '', engagement: '' };
  }
  const $ = (id) => document.getElementById(id);

  const state = {
    contacts: [],
    segments: [],
    counts: {},
    total: 0,
    truncated: false,
    page: 1,
    selected: new Set(),
    filters: emptyFilters(),
    // Grouping and sorting rearrange the rows already loaded; they never refetch.
    groupBy: '',
    sort: { key: 'added', dir: 'desc' },
    customFields: [],
    // Every source in use, their own names included.
    sources: [],
    apiKeys: [],
    searchTimer: null,
    columns: [],
    engagementUnavailable: false,
    segmentsUnavailable: false,
    segmentsFailed: false,
    needsSetup: false,
  };

  // ── Status vocabulary ──────────────────────────────────────────────────────
  // Mirrors audience_contacts.status. The wording matters more than it looks: "Unsubscribed" and
  // "Marked as spam" are things the PERSON did, "Suppressed" is something we did, and a tenant
  // reading the list has to be able to tell those apart before they go asking why a send was small.
  const STATUS = {
    subscribed:   { label: 'Subscribed',   cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
    pending:      { label: 'Awaiting confirmation', cls: 'bg-amber-100 text-amber-700 border-amber-200' },
    // Stored as 'pending' too; the server tells the two apart (shownStatus in audience-segment-rules.ts).
    not_opted_in: { label: 'Not opted in to emails', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
    unsubscribed: { label: 'Unsubscribed', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
    bounced:      { label: 'Bounced',      cls: 'bg-red-100 text-red-700 border-red-200' },
    complained:   { label: 'Marked as spam', cls: 'bg-red-100 text-red-700 border-red-200' },
    suppressed:   { label: 'Suppressed',   cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  };

  const statusKey = (c) => (c.status === 'pending' && c.shownStatus) || c.status;
  const statusOf = (c) => STATUS[statusKey(c)] || { label: c.status, cls: 'bg-gray-100 text-gray-600 border-gray-200' };

  // A PROSPECT is never in the Audience; a lead that became a CUSTOMER can be ('lead_promotion' —
  // see the ContactSource note in src/utils/audience-store.ts). Both readers fall back to the raw
  // value, so a source this map does not know still renders.
  const SOURCE_LABEL = {
    web_form: 'Web form',
    csv_import: 'Imported',
    manual: 'Added by hand',
    api: 'API',
    // A won lead whose owner chose to add them (src/utils/won-customer-audience.ts). Customers only.
    lead_promotion: 'Became a customer',
  };
  // Offered when somebody says where a contact came from. They can also name their own.
  const CHANNELS = ['Instagram', 'Facebook', 'LinkedIn', 'TikTok', 'YouTube', 'Google', 'Referral', 'Event', 'Phone call', 'In person'];
  const sourceLabel = (v) => SOURCE_LABEL[v] || v || '—';

  /** [value, label] for a source picker: the ones asked for, the usual channels, and any already in use. */
  function sourceOptions(keys, current) {
    return [...new Set([...keys, ...CHANNELS, ...state.sources.filter((v) => !SOURCE_LABEL[v]).sort(), ...(current ? [current] : [])])]
      .map((v) => [v, sourceLabel(v)]);
  }
  const optionsHtml = (options, value) => options.map(([v, l]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(l)}</option>`).join('');

  const NEW_SOURCE = '__new';
  const NEW_SOURCE_OPTION = [NEW_SOURCE, 'Something else…'];
  /** "Something else…" asks for a name and picks it, or goes back to what was chosen before. */
  async function pickSource(select) {
    if (select.value !== NEW_SOURCE) { select.dataset.last = select.value; return; }
    select.value = select.dataset.last;
    const name = ((await window.promptModal('Where did they come from?', {
      title: 'New source', placeholder: 'Leeds Business Expo', confirmLabel: 'Use this',
    })) || '').replace(/[\s_]+/g, ' ').trim().slice(0, 60);
    if (!name) return;
    const known = [...select.options].find((o) => o.value !== NEW_SOURCE && o.textContent.toLowerCase() === name.toLowerCase());
    if (!known) select.insertBefore(new Option(name, name), select.lastElementChild);
    select.value = known ? known.value : name;
    select.dataset.last = select.value;
  }

  // Mirrors newsletter_sends.status. ⚠️ 'sent' means it left here and 'delivered' means the
  // recipient's server took it — kept apart because the gap between them is where a deliverability
  // problem shows up first, and collapsing both into "Sent" hides it.
  const SEND_STATUS = {
    queued:     { label: 'Scheduled',      cls: 'bg-gray-100 text-gray-600 border-gray-200' },
    sent:       { label: 'Sent',           cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
    delivered:  { label: 'Delivered',      cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
    bounced:    { label: 'Bounced',        cls: 'bg-red-100 text-red-700 border-red-200' },
    complained: { label: 'Marked as spam', cls: 'bg-red-100 text-red-700 border-red-200' },
    skipped:    { label: 'Not sent',       cls: 'bg-amber-100 text-amber-700 border-amber-200' },
    failed:     { label: 'Failed',         cls: 'bg-red-100 text-red-700 border-red-200' },
  };

  const EVENT_LABEL = {
    subscribe_requested: 'Signed up',
    confirmed: 'Confirmed their subscription',
    unsubscribed: 'Unsubscribed',
    resubscribed: 'Re-subscribed',
    bounced: 'Email bounced',
    complained: 'Marked an email as spam',
    imported: 'Imported from a file',
    promoted: 'Became a customer — added to the Audience',
    manual_added: 'Added by hand',
    erased: 'Removed from the audience',
    paused: 'Emails paused',
    resumed: 'Emails back to normal',
    frequency_changed: 'Email frequency changed',
  };

  const fmtDate = (v) => {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };

  const fmtDateTime = (v) => {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  // `hidden` loses to any utility that sets display (flex/inline-flex), so every show/hide here
  // touches BOTH. Getting this wrong leaves modals stuck open with no visible cause.
  function show(el, display = 'flex') {
    if (!el) return;
    el.classList.remove('hidden');
    el.style.display = display;
  }
  function hide(el) {
    if (!el) return;
    el.classList.add('hidden');
    el.style.display = 'none';
  }

  async function api(url, opts) {
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* a non-JSON error page is still an error */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data || {};
  }

  // ── Load ───────────────────────────────────────────────────────────────────

  async function loadSegments() {
    try {
      const { segments, sources } = await api(SEGMENTS_API);
      state.segments = segments || [];
      state.sources = sources || [];
      state.segmentsFailed = false;
    } catch (err) {
      console.error('[audience] segments failed to load', err);
      state.segments = [];
      state.segmentsFailed = true;
    }
    renderSegments();
    fillSegmentSelects();
    fillSourceSelect();
    // The Segments and Tags columns look their names up here, and on first load the contacts can
    // arrive first — without this they would sit at "—" until something else redrew the list.
    if (state.contacts.length) renderRows();
  }

  // The query string for the current filters. Shared by the list and the export, so "what I'm
  // looking at" and "what I downloaded" can never be two different populations.
  function filterParams() {
    const params = new URLSearchParams();
    const f = state.filters;
    if (f.q) params.set('q', f.q);
    if (f.status) params.set('status', f.status);
    if (f.segmentId) params.set('segmentId', f.segmentId);
    if (f.source) params.set('source', f.source);
    if (f.from) params.set('from', f.from);
    if (f.to) params.set('to', f.to);
    if (f.engagement) params.set('engagement', f.engagement);
    if (f.field) {
      params.set('field', f.field);
      if (f.fieldValue) params.set('fieldValue', f.fieldValue);
    }
    return params;
  }

  function hasFilters() {
    const f = state.filters;
    return !!(f.q || f.status || f.segmentId || f.source || f.from || f.to || f.field || f.engagement);
  }

  async function loadContacts() {
    const params = filterParams();

    try {
      const data = await api(`${CONTACTS_API}?${params.toString()}`);
      state.contacts = data.contacts || [];
      state.counts = data.counts || {};
      state.total = data.total || 0;
      state.truncated = !!data.truncated;
      state.engagementUnavailable = !!data.engagementUnavailable;
      state.segmentsUnavailable = !!data.segmentsUnavailable;
      state.selected.clear();
      // The environment has the code but not the tables (db/audience.sql not applied here). Say
      // that, rather than rendering a confident empty audience — "you have no contacts" and "this
      // feature is not installed" must never look the same.
      state.needsSetup = !!data.needsSetup;
      renderKpis();
      renderTruncation(data.cap);
      renderRows();
      renderBulk();
      renderFilterState();
      // The sidebar's "Everyone" count is the audience total, which only this response knows.
      renderSegments();
    } catch (err) {
      console.error('[audience] contacts failed to load', err);
      const tbody = $('aud-rows');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="${colCount()}" class="p-8 text-center">
          <p class="text-sm font-bold text-gray-900">We couldn't load your contacts</p>
          <p class="text-sm text-gray-500 mt-1">${esc(err.message)}</p>
          <button type="button" data-aud-retry class="btn-secondary mt-3 px-4 py-2 text-sm font-bold border rounded-lg cursor-pointer">Try again</button>
        </td></tr>`;
        // A fresh row each time, so this listener never stacks.
        tbody.querySelector('[data-aud-retry]')?.addEventListener('click', () => loadContacts());
      }
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  function renderKpis() {
    const host = $('aud-kpis');
    if (!host) return;
    const map = {
      subscribed: state.counts.subscribed || 0,
      pending: state.counts.pending || 0,
      not_opted_in: state.counts.not_opted_in || 0,
      unsubscribed: (state.counts.unsubscribed || 0) + (state.counts.complained || 0) + (state.counts.bounced || 0),
      total: state.total,
    };
    // Only a workspace whose own website adds people has any of these, so the tile appears with the first.
    host.querySelector('[data-kpi-filter="not_opted_in"]')?.classList.toggle('hidden', !map.not_opted_in);
    host.classList.toggle('lg:grid-cols-5', !!map.not_opted_in);
    host.classList.toggle('lg:grid-cols-4', !map.not_opted_in);
    host.querySelectorAll('[data-kpi]').forEach((el) => {
      el.textContent = Number(map[el.getAttribute('data-kpi')] || 0).toLocaleString();
    });
  }

  function renderTruncation(cap) {
    const el = $('aud-truncated');
    if (!el) return;
    if (!state.truncated) { hide(el); return; }
    el.textContent = `Showing the ${Number(cap || 0).toLocaleString()} most recent contacts of ${state.total.toLocaleString()}. Use search or a filter to narrow this down — the counts above still cover everyone.`;
    show(el, 'block');
  }

  // ── Rule-based segments ────────────────────────────────────────────────────
  // The field list mirrors RULE_FIELDS in src/utils/audience-segment-rules.ts. The SERVER is the
  // authority — it validates every rule and refuses ones it cannot read — so a mismatch here shows
  // up as a refusal with a reason rather than as a segment that quietly means something else.
  const RULE_FIELDS = {
    source:       { label: 'Source',             ops: { is: 'is', is_not: 'is not' }, value: 'source' },
    joined:       { label: 'Joined',             ops: { within: 'in the last', not_within: 'more than' }, value: 'days' },
    opened:       { label: 'Opened an email',    ops: { within: 'in the last', not_within: 'not in the last' }, value: 'days' },
    emailed:      { label: 'Has been emailed',   ops: { never: 'never', ever: 'at least once' }, value: null },
    form:         { label: 'Signed up through',  ops: { is: 'is' }, value: 'form' },
    tag:          { label: 'Tagged',             ops: { in: 'is', not_in: 'is not' }, value: 'tag' },
    custom:       { label: 'Custom field',       ops: { is: 'is', is_not: 'is not', contains: 'contains', is_set: 'has any value', is_not_set: 'is empty' }, value: 'custom' },
    email_domain: { label: 'Email domain',       ops: { is: 'is', is_not: 'is not' }, value: 'domain' },
  };
  let ruleState = { id: null, name: '', match: 'all', conditions: [{ field: 'opened', op: 'within', value: 90 }] };
  // Loaded when the builder opens: without the form list there is nothing to choose between, so
  // the "signed up through" condition is only offered once a tenant actually has a form.
  let ruleForms = [];
  // Set when the builder was opened from somewhere other than the Audience view (the email
  // composer's "Send to" picker — see window.AudienceSegmentBuilder below). Called with the new
  // segment instead of repainting a contacts list that is not on screen.
  let ruleOnSaved = null;

  // The builder's markup lives in audience.html. Opened from another view it is injected for the
  // one visit and removed on close, so two #aud-rule-modal never coexist when the user later
  // navigates to Audience.
  const RULE_MODAL_HTML = `
    <div id="aud-rule-modal" data-aud-rule-injected class="hidden fixed inset-0 z-50 items-center justify-center p-4" style="display:none">
      <div class="absolute inset-0 bg-black/40" data-aud-rule-close></div>
      <div class="relative bg-white rounded-2xl shadow-2xl w-full max-w-2xl p-6 max-h-[90vh] overflow-auto">
        <div class="flex items-start justify-between mb-1">
          <h2 class="text-lg font-extrabold text-gray-900" id="aud-rule-title">Rule-based segment</h2>
          <button type="button" data-aud-rule-close class="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 cursor-pointer">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
        <p class="text-sm text-gray-500 mb-5">Members are worked out from the rule every time, so this segment can never go stale.</p>
        <div id="aud-rule-body"></div>
      </div>
    </div>`;

  function closeRuleModal() {
    const modal = $('aud-rule-modal');
    ruleOnSaved = null;
    if (!modal) return;
    if (modal.hasAttribute('data-aud-rule-injected')) modal.remove();
    else hide(modal);
  }

  function openRuleModal(segment) {
    const modal = $('aud-rule-modal');
    if (!modal) return;
    ruleState = segment
      ? {
          id: segment.id,
          name: segment.name,
          match: (segment.rules && segment.rules.match) === 'any' ? 'any' : 'all',
          conditions: (segment.rules && Array.isArray(segment.rules.conditions) && segment.rules.conditions.length)
            ? JSON.parse(JSON.stringify(segment.rules.conditions))
            : [{ field: 'opened', op: 'within', value: 90 }],
        }
      : { id: null, name: '', match: 'all', conditions: [{ field: 'opened', op: 'within', value: 90 }] };
    $('aud-rule-title').textContent = segment ? `Rule for “${segment.name}”` : 'New rule-based segment';
    show(modal, 'flex');
    renderRuleBuilder();
    previewRule();
    // Repaint once the forms arrive; the builder is usable in the meantime.
    fetch(FORMS_API).then((r) => (r.ok ? r.json() : { forms: [] })).then((d) => {
      ruleForms = d.forms || [];
      if (ruleForms.length) renderRuleBuilder();
    }).catch(() => { /* the condition is simply not offered */ });
  }

  function renderRuleBuilder() {
    const body = $('aud-rule-body');
    if (!body) return;
    const rows = ruleState.conditions.map((c, i) => {
      const spec = RULE_FIELDS[c.field] || RULE_FIELDS.source;
      const ops = Object.entries(spec.ops)
        .map(([k, lbl]) => `<option value="${k}" ${c.op === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('');
      let valueInput = '';
      if (spec.value === 'source') {
        valueInput = `<select data-rule-value="${i}" aria-label="Condition ${i + 1}: source" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">
          ${optionsHtml(sourceOptions(Object.keys(SOURCE_LABEL), c.value), c.value)}
        </select>`;
      } else if (spec.value === 'days') {
        valueInput = `<input type="number" min="1" max="3650" data-rule-value="${i}" aria-label="Condition ${i + 1}: number of days" value="${Number(c.value) || 30}"
          class="w-24 px-2 py-2 rounded-lg border border-gray-300 text-sm"><span class="text-sm text-gray-500">days</span>`;
      } else if (spec.value === 'custom') {
        // Two inputs, because a custom condition has two parts: WHICH field, and what it says. The
        // presence ops take no value at all — "we hold a city for this person" is a whole question.
        const picker = `<select data-rule-key="${i}" aria-label="Condition ${i + 1}: custom field" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">
          ${state.customFields.map((f) => `<option value="${esc(f.key)}" ${c.key === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
        </select>`;
        const needsValue = c.op !== 'is_set' && c.op !== 'is_not_set';
        valueInput = picker + (needsValue
          ? `<input type="text" data-rule-value="${i}" aria-label="Condition ${i + 1}: value" value="${esc(c.value || '')}" placeholder="Bristol"
              class="px-2 py-2 rounded-lg border border-gray-300 text-sm">`
          : '');
      } else if (spec.value === 'tag') {
        // Tags and manual segments only — a rule built on another rule is a cycle, and the server
        // refuses it with a sentence naming the segment.
        const targets = state.segments.filter((x) => x.kind !== 'dynamic');
        valueInput = `<select data-rule-value="${i}" aria-label="Condition ${i + 1}: tag or segment" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">
          ${targets.map((t) => `<option value="${t.id}" ${String(c.value) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
        </select>`;
      } else if (spec.value === 'form') {
        valueInput = `<select data-rule-value="${i}" aria-label="Condition ${i + 1}: sign-up form" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">
          ${ruleForms.map((f) => `<option value="${f.id}" ${String(c.value) === String(f.id) ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
        </select>`;
      } else if (spec.value === 'domain') {
        valueInput = `<input type="text" data-rule-value="${i}" aria-label="Condition ${i + 1}: email domain" value="${esc(c.value || '')}" placeholder="gmail.com"
          class="px-2 py-2 rounded-lg border border-gray-300 text-sm">`;
      }
      return `<div class="flex flex-wrap items-center gap-2 py-2">
        <select data-rule-field="${i}" aria-label="Condition ${i + 1}: what to check" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">
          ${Object.entries(RULE_FIELDS)
            .filter(([k]) => (k !== 'form' || ruleForms.length)
              && (k !== 'tag' || state.segments.some((x) => x.kind !== 'dynamic'))
              && (k !== 'custom' || state.customFields.length))
            .map(([k, f]) => `<option value="${k}" ${c.field === k ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
        </select>
        <select data-rule-op="${i}" aria-label="Condition ${i + 1}: comparison" class="px-2 py-2 rounded-lg border border-gray-300 text-sm">${ops}</select>
        ${valueInput}
        <button type="button" data-rule-remove="${i}" aria-label="Remove condition ${i + 1}" class="ml-auto text-xs font-bold text-gray-400 hover:text-red-600 cursor-pointer">Remove</button>
      </div>`;
    }).join('');

    body.innerHTML = `
      <label for="aud-rule-name" class="block text-xs font-bold text-gray-500 uppercase tracking-wide mb-1">Name</label>
      <input type="text" id="aud-rule-name" maxlength="80" value="${esc(ruleState.name)}" placeholder="Recently engaged"
        class="w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm mb-4"
        ${ruleState.id ? 'disabled' : ''}>

      <div class="flex items-center gap-2 mb-1">
        <label for="aud-rule-match" class="text-sm text-gray-700">Match</label>
        <select id="aud-rule-match" class="px-2 py-1.5 rounded-lg border border-gray-300 text-sm">
          <option value="all" ${ruleState.match === 'all' ? 'selected' : ''}>all of these</option>
          <option value="any" ${ruleState.match === 'any' ? 'selected' : ''}>any of these</option>
        </select>
      </div>
      <div class="divide-y divide-gray-100">${rows}</div>
      <button type="button" id="aud-rule-add" class="mt-2 text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer">+ Add a condition</button>

      <div id="aud-rule-preview" class="mt-5 px-4 py-3 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-700">Working it out…</div>

      <div class="flex justify-end gap-2 mt-4">
        <button type="button" data-aud-rule-close class="btn-secondary px-4 py-2 text-sm font-bold border rounded-lg cursor-pointer">Cancel</button>
        <button type="button" id="aud-rule-save" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Save segment</button>
      </div>`;

    body.querySelectorAll('[data-rule-field]').forEach((el) => el.addEventListener('change', () => {
      const i = Number(el.getAttribute('data-rule-field'));
      const field = el.value;
      // Changing the field changes which comparisons exist, so the row is rebuilt from the new
      // field's first op rather than keeping one that no longer applies.
      const spec = RULE_FIELDS[field];
      ruleState.conditions[i] = {
        field,
        op: Object.keys(spec.ops)[0],
        ...(spec.value === 'custom' ? { key: (state.customFields[0] || {}).key } : {}),
        value: spec.value === 'days' ? 30
          : spec.value === 'source' ? 'web_form'
          : spec.value === 'form' ? (ruleForms[0] && ruleForms[0].id)
          : spec.value === 'tag' ? (state.segments.find((x) => x.kind !== 'dynamic') || {}).id
          : spec.value === 'domain' ? '' : undefined,
      };
      renderRuleBuilder(); previewRule();
    }));
    body.querySelectorAll('[data-rule-op]').forEach((el) => el.addEventListener('change', () => {
      const i = Number(el.getAttribute('data-rule-op'));
      ruleState.conditions[i].op = el.value;
      // A custom condition changes SHAPE with its comparison — "is empty" has no value box — so the
      // row is repainted rather than left showing an input the rule will ignore.
      if (ruleState.conditions[i].field === 'custom') renderRuleBuilder();
      previewRule();
    }));
    body.querySelectorAll('[data-rule-key]').forEach((el) => el.addEventListener('change', () => {
      ruleState.conditions[Number(el.getAttribute('data-rule-key'))].key = el.value;
      previewRule();
    }));
    body.querySelectorAll('[data-rule-value]').forEach((el) => el.addEventListener('change', () => {
      const i = Number(el.getAttribute('data-rule-value'));
      ruleState.conditions[i].value = el.type === 'number' ? Number(el.value) : el.value;
      previewRule();
    }));
    body.querySelectorAll('[data-rule-remove]').forEach((el) => el.addEventListener('click', () => {
      ruleState.conditions.splice(Number(el.getAttribute('data-rule-remove')), 1);
      renderRuleBuilder(); previewRule();
    }));
    $('aud-rule-match')?.addEventListener('change', (e) => { ruleState.match = e.target.value; previewRule(); });
    $('aud-rule-name')?.addEventListener('input', (e) => { ruleState.name = e.target.value; });
    $('aud-rule-add')?.addEventListener('click', () => {
      ruleState.conditions.push({ field: 'source', op: 'is', value: 'web_form' });
      renderRuleBuilder(); previewRule();
    });
    body.querySelectorAll('[data-aud-rule-close]').forEach((el) => el.addEventListener('click', closeRuleModal));
    $('aud-rule-save')?.addEventListener('click', saveRuleSegment);
  }

  // ⚠️ The preview asks the SERVER, which counts through the same compiler the send uses. A count
  // worked out in the browser would be a second implementation of "who is in this segment", and
  // the one that drifts is the one that emails people.
  async function previewRule() {
    const host = $('aud-rule-preview');
    if (!host) return;
    try {
      const { matches, description } = await api(SEGMENTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', rules: { match: ruleState.match, conditions: ruleState.conditions } }),
      });
      host.className = 'mt-5 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800';
      host.innerHTML = `<p class="font-bold">${Number(matches).toLocaleString()} ${matches === 1 ? 'person matches' : 'people match'} right now.</p>
        <p class="text-[12px] mt-1">${esc(description || '')}</p>
        <p class="text-[11px] text-emerald-700 mt-1">This is worked out again every time — the number will move as your audience does.</p>`;
    } catch (err) {
      // The refusal, verbatim. It names the condition it could not read.
      host.className = 'mt-5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900';
      host.textContent = err.message;
    }
  }

  async function saveRuleSegment() {
    const rules = { match: ruleState.match, conditions: ruleState.conditions };
    try {
      if (ruleState.id) {
        await api(SEGMENTS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'setRules', id: ruleState.id, rules }),
        });
      } else {
        if (!ruleState.name.trim()) { window.showToast('Give the segment a name.'); return; }
        const { segment } = await api(SEGMENTS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', name: ruleState.name.trim(), kind: 'dynamic', rules }),
        });
        if (ruleOnSaved) {
          const done = ruleOnSaved;
          closeRuleModal();
          done(segment);
          return;
        }
      }
      closeRuleModal();
      await loadSegments();
      await loadContacts();
    } catch (err) { window.showToast(err.message); }
  }

  // ── Custom fields ──────────────────────────────────────────────────────────

  const FIELDS_API = '/.netlify/functions/audience-custom-fields';

  async function loadCustomFields() {
    try {
      const { fields } = await api(FIELDS_API);
      state.customFields = fields || [];
    } catch { state.customFields = []; }
    renderCustomFields();
  }

  function renderCustomFields() {
    fillFieldSelect();
    renderHead();
    const host = $('aud-fields');
    if (!host) return;
    if (!state.customFields.length) {
      host.innerHTML = '<p class="text-sm text-gray-400">No custom fields yet. Add one to store your own details — a city, a plan, where you met.</p>';
      return;
    }
    host.innerHTML = state.customFields.map((f) => `
      <span class="inline-flex items-center rounded-full border bg-white border-gray-300" title="Use {{contact.custom.${esc(f.key)}}} in an email">
        <span class="px-3 py-1.5 text-xs font-bold text-gray-700">${esc(f.label)}
          <span class="text-gray-400 font-mono">${esc(f.key)}</span>
        </span>
        <button type="button" data-field-delete="${f.id}" title="Delete field" aria-label="Delete the ${esc(f.label)} field"
          class="aud-x pr-3 pl-1 text-xs text-gray-500 hover:text-red-600 cursor-pointer">&times;</button>
      </span>`).join('');

    host.querySelectorAll('[data-field-delete]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = Number(btn.getAttribute('data-field-delete'));
      const f = state.customFields.find((x) => x.id === id);
      let held = null;
      try { held = (await api(FIELDS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'usage', id }),
      })).contacts; } catch { /* the count is a courtesy, not a gate */ }
      // ⚠️ Says what is NOT deleted. The values stay on the contacts, so re-creating the field with
      // the same name brings them back — which is worth knowing before deciding.
      const ok = await window.confirmModal(
        `Delete the field “${f ? f.label : ''}”?`
        + (held ? ` ${held.toLocaleString()} ${held === 1 ? 'contact holds' : 'contacts hold'} a value for it.` : '')
        + ' The values stay on your contacts and come back if you add the field again — but anything using it, like a segment rule or an email, will stop finding it.',
        { title: 'Delete custom field?', confirmLabel: 'Delete field' });
      if (!ok) return;
      try {
        await api(FIELDS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete', id }),
        });
        await loadCustomFields();
    await loadApiKeys();
      } catch (err) { window.showToast(err.message); }
    }));
  }

  /** Ask for a name and create the field. Returns it, or null if cancelled or refused. */
  async function createCustomField() {
    const label = await window.promptModal('What is this field called?', {
      title: 'New custom field', placeholder: 'City', confirmLabel: 'Add field',
    });
    if (!label) return null;
    try {
      const { field } = await api(FIELDS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', label }),
      });
      // ⚠️ The key is shown once, on creation, because it is the thing they will type inside
      // {{contact.custom.…}} and the one thing they cannot change afterwards.
      window.showToast(`Added. Use {{contact.custom.${field.key}}} in an email.`, { duration: 7000 });
      await loadCustomFields();
      return field;
    } catch (err) { window.showToast(err.message); return null; }
  }

  /** Ask for a name and create the tag. Returns it, or null if cancelled or refused. */
  async function createTag() {
    const name = await window.promptModal('Name this tag', {
      title: 'New tag', placeholder: 'Bought something', confirmLabel: 'Create tag',
    });
    if (!name) return null;
    try {
      const { segment } = await api(SEGMENTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name, kind: 'tag' }),
      });
      await loadSegments();
      return segment;
    } catch (err) { window.showToast(err.message); return null; }
  }

  // ── API keys ───────────────────────────────────────────────────────────────

  const KEYS_API = '/.netlify/functions/api-keys';

  async function loadApiKeys() {
    const host = $('aud-keys');
    if (!host) return;
    try {
      const { keys, needsSetup } = await api(KEYS_API);
      if (needsSetup) { host.innerHTML = '<p class="text-sm text-gray-400">API keys are not set up on this environment yet.</p>'; return; }
      state.apiKeys = keys || [];
    } catch (err) {
      host.innerHTML = `<p class="text-sm text-red-600">${esc(err.message)}</p>`;
      return;
    }
    renderApiKeys();
  }

  function renderApiKeys() {
    const host = $('aud-keys');
    if (!host) return;
    if (!state.apiKeys.length) {
      host.innerHTML = `<p class="text-sm text-gray-400">No keys yet. Create one to add subscribers from your own website, shop or booking system.</p>
        <p class="text-[11px] text-gray-400 mt-1">Base URL: <span class="font-mono">${esc(location.origin)}/api/v1</span> — <a href="${esc(location.origin)}/api/v1" target="_blank" rel="noopener" class="text-emerald-700 hover:underline">see what it accepts</a></p>`;
      return;
    }
    host.innerHTML = state.apiKeys.map((k) => `
      <div class="flex items-center gap-3 px-3 py-2 rounded-xl border ${k.revokedAt ? 'border-gray-200 bg-gray-50' : 'border-gray-200'}">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold ${k.revokedAt ? 'text-gray-400 line-through' : 'text-gray-900'}">${esc(k.name)}</p>
          <p class="text-[11px] text-gray-500 font-mono">${esc(k.keyPrefix)}…</p>
          <p class="text-[11px] text-gray-400">
            ${k.revokedAt ? `Revoked ${esc(fmtDate(k.revokedAt))}`
              : k.lastUsedAt ? `Last used ${esc(fmtDate(k.lastUsedAt))}` : 'Never used'}
          </p>
        </div>
        ${k.revokedAt ? '' : `<button type="button" data-key-revoke="${k.id}"
          class="btn-destructive px-3 py-1.5 text-xs font-bold border rounded-lg cursor-pointer">Revoke</button>`}
      </div>`).join('')
      + `<p class="text-[11px] text-gray-400 mt-1">Base URL: <span class="font-mono">${esc(location.origin)}/api/v1</span></p>`;

    host.querySelectorAll('[data-key-revoke]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = Number(btn.getAttribute('data-key-revoke'));
      const k = state.apiKeys.find((x) => x.id === id);
      const ok = await window.confirmModal(
        `Revoke “${k ? k.name : ''}”? Anything using it stops working immediately, and a key cannot be un-revoked.`,
        { title: 'Revoke this key?', confirmLabel: 'Revoke key' });
      if (!ok) return;
      try {
        await api(KEYS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'revoke', id }),
        });
        await loadApiKeys();
      } catch (err) { window.showToast(err.message); }
    }));
  }

  function renderSegments() {
    // Same data, two rows: a tag IS a manual segment (db/audience-tags.sql), and the split is
    // presentational so forty labels do not bury four sendable audiences.
    renderChips($('aud-segments'), state.segments.filter((s) => s.kind !== 'tag'), true,
      'No segments yet. Create one to target a newsletter at part of your audience.');
    renderChips($('aud-tags'), state.segments.filter((s) => s.kind === 'tag'), false,
      'No tags yet. Tag people to describe them, then build a segment from the tag.');
    // The phone-width segment dropdown mirrors the sidebar's pick.
    const pick = $('aud-segment-pick');
    if (pick) pick.value = state.filters.segmentId || '';
  }

  // Drawn as a vertical list in the left-hand sidebar. Same markup and data attributes for segments
  // and tags, so one click handler serves both.
  function renderChips(host, list, withEveryone, emptyText) {
    if (!host) return;
    const everyone = withEveryone
      ? `<div class="aud-side-row ${!state.filters.segmentId ? 'is-active' : ''}">
          <button type="button" data-segment="" class="flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1.5 text-sm text-left cursor-pointer ${!state.filters.segmentId ? 'font-bold text-gray-900' : 'text-gray-700'}">
            <span class="truncate">Everyone</span>
            <span class="text-xs text-gray-400">${Number(state.total || 0).toLocaleString()}</span>
          </button>
        </div>`
      : '';
    if (!list.length) {
      host.innerHTML = everyone + `<p class="text-xs text-gray-400 px-2 py-1">${esc(emptyText)}</p>`;
      return;
    }
    host.innerHTML = everyone + list.map((s) => {
      const active = String(state.filters.segmentId) === String(s.id);
      const dyn = s.kind === 'dynamic';
      // The rule in words, on hover. A count alone is not checkable — "412" looks equally right
      // whatever the rule says.
      const title = dyn ? ` title="${esc(s.rulesError || s.description || '')}"` : '';
      return `<div class="aud-side-row ${active ? 'is-active' : ''}"${title}>
        <button type="button" data-segment="${s.id}" class="flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1.5 text-sm text-left cursor-pointer ${active ? 'font-bold text-gray-900' : 'text-gray-700'}">
          <span class="truncate">${dyn ? '<span class="text-emerald-700">◆</span> ' : s.kind === 'tag' ? '<span class="text-gray-400">#</span> ' : ''}${esc(s.name)}</span>
          ${s.rulesError
            ? '<span class="text-[11px] font-bold text-red-600 whitespace-nowrap">rules broken</span>'
            : `<span class="text-xs text-gray-400" title="Subscribed">${Number(s.subscribedCount || 0).toLocaleString()}</span>`}
        </button>
        <span class="aud-side-actions flex items-center shrink-0 pr-1">
          ${dyn ? `<button type="button" data-segment-rules="${s.id}" title="Edit the rule" aria-label="Edit the rule for ${esc(s.name)}"
            class="aud-x p-1 text-xs text-gray-500 hover:text-emerald-700 cursor-pointer">edit</button>` : ''}
          <button type="button" data-segment-delete="${s.id}" title="Delete" aria-label="Delete ${esc(s.name)}"
            class="aud-x p-1 text-sm leading-none text-gray-500 hover:text-red-600 cursor-pointer">&times;</button>
        </span>
      </div>`;
    }).join('');
  }

  function fillSegmentSelects() {
    const opts = '<option value="">No segment</option>' + state.segments
      .map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    const add = $('aud-add-segment');
    const imp = $('aud-import-segment');
    const pick = $('aud-segment-pick');
    if (add) add.innerHTML = opts;
    if (pick) {
      pick.innerHTML = '<option value="">Everyone</option>' + state.segments
        .map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
      pick.value = state.filters.segmentId || '';
    }
    if (imp) imp.innerHTML = '<option value="">Add to no segment</option>' + state.segments
      .map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  }

  function renderRows() {
    const tbody = $('aud-rows');
    if (!tbody) return;

    if (!state.contacts.length) {
      if (state.needsSetup) {
        tbody.innerHTML = `<tr><td colspan="${colCount()}" class="p-10 text-center">
          <p class="text-sm font-bold text-gray-900">Audience isn't available yet</p>
          <p class="text-sm text-gray-500 mt-1">We're still switching it on for your account. Nothing is lost — please check back soon, or contact support if this doesn't clear.</p>
        </td></tr>`;
        const pagerEl = $('aud-pager');
        if (pagerEl) pagerEl.innerHTML = '';
        return;
      }
      const filtered = hasFilters();
      tbody.innerHTML = `<tr><td colspan="${colCount()}" class="p-10 text-center">
        <p class="text-sm font-bold text-gray-900">${filtered ? 'No contacts match those filters' : 'No contacts yet'}</p>
        <p class="text-sm text-gray-500 mt-1">${filtered
          ? 'Try clearing the search or loosening a filter.'
          : 'Add someone by hand, import a CSV, or put your sign-up form on your website.'}</p>
      </td></tr>`;
      const pager = $('aud-pager');
      if (pager) pager.innerHTML = '';
      return;
    }

    const rows = arrangeRows();
    const info = window.ListPager.page(rows, state.page, PAGE_SIZE);
    state.page = info.page;

    // Group headers carry the group's size across ALL loaded rows, not just this page — "Imported
    // (3)" on page two of a 400-person group would be a wrong number, not a page count.
    const groupSize = new Map();
    if (state.groupBy) rows.forEach((r) => groupSize.set(r.groupKey, (groupSize.get(r.groupKey) || 0) + 1));
    let lastGroup = null;

    tbody.innerHTML = info.items.map(({ c, groupKey, groupLabel }) => {
      let head = '';
      if (state.groupBy && groupKey !== lastGroup) {
        lastGroup = groupKey;
        head = `<tr class="aud-group-row"><td colspan="${colCount()}" class="px-4 py-2 text-xs font-bold text-gray-700 uppercase tracking-wide">
          ${esc(groupLabel)} <span class="text-gray-400 font-semibold">· ${Number(groupSize.get(groupKey) || 0).toLocaleString()}</span></td></tr>`;
      }
      const name = [c.firstName, c.lastName].filter(Boolean).join(' ');
      // The whole row opens the contact; the name stays a real button so the keyboard can too.
      return head + `<tr class="hover:bg-gray-50 cursor-pointer" data-open="${c.id}">
        <td class="px-4 py-3 cursor-default" data-no-open><input type="checkbox" data-select="${c.id}" data-email="${esc(c.email)}" ${state.selected.has(c.id) ? 'checked' : ''}
          aria-label="Select ${esc(name || c.email)}" class="rounded border-gray-300 text-emerald-700 focus:ring-emerald-700 cursor-pointer"></td>
        <td class="px-4 py-3">
          <button type="button" data-open="${c.id}" class="text-left font-bold text-gray-900 hover:text-emerald-700 cursor-pointer">${esc(name || c.email)}</button>
          ${name ? `<p class="text-xs text-gray-500">${esc(c.email)}</p>` : ''}
          ${c.company ? `<p class="text-xs text-gray-400">${esc(c.company)}</p>` : ''}
        </td>
        ${visibleColumns().map((col) => `<td class="px-4 py-3 ${col.cls || ''}">${col.cell(c)}</td>`).join('')}
      </tr>`;
    }).join('');

    renderSortMarks();
    const all = $('aud-select-all');
    if (all) all.checked = info.items.length > 0 && info.items.every(({ c }) => state.selected.has(c.id));
    const pager = $('aud-pager');
    if (pager) pager.innerHTML = window.ListPager.controlsHtml(info, { attr: 'data-aud-page', noun: 'contacts' });
  }

  // ── Sort & group ─────────────────────────────────────────────────────────
  // Both work on the loaded rows. With a capped list that is the most recent 2,000 — the truncation
  // banner already says so, and narrowing with a filter (server-side) is how to reach the rest.

  const STATUS_ORDER = ['subscribed', 'pending', 'not_opted_in', 'unsubscribed', 'bounced', 'complained', 'suppressed'];

  function contactName(c) {
    return [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email || '';
  }

  /** Tags on a contact, by name — manual segments are left out (a tag column, not a segment one). */
  function contactTags(c) {
    const byId = new Map(state.segments.map((s) => [s.id, s]));
    return (c.segmentIds || []).map((id) => byId.get(id)).filter((s) => s && s.kind === 'tag');
  }

  function contactSegments(c) {
    const byId = new Map(state.segments.map((s) => [s.id, s]));
    return (c.segmentIds || []).map((id) => byId.get(id)).filter((s) => s && s.kind !== 'tag');
  }

  /** Every segment a contact is in, rule-based ones included — what the Segments column shows. */
  function contactAllSegments(c) {
    const ids = new Set([...(c.segmentIds || []), ...(c.ruleSegmentIds || [])]);
    return state.segments.filter((s) => s.kind !== 'tag' && ids.has(s.id));
  }

  const SORTERS = {
    name: (c) => contactName(c).toLowerCase(),
    status: (c) => STATUS_ORDER.indexOf(statusKey(c)),
    source: (c) => sourceLabel(c.source).toLowerCase(),
    company: (c) => (c.company || '\uffff').toLowerCase(),
    lastSent: (c) => (c.lastSentAt ? new Date(c.lastSentAt).getTime() : 0),
    lastOpened: (c) => (c.lastOpenedAt ? new Date(c.lastOpenedAt).getTime() : 0),
    // Open RATE, so one open from one email outranks one open from twenty.
    opens: (c) => (c.sends ? c.opens / c.sends : -1),
    added: (c) => new Date(c.createdAt).getTime() || 0,
  };
  const sorterFor = (key) => SORTERS[key]
    || (key.startsWith('custom:') ? (c) => String((c.customFields || {})[key.slice(7)] || '\uffff').toLowerCase() : SORTERS.added);
  // Dates and engagement start biggest-first; text starts A→Z.
  const DESC_FIRST = new Set(['added', 'lastSent', 'lastOpened', 'opens']);

  // ── Columns ────────────────────────────────────────────────────────────────
  // Which columns show is a per-browser choice (Columns ▾), remembered in localStorage — a viewing
  // preference, so losing it just means the defaults come back.
  const COLUMNS_PREF_KEY = 'bms.audience.columns.v2';
  // Choices saved before the Segments column existed, when Tags was on by default. Carried over once
  // by loadColumnPref with Segments on and Tags off; everything else stays as it was chosen.
  const OLD_COLUMNS_PREF_KEY = 'bms.audience.columns';
  const DEFAULT_COLUMNS = ['status', 'source', 'segments', 'lastSent', 'added'];
  const muted = (t) => `<span class="text-gray-300">${t}</span>`;

  // Up to three names, then "+2" with the rest on hover. ◆ marks a rule-based segment, as in the sidebar.
  function labelChips(list, cls) {
    if (!list.length) {
      return state.segmentsFailed || state.segmentsUnavailable
        ? '<span class="text-xs text-gray-400 whitespace-nowrap">Couldn\'t load</span>' : muted('—');
    }
    const rest = list.slice(3);
    return `<div class="flex flex-wrap gap-1">${list.slice(0, 3).map((s) => `<span class="inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-full ${cls} whitespace-nowrap">${s.kind === 'dynamic' ? '◆ ' : ''}${esc(s.name)}</span>`).join('')}${rest.length ? `<span class="text-[11px] text-gray-400" title="${esc(rest.map((s) => s.name).join(', '))}">+${rest.length}</span>` : ''}</div>`;
  }

  function columnDefs() {
    return [
      { key: 'status', label: 'Status', sort: 'status', cell: (c) => {
        const st = statusOf(c);
        return `<span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border whitespace-nowrap ${st.cls}">${esc(st.label)}</span>`;
      } },
      { key: 'source', label: 'Source', sort: 'source', cls: 'text-gray-600 whitespace-nowrap', cell: (c) => esc(sourceLabel(c.source)) },
      { key: 'segments', label: 'Segments', cell: (c) => labelChips(contactAllSegments(c), 'bg-emerald-50 text-emerald-700') },
      { key: 'tags', label: 'Tags', cell: (c) => labelChips(contactTags(c), 'bg-gray-100 text-gray-600') },
      { key: 'company', label: 'Company', sort: 'company', cls: 'text-gray-600', cell: (c) => (c.company ? esc(c.company) : muted('—')) },
      { key: 'phone', label: 'Phone', cls: 'text-gray-600 whitespace-nowrap', cell: (c) => (c.phone ? esc(c.phone) : muted('—')) },
      { key: 'lastSent', label: 'Last emailed', sort: 'lastSent', cls: 'text-gray-500 whitespace-nowrap', cell: (c) => (c.lastSentAt ? esc(fmtDate(c.lastSentAt)) : muted('Never')) },
      { key: 'lastOpened', label: 'Last opened', sort: 'lastOpened', cls: 'text-gray-500 whitespace-nowrap', cell: (c) => (state.engagementUnavailable ? muted('—') : c.lastOpenedAt ? esc(fmtDate(c.lastOpenedAt)) : muted(c.sends ? 'Not yet' : '—')) },
      // "2 of 5" rather than a percentage: 100% of one email and 100% of forty are not the same reader.
      { key: 'opens', label: 'Opens', sort: 'opens', cls: 'text-gray-500 whitespace-nowrap', cell: (c) => (state.engagementUnavailable || !c.sends ? muted('—') : `${Number(c.opens || 0).toLocaleString()} of ${Number(c.sends).toLocaleString()}`) },
      { key: 'added', label: 'Added', sort: 'added', cls: 'text-gray-500 whitespace-nowrap', cell: (c) => esc(fmtDate(c.createdAt)) },
      ...state.customFields.map((f) => ({
        key: `custom:${f.key}`, label: f.label, sort: `custom:${f.key}`, cls: 'text-gray-600',
        cell: (c) => { const v = (c.customFields || {})[f.key]; return v ? esc(v) : muted('—'); },
      })),
    ];
  }

  function loadColumnPref() {
    try {
      const list = JSON.parse(localStorage.getItem(COLUMNS_PREF_KEY) || 'null');
      if (Array.isArray(list)) return list;
      const old = JSON.parse(localStorage.getItem(OLD_COLUMNS_PREF_KEY) || 'null');
      if (Array.isArray(old)) return [...old.filter((k) => k !== 'tags' && k !== 'segments'), 'segments'];
    } catch { /* fall through to the defaults */ }
    return DEFAULT_COLUMNS.slice();
  }

  function visibleColumns() {
    const want = new Set(state.columns);
    return columnDefs().filter((c) => want.has(c.key));
  }

  // Checkbox + Contact + the chosen columns.
  function colCount() { return visibleColumns().length + 2; }

  function renderHead() {
    const head = $('aud-head');
    if (!head) return;
    const th = (label, sort) => sort
      ? `<th class="aud-sort px-4 py-3 text-left text-xs font-bold text-gray-500 uppercase tracking-wide whitespace-nowrap" data-sort="${esc(sort)}" tabindex="0">${esc(label)} <span data-sort-mark></span></th>`
      : `<th class="px-4 py-3 text-left text-xs font-bold text-gray-500 uppercase tracking-wide whitespace-nowrap">${esc(label)}</th>`;
    head.innerHTML = `<tr>
      <th class="px-4 py-3 w-10"><input type="checkbox" id="aud-select-all" aria-label="Select all on this page" class="rounded border-gray-300 text-emerald-700 focus:ring-emerald-700 cursor-pointer"></th>
      ${th('Contact', 'name')}
      ${visibleColumns().map((c) => th(c.label, c.sort)).join('')}
    </tr>`;
  }

  function renderColumnsMenu() {
    const menu = $('aud-columns-menu');
    if (!menu) return;
    const on = new Set(state.columns);
    menu.innerHTML = `<p class="text-[11px] font-bold text-gray-500 uppercase tracking-wide mb-1">Show columns</p>`
      + columnDefs().map((c) => `<label class="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
          <input type="checkbox" data-col="${esc(c.key)}" ${on.has(c.key) ? 'checked' : ''} class="rounded border-gray-300 text-emerald-700 focus:ring-emerald-700">
          <span class="truncate">${esc(c.label)}</span></label>`).join('')
      + `<button type="button" data-col-reset class="mt-1 text-xs font-bold text-gray-600 hover:text-gray-900 cursor-pointer">Reset to default</button>`;
  }

  function setColumns(list) {
    state.columns = list;
    try { localStorage.setItem(COLUMNS_PREF_KEY, JSON.stringify(list)); } catch { /* per-browser nicety only */ }
    renderHead();
    renderRows();
  }

  // One contact can sit under several tags, so grouping by tag can list a person more than once.
  function groupKeysFor(c) {
    switch (state.groupBy) {
      case 'status': return [[String(STATUS_ORDER.indexOf(statusKey(c))).padStart(2, '0'), statusOf(c).label]];
      case 'source': return [[sourceLabel(c.source), c.source ? sourceLabel(c.source) : 'Unknown']];
      case 'company': {
        const v = (c.company || '').trim();
        return [[v ? `0${v.toLowerCase()}` : '1', v || 'No company']];
      }
      case 'domain': {
        const d = String(c.email || '').split('@')[1] || '';
        return [[d ? `0${d.toLowerCase()}` : '1', d || 'Unknown']];
      }
      case 'month': {
        const d = new Date(c.createdAt);
        if (Number.isNaN(d.getTime())) return [['0', 'Unknown']];
        // Newest month first: invert the key so an ascending sort puts it at the top.
        const ym = d.getFullYear() * 12 + d.getMonth();
        return [[String(999999 - ym).padStart(6, '0'), d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })]];
      }
      case 'tag': {
        const tags = contactTags(c);
        return tags.length ? tags.map((t) => [`0${t.name.toLowerCase()}`, t.name]) : [['1', 'No tag']];
      }
      default: return [['', '']];
    }
  }

  function arrangeRows() {
    const get = sorterFor(state.sort.key);
    const dir = state.sort.dir === 'asc' ? 1 : -1;
    const rows = [];
    state.contacts.forEach((c) => groupKeysFor(c).forEach(([groupKey, groupLabel]) => rows.push({ c, groupKey, groupLabel })));
    rows.sort((a, b) => {
      if (a.groupKey !== b.groupKey) return a.groupKey < b.groupKey ? -1 : 1;
      const x = get(a.c), y = get(b.c);
      return x < y ? -dir : x > y ? dir : 0;
    });
    return rows;
  }

  function renderSortMarks() {
    document.querySelectorAll('[data-sort]').forEach((th) => {
      const mark = th.querySelector('[data-sort-mark]');
      const on = th.getAttribute('data-sort') === state.sort.key;
      th.setAttribute('aria-sort', on ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      if (mark) mark.textContent = on ? (state.sort.dir === 'asc' ? '↑' : '↓') : '';
    });
  }

  // ── Filter state (summary line, Clear, the More filters badge) ─────────────
  function renderFilterState() {
    const f = state.filters;
    const extra = [f.from, f.to, f.field, f.engagement].filter(Boolean).length;
    const badge = $('aud-more-count');
    if (badge) {
      badge.textContent = extra ? `(${extra})` : '';
      badge.classList.toggle('hidden', !extra);
    }
    const clear = $('aud-clear-filters');
    if (hasFilters()) show(clear, 'inline'); else hide(clear);
    const save = $('aud-save-segment');
    if (hasFilters()) show(save, 'inline'); else hide(save);

    const summary = $('aud-result-summary');
    if (!summary) return;
    const seg = f.segmentId ? state.segments.find((s) => String(s.id) === String(f.segmentId)) : null;
    const n = state.contacts.length;
    const shown = `${n.toLocaleString()}${state.truncated ? '+' : ''} ${n === 1 ? 'contact' : 'contacts'}`;
    summary.textContent = seg
      ? `${shown} in “${seg.name}”${hasFilters() && Object.keys(f).some((k) => k !== 'segmentId' && f[k]) ? ', filtered' : ''}`
      : hasFilters() ? `${shown} match your filters` : `${shown}`;
  }

  function fillSourceSelect() {
    const sel = $('aud-source');
    if (!sel) return;
    const inUse = [...Object.keys(SOURCE_LABEL), ...state.sources.filter((v) => !SOURCE_LABEL[v]).sort()];
    if (state.filters.source && !inUse.includes(state.filters.source)) inUse.push(state.filters.source);
    sel.innerHTML = optionsHtml([['', 'Any source'], ...inUse.map((v) => [v, sourceLabel(v)])], state.filters.source);
  }

  function fillFieldSelect() {
    const sel = $('aud-field');
    if (!sel) return;
    sel.innerHTML = '<option value="">Any</option>' + state.customFields
      .map((f) => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join('');
    // A field deleted since it was picked is no longer a filter.
    if (state.filters.field && !state.customFields.some((f) => f.key === state.filters.field)) state.filters.field = '';
    sel.value = state.filters.field;
    const val = $('aud-field-value');
    if (val) val.disabled = !state.filters.field;
  }

  function renderBulk() {
    const bar = $('aud-bulk');
    const count = $('aud-bulk-count');
    if (!bar) return;
    if (count) count.textContent = String(state.selected.size);
    if (state.selected.size) show(bar, 'flex'); else hide(bar);
  }

  // ── Contact detail ─────────────────────────────────────────────────────────

  async function openDetail(id) {
    const panel = $('aud-detail');
    const body = $('aud-detail-body');
    const title = $('aud-detail-title');
    if (!panel || !body) return;
    show(panel, 'block');
    body.innerHTML = '<p class="text-sm text-gray-500">Loading…</p>';

    try {
      const { contact, segments, timeline, newsletters, newslettersUnavailable } = await api(`${CONTACTS_API}?id=${encodeURIComponent(id)}`);
      // Held for the edit form, which is opened and saved by the panel's one delegated listener.
      state.detailId = contact.id;
      state.detail = { contact, segmentIds: (segments || []).map((s) => s.id) };
      state.editing = false;
      const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ') || contact.email;
      if (title) title.textContent = name;
      const st = statusOf(contact);

      // A pause is not a status — the contact is still subscribed — so it sits beside the badge
      // rather than replacing it. Without this a tenant sees "Subscribed" next to somebody the
      // send worker is correctly skipping, and reports it as a bug.
      const paused = contact.pausedUntil && new Date(contact.pausedUntil) > new Date()
        ? `<span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border bg-amber-100 text-amber-800 border-amber-200 ml-1">Paused until ${esc(fmtDate(contact.pausedUntil))}</span>`
        : '';
      const capped = contact.emailFrequency === 'monthly'
        ? '<span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border bg-sky-100 text-sky-800 border-sky-200 ml-1">Monthly at most</span>'
        : '';

      body.innerHTML = `
        <div>
          <div class="flex items-start justify-between gap-3">
            <div><span class="inline-flex px-2 py-0.5 text-[11px] font-bold rounded-full border ${st.cls}">${esc(st.label)}</span>${paused}${capped}</div>
            <button type="button" id="aud-edit" class="btn-secondary shrink-0 px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Edit</button>
          </div>
          <p class="text-sm text-gray-900 font-bold mt-3">${esc(contact.email)}</p>
          ${contact.company ? `<p class="text-sm text-gray-500">${esc(contact.company)}</p>` : ''}
          ${contact.phone ? `<p class="text-sm text-gray-500">${esc(contact.phone)}</p>` : ''}
        </div>

        <div id="aud-client"></div>

        <div class="grid grid-cols-2 gap-3 text-sm">
          <div><p class="text-xs font-bold text-gray-500 uppercase">Source</p><p class="text-gray-800">${esc(sourceLabel(contact.source))}</p></div>
          <div><p class="text-xs font-bold text-gray-500 uppercase">Added</p><p class="text-gray-800">${esc(fmtDate(contact.createdAt))}</p></div>
          <div><p class="text-xs font-bold text-gray-500 uppercase">Confirmed</p><p class="text-gray-800">${esc(fmtDate(contact.confirmedAt))}</p></div>
          <div><p class="text-xs font-bold text-gray-500 uppercase">Last emailed</p><p class="text-gray-800">${esc(fmtDate(contact.lastSentAt))}</p></div>
          <div><p class="text-xs font-bold text-gray-500 uppercase">Email frequency</p><p class="text-gray-800">${esc(FREQUENCY_LABEL[contact.emailFrequency] || '—')}</p></div>
          <div><p class="text-xs font-bold text-gray-500 uppercase">Timezone</p><p class="text-gray-800 break-words">${esc(contact.timezone || 'Not known')}</p></div>
        </div>

        ${state.customFields.length ? `
        <div>
          <p class="text-xs font-bold text-gray-500 uppercase mb-2">Your fields</p>
          <dl class="space-y-1.5 text-sm">
            ${state.customFields.map((f) => {
              const v = (contact.customFields || {})[f.key];
              return `<div class="flex gap-2"><dt class="text-gray-500 w-28 shrink-0 truncate" title="${esc(f.label)}">${esc(f.label)}</dt>
                <dd class="min-w-0 break-words ${v ? 'text-gray-800' : 'text-gray-400'}">${esc(v || '—')}</dd></div>`;
            }).join('')}
          </dl>
        </div>` : ''}

        <div>
          <p class="text-xs font-bold text-gray-500 uppercase mb-2">Segments and tags</p>
          <div class="flex flex-wrap gap-1.5">
            ${(segments || []).length
              ? segments.map((s) => `<span class="px-2.5 py-1 text-xs font-bold rounded-full bg-gray-100 text-gray-700">${esc(s.name)}</span>`).join('')
              : '<p class="text-sm text-gray-400">No segments or tags.</p>'}
          </div>
        </div>

        <div>
          <!-- What we actually sent them. The counts on the Email Marketing Assistant's Overview and the
               Results line on an issue are both AGGREGATES; this is the only per-person view of who
               got what, and "Last emailed" above is the single date it replaces. -->
          <p class="text-xs font-bold text-gray-500 uppercase mb-2">Emails</p>
          ${renderSendHistory(newsletters, newslettersUnavailable)}
        </div>

        <div>
          <!-- The consent timeline is the answer to "why is this person on my list?", and it is the
               only place that answer exists — the contact row gets overwritten, these events do not. -->
          <p class="text-xs font-bold text-gray-500 uppercase mb-2">Consent history</p>
          <ol class="space-y-3">
            ${(timeline || []).map((t) => `
              <li class="text-sm">
                <p class="font-bold text-gray-800">${esc(t.channel === 'email_change' ? 'Email address changed' : EVENT_LABEL[t.event] || t.event)}</p>
                <p class="text-xs text-gray-500">${esc(fmtDateTime(t.createdAt))}${t.channel && t.channel !== 'email_change' ? ` · ${esc(t.channel)}` : ''}</p>
                ${t.sourceUrl ? `<p class="text-xs text-gray-400 truncate">${esc(t.sourceUrl)}</p>` : ''}
                ${t.evidence ? `<p class="text-xs text-gray-500 mt-0.5">${esc(t.evidence)}</p>` : ''}
              </li>`).join('') || '<li class="text-sm text-gray-400">No recorded events.</li>'}
          </ol>
        </div>

        <div class="pt-4 border-t border-gray-100 flex flex-wrap gap-2">
          ${contact.status === 'subscribed'
            ? `<button type="button" data-aud-unsub="${esc(contact.email)}" class="btn-destructive px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Unsubscribe</button>`
            : contact.status === 'pending' || contact.status === 'unsubscribed'
              ? `<button type="button" data-aud-resub="${esc(contact.email)}" class="btn-secondary px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Mark as subscribed</button>`
              : ''}
          <div class="flex-1"></div>
          <button type="button" data-aud-delete="${contact.id}" class="btn-destructive px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Remove</button>
        </div>`;
      // Their client, or "Make a client" (client-link.js). The tag it adds or removes shows in the list too.
      window.ClientLink?.mount($('aud-client'), contact.id, async () => { await openDetail(contact.id); await loadSegments(); await loadContacts(); });
    } catch (err) {
      body.innerHTML = `<p class="text-sm text-red-600">${esc(err.message)}</p>`;
    }
  }

  // ── Edit a contact ─────────────────────────────────────────────────────────
  // Replaces the panel's contents until saved or cancelled. Status and email frequency go through the
  // same writers as everywhere else, so each change is recorded in the consent history.

  const EDIT_FIELDS = [
    { key: 'firstName', label: 'First name', half: true },
    { key: 'lastName', label: 'Last name', half: true },
    { key: 'email', label: 'Email', type: 'email' },
    { key: 'company', label: 'Company' },
    { key: 'phone', label: 'Phone', type: 'tel' },
  ];

  const EDIT_INPUT_CLS = 'w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm';
  const RESUBSCRIBE_WARNING = 'Mark this person as subscribed? Only do this if they have asked to hear from you again — it is recorded against your account.';

  const editInput = (id, attr, label, value, type = 'text') => `
      <label for="${id}" class="block text-xs font-bold text-gray-700 mb-1">${esc(label)}</label>
      <input type="${type}" id="${id}" ${attr} value="${esc(value || '')}" autocomplete="off" class="${EDIT_INPUT_CLS}">`;
  const editSelect = (id, label, options, value, hint) => `
      <div><label for="${id}" class="block text-xs font-bold text-gray-700 mb-1">${esc(label)}</label>
      <select id="${id}" data-last="${esc(value)}" class="${EDIT_INPUT_CLS} bg-white cursor-pointer">${optionsHtml(options, value)}</select>
      ${hint ? `<p class="text-xs text-gray-500 mt-1">${esc(hint)}</p>` : ''}</div>`;
  const editCustom = (f, value) => `<div>${editInput(`aud-edit-custom-${f.id}`, `data-custom-key="${esc(f.key)}"`, f.label, value)}</div>`;
  const editTick = (s, on) => `
          <label class="flex items-center gap-2 py-1 text-sm text-gray-700 cursor-pointer">
            <input type="checkbox" data-edit-segment="${s.id}" ${on ? 'checked' : ''}
              class="rounded border-gray-300 text-emerald-700 focus:ring-emerald-700">${esc(s.name)}</label>`;

  /** How often they are emailed now. A pause outranks the frequency underneath it. */
  function emailChoice(c) {
    return c.emailChoice || (c.pausedUntil && new Date(c.pausedUntil) > new Date() ? 'paused' : c.emailFrequency || 'all');
  }

  function sourceField(c) {
    const added = c.addedVia || c.source;
    return editSelect('aud-edit-source', 'Source', [...sourceOptions([...new Set([added, 'manual', 'web_form'])], c.source), NEW_SOURCE_OPTION], c.source,
      c.source !== added ? `Originally recorded as: ${sourceLabel(added)}.` : '');
  }

  function statusField(c) {
    if (!['subscribed', 'pending', 'unsubscribed'].includes(c.status)) {
      return `<div><p class="text-xs font-bold text-gray-700 mb-1">Status</p>
        <p class="text-sm text-gray-800">${esc(statusOf(c).label)}</p>
        <p class="text-xs text-gray-500 mt-1">Set automatically, so it cannot be changed here.</p></div>`;
    }
    const options = [['subscribed', 'Subscribed'], ['unsubscribed', 'Unsubscribed']];
    if (c.status === 'pending') options.unshift(['pending', statusOf(c).label]);
    return editSelect('aud-edit-status', 'Status', options, c.status);
  }

  function frequencyField(c) {
    const now = emailChoice(c);
    const options = [['all', FREQUENCY_LABEL.all], ['monthly', FREQUENCY_LABEL.monthly], ['pause_30', 'Pause for 30 days'], ['pause_90', 'Pause for 3 months']];
    if (now === 'paused') options.unshift(['paused', `Paused until ${fmtDate(c.pausedUntil)}`]);
    return editSelect('aud-edit-emails', 'Email frequency', options, now,
      now === 'all' ? '' : 'They may have chosen this themselves. Only email them more often if they have asked you to.');
  }

  function timezoneField(c) {
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* older browser: only the saved one is offered */ }
    if (c.timezone && !zones.includes(c.timezone)) zones = [c.timezone, ...zones];
    return editSelect('aud-edit-timezone', 'Timezone', [['', 'Not known'], ...zones.map((z) => [z, z.replace(/_/g, ' ')])], c.timezone || '',
      'Used when an email is set to arrive at each person’s local time.');
  }

  function renderEditForm() {
    const body = $('aud-detail-body');
    if (!body || !state.detail) return;
    const { contact, segmentIds } = state.detail;
    state.editing = true;
    // Rule-based segments choose their own members, so they are never offered here.
    const ticks = (list) => list.map((s) => editTick(s, segmentIds.includes(s.id))).join('');
    const segments = state.segments.filter((s) => s.kind === 'manual');
    const add = (id, label) => `<button type="button" id="${id}" class="text-xs font-bold text-emerald-700 hover:underline cursor-pointer">${label}</button>`;

    body.innerHTML = `
      <form id="aud-edit-form" class="space-y-4" novalidate>
        <div class="grid grid-cols-2 gap-3">
          ${EDIT_FIELDS.map((f) => `<div class="${f.half ? '' : 'col-span-2'}">${editInput(`aud-edit-${f.key}`, `data-edit-field="${f.key}"`, f.label, contact[f.key], f.type)}
            ${f.key === 'email' ? `<p class="text-xs text-gray-500 mt-1">Only change this to an address they have agreed to be emailed at. Their history, segments and tags move with them.${statusKey(contact) === 'pending' ? ' The confirmation link we sent to the old address will stop working, and no new one is sent. If they have told you they want your emails, set Status to Subscribed below.' : ''}</p>` : ''}</div>`).join('')}
        </div>
        ${sourceField(contact)}
        ${statusField(contact)}
        ${frequencyField(contact)}
        ${timezoneField(contact)}
        <div id="aud-edit-customs" class="space-y-4">${state.customFields.map((f) => editCustom(f, (contact.customFields || {})[f.key])).join('')}</div>
        ${add('aud-edit-new-field', '+ New custom field')}
        ${segments.length ? `<fieldset><legend class="text-xs font-bold text-gray-700 mb-1">Segments</legend><div class="space-y-1">${ticks(segments)}</div></fieldset>` : ''}
        <fieldset>
          <legend class="text-xs font-bold text-gray-700 mb-1">Tags</legend>
          <div id="aud-edit-tags" class="space-y-1">${ticks(state.segments.filter((s) => s.kind === 'tag'))}</div>
          ${add('aud-edit-new-tag', '+ New tag')}
        </fieldset>
        <p id="aud-edit-error" role="alert" class="text-sm text-red-600"></p>
        <div class="flex justify-end gap-2 pt-4 border-t border-gray-100">
          <button type="button" id="aud-edit-cancel" class="btn-secondary px-4 py-2 text-sm font-bold border rounded-lg cursor-pointer">Cancel</button>
          <button type="submit" id="aud-edit-save" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg cursor-pointer">Save changes</button>
        </div>
      </form>`;
    body.scrollTop = 0;
    $('aud-edit-firstName')?.focus();
  }

  /** What the form changes, and nothing else: an untouched field is never sent. */
  function editChanges() {
    const { contact, segmentIds } = state.detail;
    const body = $('aud-detail-body');
    const patch = {};
    body.querySelectorAll('[data-edit-field]').forEach((el) => {
      const key = el.getAttribute('data-edit-field');
      if (el.value.trim() !== (contact[key] || '')) patch[key] = el.value.trim();
    });
    // Blank IS a value here: it means "clear this field", which the server handles as a removal.
    const custom = {};
    body.querySelectorAll('[data-custom-key]').forEach((el) => {
      const key = el.getAttribute('data-custom-key');
      if (el.value.trim() !== ((contact.customFields || {})[key] || '')) custom[key] = el.value.trim();
    });
    if (Object.keys(custom).length) patch.custom = custom;
    const source = $('aud-edit-source').value;
    if (source !== contact.source) patch.source = source;
    const timezone = $('aud-edit-timezone').value;
    if (timezone !== (contact.timezone || '')) patch.timezone = timezone;
    const emails = $('aud-edit-emails').value;
    if (emails !== emailChoice(contact)) patch.emails = emails;
    const picked = $('aud-edit-status')?.value;
    const status = picked && picked !== contact.status ? picked : null;
    const segments = [...body.querySelectorAll('[data-edit-segment]')]
      .map((el) => ({ id: Number(el.getAttribute('data-edit-segment')), on: el.checked }))
      .filter((s) => s.on !== segmentIds.includes(s.id));
    return { patch, status, segments, any: Object.keys(patch).length > 0 || !!status || segments.length > 0 };
  }

  /** True when it is fine to leave the form: nothing changed, or they said to discard it. */
  async function canLeaveEdit() {
    if (!state.editing || !$('aud-edit-form') || !editChanges().any) return true;
    return window.confirmModal('Your changes to this contact have not been saved.',
      { title: 'Discard changes?', confirmLabel: 'Discard changes', cancelLabel: 'Keep editing' });
  }

  async function saveEdit() {
    const id = state.detailId;
    const { patch, status, segments, any } = editChanges();
    if (!any) { await openDetail(id); return; }
    const error = $('aud-edit-error');
    const save = $('aud-edit-save');
    if (save.disabled) return;
    if (error) error.textContent = '';
    if (patch.email === '') { error.textContent = 'Enter an email address.'; $('aud-edit-email')?.focus(); return; }
    const post = (payload) => api(CONTACTS_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    save.disabled = true;
    if (status === 'subscribed' && !(await window.confirmModal(RESUBSCRIBE_WARNING,
      { title: 'Mark as subscribed?', confirmLabel: 'Mark as subscribed', tone: 'primary' }))) {
      save.disabled = false;
      return;
    }
    save.textContent = 'Saving…';
    try {
      if (Object.keys(patch).length) {
        await post({ action: 'update', id, ...patch });
        // Kept in step, so if a tag below fails, trying again sends only what is left.
        const { custom, emails, ...fields } = patch;
        Object.assign(state.detail.contact, fields);
        if (emails) state.detail.contact.emailChoice = emails;
        state.detail.contact.customFields = { ...state.detail.contact.customFields, ...custom };
      }
      // Before the tags: a tag can start emails, and somebody being unsubscribed must not get them.
      if (status) {
        const res = await post({ action: 'status', emails: [state.detail.contact.email], status });
        if (res.blocked) throw new Error(REMOVED_OPT_OUT);
        state.detail.contact.status = status;
      }
      for (const s of segments) {
        await post({ action: 'segment', segmentId: s.id, contactIds: [id], remove: !s.on });
        state.detail.segmentIds = s.on ? [...state.detail.segmentIds, s.id] : state.detail.segmentIds.filter((x) => x !== s.id);
      }
    } catch (err) {
      if (error) error.textContent = err.message;
      save.disabled = false;
      save.textContent = 'Save changes';
      return;
    }
    window.showToast('Contact saved.');
    await openDetail(id);
    await loadContacts();
    await loadSegments();
  }

  /**
   * One line per issue this address was on the ledger for — including the ones deliberately NOT
   * sent, which is the half a tenant cannot get anywhere else. "Why didn't Jane get the November
   * issue?" has an answer here (she was unconfirmed, or paused, or her domain is suppressed) and
   * nowhere else in the product.
   *
   * ⚠️ Engagement is reported ONLY when the issue could measure it. `engagementTracked` is false
   * for anything sent through a connected mailbox — no pixel, no rewritten links — and printing
   * "Not opened" there would be our instrumentation dressed up as the reader's behaviour. Same rule
   * as the Results panel in the Email Studio (newsletter.js renderStats).
   */
  function renderSendHistory(rows, unavailable) {
    // ⚠️ Kept apart from "nothing sent yet", the same way the KPI cards keep an error from a zero.
    // An environment that has not run the newsletter schema knows nothing about this contact's
    // history, and reporting that as "we have never emailed them" is a confident falsehood about
    // the one thing this section exists to answer.
    if (unavailable) {
      return '<p class="text-sm text-gray-400">Email history isn\'t available on this environment yet.</p>';
    }
    if (!Array.isArray(rows) || !rows.length) {
      return '<p class="text-sm text-gray-400">No newsletters sent to them yet.</p>';
    }

    return `<ol class="space-y-3">${rows.map((r) => {
      const st = SEND_STATUS[r.status] || { label: r.status, cls: 'bg-gray-100 text-gray-600 border-gray-200' };
      // ⚠️ Never dueAt: a queued row carries its due date in the detail line below, and
      // reading it here printed the same timestamp twice.
      const when = r.sentAt || r.createdAt;

      // Each branch says the one thing that is true of it. A skipped row without its reason is the
      // shape of a silent bug, which is why the ledger stores skip_reason at all.
      let detail;
      if (r.status === 'skipped') {
        detail = r.skipLabel || 'Not sent';
      } else if (r.status === 'failed') {
        detail = r.error ? `Could not be sent — ${r.error}` : 'Could not be sent.';
      } else if (r.status === 'queued') {
        detail = r.dueAt ? `Due ${fmtDateTime(r.dueAt)}` : 'Waiting to go out';
      } else if (!r.engagementTracked) {
        detail = 'Opens and clicks were not measurable on this send.';
      } else if (r.openedAt) {
        const opens = Number(r.openCount || 0) > 1 ? ` (${Number(r.openCount).toLocaleString()} times)` : '';
        const clicks = r.clickedAt
          ? ` · Clicked ${fmtDateTime(r.clickedAt)}${Number(r.clickCount || 0) > 1 ? ` (${Number(r.clickCount).toLocaleString()} times)` : ''}`
          : '';
        detail = `Opened ${fmtDateTime(r.openedAt)}${opens}${clicks}`;
      } else {
        detail = 'Not opened';
      }

      // Which subject line they were sent is already resolved server-side; the chip says which arm
      // of the test that was, so two people with different subjects are not a mystery.
      const variant = r.variant ? `<span class="text-[10px] font-bold text-gray-400 shrink-0">Subject ${esc(r.variant)}</span>` : '';

      return `<li class="text-sm">
        <div class="flex items-start justify-between gap-2">
          <p class="font-bold text-gray-800 min-w-0 break-words">${esc(r.subject)}</p>
          <span class="inline-flex shrink-0 px-2 py-0.5 text-[11px] font-bold rounded-full border ${st.cls}">${esc(st.label)}</span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs text-gray-500">${esc(when ? fmtDateTime(when) : '')}</p>
          ${variant}
        </div>
        <p class="text-xs text-gray-500 mt-0.5">${esc(detail)}</p>
        ${r.lastClickedUrl ? `<p class="text-xs text-gray-400 truncate" title="${esc(r.lastClickedUrl)}">Last link: ${esc(r.lastClickedUrl)}</p>` : ''}
      </li>`;
    }).join('')}</ol>`;
  }

  // Their opt-out was kept when they were removed, so no email would reach them.
  const REMOVED_OPT_OUT = 'This person opted out before you removed them, so you can’t mark them as subscribed. If they unsubscribed, they can sign up again themselves.';

  async function setStatus(emails, status) {
    const res = await api(CONTACTS_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status', emails, status }),
    });
    window.showToast(res.blocked ? REMOVED_OPT_OUT : status === 'unsubscribed'
      ? `Unsubscribed ${emails.length} ${emails.length === 1 ? 'contact' : 'contacts'}.`
      : 'Marked as subscribed.');
    hide($('aud-detail'));
    await loadContacts();
    await loadSegments();
  }

  async function deleteContact(id) {
    const data = await api(`${CONTACTS_API}?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    // Saying so matters: the tenant asked to remove a row and we also kept a block. Silence here
    // reads as "they're gone", and an import that leaves them unsent would surprise them.
    window.showToast(!data.optOutRetained ? 'Contact removed.'
      : data.status === 'unsubscribed'
        ? 'Contact removed. We’ve kept their unsubscribe on record, so they won’t be emailed unless they sign up again themselves.'
        : 'Contact removed. Their address can’t be emailed, so we’ve kept that on record.');
    hide($('aud-detail'));
    await loadContacts();
    await loadSegments();
  }

  // ── CSV parsing (client side) ──────────────────────────────────────────────
  // A real parser, not a split(','): exported lists routinely carry quoted commas ("Acme, Inc"),
  // embedded newlines and a BOM, and a naive split shifts every column after the first quote —
  // silently importing company names as email addresses.
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const src = text.replace(/^﻿/, '');

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else quoted = false;
        } else field += ch;
        continue;
      }
      if (ch === '"') { quoted = true; continue; }
      if (ch === ',') { row.push(field); field = ''; continue; }
      if (ch === '\r') continue;
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
      field += ch;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  const HEADER_ALIASES = {
    email: ['email', 'email address', 'e-mail', 'mail'],
    firstName: ['first name', 'firstname', 'first', 'given name', 'name'],
    lastName: ['last name', 'lastname', 'last', 'surname', 'family name'],
    company: ['company', 'organisation', 'organization', 'business', 'account'],
    // ⚠️ The column that stops us emailing somebody who already left. A Mailchimp or Kit export
    // lists the people who unsubscribed alongside everyone else; without reading this, importing
    // that file re-subscribes them and we mail people who opted out, from the tenant's own domain.
    //
    // This side only decides WHICH COLUMN to read. What the values MEAN is decided on the server
    // (src/config/audience-import-status.ts) — "cleaned" is Mailchimp for a hard bounce, and a
    // second copy of that table in the browser is the one that would drift. Picking the wrong
    // column here is safe: the server refuses values it does not recognise rather than guessing.
    status: ['status', 'state', 'subscription status', 'subscriber status', 'member status',
      'unsubscribed', 'opted out', 'opt out', 'do not email', 'email marketing consent'],
  };

  function mapHeaders(header) {
    const norm = header.map((h) => String(h || '').trim().toLowerCase());
    const idx = {};
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      idx[field] = norm.findIndex((h) => aliases.includes(h));
    }
    return idx;
  }

  let importRows = [];

  function readImportFile(file) {
    const preview = $('aud-import-preview');
    const start = $('aud-import-start');
    const reader = new FileReader();
    reader.onload = () => {
      const rows = parseCsv(String(reader.result || ''));
      if (rows.length < 2) {
        importRows = [];
        if (preview) { preview.innerHTML = '<p class="text-red-600">That file has no data rows.</p>'; show(preview, 'block'); }
        if (start) start.disabled = true;
        return;
      }
      const idx = mapHeaders(rows[0]);
      if (idx.email < 0) {
        importRows = [];
        if (preview) { preview.innerHTML = '<p class="text-red-600">No <strong>email</strong> column found in the header row.</p>'; show(preview, 'block'); }
        if (start) start.disabled = true;
        return;
      }
      // A column whose header matches one of the tenant's own fields, by label or by key. Matched
      // here only to decide WHICH column; the server keeps a value only for a key it has defined,
      // so a wrong guess writes nothing rather than something invisible.
      const norm = rows[0].map((h) => String(h || '').trim().toLowerCase());
      const customIdx = {};
      for (const f of state.customFields) {
        const at = norm.findIndex((h) => h === f.label.toLowerCase() || h === f.key);
        if (at >= 0) customIdx[f.key] = at;
      }

      importRows = rows.slice(1).map((r) => ({
        email: (r[idx.email] || '').trim(),
        firstName: idx.firstName >= 0 ? (r[idx.firstName] || '').trim() : '',
        lastName: idx.lastName >= 0 ? (r[idx.lastName] || '').trim() : '',
        company: idx.company >= 0 ? (r[idx.company] || '').trim() : '',
        // Raw, verbatim. The server maps it — see HEADER_ALIASES.status.
        status: idx.status >= 0 ? (r[idx.status] || '').trim() : '',
        custom: Object.fromEntries(Object.entries(customIdx)
          .map(([key, at]) => [key, (r[at] || '').trim()])
          .filter(([, v]) => v)),
      })).filter((r) => r.email);

      if (preview) {
        // Deliberately does NOT say "valid addresses". The server is the only validator — a second
        // copy of that rule in the browser is the drift trap that lets a form go green on something
        // the server then refuses. Anything undeliverable comes back in the import's own report.
        const hasStatus = idx.status >= 0;
        const matchedCustom = Object.keys(customIdx);
        preview.innerHTML = `<p><strong>${importRows.length.toLocaleString()}</strong> rows to import.
          Columns matched: ${Object.entries(idx).filter(([, v]) => v >= 0).map(([k]) => `<span class="font-mono text-xs bg-gray-100 px-1 rounded">${k}</span>`).join(' ')}
          ${matchedCustom.map((k) => `<span class="font-mono text-xs bg-emerald-100 text-emerald-800 px-1 rounded">${esc(k)}</span>`).join(' ')}</p>`
          // Named, because a column that was NOT matched is silently dropped and the tenant would
          // otherwise find out weeks later when a personalised send prints nothing.
          + (state.customFields.length && !matchedCustom.length
            ? '<p class="mt-1 text-gray-600">None of your custom fields matched a column in this file. A column is matched by its exact name — rename the column to match the field, or the values will not be imported.</p>'
            : '')
          // Said BEFORE they press the button, not after. Somebody migrating a list needs to know
          // their unsubscribes are being carried over — and, if there is no such column, that they
          // are NOT, because that is the case where importing quietly re-subscribes people.
          + (hasStatus
            ? '<p class="mt-1 text-emerald-800">Anyone marked as unsubscribed, bounced or spam in this file will be brought over that way and will not be emailed.</p>'
            : '<p class="mt-1 text-amber-800">No status column found, so every row will be imported as subscribed. If this file came from another email tool, re-export it with the subscription status included — otherwise people who unsubscribed there will be emailed again from here.</p>');
        show(preview, 'block');
      }
      updateImportButton();
    };
    reader.readAsText(file);
  }

  function updateImportButton() {
    const start = $('aud-import-start');
    const consent = $('aud-import-consent');
    if (start) start.disabled = !(importRows.length && consent && consent.checked);
  }

  async function runImport() {
    const start = $('aud-import-start');
    const progress = $('aud-import-progress');
    const segmentId = Number($('aud-import-segment')?.value || '') || undefined;
    const file = $('aud-import-file')?.files?.[0];
    if (start) start.disabled = true;

    let jobId;
    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let optedOut = 0;
    const unreadable = new Set();

    try {
      for (let i = 0; i < importRows.length; i += IMPORT_CHUNK) {
        const chunk = importRows.slice(i, i + IMPORT_CHUNK);
        const isLast = i + IMPORT_CHUNK >= importRows.length;
        if (progress) {
          progress.textContent = `Importing ${Math.min(i + chunk.length, importRows.length).toLocaleString()} of ${importRows.length.toLocaleString()}…`;
          show(progress, 'block');
        }
        const res = await api(CONTACTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'import',
            rows: chunk,
            declaredConsent: true,
            importJobId: jobId,
            segmentId,
            filename: file ? file.name : undefined,
            final: isLast,
          }),
        });
        jobId = res.importJobId;
        imported += res.imported || 0;
        skipped += res.skipped || 0;
        failed += res.failed || 0;
        optedOut += res.unsubscribedFromFile || 0;
        (res.unreadableStatuses || []).forEach((v) => unreadable.add(v));
      }

      // Report all three numbers, always. "Imported 4,000" while 600 were skipped is the kind of
      // half-truth that turns into "why did only 4,000 people get it?" a week later.
      const parts = [`${imported.toLocaleString()} imported`];
      // Carried-over opt-outs get their own number rather than being folded into "skipped" — a
      // tenant migrating a list needs to SEE that their unsubscribes came across, or they will
      // reasonably assume they did not.
      if (optedOut) parts.push(`${optedOut.toLocaleString()} kept as unsubscribed`);
      if (skipped) parts.push(`${skipped.toLocaleString()} already unsubscribed here`);
      if (failed) parts.push(`${failed.toLocaleString()} rejected`);
      window.showToast(parts.join(' · '), { duration: 8000 });
      if (unreadable.size) {
        await window.alertModal(
          `Some rows had a subscription status we could not read, so they were not imported: ${[...unreadable].map(esc).join(', ')}. `
          + 'Fix those values in the file and import it again — we do not guess whether somebody has agreed to be emailed.',
          { title: 'Some rows were not imported' },
        );
      }
      hide($('aud-import-modal'));
      await loadContacts();
      await loadSegments();
    } catch (err) {
      if (progress) { progress.innerHTML = `<span class="text-red-600">${esc(err.message)}</span>`; show(progress, 'block'); }
    } finally {
      if (start) start.disabled = false;
    }
  }

  // ── Sign-up forms ──────────────────────────────────────────────────────────
  // The list (src/components/signup-forms.js) and each form's builder (form-builder.js) are shared
  // components opened IN PLACE — the Email Studio opens the same list without coming here.

  const FORMS_API = '/.netlify/functions/audience-forms';   // still read by the contact filters above

  // ── Export to Excel ────────────────────────────────────────────────────────
  // Built in the browser by src/components/xlsx-writer.js. The field choice is remembered per
  // browser — a convenience, so a failure to store it just means ticking the boxes again.

  const EXPORT_PREF_KEY = 'bms.audience.exportFields';
  const CONSENT_LABEL = {
    double_opt_in: 'Confirmed by email',
    single_opt_in: 'Signed up (single opt-in)',
    imported_declared: 'Imported — permission declared',
    soft_opt_in: 'Existing customer (soft opt-in)',
    manual_entry: 'Added by hand',
  };
  const FREQUENCY_LABEL = { all: 'Every email', monthly: 'At most monthly' };

  const fmtExportDate = (v) => {
    if (!v) return '';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  // `on` = ticked the first time someone exports. The rest are one click away.
  function exportFields() {
    return [
      { key: 'email', label: 'Email', on: true, get: (c) => c.email },
      { key: 'firstName', label: 'First name', on: true, get: (c) => c.firstName },
      { key: 'lastName', label: 'Last name', on: true, get: (c) => c.lastName },
      { key: 'fullName', label: 'Full name', get: (c) => [c.firstName, c.lastName].filter(Boolean).join(' ') },
      { key: 'company', label: 'Company', on: true, get: (c) => c.company },
      { key: 'phone', label: 'Phone', get: (c) => c.phone },
      { key: 'status', label: 'Status', on: true, get: (c) => statusOf(c).label },
      { key: 'source', label: 'Source', on: true, get: (c) => SOURCE_LABEL[c.source] || c.source },
      { key: 'tags', label: 'Tags', on: true, get: (c) => contactTags(c).map((t) => t.name).join(', ') },
      { key: 'segments', label: 'Manual segments', get: (c) => contactSegments(c).map((t) => t.name).join(', ') },
      { key: 'consentBasis', label: 'How they gave permission', get: (c) => CONSENT_LABEL[c.consentBasis] || c.consentBasis },
      { key: 'confirmedAt', label: 'Confirmed', get: (c) => fmtExportDate(c.confirmedAt) },
      { key: 'unsubscribedAt', label: 'Unsubscribed', get: (c) => fmtExportDate(c.unsubscribedAt) },
      { key: 'lastSentAt', label: 'Last emailed', get: (c) => fmtExportDate(c.lastSentAt) },
      { key: 'lastOpenedAt', label: 'Last opened', get: (c) => fmtExportDate(c.lastOpenedAt) },
      { key: 'emailsSent', label: 'Emails sent', get: (c) => (c.sends == null ? '' : c.sends) },
      { key: 'emailsOpened', label: 'Emails opened', get: (c) => (c.opens == null ? '' : c.opens) },
      { key: 'createdAt', label: 'Added', on: true, get: (c) => fmtExportDate(c.createdAt) },
      { key: 'timezone', label: 'Timezone', get: (c) => c.timezone },
      { key: 'emailFrequency', label: 'Email frequency', get: (c) => FREQUENCY_LABEL[c.emailFrequency] || c.emailFrequency },
      ...state.customFields.map((f) => ({
        key: `custom:${f.key}`, label: f.label, get: (c) => (c.customFields || {})[f.key],
      })),
    ];
  }

  function savedExportKeys() {
    try {
      const raw = localStorage.getItem(EXPORT_PREF_KEY);
      const list = raw ? JSON.parse(raw) : null;
      return Array.isArray(list) ? new Set(list) : null;
    } catch { return null; }
  }

  function openExport(selectedOnly) {
    const modal = $('aud-export-modal');
    if (!modal) return;
    const saved = savedExportKeys();
    $('aud-export-fields').innerHTML = exportFields().map((f) => `
      <label class="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
        <input type="checkbox" data-export-field="${esc(f.key)}" ${(saved ? saved.has(f.key) : f.on) ? 'checked' : ''}
          class="rounded border-gray-300 text-emerald-700 focus:ring-emerald-700">
        <span class="truncate">${esc(f.label)}${f.key.startsWith('custom:') ? ' <span class="text-[11px] text-gray-400">custom</span>' : ''}</span>
      </label>`).join('');

    // Who: the selection (if any), what the list is showing, or everyone.
    const sel = state.selected.size;
    const scopes = [];
    if (sel) scopes.push({ value: 'selected', label: `The ${sel.toLocaleString()} selected ${sel === 1 ? 'contact' : 'contacts'}` });
    if (hasFilters()) scopes.push({ value: 'filtered', label: 'Everyone matching your current filters and segment' });
    scopes.push({ value: 'all', label: `Your whole audience (${Number(state.total || 0).toLocaleString()})` });
    const pick = selectedOnly && sel ? 'selected' : scopes[0].value;
    $('aud-export-scope').innerHTML = scopes.map((o) => `
      <label class="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
        <input type="radio" name="aud-export-scope" value="${o.value}" ${o.value === pick ? 'checked' : ''} class="border-gray-300 text-emerald-700 focus:ring-emerald-700">
        ${esc(o.label)}
      </label>`).join('');

    const progress = $('aud-export-progress');
    if (progress) { progress.textContent = ''; progress.classList.add('hidden'); }
    updateExportButton();
    show(modal);
  }

  function setExportChecks(on) {
    document.querySelectorAll('#aud-export-fields [data-export-field]').forEach((b) => { b.checked = on; });
    updateExportButton();
  }

  function updateExportButton() {
    const any = document.querySelector('#aud-export-fields [data-export-field]:checked');
    const btn = $('aud-export-start');
    if (btn) btn.disabled = !any;
  }

  // Pages through the list endpoint past its display cap, with the same filters, until a page
  // comes back short. Bounded so a runaway loop cannot hammer the function.
  async function fetchAllContacts(params, onProgress) {
    const out = [];
    for (let page = 0; page < 200; page++) {
      params.set('offset', String(out.length));
      const data = await api(`${CONTACTS_API}?${params.toString()}`);
      const rows = data.contacts || [];
      out.push(...rows);
      if (onProgress) onProgress(out.length);
      if (!data.truncated || !rows.length) break;
    }
    return out;
  }

  async function runExport() {
    const keys = [...document.querySelectorAll('#aud-export-fields [data-export-field]:checked')]
      .map((b) => b.getAttribute('data-export-field'));
    if (!keys.length) return;
    try { localStorage.setItem(EXPORT_PREF_KEY, JSON.stringify(keys)); } catch { /* per-browser nicety only */ }

    const scope = (document.querySelector('input[name="aud-export-scope"]:checked') || {}).value || 'all';
    const btn = $('aud-export-start');
    const progress = $('aud-export-progress');
    const say = (t) => { if (progress) { progress.textContent = t; progress.classList.remove('hidden'); } };
    if (btn) btn.disabled = true;

    try {
      let contacts;
      if (scope === 'selected') {
        contacts = state.contacts.filter((c) => state.selected.has(c.id));
      } else {
        say('Gathering contacts…');
        const params = scope === 'filtered' ? filterParams() : new URLSearchParams();
        contacts = await fetchAllContacts(params, (n) => say(`Gathering contacts… ${n.toLocaleString()}`));
      }
      if (!contacts.length) { say('Nobody to export — no contacts match.'); return; }

      const fields = exportFields().filter((f) => keys.includes(f.key));
      const rows = contacts.map((c) => fields.map((f) => {
        const v = f.get(c);
        return v == null ? '' : String(v);
      }));
      const stamp = new Date().toISOString().slice(0, 10);
      window.XlsxWriter.download(`audience-${stamp}.xlsx`, 'Audience', fields.map((f) => f.label), rows);
      window.showToast(`Exported ${contacts.length.toLocaleString()} ${contacts.length === 1 ? 'contact' : 'contacts'}.`);
      // Recorded for the Export history. The file is already downloaded, so a failure here is logged
      // and nothing more — but it IS logged, because an export nobody can see happened is the gap.
      api(CONTACTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'exported', count: contacts.length, fields: fields.map((f) => f.label), scope }),
      }).then(() => { if ($('aud-exports')?.open) loadExports(); })
        .catch((err) => console.error('[audience] export happened but was not recorded', err));
      hide($('aud-export-modal'));
    } catch (err) {
      console.error('[audience] export failed', err);
      say(err.message || 'The export could not be completed. Please try again.');
    } finally {
      updateExportButton();
    }
  }

  // ── Save the current filters as a rule-based segment ───────────────────────
  // Maps each toolbar filter onto the rule vocabulary (src/utils/audience-segment-rules.ts) and
  // saves through the same endpoint as the rule builder, so the server validates it the same way.
  // Some filters have no rule equivalent — those are named, not silently dropped.
  const ENGAGEMENT_RULES = {
    opened_90: { field: 'opened', op: 'within', value: 90 },
    not_opened_180: { field: 'opened', op: 'not_within', value: 180 },
    never_emailed: { field: 'emailed', op: 'never' },
    emailed: { field: 'emailed', op: 'ever' },
  };

  function filtersToRules() {
    const f = state.filters;
    const conditions = [];
    const left = [];
    if (f.source) conditions.push({ field: 'source', op: 'is', value: f.source });
    if (f.segmentId) {
      const seg = state.segments.find((x) => String(x.id) === String(f.segmentId));
      if (seg && seg.kind !== 'dynamic') conditions.push({ field: 'tag', op: 'in', value: seg.id });
      else left.push(`the rule-based segment “${seg ? seg.name : ''}” (a rule cannot contain another rule)`);
    }
    if (f.from) {
      const days = Math.ceil((Date.now() - new Date(`${f.from}T00:00:00Z`).getTime()) / 86400000);
      if (days >= 1) conditions.push({ field: 'joined', op: 'within', value: days });
    }
    if (f.field) {
      conditions.push(f.fieldValue
        ? { field: 'custom', op: 'contains', key: f.field, value: f.fieldValue }
        : { field: 'custom', op: 'is_set', key: f.field });
    }
    if (ENGAGEMENT_RULES[f.engagement]) conditions.push(ENGAGEMENT_RULES[f.engagement]);
    if (f.q) left.push('the search text');
    if (f.status) left.push('the status (sends only ever go to subscribed people anyway)');
    if (f.to) left.push('the “joined up to” date');
    return { conditions, left };
  }

  async function saveFiltersAsSegment() {
    const { conditions, left } = filtersToRules();
    if (!conditions.length) {
      window.showToast('None of these filters can be saved as a rule. Source, tag, joined from, custom field and engagement can.');
      return;
    }
    const note = left.length ? ` Left out, because a rule cannot express it: ${left.join('; ')}.` : '';
    const name = await window.promptModal(
      `A rule-based segment keeps itself up to date — new people who match join it automatically.${note}`,
      { title: 'Save as segment', placeholder: 'e.g. Engaged Leeds customers', confirmLabel: 'Save segment', required: true });
    if (!name || !name.trim()) return;
    try {
      const { segment } = await api(SEGMENTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name: name.trim(), kind: 'dynamic', rules: { match: 'all', conditions } }),
      });
      window.showToast(`Saved “${name.trim()}”.`);
      await loadSegments();
      if (segment && segment.id) {
        state.filters = emptyFilters();
        state.filters.segmentId = String(segment.id);
        ['aud-search', 'aud-status', 'aud-source', 'aud-from', 'aud-to', 'aud-field', 'aud-field-value', 'aud-engagement']
          .forEach((id) => { const el = $(id); if (el) el.value = ''; });
        state.page = 1;
        renderSegments();
        await loadContacts();
      }
    } catch (err) { window.showToast(err.message); }
  }

  // ── More bulk actions ──────────────────────────────────────────────────────

  async function bulkUntag() {
    const ids = [...state.selected];
    if (!ids.length) return;
    // Only what the selected people actually carry — offering every tag would let "remove" report
    // success on a tag none of them had.
    const held = new Set();
    state.contacts.filter((c) => state.selected.has(c.id)).forEach((c) => (c.segmentIds || []).forEach((id) => held.add(id)));
    const targets = state.segments.filter((x) => x.kind !== 'dynamic' && held.has(x.id));
    if (!targets.length) { window.showToast('None of the selected contacts has a tag or manual segment to remove.'); return; }
    const choice = await window.choiceModal('Remove the selected contacts from…',
      targets.map((x) => ({ label: `${x.kind === 'tag' ? '# ' : ''}${x.name}`, value: String(x.id) })), { title: 'Remove tag' });
    if (!choice) return;
    try {
      await api(CONTACTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'segment', segmentId: Number(choice), contactIds: ids, remove: true }),
      });
      window.showToast('Removed.');
      await loadSegments();
      await loadContacts();
    } catch (err) { window.showToast(err.message); }
  }

  async function bulkSetField() {
    const ids = [...state.selected];
    if (!ids.length) return;
    if (!state.customFields.length) { window.showToast('Create a custom field first (left-hand side, Custom fields).'); return; }
    const key = await window.choiceModal('Which field?',
      state.customFields.map((f) => ({ label: f.label, value: f.key })), { title: 'Set a field' });
    if (!key) return;
    const field = state.customFields.find((f) => f.key === key);
    const value = await window.promptModal(
      `Set “${field ? field.label : key}” for ${ids.length.toLocaleString()} ${ids.length === 1 ? 'contact' : 'contacts'}. Leave it blank to clear the field.`,
      { title: 'Set a field', placeholder: 'Value', confirmLabel: 'Apply' });
    if (value === null || value === undefined) return;
    try {
      const { updated } = await api(CONTACTS_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'customBulk', key, value, contactIds: ids }),
      });
      window.showToast(`Updated ${Number(updated || 0).toLocaleString()} ${updated === 1 ? 'contact' : 'contacts'}.`);
      await loadContacts();
    } catch (err) { window.showToast(err.message); }
  }

  async function bulkDelete() {
    const ids = [...state.selected];
    if (!ids.length) return;
    // Says what is kept: deleting someone who unsubscribed keeps their opt-out, so they can never be
    // silently re-added (the DELETE RULE in audience-contacts.ts).
    const ok = await window.confirmModal(
      `Delete ${ids.length.toLocaleString()} ${ids.length === 1 ? 'contact' : 'contacts'}? Their details are removed for good. Anyone who had unsubscribed stays blocked, so they can't be added back by accident.`,
      { title: 'Delete these contacts?', confirmLabel: 'Delete' });
    if (!ok) return;
    let done = 0;
    let failed = 0;
    // Six at a time rather than one after another (review, 2026-10-22). Still the single-contact
    // DELETE, deliberately: it carries THE DELETE RULE (opt-out kept first, then the row, then the
    // erasure event), and a second bulk path on the server would have to repeat it exactly.
    const DELETE_POOL = 6;
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try { await api(`${CONTACTS_API}?id=${id}`, { method: 'DELETE' }); done++; } catch { failed++; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(DELETE_POOL, ids.length) }, worker));
    window.showToast(failed
      ? `Deleted ${done}; ${failed} could not be deleted — please try those again.`
      : `Deleted ${done} ${done === 1 ? 'contact' : 'contacts'}.`);
    await loadSegments();
    await loadContacts();
  }

  // ── Growth chart ───────────────────────────────────────────────────────────
  // New contacts per week, twelve weeks. One series in the brand colour; the split by how people
  // joined is in the tooltip. Plain HTML bars so it needs no chart library and reflows on a phone.

  function mondayUtc(d) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
    return x;
  }

  async function loadGrowth() {
    const host = $('aud-growth-chart');
    if (!host) return;
    host.innerHTML = '<p class="text-sm text-gray-400 py-6 text-center">Loading…</p>';
    let rows;
    try { rows = (await api(`${CONTACTS_API}?growth=1`)).weeks || []; }
    catch (err) { host.innerHTML = `<p class="text-sm text-red-600">${esc(err.message)}</p>`; return; }

    const start = mondayUtc(new Date());
    start.setUTCDate(start.getUTCDate() - 7 * 11);
    const weeks = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + 7 * i);
      return { key: d.toISOString().slice(0, 10), date: d, total: 0, bySource: {} };
    });
    const byKey = new Map(weeks.map((w) => [w.key, w]));
    rows.forEach((r) => {
      const w = byKey.get(String(r.week));
      if (!w) return;
      w.total += Number(r.n) || 0;
      w.bySource[r.source] = (w.bySource[r.source] || 0) + (Number(r.n) || 0);
    });

    const max = Math.max(1, ...weeks.map((w) => w.total));
    const sum = weeks.reduce((n, w) => n + w.total, 0);
    const headline = $('aud-growth-headline');
    if (headline) headline.textContent = `${weeks[11].total.toLocaleString()} this week · ${sum.toLocaleString()} in 12 weeks`;
    if (!sum) {
      host.innerHTML = '<p class="text-sm text-gray-500 py-6 text-center">Nobody new in the last 12 weeks yet. Put a sign-up form on your website to start growing your list.</p>';
      return;
    }
    const label = (d) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const BAR = 'var(--color-emerald-700, #ff007f)';   // ⚠️ 700, not 600: emerald 300–600 are still GREEN here
    host.innerHTML = `
      <div style="display:flex;gap:8px;align-items:stretch">
        <div style="display:flex;flex-direction:column;justify-content:space-between;font-size:11px;color:var(--color-gray-400,#9ca3af);text-align:right;height:128px;min-width:1.5rem">
          <span>${max.toLocaleString()}</span><span>0</span>
        </div>
        <div style="flex:1;min-width:0">
          <div role="img" aria-label="New contacts per week for the last 12 weeks" style="display:flex;align-items:flex-end;gap:2px;height:128px;border-bottom:1px solid var(--color-gray-200,#e5e7eb);background-image:linear-gradient(var(--color-gray-100,#f3f4f6) 1px,transparent 1px);background-size:100% 50%">
            ${weeks.map((w, i) => `<div data-week="${i}" tabindex="0" style="flex:1;height:100%;display:flex;align-items:flex-end;cursor:default;outline-offset:2px">
              <div style="width:100%;height:${w.total ? Math.max(2, (w.total / max) * 100) : 0}%;background:${BAR};border-radius:4px 4px 0 0"></div></div>`).join('')}
          </div>
          <div style="display:flex;gap:2px;margin-top:4px;font-size:11px;color:var(--color-gray-400,#9ca3af)">
            ${weeks.map((w, i) => `<span style="flex:1;text-align:center;white-space:nowrap;overflow:hidden">${i % 2 === 0 ? esc(label(w.date)) : ''}</span>`).join('')}
          </div>
        </div>
      </div>
      <div data-growth-tip class="hidden" style="display:none;position:absolute;z-index:10;pointer-events:none;background:#fff;border:1px solid var(--color-gray-200,#e5e7eb);border-radius:8px;box-shadow:0 8px 20px -8px rgba(0,0,0,.25);padding:8px 10px;font-size:12px;min-width:150px"></div>`;

    const tip = host.querySelector('[data-growth-tip]');
    const showTip = (el) => {
      const w = weeks[Number(el.getAttribute('data-week'))];
      const lines = Object.entries(w.bySource).sort((a, b) => b[1] - a[1])
        .map(([src, n]) => `<div style="display:flex;justify-content:space-between;gap:12px;color:var(--color-gray-600,#4b5563)"><span>${esc(SOURCE_LABEL[src] || src)}</span><span>${n.toLocaleString()}</span></div>`).join('');
      tip.innerHTML = `<div style="font-weight:700;color:var(--color-gray-900,#111827);margin-bottom:4px">Week of ${esc(label(w.date))} · ${w.total.toLocaleString()}</div>${lines || '<div style="color:var(--color-gray-400,#9ca3af)">Nobody new</div>'}`;
      show(tip, 'block');
      const hostBox = host.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const left = Math.min(Math.max(0, box.left - hostBox.left + box.width / 2 - tip.offsetWidth / 2), hostBox.width - tip.offsetWidth);
      tip.style.left = `${left}px`;
      tip.style.top = `${Math.max(0, box.top - hostBox.top - tip.offsetHeight + 40)}px`;
    };
    host.querySelectorAll('[data-week]').forEach((el) => {
      el.addEventListener('mouseenter', () => showTip(el));
      el.addEventListener('focus', () => showTip(el));
      el.addEventListener('mouseleave', () => hide(tip));
      el.addEventListener('blur', () => hide(tip));
    });
  }

  // ── Export history ─────────────────────────────────────────────────────────
  async function loadExports() {
    const host = $('aud-exports-list');
    if (!host) return;
    try {
      const { exports } = await api(`${CONTACTS_API}?exports=1`);
      host.innerHTML = (exports || []).length
        ? exports.map((x) => {
          const d = x.details || {};
          const fields = Array.isArray(d.fields) ? d.fields : [];
          return `<div class="text-xs text-gray-600" title="${esc(fields.join(', '))}">
            <p class="font-semibold text-gray-800">${esc(fmtDateTime(x.createdAt))}</p>
            <p>${esc(x.by)} · ${Number(d.count || 0).toLocaleString()} ${d.count === 1 ? 'contact' : 'contacts'} · ${fields.length} ${fields.length === 1 ? 'field' : 'fields'}</p>
          </div>`;
        }).join('')
        : '<p class="text-xs text-gray-400">Nobody has exported your audience yet.</p>';
    } catch (err) { host.innerHTML = `<p class="text-xs text-red-600">${esc(err.message)}</p>`; }
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────

  function wire() {
    // ── Phone layout (layout review, 2026-10-22) ──────────────────────────────────────────────
    // These elements are new on every visit (the view is re-injected), so their own listeners never
    // stack; the one document listener is bound once.
    const sideToggle = $('aud-side-toggle');
    sideToggle?.addEventListener('click', () => {
      const side = sideToggle.closest('.aud-side');
      const open = !side.classList.contains('is-open');
      side.classList.toggle('is-open', open);
      sideToggle.setAttribute('aria-expanded', String(open));
    });
    $('aud-segment-pick')?.addEventListener('change', (e) => {
      state.filters.segmentId = e.target.value || '';
      state.page = 1;
      renderSegments();
      loadContacts();
    });
    const actionsBtn = $('aud-more-btn');
    const actionsMenu = $('aud-more-menu');
    const setActionsMenu = (open, refocus) => {
      if (!actionsBtn || !actionsMenu) return;
      actionsMenu.hidden = !open;
      actionsBtn.setAttribute('aria-expanded', String(open));
      if (open) actionsMenu.querySelector('button')?.focus();
      else if (refocus) actionsBtn.focus();
    };
    actionsBtn?.addEventListener('click', () => setActionsMenu(actionsMenu.hidden));
    actionsMenu?.addEventListener('click', (e) => {
      const item = e.target.closest('[data-aud-more]');
      if (!item) return;
      setActionsMenu(false);
      $(item.getAttribute('data-aud-more'))?.click();
    });
    actionsMenu?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); setActionsMenu(false, true); }
    });
    if (!window._audMoreOutsideBound) {
      window._audMoreOutsideBound = true;
      document.addEventListener('click', (e) => {
        const menu = document.getElementById('aud-more-menu');
        if (menu && !menu.hidden && !e.target.closest('.aud-more-wrap')) {
          menu.hidden = true;
          document.getElementById('aud-more-btn')?.setAttribute('aria-expanded', 'false');
        }
      });
    }

    const search = $('aud-search');
    if (search) {
      search.addEventListener('input', () => {
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(() => {
          state.filters.q = search.value.trim();
          state.page = 1;
          loadContacts();
        }, 300);
      });
    }

    const status = $('aud-status');
    if (status) {
      status.addEventListener('change', () => {
        state.filters.status = status.value;
        state.page = 1;
        loadContacts();
      });
    }

    // Each narrowing control writes one filter and refetches — the server applies them all.
    const refetch = () => { state.page = 1; loadContacts(); };
    $('aud-source')?.addEventListener('change', (e) => { state.filters.source = e.target.value; refetch(); });
    $('aud-from')?.addEventListener('change', (e) => { state.filters.from = e.target.value; refetch(); });
    $('aud-to')?.addEventListener('change', (e) => { state.filters.to = e.target.value; refetch(); });
    $('aud-field')?.addEventListener('change', (e) => {
      state.filters.field = e.target.value;
      const val = $('aud-field-value');
      if (val) { val.disabled = !state.filters.field; if (!state.filters.field) { val.value = ''; state.filters.fieldValue = ''; } }
      refetch();
    });
    $('aud-field-value')?.addEventListener('input', (e) => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => { state.filters.fieldValue = e.target.value.trim(); refetch(); }, 300);
    });

    const moreBtn = $('aud-more-filters');
    moreBtn?.addEventListener('click', () => {
      const panel = $('aud-more-panel');
      const open = panel && panel.style.display === 'none';
      if (open) show(panel, 'grid'); else hide(panel);
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    $('aud-clear-filters')?.addEventListener('click', () => {
      state.filters = emptyFilters();
      [['aud-search', ''], ['aud-status', ''], ['aud-source', ''], ['aud-from', ''], ['aud-to', ''], ['aud-field', ''], ['aud-field-value', ''], ['aud-engagement', '']]
        .forEach(([id, v]) => { const el = $(id); if (el) el.value = v; });
      const val = $('aud-field-value');
      if (val) val.disabled = true;
      refetch();
    });

    // The status cards double as shortcuts. "Unsubscribed" there counts bounces and spam reports
    // too, but the filter is the plain status — the dropdown says which it is.
    $('aud-kpis')?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-kpi-filter]');
      if (!card) return;
      state.filters.status = card.getAttribute('data-kpi-filter') || '';
      const sel = $('aud-status');
      if (sel) sel.value = state.filters.status;
      refetch();
    });

    $('aud-group')?.addEventListener('change', (e) => { state.groupBy = e.target.value; state.page = 1; renderRows(); });

    // The header is rebuilt whenever the columns change, so sorting and select-all are delegated.
    const head = $('aud-head');
    const sortBy = (th) => {
      const key = th.getAttribute('data-sort');
      state.sort = state.sort.key === key
        ? { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: DESC_FIRST.has(key) ? 'desc' : 'asc' };
      state.page = 1;
      renderRows();
    };
    head?.addEventListener('click', (e) => { const th = e.target.closest('[data-sort]'); if (th) sortBy(th); });
    head?.addEventListener('keydown', (e) => {
      const th = e.target.closest('[data-sort]');
      if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); sortBy(th); }
    });
    head?.addEventListener('change', (e) => {
      if (e.target.id !== 'aud-select-all') return;
      // Selects the VISIBLE page only. A checkbox that silently selected 2,000 unseen rows and
      // then unsubscribed them is not a convenience.
      const checked = e.target.checked;
      document.querySelectorAll('#aud-rows [data-select]').forEach((b) => {
        const id = Number(b.getAttribute('data-select'));
        b.checked = checked;
        if (checked) state.selected.add(id); else state.selected.delete(id);
      });
      renderBulk();
    });

    const colBtn = $('aud-columns-btn');
    const colMenu = $('aud-columns-menu');
    colBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = colMenu.style.display === 'none';
      if (open) { renderColumnsMenu(); show(colMenu, 'block'); } else hide(colMenu);
      colBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    colMenu?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('[data-col-reset]')) { setColumns(DEFAULT_COLUMNS.slice()); renderColumnsMenu(); }
    });
    colMenu?.addEventListener('change', (e) => {
      const box = e.target.closest('[data-col]');
      if (!box) return;
      const key = box.getAttribute('data-col');
      // Kept in definition order, so ticking a column puts it where it belongs rather than last.
      const on = new Set(state.columns);
      if (box.checked) on.add(key); else on.delete(key);
      setColumns(columnDefs().map((c) => c.key).filter((k) => on.has(k)));
    });
    document.addEventListener('click', (e) => {
      if (colMenu && colMenu.style.display !== 'none' && !e.target.closest('#aud-columns-menu')) {
        hide(colMenu); colBtn?.setAttribute('aria-expanded', 'false');
      }
    });

    $('aud-engagement')?.addEventListener('change', (e) => { state.filters.engagement = e.target.value; refetch(); });
    $('aud-save-segment')?.addEventListener('click', saveFiltersAsSegment);
    $('aud-bulk-untag')?.addEventListener('click', bulkUntag);
    $('aud-bulk-field')?.addEventListener('click', bulkSetField);
    $('aud-bulk-delete')?.addEventListener('click', bulkDelete);
    $('aud-growth')?.addEventListener('toggle', (e) => { if (e.target.open) loadGrowth(); });
    $('aud-exports')?.addEventListener('toggle', (e) => { if (e.target.open) loadExports(); });

    // "+ New key" sits inside the API keys <summary>; without this the click also folds the section.
    $('aud-new-key')?.addEventListener('click', (e) => e.preventDefault());

    $('aud-export-btn')?.addEventListener('click', () => openExport(false));
    $('aud-bulk-export')?.addEventListener('click', () => openExport(true));
    document.querySelectorAll('[data-aud-export-close]').forEach((el) => el.addEventListener('click', () => hide($('aud-export-modal'))));
    $('aud-export-all')?.addEventListener('click', () => setExportChecks(true));
    $('aud-export-none')?.addEventListener('click', () => setExportChecks(false));
    $('aud-export-fields')?.addEventListener('change', updateExportButton);
    $('aud-export-start')?.addEventListener('click', runExport);

    // Both chip rows share one handler: they render the same markup and mean the same thing.
    [$('aud-segments'), $('aud-tags')].filter(Boolean).forEach((segHost) => {
      segHost.addEventListener('click', async (e) => {
        const del = e.target.closest('[data-segment-delete]');
        if (del) {
          const id = Number(del.getAttribute('data-segment-delete'));
          const seg = state.segments.find((s) => s.id === id);
          const ok = await window.confirmModal(
            `Delete the segment “${seg ? seg.name : ''}”? The contacts in it stay in your audience — only the grouping goes.`,
            { title: 'Delete segment?', confirmLabel: 'Delete segment' },
          );
          if (!ok) return;
          await api(SEGMENTS_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id }),
          });
          if (String(state.filters.segmentId) === String(id)) state.filters.segmentId = '';
          await loadSegments();
          await loadContacts();
          return;
        }
        const edit = e.target.closest('[data-segment-rules]');
        if (edit) {
          const seg = state.segments.find((x) => x.id === Number(edit.getAttribute('data-segment-rules')));
          if (seg) openRuleModal(seg);
          return;
        }
        const pick = e.target.closest('[data-segment]');
        if (!pick) return;
        state.filters.segmentId = pick.getAttribute('data-segment') || '';
        state.page = 1;
        renderSegments();
        loadContacts();
      });
    });

    $('aud-new-key')?.addEventListener('click', async () => {
      const name = await window.promptModal('What is this key for?', {
        title: 'New API key', placeholder: 'Shop checkout', confirmLabel: 'Create key',
      });
      if (!name) return;
      try {
        const res = await api(KEYS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', name }),
        });
        await loadApiKeys();
        // ⚠️ Shown once, and said to be once. The stored form is a hash — there is no endpoint that
        // could return it later, and telling somebody to "check it in settings" would be a lie.
        await window.copyOnceModal(res.key, {
          title: 'Your new API key',
          message: 'Copy this now, because it is not shown again.',
          copyLabel: 'Copy key',
          note: `For your developer: send it as an Authorization: Bearer header to ${esc(location.origin)}/api/v1`,
        });
      } catch (err) { window.showToast(err.message); }
    });

    $('aud-new-field')?.addEventListener('click', createCustomField);

    $('aud-new-rule-segment')?.addEventListener('click', () => openRuleModal(null));

    $('aud-new-tag')?.addEventListener('click', createTag);

    $('aud-bulk-tag')?.addEventListener('click', async () => {
      const tags = state.segments.filter((s) => s.kind === 'tag');
      if (!tags.length) { window.showToast('Create a tag first.'); return; }
      const choice = await window.choiceModal('Tag the selected contacts as…',
        tags.map((t) => ({ label: t.name, value: String(t.id) })));
      if (!choice) return;
      try {
        await api(CONTACTS_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'segment', segmentId: Number(choice), contactIds: [...state.selected] }),
        });
        window.showToast('Tagged.');
        await loadSegments();
        await loadContacts();
      } catch (err) { window.showToast(err.message); }
    });
    document.querySelectorAll('[data-aud-rule-close]').forEach((el) => el.addEventListener('click', closeRuleModal));

    const newSeg = $('aud-new-segment');
    if (newSeg) {
      newSeg.addEventListener('click', async () => {
        const name = await window.promptModal('Name this segment', { title: 'New segment', placeholder: 'Weekly newsletter', confirmLabel: 'Create' });
        if (!name) return;
        try {
          await api(SEGMENTS_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'create', name }),
          });
          await loadSegments();
        } catch (err) { window.showToast(err.message); }
      });
    }

    const tbody = $('aud-rows');
    if (tbody) {
      tbody.addEventListener('click', (e) => {
        // Near misses on the tick box must not open the contact, nor must selecting text to copy it.
        if (e.target.closest('[data-no-open]')) return;
        if (!e.target.closest('button') && String(window.getSelection?.() || '')) return;
        const open = e.target.closest('[data-open]');
        if (open) { openDetail(Number(open.getAttribute('data-open'))); return; }
      });
      tbody.addEventListener('change', (e) => {
        const box = e.target.closest('[data-select]');
        if (!box) return;
        const id = Number(box.getAttribute('data-select'));
        if (box.checked) state.selected.add(id); else state.selected.delete(id);
        renderBulk();
      });
    }


    const pager = $('aud-pager');
    if (pager && window.ListPager) {
      window.ListPager.bind(pager, 'data-aud-page', (n) => { state.page = n; renderRows(); });
    }

    const bulkUnsub = $('aud-bulk-unsub');
    if (bulkUnsub) {
      bulkUnsub.addEventListener('click', async () => {
        const emails = selectedEmails();
        if (!emails.length) return;
        const ok = await window.confirmModal(
          `Unsubscribe ${emails.length} ${emails.length === 1 ? 'contact' : 'contacts'}? They will not receive anything from any of your assistants again.`,
          { title: 'Unsubscribe these contacts?', confirmLabel: 'Unsubscribe' },
        );
        if (!ok) return;
        await setStatus(emails, 'unsubscribed');
      });
    }

    const bulkSegment = $('aud-bulk-segment');
    if (bulkSegment) {
      bulkSegment.addEventListener('click', async () => {
        // Manual segments only: a dynamic one works its members out for itself, and a tag has its
        // own button. Offering either here would be a control that reports success and does nothing.
        const targets = state.segments.filter((s) => s.kind !== 'dynamic' && s.kind !== 'tag');
        if (!targets.length) { window.showToast('Create a segment first.'); return; }
        const choice = await window.choiceModal('Add the selected contacts to…',
          targets.map((s) => ({ label: s.name, value: String(s.id) })));
        if (!choice) return;
        await api(CONTACTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'segment', segmentId: Number(choice), contactIds: [...state.selected] }),
        });
        window.showToast('Added to the segment.');
        await loadSegments();
        await loadContacts();
      });
    }

    // Detail panel — delegated so the buttons rendered into it need no re-binding.
    const detail = $('aud-detail');
    if (detail) {
      detail.addEventListener('change', (e) => { if (e.target.id === 'aud-edit-source') pickSource(e.target); });
      // Submit, not a click, so Enter in any box saves.
      detail.addEventListener('submit', (e) => {
        if (e.target.id !== 'aud-edit-form') return;
        e.preventDefault();
        saveEdit();
      });
      detail.addEventListener('click', async (e) => {
        if (e.target.closest('[data-aud-close]')) {
          if (await canLeaveEdit()) { state.editing = false; hide(detail); }
          return;
        }
        if (e.target.closest('#aud-edit')) { renderEditForm(); return; }
        // Added to the open form rather than redrawing it, which would lose what has been typed.
        if (e.target.closest('#aud-edit-new-field')) {
          const field = await createCustomField();
          if (field && $('aud-edit-customs')) {
            $('aud-edit-customs').insertAdjacentHTML('beforeend', editCustom(field, ''));
            $(`aud-edit-custom-${field.id}`).focus();
          }
          return;
        }
        if (e.target.closest('#aud-edit-new-tag')) {
          const tag = await createTag();
          if (tag && $('aud-edit-tags')) $('aud-edit-tags').insertAdjacentHTML('beforeend', editTick(tag, true));
          return;
        }
        if (e.target.closest('#aud-edit-cancel')) {
          if (await canLeaveEdit()) await openDetail(state.detailId);
          return;
        }
        const unsub = e.target.closest('[data-aud-unsub]');
        if (unsub) { await setStatus([unsub.getAttribute('data-aud-unsub')], 'unsubscribed'); return; }
        const resub = e.target.closest('[data-aud-resub]');
        if (resub) {
          const ok = await window.confirmModal(
            RESUBSCRIBE_WARNING,
            // Not the default red: this one is not destructive. An ordinary next step is primary.
            { title: 'Mark as subscribed?', confirmLabel: 'Mark as subscribed', tone: 'primary' },
          );
          if (ok) await setStatus([resub.getAttribute('data-aud-resub')], 'subscribed');
          return;
        }
        const del = e.target.closest('[data-aud-delete]');
        if (del) {
          const ok = await window.confirmModal(
            'If they unsubscribed, we keep that on record, so adding or importing them again won’t start their emails. They can sign up again themselves at any time, and we’ll record their new consent.',
            { title: 'Remove this contact?', confirmLabel: 'Remove' },
          );
          if (ok) await deleteContact(Number(del.getAttribute('data-aud-delete')));
        }
      });
    }

    $('aud-form-btn')?.addEventListener('click', () => window.SignupForms?.open());

    // Add-contact modal
    $('aud-add-btn')?.addEventListener('click', () => {
      ['aud-add-email', 'aud-add-first', 'aud-add-last', 'aud-add-company'].forEach((id) => { const el = $(id); if (el) el.value = ''; });
      const from = $('aud-add-source');
      if (from) {
        from.innerHTML = optionsHtml([...sourceOptions(['manual', 'web_form']), NEW_SOURCE_OPTION], 'manual');
        from.dataset.last = 'manual';
      }
      show($('aud-add-modal'), 'flex');
    });
    document.querySelectorAll('[data-aud-add-close]').forEach((el) => el.addEventListener('click', () => hide($('aud-add-modal'))));
    $('aud-add-source')?.addEventListener('change', (e) => pickSource(e.target));
    $('aud-add-save')?.addEventListener('click', async () => {
      const email = ($('aud-add-email')?.value || '').trim();
      if (!email) { window.showToast('Enter an email address.'); return; }
      try {
        const { contact } = await api(CONTACTS_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'create',
            email,
            firstName: $('aud-add-first')?.value,
            lastName: $('aud-add-last')?.value,
            company: $('aud-add-company')?.value,
            source: $('aud-add-source')?.value || undefined,
            segmentId: Number($('aud-add-segment')?.value || '') || undefined,
          }),
        });
        hide($('aud-add-modal'));
        window.showToast(contact.status === 'subscribed' ? 'Contact added.'
          : contact.status === 'unsubscribed' ? 'Contact added as unsubscribed, because they unsubscribed before. They won’t be emailed unless they sign up again themselves.'
            : 'Contact added, but they won’t be emailed because of an earlier bounce, spam report or block.', { duration: 8000 });
        await loadContacts();
        await loadSegments();
      } catch (err) { window.showToast(err.message); }
    });

    // Import modal
    $('aud-import-btn')?.addEventListener('click', () => {
      importRows = [];
      const file = $('aud-import-file'); if (file) file.value = '';
      const consent = $('aud-import-consent'); if (consent) consent.checked = false;
      hide($('aud-import-preview'));
      hide($('aud-import-progress'));
      updateImportButton();
      show($('aud-import-modal'), 'flex');
    });
    document.querySelectorAll('[data-aud-import-close]').forEach((el) => el.addEventListener('click', () => hide($('aud-import-modal'))));
    $('aud-import-file')?.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) readImportFile(f);
    });
    $('aud-import-consent')?.addEventListener('change', updateImportButton);
    $('aud-import-start')?.addEventListener('click', runImport);
  }

  function selectedEmails() {
    const byId = new Map(state.contacts.map((c) => [c.id, c.email]));
    return [...state.selected].map((id) => byId.get(id)).filter(Boolean);
  }

  // Create a rule-based segment without leaving the current view — the email composer's "Send to"
  // picker opens this so a missing segment no longer means closing the email and going to Audience.
  // Same builder, same server preview, same validation as the Audience view's "+ Rule-based segment".
  // onSaved(segment) receives the created { id, name, kind }.
  window.AudienceSegmentBuilder = {
    async open({ onSaved } = {}) {
      if (!$('aud-rule-modal')) {
        document.body.insertAdjacentHTML('beforeend', RULE_MODAL_HTML);
        document.querySelectorAll('#aud-rule-modal [data-aud-rule-close]').forEach((el) => el.addEventListener('click', closeRuleModal));
      }
      // The builder offers conditions on tags and custom fields, so it needs both lists.
      await Promise.all([loadCustomFields(), loadSegments()]);
      openRuleModal(null);
      ruleOnSaved = typeof onSaved === 'function' ? onSaved : null;
    },
  };

  window.initAudience = async function initAudience() {
    state.page = 1;
    state.selected.clear();
    state.filters = emptyFilters();
    state.groupBy = '';
    state.sort = { key: 'added', dir: 'desc' };
    state.columns = loadColumnPref();
    renderHead();
    fillSourceSelect();
    wire();
    // Only custom fields gate the list (they are the table's columns). Segments and API keys, a
    // folded-away panel, load alongside instead of holding the contacts back behind them.
    const sidebar = Promise.all([loadSegments(), loadApiKeys()]);
    await loadCustomFields();
    await loadContacts();
    await sidebar;
  };
})();
