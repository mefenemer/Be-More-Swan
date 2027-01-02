/**
 * src/components/assistant-mailbox.js — the Email Assistant's "Emails" tab (docs/email-assistant-plan.md §5.1)
 * and the side-menu Inbox (inbox.html, inbox.js). ONE component on purpose: the same mailbox, drafts, rules and
 * Done list, so what is done in one place shows in the other.
 *
 *   window.AssistantMailbox.init({ page: 'inbox', open })                 (inbox.js; open = { mailboxId, messageId, clientId })
 *   window.AssistantMailbox.init({ hub, assistantId, assistantName })   (assistants.js, hubTab kind 'mailbox')
 *   window.AssistantMailbox.refresh()                                     (each time the tab opens)
 *   window.AssistantMailbox.renderReview(container)                       (the Review tab, reviewQueue source 'mailbox')
 *   window.AssistantMailbox.reviewSummary()                               (the Review tab's badge + Needs-you rows)
 *
 * Reads netlify/functions/mailboxes.ts — the SIGNED-IN person's own mailboxes only:
 * connect an Outlook or Gmail mailbox, see email sorted into categories with a priority and a one-line
 * summary, open one (its text is fetched from the mailbox then and not stored), move it to another category (in this
 * list only; the sender is remembered), mark senders private (never sent to AI), refresh, disconnect.
 * Phase 2a: draft a reply (edit it; Shorter / Longer / Redraft; Send in the thread or Save to drafts —
 * each after a confirm), clean-up batches (untick any; Archive or Move to trash after a confirm), and a
 * Done list with Undo. Nothing is sent or moved without the owner pressing the button for it.
 * Where the Clients page is on, each email shows the client it is from, and can become a task or a client.
 * Laid out like a mail app: ONE list of every email, filtered by the buttons and grouped by the picker above it.
 * An email (or a new one being written) opens in a pane that slides in from the right, beside the list.
 * Renders into the Data Hub's own hosts (#datahub-toolbar, #datahub-table-host), which this tab owns.
 */
(function () {
  'use strict';
  const API = '/.netlify/functions/mailboxes';
  const state = {
    assistantId: null, data: null, mailboxId: null, addOpen: false, loadSeq: 0,
    pill: 'all',              // which emails show (pillDefs)
    group: 'needs',           // how the list is grouped (GROUPS); remembered in this browser
    folded: new Set(),        // group keys folded shut
    openId: null,             // the email in the side pane
    composing: false,         // the side pane shows the new email instead
    settingsOpen: false,
    bodies: new Map(), busy: false,
    // Phase 2a
    actions: [], cleanup: [], undoDays: 30, cleanupChunk: 25, archiveRules: [], labelsOn: false,
    drafting: new Set(),      // message ids with a draft being written
    draftText: new Map(),     // action id → the text in the editor (saved on blur, sent as shown)
    sent: null,               // the Sent view: { mailboxId, items, next, loading, error }, read live and kept in this page only
    openSent: null,           // the sent email in the side pane (the provider's id)
    gapAnswers: new Map(),    // action id → Map of gap → what the owner typed for it
    cleanupSel: new Map(),    // batch key → Set of message ids still ticked
    cleanupOpen: new Set(),   // batch keys showing their emails
    inbox: false,             // true on the side-menu Inbox, false on the assistant's Emails tab
    openAfterLoad: null,      // { mailboxId, messageId, clientId } to show once loaded (from the Clients page or a notification)
    clientId: null,           // showing one client's email only
    search: '',
    compose: null,            // a new email being written: { to, subject, body }
    files: new Map(),         // message id → { attachments, hasAttachments }
    openDraftsAfterLoad: false, // the Review tab sent the user here to finish a draft
  };
  const GROUP_KEY = 'bms.inboxGroup';
  try { state.group = localStorage.getItem(GROUP_KEY) || 'needs'; } catch { /* the default */ }
  const GAP_RE = /\[check:[^\]]*\]/gi;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // dialogs.js showToast takes { icon, tone }: tone 'error' keeps it up longer and announces it (role=alert).
  const toast = (msg, kind) => (window.showToast
    ? window.showToast(msg, kind === 'error' ? { tone: 'error', icon: '⚠️' } : { icon: '✅' })
    : console.log(msg));
  const host = () => document.getElementById(state.inbox ? 'inbox-list' : 'datahub-table-host');
  const bar = () => document.getElementById(state.inbox ? 'inbox-toolbar' : 'datahub-toolbar');
  /** The Inbox page has its own heading, so its bar holds only the mailbox and the buttons. */
  const head = ({ chip = '', right = '' } = {}) => (state.inbox
    ? `<div class="tab-head"><div class="tab-head-left">${chip}</div><div class="tab-head-right">${right}</div></div>`
    : window._tabHead ? window._tabHead({ title: 'Emails', chip, right }) : '<h2 class="text-lg font-extrabold">Emails</h2>');
  const clientOf = (m) => (m && m.clientId ? (state.data.clients || []).find((c) => c.id === m.clientId) : null);

  const PRIORITY_CHIP = {
    now: 'bg-red-100 text-red-800', today: 'bg-amber-100 text-amber-800', week: 'bg-blue-50 text-blue-800', whenever: 'bg-gray-100 text-gray-600',
  };
  // Connect outcomes coming back from mailbox-oauth.ts (?mailbox=connected / ?mailbox_error=…).
  const CONNECT_ERRORS = {
    access_denied: 'The sign-in was cancelled, so nothing was connected. (With Gmail, this also happens while Google is still reviewing the app and your address is not on its list of test users.)',
    admin_approval_needed: 'Your organisation needs an administrator to approve Be More Swan before you can connect this mailbox. Ask your Microsoft 365 or Google Workspace admin to allow the app, then try again.',
    scope_missing: 'Permission to read this mailbox was not given, so it was not connected. Try again and tick every permission on the sign-in screen.',
    not_available: 'The Email Assistant is not switched on for this workspace yet.',
    not_configured: 'Connecting this kind of mailbox is not set up on this site yet.',
    csrf_fail: 'That sign-in link had expired or was started by someone else. Please press Connect again.',
  };

  function when(iso) {
    if (!iso) return '';
    const d = new Date(iso); const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const days = Math.floor((now - d) / 86400000);
    return days < 7 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  const PROVIDER_NAME = { outlook: 'Outlook', gmail: 'Gmail' };
  const providerName = (p) => PROVIDER_NAME[p] || 'your email';

  function connectUrl(provider) {
    const p = provider === 'gmail' ? 'gmail' : 'outlook';
    return `/api/mailbox-oauth/${p}/connect?${state.inbox ? 'from=inbox' : `assistantId=${encodeURIComponent(state.assistantId)}`}`;
  }

  function showConnectOutcome() {
    // workspace.html lifts these off the URL (it clears the query string when it opens an assistant);
    // the URL is read too, for a page that keeps it.
    const lifted = window._mailboxConnectOutcome;
    window._mailboxConnectOutcome = null;
    const qp = new URLSearchParams(location.search);
    const ok = (lifted && lifted.connected) || qp.get('mailbox') === 'connected';
    const err = (lifted && lifted.error) || qp.get('mailbox_error');
    if (!ok && !err) return;
    if (ok) toast('Mailbox connected. The last 14 days are being sorted now. It takes a minute or two.');
    else if (window.alertModal) window.alertModal(CONNECT_ERRORS[err] || 'Connecting the mailbox did not work. Please try again.', { title: 'Mailbox not connected' });
    qp.delete('mailbox'); qp.delete('mailbox_error');
    history.replaceState(null, '', `${location.pathname}${qp.toString() ? `?${qp}` : ''}${location.hash}`);
  }

  async function load() {
    // seen=1: this IS the Emails tab, so the "needs you now" notification has done its job (the Results cards don't send it).
    // A newer load (the owner switched mailbox again) owns the screen: an older answer changes nothing.
    const seq = ++state.loadSeq;
    const res = await fetch(API + '?seen=1', { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (seq !== state.loadSeq) return false;
    if (!res.ok) throw new Error(data.error || 'Could not load your email.');
    state.data = data;
    // Asked to show one email or one client's: open the mailbox it is in.
    const ask = state.openAfterLoad; state.openAfterLoad = null;
    if (ask) {
      const found = (data.messages || []).find((m) => (ask.messageId ? m.id === ask.messageId : ask.clientId && m.clientId === ask.clientId));
      state.mailboxId = found ? found.mailboxId : ask.mailboxId || state.mailboxId;
      state.pill = 'all';
      if (ask.clientId) state.clientId = ask.clientId;
      if (ask.messageId) {
        if (found) { state.openId = found.id; state.showId = found.id; loadBody(found.id).then(() => markRead(found.id, true)); }
        else toast('That email is no longer in your inbox.');
      }
    }
    window.bmsInboxBadge?.((data.stats || {}).needsYou);
    if (!state.mailboxId && data.mailboxes && data.mailboxes[0]) state.mailboxId = data.mailboxes[0].id;
    if (state.mailboxId && !(data.mailboxes || []).some((m) => m.id === state.mailboxId)) state.mailboxId = data.mailboxes[0]?.id ?? null;
    // Everything below is per mailbox: start from nothing, so a failed read never shows another mailbox's
    // rules or labels setting (review of #922).
    state.actions = []; state.cleanup = []; state.archiveRules = []; state.labelsOn = false;
    state.undoDays = 30; state.cleanupChunk = 25;
    if (state.mailboxId && (!data.access || data.access === 'owner')) {
      const wanted = state.mailboxId;
      const r = await fetch(`${API}?mailboxId=${encodeURIComponent(wanted)}&actions=1`, { credentials: 'same-origin' });
      const a = await r.json().catch(() => ({}));
      // Switched again while this was loading: this answer belongs to a mailbox no longer shown.
      if (seq !== state.loadSeq || state.mailboxId !== wanted) return false;
      if (r.ok) {
        state.actions = a.actions || []; state.cleanup = a.cleanup || [];
        state.undoDays = a.undoDays || 30; state.cleanupChunk = a.cleanupChunk || 25;
        state.archiveRules = a.archiveRules || []; state.labelsOn = Boolean(a.labelsOn);
        // A batch keeps the user's unticks across a refresh; new emails in it start ticked.
        for (const b of state.cleanup) {
          const prev = state.cleanupSel.get(b.key);
          state.cleanupSel.set(b.key, new Set(prev ? b.messageIds.filter((id) => prev.has(id) || !prev.seen?.has(id)) : b.messageIds));
          state.cleanupSel.get(b.key).seen = new Set(b.messageIds);
        }
      }
    }
  }

  const waitingReplyFor = (messageId) => state.actions.find((a) => a.kind === 'reply' && a.status === 'waiting' && a.messageId === messageId);
  const draftTextOf = (a) => (state.draftText.has(a.id) ? state.draftText.get(a.id) : (a.body || ''));
  const gapsIn = (text) => (String(text).match(GAP_RE) || []).map((g) => g.replace(/^\[check:\s*/i, '').replace(/\]$/, '').trim());

  function privacyNote() {
    return `<p class="text-xs text-gray-600 leading-relaxed">Only you can see this mailbox in Be More Swan — not your workspace's owner or admins.
      We keep each email's sender, subject, date and our one-line summary. We don't keep the text of your emails or any attachments:
      we fetch an email's text from your mailbox when you open it or when it's being sorted. Opening one marks it as read in your mailbox too. Nothing is sent, moved or deleted unless you press the button for it; we add a "Swan" label showing each email's category, which you can turn off.</p>`;
  }

  // Connect buttons for each provider this site can connect (mailboxes.ts `providers`). Used by the first
  // connect and by "Add another mailbox" — the server allows several mailboxes per person (mailbox-oauth.ts).
  function connectButtons() {
    const prov = state.data.providers || {};
    return `${prov.outlook !== false ? `<a href="${esc(connectUrl('outlook'))}" class="btn-primary inline-flex items-center px-4 py-2 text-sm font-bold rounded-lg" data-mailbox-connect="outlook">Connect Outlook</a>` : ''}
          ${prov.gmail ? `<a href="${esc(connectUrl('gmail'))}" class="btn-primary inline-flex items-center px-4 py-2 text-sm font-bold rounded-lg" data-mailbox-connect="gmail">Connect Gmail</a>` : ''}
          <span class="text-xs text-gray-500">${prov.gmail ? 'Outlook: Microsoft 365 and Outlook.com. Gmail: Gmail and Google Workspace.' : 'Microsoft 365 and Outlook.com. Gmail is coming soon.'}</span>`;
  }

  // Nothing connected yet: the page is one clear prompt, buttons first and the small print under them.
  function renderConnect() {
    const prov = state.data.providers || {};
    const canConnect = prov.outlook !== false || prov.gmail;
    bar().innerHTML = state.inbox ? '' : head();
    host().innerHTML = `
      <div class="tab-card p-6">
        <div class="max-w-xl mx-auto text-center space-y-4 py-6">
          <svg class="mx-auto text-emerald-600" width="48" height="48" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M3 8l9 6 9-6M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
          <h2 class="text-2xl font-extrabold text-gray-900">Connect your email to get started</h2>
          <p class="text-sm text-gray-700">${state.inbox ? 'Read, answer and tidy your email here instead of going to your own inbox. Each email is put in a category and summed up in a line, and what needs you today comes first.' : 'Your Email Assistant reads your inbox, puts each email in a category, says what needs you today, and sums each one up in a line.'}</p>
          ${canConnect
    ? `<div class="flex flex-wrap items-center justify-center gap-3">${connectButtons()}</div>
          <p class="text-sm text-gray-700">You sign in with ${[prov.outlook !== false && 'Microsoft', prov.gmail && 'Google'].filter(Boolean).join(' or ')}, then come straight back here. We never see your password.</p>
          <div class="text-left border-t border-gray-200 pt-4">${privacyNote()}</div>`
    : '<p class="text-sm font-semibold text-gray-700">Connecting email is not set up on this site yet.</p>'}
        </div>
      </div>`;
  }

  function renderUnavailable() {
    bar().innerHTML = head();
    host().innerHTML = `<div class="tab-card p-6 text-sm text-gray-700">${state.inbox ? 'Email isn’t switched on for this workspace yet.' : 'The Email Assistant is not switched on for this workspace yet.'}</div>`;
  }

  function messagesFor(mailboxId) {
    return (state.data.messages || []).filter((m) => m.mailboxId === mailboxId && (!state.clientId || m.clientId === state.clientId));
  }

  const needsYou = (m) => m.priority === 'now' || m.priority === 'today';

  /** What the list can show: the buttons (all … pending), the categories (a picker), and the two other views. */
  function pillDefs(msgs) {
    const cats = state.data.categories || [];
    const count = (fn) => msgs.filter(fn).length;
    const drafts = state.actions.filter((a) => a.kind === 'reply' && a.status === 'waiting').length;
    const toClear = state.cleanup.reduce((n, b) => n + b.messageIds.length, 0);
    const done = state.actions.filter((a) => a.status !== 'waiting').length;
    return [
      { key: 'all', label: 'All', n: msgs.length },
      { key: 'needs', label: 'Needs you', n: count(needsYou), waiting: true },
      { key: 'unread', label: 'Unread', n: count((m) => !m.isRead) },
      { key: 'drafts', label: 'Drafts', n: drafts, waiting: true },
      { key: 'sent', label: 'Sent', n: null },
      ...(state.data.clients && !state.clientId ? [{ key: 'clients', label: 'Clients', n: count((m) => m.clientId) }] : []),
      ...(count((m) => m.sortedBy === 'pending') ? [{ key: 'pending', label: 'Being sorted', n: count((m) => m.sortedBy === 'pending') }] : []),
      // Only categories that hold email.
      ...cats.map((c) => ({ key: `cat:${c.key}`, label: c.label, n: count((m) => m.category === c.key) })).filter((p) => p.n > 0),
      ...(toClear ? [{ key: 'cleanup', label: 'Clean-up', n: toClear }] : []),
      ...(done ? [{ key: 'done', label: 'Done', n: done }] : []),
    ];
  }

  function filtered(msgs) {
    if (state.pill === 'needs') return msgs.filter(needsYou)
      .sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'now' ? -1 : 1));
    // The one being read stays in Unread until it is closed, so the list doesn't jump.
    if (state.pill === 'unread') return msgs.filter((m) => !m.isRead || m.id === state.openId);
    if (state.pill === 'clients') return msgs.filter((m) => m.clientId);
    if (state.pill === 'pending') return msgs.filter((m) => m.sortedBy === 'pending');
    if (state.pill === 'drafts') return msgs.filter((m) => waitingReplyFor(m.id));
    if (state.pill.startsWith('cat:')) return msgs.filter((m) => m.category === state.pill.slice(4));
    return msgs;
  }

  /** The emails on show after the filter and the search, in the order they are listed. */
  function shown(msgs) {
    const q = state.search.trim().toLowerCase();
    return filtered(msgs).filter((m) => !q || [m.fromName, m.fromAddress, m.subject, m.summary, (clientOf(m) || {}).name].some((x) => String(x || '').toLowerCase().includes(q)));
  }

  const groupDefs = () => [['needs', 'Needs you first'], ['category', 'Category'], ...(state.data.clients ? [['client', 'Client']] : []), ['date', 'Date'], ['none', 'No groups']];

  function dayGroup(iso) {
    const t = new Date(iso || 0); const day = new Date(); day.setHours(0, 0, 0, 0);
    if (t >= day) return 'Today';
    day.setDate(day.getDate() - 1); if (t >= day) return 'Yesterday';
    day.setDate(day.getDate() - 5); return t >= day ? 'Earlier this week' : 'Older';
  }

  /** The list in groups: [{ key, label, items }]. An email is in exactly one. Pure but for `state`. */
  function grouped(list) {
    const by = groupDefs().some(([k]) => k === state.group) ? state.group : 'needs';
    if (by === 'none') return [{ key: 'none', label: '', items: list }];
    const catLabel = new Map((state.data.categories || []).map((c) => [c.key, c.label]));
    const of = {
      needs: (m) => (needsYou(m) ? 'Needs you' : 'Everything else'),
      category: (m) => catLabel.get(m.category) || 'Being sorted',
      client: (m) => (clientOf(m) ? clientOf(m).name : 'Not from a client'),
      date: (m) => dayGroup(m.receivedAt),
    }[by];
    const groups = new Map();
    for (const m of list) { const l = of(m); groups.has(l) ? groups.get(l).push(m) : groups.set(l, [m]); }
    const order = { needs: ['Needs you', 'Everything else'], category: [...catLabel.values()], date: ['Today', 'Yesterday', 'Earlier this week', 'Older'] }[by];
    const labels = [...groups.keys()].sort(order ? (a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)
      : (a, b) => (a === 'Not from a client') - (b === 'Not from a client') || a.localeCompare(b));
    if (by === 'needs') groups.get('Needs you')?.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'now' ? -1 : 1));
    return labels.map((l) => ({ key: `${by}:${l}`, label: l, items: groups.get(l) }));
  }

  const ICON = {
    archive: 'M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4',
    trash: 'M19 7l-.9 12.1A2 2 0 0116.1 21H7.9a2 2 0 01-2-1.9L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
    close: 'M6 18L18 6M6 6l12 12', prev: 'M5 15l7-7 7 7', next: 'M19 9l-7 7-7-7', fold: 'M19 9l-7 7-7-7',
  };
  const svg = (k) => `<svg class="w-4 h-4" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${ICON[k]}"/></svg>`;
  const iconBtn = (k, label, attrs) => `<button type="button" class="mbx-icon" aria-label="${esc(label)}" title="${esc(label.split(':')[0])}" ${attrs}>${svg(k)}</button>`;

  const CSS = `
    .mbx-list{container-type:inline-size}
    .mbx-filters{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;padding:.75rem 1rem;border-bottom:1px solid #e5e7eb}
    .mbx-chip{display:inline-flex;align-items:center;gap:.375rem;min-height:32px;padding:.25rem .75rem;border:1px solid #e5e7eb;border-radius:999px;background:#fff;font-size:.8125rem;font-weight:600;color:#4b5563;cursor:pointer}
    .mbx-chip:hover{background:#f9fafb}
    .mbx-chip[aria-pressed="true"]{background:#fdf2f8;border-color:#d6006b;color:#a80054}
    .mbx-pick{font-size:.8125rem;border:1px solid #e5e7eb;border-radius:.5rem;padding:.3rem .5rem;background:#fff;min-height:32px;max-width:12rem}
    .mbx-group{display:flex;align-items:center;gap:.5rem;width:100%;padding:.5rem 1rem;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-size:.75rem;font-weight:700;color:#4b5563;cursor:pointer;text-align:left}
    .mbx-group svg{transition:transform .15s}.mbx-group[aria-expanded="false"] svg{transform:rotate(-90deg)}
    .mbx-row{position:relative;border-bottom:1px solid #f3f4f6}
    .mbx-row:hover{background:#f9fafb}.mbx-row.is-open{background:#fdf2f8}
    .mbx-line{display:grid;grid-template-columns:.5rem 11rem minmax(0,1fr) auto 4rem;align-items:center;gap:.75rem;width:100%;min-height:44px;padding:.5rem 1rem;text-align:left;cursor:pointer;font-size:.875rem;color:#374151}
    .mbx-dot{width:.5rem;height:.5rem;border-radius:999px}.is-unread .mbx-dot{background:#d6006b}
    .mbx-from,.mbx-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .mbx-sum{color:#6b7280}.is-unread .mbx-from,.is-unread .mbx-subj{font-weight:800;color:#111827}
    .mbx-tags{display:flex;gap:.25rem;justify-content:flex-end}
    .mbx-tag{display:inline-block;max-width:9rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:.125rem .5rem;border-radius:999px;font-size:.6875rem;font-weight:600}
    .mbx-time{font-size:.75rem;color:#6b7280;text-align:right;white-space:nowrap}
    .mbx-quick{position:absolute;right:.5rem;top:50%;transform:translateY(-50%);display:flex;gap:.25rem;padding-left:.5rem;background:inherit;opacity:0;pointer-events:none}
    .mbx-row:hover .mbx-quick,.mbx-row:focus-within .mbx-quick{opacity:1;pointer-events:auto;background:#f9fafb}
    @media (hover:none){.mbx-quick{display:none}}
    .mbx-icon{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:.5rem;color:#4b5563;cursor:pointer}
    .mbx-icon:hover{background:#e5e7eb}.mbx-icon:disabled{opacity:.35;cursor:default}
    .mbx-line:focus-visible,.mbx-icon:focus-visible,.mbx-chip:focus-visible,.mbx-group:focus-visible{outline:2px solid #d6006b;outline-offset:-2px}
    @container (max-width:640px){
      .mbx-line{grid-template-columns:.5rem minmax(0,1fr) auto;gap:.125rem .625rem}
      .mbx-dot{grid-area:1/1}.mbx-from{grid-area:1/2}.mbx-time{grid-area:1/3}
      .mbx-text{grid-area:2/2/3/4;white-space:normal}.mbx-subj,.mbx-sum{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mbx-dash{display:none}
      .mbx-quick{display:none}
      .mbx-tags{grid-area:3/2/4/4;justify-content:flex-start}
    }
    .mbx-pane{position:fixed;top:64px;right:0;bottom:0;width:min(36rem,100vw);z-index:45;display:flex;flex-direction:column;background:#fff;border-left:1px solid #e5e7eb;box-shadow:-12px 0 32px rgba(17,24,39,.12);outline:none}
    /* The floating "Resume setup" button sits top-centre, over the pane's own close and next buttons. */
    body:has(.mbx-pane) #setup-wizard-fab{visibility:hidden}
    .mbx-pane.mbx-in{animation:mbx-in .2s ease-out}
    @keyframes mbx-in{from{transform:translateX(100%)}to{transform:none}}
    .mbx-pane-bar{display:flex;align-items:center;gap:.25rem;padding:.5rem .75rem;border-bottom:1px solid #e5e7eb}
    .mbx-pane-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:1.25rem}
    .mbx-pane-foot{flex:0 1 auto;max-height:60%;overflow-y:auto;border-top:1px solid #e5e7eb;padding:.75rem 1.25rem;background:#fff}
    @media (max-width:767px){.mbx-pane{top:0;width:100vw;z-index:60;border-left:0}}
    @media (prefers-reduced-motion:reduce){.mbx-pane.mbx-in{animation:none}.mbx-group svg{transition:none}}`;

  function rowHtml(m) {
    const pr = state.data.priorities || {};
    const cat = (state.data.categories || []).find((c) => c.key === m.category);
    const c = clientOf(m);
    const tag = (cls, text, sr = '') => `<span class="mbx-tag ${cls}">${sr ? `<span class="sr-only">${sr}</span>` : ''}${esc(text)}</span>`;
    const tags = [
      !m.priority ? tag('bg-gray-100 text-gray-600', 'Sorting…') : needsYou(m) ? tag(PRIORITY_CHIP[m.priority], pr[m.priority] || m.priority) : '',
      waitingReplyFor(m.id) ? tag('bg-gray-900 text-white', 'Draft') : '',
      c && state.group !== 'client' ? tag('bg-blue-50 text-blue-800', c.name, 'Client: ') : '',
      cat && state.group !== 'category' ? tag('bg-gray-100 text-gray-700', cat.label) : '',
    ].join('');
    const from = m.fromName || m.fromAddress || 'Unknown sender';
    return `<li class="mbx-row${m.isRead ? '' : ' is-unread'}${m.id === state.openId && !state.composing ? ' is-open' : ''}" data-mbx-row="${m.id}">
      <button type="button" class="mbx-line" data-mbx-open="${m.id}" aria-expanded="${m.id === state.openId && !state.composing}">
        <span class="mbx-dot">${m.isRead ? '' : '<span class="sr-only">Unread</span>'}</span>
        <span class="mbx-from">${esc(from)}</span>
        <span class="mbx-text"><span class="mbx-subj">${esc(m.subject || '(no subject)')}</span>${m.summary ? `<span class="mbx-sum"><span class="mbx-dash"> · </span>${esc(m.summary)}</span>` : ''}</span>
        <span class="mbx-tags">${tags}</span>
        <span class="mbx-time">${esc(when(m.receivedAt))}</span>
      </button>
      <span class="mbx-quick">${iconBtn('archive', `Archive: ${m.subject || from}`, `data-mbx-move="archive" data-mbx-msg="${m.id}"`)}${iconBtn('trash', `Delete: ${m.subject || from}`, `data-mbx-move="trash" data-mbx-msg="${m.id}"`)}</span>
    </li>`;
  }

  /** The email being read, in the side pane. */
  function emailPane(m, prov, ids) {
    const cats = state.data.categories || [];
    const pr = state.data.priorities || {};
    const body = state.bodies.get(m.id);
    const at = ids.indexOf(m.id);
    const small = (label, attrs) => `<button type="button" class="btn-secondary border px-3 py-1.5 text-xs font-bold rounded-lg" ${attrs}>${label}</button>`;
    return `<section class="mbx-pane" role="dialog" aria-labelledby="mbx-pane-title" tabindex="-1" data-mbx-pane="${m.id}">
      <div class="mbx-pane-bar">
        ${iconBtn('close', 'Close', 'data-mbx-close')}
        ${iconBtn('prev', 'Previous email', `data-mbx-step="${ids[at - 1] ?? ''}" ${at > 0 ? '' : 'disabled'}`)}
        ${iconBtn('next', 'Next email', `data-mbx-step="${ids[at + 1] ?? ''}" ${at >= 0 && at < ids.length - 1 ? '' : 'disabled'}`)}
        <span class="ml-auto"></span>
        ${small('Archive', `data-mbx-move="archive" data-mbx-msg="${m.id}"`)}
        ${small('Delete', `data-mbx-move="trash" data-mbx-msg="${m.id}"`)}
        ${needsYou(m) || (m.sortedBy === 'pending' && !m.priority) ? small('Dealt with', `data-mbx-dealt="${m.id}"`) : ''}
      </div>
      <div class="mbx-pane-body space-y-3" data-mbx-scroll>
        <h2 id="mbx-pane-title" class="text-lg font-extrabold text-gray-900 break-words">${esc(m.subject || '(no subject)')}</h2>
        <div class="text-sm text-gray-700 break-words"><span class="font-bold text-gray-900">${esc(m.fromName || m.fromAddress || 'Unknown sender')}</span>${m.fromName && m.fromAddress ? ` <span class="text-gray-500">${esc(m.fromAddress)}</span>` : ''}
          <div class="text-xs text-gray-500 mt-0.5">${m.receivedAt ? esc(new Date(m.receivedAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : ''}</div></div>
        ${m.summary || (m.reason && needsYou(m)) ? `<div class="text-sm bg-gray-50 border border-gray-100 rounded-lg p-3">
          ${m.summary ? `<p class="text-gray-800"><span class="font-bold">In short:</span> ${esc(m.summary)}</p>` : ''}
          ${m.reason && needsYou(m) ? `<p class="text-xs text-amber-700 mt-1">${esc(pr[m.priority] || '')}: ${esc(m.reason)}</p>` : ''}</div>` : ''}
        <div class="text-sm text-gray-800 whitespace-pre-wrap break-words">${body == null ? `Fetching this email from ${esc(prov)}…` : esc(body)}</div>
        ${filesHtml(m, prov)}
        <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-gray-100">
          <label class="sr-only" for="mbx-cat-${m.id}">Category</label>
          <select id="mbx-cat-${m.id}" data-mbx-cat="${m.id}" class="mbx-pick">
            ${!m.category ? '<option value="" selected disabled>Being sorted</option>' : ''}
            ${cats.filter((c) => c.key !== 'private').map((c) => `<option value="${esc(c.key)}"${c.key === m.category ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
            ${m.category === 'private' ? '<option value="private" selected disabled>Private</option>' : ''}
          </select>
          ${m.isRead ? small('Mark as unread', `data-mbx-unread="${m.id}"`) : ''}
          ${state.data.clients ? `${small('Add a task', `data-mbx-task="${m.id}"`)}
          ${clientOf(m) ? small(`Open client: ${esc(clientOf(m).name)}`, `data-mbx-client="${m.clientId}"`) : m.fromAddress && window.ClientLink ? small('Make a client', `data-mbx-makeclient="${m.id}"`) : ''}` : ''}
        </div>
        <div class="flex flex-wrap gap-3 text-xs">
          ${m.webLink ? `<a class="tab-link" href="${esc(m.webLink)}" target="_blank" rel="noopener noreferrer">Open in ${esc(prov)}</a>` : ''}
          ${m.fromAddress && m.category !== 'private' ? `<button type="button" class="tab-link" data-mbx-private="${esc(m.fromAddress)}">Keep this sender private</button>` : ''}
          ${m.fromAddress ? `<button type="button" class="tab-link" data-mbx-rule="${esc(m.fromAddress)}">Always archive from this sender…</button>` : ''}
          ${m.category === 'newsletters' ? `<button type="button" class="tab-link" data-mbx-unsub="${m.id}">Unsubscribe</button>` : ''}
        </div>
      </div>
      <div class="mbx-pane-foot">${replyHtml(m, prov)}</div>
    </section>`;
  }

  function filesHtml(m, prov) {
    const f = state.files.get(m.id);
    if (!f || !f.hasAttachments) return '';
    const names = (f.attachments || []).map(esc).join(', ');
    return `<p class="text-xs text-gray-600">${names ? `Attached: ${names}.` : 'This email has something attached.'} ${m.webLink ? `Open the email in ${esc(prov)} to see ${(f.attachments || []).length > 1 ? 'them' : 'it'}.` : ''}</p>`;
  }

  /** What the draft still needs from its owner: a box per question, then one button that writes the answers in. */
  function gapsHtml(a, text, messageId, noAi) {
    const gaps = [...new Set(gapsIn(text))];
    if (!gaps.length) return '<p class="text-xs text-gray-500">Nothing is sent until you press Send.</p>';
    if (noAi) return '<p class="text-xs text-amber-700">Replace or delete the parts in square brackets, then press Send.</p>';
    const typed = state.gapAnswers.get(a.id) || new Map();
    return `<div class="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
      <p class="text-sm font-bold text-gray-900">${gaps.length === 1 ? 'One thing' : `${gaps.length} things`} only you know</p>
      <p class="text-xs text-gray-700">Answer here and your reply is finished for you. Leave a box empty to leave that part out.</p>
      ${gaps.map((g, i) => `<label class="block text-xs font-semibold text-gray-700">${esc(g.charAt(0).toUpperCase() + g.slice(1))}<input id="mbx-gap-${a.id}-${i}" data-mbx-answer="${a.id}" data-gap="${esc(g)}" type="text" maxlength="600" autocomplete="off" value="${esc(typed.get(g) || '')}" class="w-full text-sm font-normal border border-gray-200 rounded-lg px-3 py-1.5 mt-1 bg-white"></label>`).join('')}
      <button type="button" class="btn-primary px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-finish="${messageId}">Finish my reply</button>
    </div>`;
  }

  /** The reply area under an opened email: a draft to edit, or the button that writes one. */
  function replyHtml(m, prov) {
    const a = waitingReplyFor(m.id);
    const noAi = m.category === 'private';
    const write = `<button type="button" class="btn-secondary border px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-write="${m.id}">Write a reply</button>`;
    if (!a && noAi) return `<div class="flex flex-wrap items-center gap-2 pt-1">${write}<p class="text-xs text-gray-500">This sender is private, so their email is never sent to AI and no draft can be written for you.</p></div>`;
    if (state.drafting.has(m.id)) return '<p class="text-sm text-gray-600">Writing a draft…</p>';
    if (!a) {
      return `<div class="flex flex-wrap items-center gap-2 pt-1">
        <label class="sr-only" for="mbx-note-${m.id}">What should the reply say?</label>
        <input id="mbx-note-${m.id}" data-mbx-note="${m.id}" type="text" placeholder="What should it say? (optional)" class="flex-1 min-w-0 text-sm border border-gray-200 rounded-lg px-3 py-1.5" style="min-width:12rem">
        <button type="button" class="btn-primary px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-draftnew="${m.id}">Draft a reply</button>
        ${write}
      </div>`;
    }
    const text = draftTextOf(a);
    const gaps = gapsIn(text).length > 0;
    return `<div class="border border-gray-200 rounded-lg p-3 space-y-2 bg-white" data-mbx-editor="${a.id}">
      <p class="text-xs text-gray-600"><span class="font-semibold">To:</span> ${esc(a.to)} · <span class="font-semibold">Subject:</span> ${esc(a.subject)}</p>
      <div data-mbx-gaps="${a.id}">${gapsHtml(a, text, m.id, noAi)}</div>
      <label class="sr-only" for="mbx-draft-${a.id}">Your reply</label>
      <textarea id="mbx-draft-${a.id}" data-mbx-draft="${a.id}" rows="8" class="w-full text-sm border border-gray-200 rounded-lg p-2">${esc(text)}</textarea>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="${gaps ? 'btn-secondary border' : 'btn-primary'} px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-send="${a.id}" data-mbx-msg="${m.id}">Send</button>
        <button type="button" class="btn-secondary border px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-savedraft="${a.id}" data-mbx-msg="${m.id}">Save to ${esc(prov)} drafts</button>
        ${noAi ? '' : ['shorter', 'longer', 'redraft'].map((k) => `<button type="button" class="tab-link" data-mbx-redraft="${k}" data-mbx-msg="${m.id}">${k[0].toUpperCase()}${k.slice(1)}</button>`).join('')}
        <button type="button" class="tab-link" style="color:#6b7280" data-mbx-dismiss="${a.id}">Throw away</button>
      </div>
    </div>`;
  }

  /** A new email: written here, sent from their own mailbox. Kept in this page's memory until then. */
  function composeHtml(prov) {
    const c = state.compose;
    if (!c || !state.composing) return '';
    const known = (state.data.clients || []).filter((x) => x.email);
    const field = 'w-full text-sm border border-gray-200 rounded-lg px-3 py-2 mt-1 font-normal bg-white';
    return `<section class="mbx-pane" role="dialog" aria-labelledby="mbx-pane-title" tabindex="-1" data-mbx-pane="new">
      <div class="mbx-pane-bar">${iconBtn('close', 'Close', 'data-mbx-composeclose')}<h2 id="mbx-pane-title" class="text-base font-bold text-gray-900">New email</h2></div>
      <form class="mbx-pane-body space-y-3" data-mbx-compose data-mbx-scroll>
      <label class="block text-xs font-bold text-gray-700">To<input name="to" type="text" inputmode="email" autocomplete="off" ${known.length ? 'list="mbx-people"' : ''} value="${esc(c.to)}" class="${field}"></label>
      ${known.length ? `<datalist id="mbx-people">${known.map((x) => `<option value="${esc(x.email)}">${esc(x.name)}</option>`).join('')}</datalist>` : ''}
      <label class="block text-xs font-bold text-gray-700">Subject<input name="subject" type="text" maxlength="250" value="${esc(c.subject)}" class="${field}"></label>
      <label class="block text-xs font-bold text-gray-700">Message<textarea name="body" rows="12" class="${field}">${esc(c.body)}</textarea></label>
      <p class="text-xs text-gray-500">Goes from your own ${esc(prov)} mailbox when you press Send. Files can't be attached here yet: save it to your drafts and add them in ${esc(prov)}.</p>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn-primary px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-sendnew="send">Send</button>
        <button type="button" class="btn-secondary border px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-sendnew="drafts">Save to ${esc(prov)} drafts</button>
        <button type="button" class="tab-link" style="color:#6b7280" data-mbx-composeclose>Cancel</button>
      </div>
      </form>
    </section>`;
  }

  // ── Sent: read live from the mailbox a page at a time, so email sent from Gmail or Outlook itself is there too ──
  const person = (p) => p.name || p.address;
  const sentTo = (m) => m.to.concat(m.cc).map(person).join(', ') || 'No one in To';
  const sentClient = (m) => (state.data.clients || []).find((c) => c.email && m.to.concat(m.cc).some((p) => p.address === c.email.toLowerCase()));
  const sentItems = () => (state.sent && state.sent.mailboxId === state.mailboxId ? state.sent.items : []);

  function sentShown() {
    const q = state.search.trim().toLowerCase();
    return sentItems().filter((m) => (!state.clientId || (sentClient(m) || {}).id === state.clientId)
      && (!q || [m.subject, ...m.to.concat(m.cc).flatMap((p) => [p.name, p.address])].some((x) => String(x || '').toLowerCase().includes(q))));
  }

  function sentHtml() {
    const s = state.sent && state.sent.mailboxId === state.mailboxId ? state.sent : { items: [], loading: true };
    const list = sentShown();
    const groups = new Map();
    for (const m of list) { const l = dayGroup(m.sentAt); groups.has(l) ? groups.get(l).push(m) : groups.set(l, [m]); }
    const rows = [...groups].map(([label, items]) => `<p class="mbx-group" style="cursor:default">${label}</p><ul>${items.map((m) => {
      const on = m.id === state.openSent && !state.composing; const c = sentClient(m);
      return `<li class="mbx-row${on ? ' is-open' : ''}"><button type="button" class="mbx-line" data-mbx-sent="${esc(m.id)}" aria-expanded="${on}">
        <span class="mbx-dot"></span><span class="mbx-from">To: ${esc(sentTo(m))}</span>
        <span class="mbx-text"><span class="mbx-subj">${esc(m.subject || '(no subject)')}</span></span>
        <span class="mbx-tags">${c ? `<span class="mbx-tag bg-blue-50 text-blue-800">${esc(c.name)}</span>` : ''}</span>
        <span class="mbx-time">${esc(when(m.sentAt))}</span></button></li>`;
    }).join('')}</ul>`).join('');
    const note = (t) => `<p class="px-4 py-8 text-sm text-gray-600 text-center">${t}</p>`;
    const foot = s.error ? `<div class="px-4 py-6 text-sm text-center"><p class="text-red-700">${esc(s.error)}</p><button type="button" class="tab-link mt-2" data-mbx-sentmore>Try again</button></div>`
      : s.loading ? note('Reading your sent email…')
      : s.next ? `<div class="px-4 py-4 text-center"><button type="button" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg" data-mbx-sentmore>Show older</button></div>` : '';
    const empty = list.length || s.loading || s.error ? '' : note(s.items.length ? 'None of the sent emails read so far match.' : 'You haven’t sent any email from this mailbox yet.');
    return rows + empty + foot;
  }

  /** A sent email, in the side pane. */
  function sentPane(m, prov) {
    const key = `s:${m.id}`; const body = state.bodies.get(key);
    const list = sentShown(); const at = list.findIndex((x) => x.id === m.id);
    const step = (k, label, to) => iconBtn(k, label, to ? `data-mbx-sent="${esc(to.id)}"` : 'disabled');
    const people = (label, ps) => (ps.length ? `<div><span class="font-semibold">${label}:</span> ${ps.map((p) => `${p.name ? `<span class="font-bold text-gray-900">${esc(p.name)}</span> ` : ''}<span class="text-gray-500">${esc(p.address)}</span>`).join(', ')}</div>` : '');
    return `<section class="mbx-pane" role="dialog" aria-labelledby="mbx-pane-title" tabindex="-1" data-mbx-pane="${esc(key)}">
      <div class="mbx-pane-bar">${iconBtn('close', 'Close', 'data-mbx-close')}${step('prev', 'Previous email', list[at - 1])}${step('next', 'Next email', at >= 0 && list[at + 1])}
        <span class="ml-auto text-xs font-semibold text-gray-600">Sent by you</span></div>
      <div class="mbx-pane-body space-y-3" data-mbx-scroll>
        <h2 id="mbx-pane-title" class="text-lg font-extrabold text-gray-900 break-words">${esc(m.subject || '(no subject)')}</h2>
        <div class="text-sm text-gray-700 break-words">${people('To', m.to)}${people('Cc', m.cc)}
          <div class="text-xs text-gray-500 mt-0.5">${m.sentAt ? esc(new Date(m.sentAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) : ''}</div></div>
        <div class="text-sm text-gray-800 whitespace-pre-wrap break-words">${body == null ? `Fetching this email from ${esc(prov)}…` : esc(body)}</div>
        ${filesHtml({ id: key, webLink: m.webLink }, prov)}
        ${m.webLink ? `<p class="text-xs pt-3 border-t border-gray-100"><a class="tab-link" href="${esc(m.webLink)}" target="_blank" rel="noopener noreferrer">Open in ${esc(prov)}</a></p>` : ''}
      </div>
    </section>`;
  }

  /** Read the newest sent emails, or (more) the next page, or try a failed page again. */
  async function loadSent(more) {
    const mailboxId = state.mailboxId;
    if (state.sent?.mailboxId === mailboxId && (state.sent.loading || !more)) return; // here already, or on its way
    const s = state.sent?.mailboxId === mailboxId ? state.sent : { mailboxId, items: [], next: null };
    state.sent = s; s.loading = true; s.error = null; render();
    try {
      const res = await fetch(`${API}?mailboxId=${encodeURIComponent(mailboxId)}&sent=1${s.next ? `&page=${encodeURIComponent(s.next)}` : ''}`, { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not read your sent email.');
      // One sent while paging moves the pages along by one: never list the same email twice.
      const have = new Set(s.items.map((m) => m.id));
      s.items.push(...(data.messages || []).filter((m) => !have.has(m.id))); s.next = data.next || null;
    } catch (err) { s.error = err.message; }
    s.loading = false;
    if (state.sent === s) render();
  }

  /** Something was just sent, or they pressed Refresh: read the list again the next time it is on screen. */
  function forgetSent() { state.sent = null; if (state.pill === 'sent') loadSent(); }

  async function openSentEmail(id) {
    if (state.openSent === id && !state.composing) { closePane(); return; }
    state.openSent = id; state.openId = null; state.composing = false; render();
    await loadBody(`s:${id}`);
  }

  function cleanupHtml() {
    if (!state.cleanup.length) return '<p class="px-4 py-8 text-sm text-gray-600 text-center">Nothing to clear right now. 🎉</p>';
    const byId = new Map((state.data.messages || []).map((m) => [m.id, m]));
    return `<div class="p-4 space-y-3">${state.cleanup.map((b) => {
      const sel = state.cleanupSel.get(b.key) || new Set();
      const n = b.messageIds.filter((id) => sel.has(id)).length;
      const verb = b.op === 'trash' ? `Move ${n} to trash` : `Archive ${n}`;
      const open = state.cleanupOpen.has(b.key);
      return `<div class="border border-gray-200 rounded-lg p-3 bg-white">
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-bold text-gray-900">${esc(b.label)}</p>
            <p class="text-xs text-gray-600">${b.messageIds.length} email${b.messageIds.length === 1 ? '' : 's'} · ${b.op === 'trash' ? 'moved to trash (your provider empties it later)' : 'archived (kept, out of your inbox)'} · you can undo for ${state.undoDays} days</p>
          </div>
          <button type="button" class="tab-link" data-mbx-cleanupopen="${esc(b.key)}" aria-expanded="${open}">${open ? 'Hide emails' : 'Show emails'}</button>
          <button type="button" class="${b.op === 'trash' ? 'btn-secondary border' : 'btn-primary'} px-3 py-1.5 text-sm font-bold rounded-lg disabled:opacity-40" data-mbx-cleanup="${esc(b.key)}" ${n ? '' : 'disabled'}>${verb}</button>
        </div>
        ${open ? `<ul class="mt-2 max-h-64 overflow-y-auto divide-y divide-gray-100">${b.messageIds.map((id) => {
          const m = byId.get(id);
          return `<li class="py-1.5"><label class="flex items-start gap-2 text-xs text-gray-700 cursor-pointer">
            <input type="checkbox" class="mt-0.5" data-mbx-cleanuptick="${esc(b.key)}" value="${id}" ${sel.has(id) ? 'checked' : ''}>
            <span class="min-w-0"><span class="font-semibold">${esc(m ? (m.fromName || m.fromAddress || '') : '')}</span> — ${esc(m ? (m.subject || '(no subject)') : 'an email')}</span>
          </label></li>`;
        }).join('')}</ul>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  function doneHtml() {
    const done = state.actions.filter((a) => a.status !== 'waiting');
    if (!done.length) return '<p class="px-4 py-8 text-sm text-gray-600 text-center">Nothing done yet.</p>';
    const undoUntil = Date.now() - state.undoDays * 86400000;
    return `<ul class="mt-2">${done.map((a) => {
      let text = '';
      if (a.kind === 'reply') {
        text = a.status === 'sent' ? `${a.isNew ? 'Emailed' : 'Replied to'} ${esc(a.to)} — ${esc(a.subject)}`
          : a.status === 'drafted' ? `Saved ${a.isNew ? 'an email' : 'a reply'} to ${esc(a.to)} in your drafts — ${esc(a.subject)}`
          : a.status === 'dismissed' ? `Threw away a draft to ${esc(a.to)}` : `Reply to ${esc(a.to)}: ${esc((a.result && a.result.error) || a.status)}`;
      } else {
        const verb = a.op === 'trash' ? 'moved to trash' : 'archived';
        text = a.email && a.status !== 'failed' ? `${esc(a.email)} (${a.status === 'undone' ? 'put back in your inbox' : verb})`
          : a.status === 'undone' ? `${esc(a.label)}: put back in your inbox`
          : a.status === 'failed' ? `${esc(a.label)}: nothing could be ${verb}`
          : `${esc(a.label)}: ${a.count} ${verb}${a.failed ? ` (${a.failed} could not be)` : ''}`;
      }
      const canUndo = a.kind === 'cleanup' && a.status === 'applied' && a.actedAt && new Date(a.actedAt).getTime() > undoUntil;
      return `<li class="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-gray-100 last:border-0 text-sm text-gray-800">
        <span class="min-w-0 flex-1">${text}</span>
        <span class="text-xs text-gray-500">${esc(when(a.actedAt || a.updatedAt))}</span>
        ${canUndo ? `<button type="button" class="tab-link" data-mbx-undo="${a.id}">Undo</button>` : ''}
      </li>`;
    }).join('')}</ul>`;
  }

  /** The emails on show, or the Clean-up or Done view. Apart from render(), so typing a search keeps its box. */
  function contentHtml(msgs) {
    if (state.pill === 'sent') return sentHtml();
    if (state.pill === 'cleanup') return cleanupHtml();
    if (state.pill === 'done') return doneHtml();
    const q = state.search.trim();
    const list = shown(msgs);
    if (list.length) {
      const groups = grouped(list);
      const clear = state.group === 'needs' && state.pill === 'all' && !q && !list.some(needsYou)
        ? '<p class="px-4 py-3 text-sm text-gray-600 border-b border-gray-100">Nothing needs you right now. 🎉</p>' : '';
      return clear + groups.map((g) => {
        const open = !state.folded.has(g.key);
        // One group is no group: a heading over the whole list says nothing.
        const headed = g.label && (groups.length > 1 || state.group !== 'needs');
        return `${headed ? `<button type="button" class="mbx-group" data-mbx-fold="${esc(g.key)}" aria-expanded="${open}">${svg('fold')}<span>${esc(g.label)}</span><span class="font-semibold text-gray-500">${g.items.length}</span></button>` : ''}
          ${open || !headed ? `<ul>${g.items.map(rowHtml).join('')}</ul>` : ''}`;
      }).join('');
    }
    const only = state.clientId && (state.data.clients || []).find((c) => c.id === state.clientId);
    const empty = q ? 'No emails match that here. Older email is in your own mailbox.'
      : only && !msgs.length ? `No emails from ${esc(only.name)} in this inbox. They are matched by the email address saved for the client.`
      : state.pill === 'needs' ? 'Nothing needs you right now. 🎉'
      : state.pill === 'unread' ? 'You have read everything here. 🎉'
      : state.pill === 'drafts' ? 'No drafts. Open an email and press "Draft a reply".'
      : msgs.length ? 'No emails here.' : 'No emails yet — your first sort is on its way.';
    return `<p class="px-4 py-8 text-sm text-gray-600 text-center">${empty}</p>`;
  }

  /** The ids on screen, top to bottom, for the pane's previous and next. */
  function order(msgs) {
    if (['sent', 'cleanup', 'done'].includes(state.pill)) return [];
    return grouped(shown(msgs)).filter((g) => !state.folded.has(g.key)).flatMap((g) => g.items.map((m) => m.id));
  }

  /** Put the page's two parts in place. The pane is its own part, so a redraw of the list never slides it in again. */
  function paint(main, pane) {
    const h = host();
    const slot = h.querySelector?.('[data-mbx-paneslot]');
    if (!slot) {
      h.innerHTML = `<div data-mbx-main>${main}</div><div data-mbx-paneslot>${pane}</div>`;
      const first = h.querySelector?.('[data-mbx-pane]');
      if (first) { first.classList.add('mbx-in'); first.focus(); }
      return;
    }
    const active = document.activeElement;
    const inMain = h.querySelector('[data-mbx-main]').contains(active) && ['data-mbx-pill', 'data-mbx-open', 'data-mbx-sent', 'data-mbx-fold'].find((a) => active.hasAttribute(a));
    const again = inMain ? `[${inMain}="${CSS_ESC(active.getAttribute(inMain))}"]` : null;
    h.querySelector('[data-mbx-main]').innerHTML = main;
    if (again) h.querySelector(again)?.focus({ preventScroll: true });
    paintPane(slot, pane);
  }
  const CSS_ESC = (v) => String(v).replace(/["\\]/g, '\\$&');

  function paintPane(slot, html) {
    if (slot._html === html) return;
    slot._html = html;
    const old = slot.querySelector('[data-mbx-pane]');
    const was = old && old.dataset.mbxPane;
    const active = old && old.contains(document.activeElement) ? document.activeElement : null;
    const keep = { top: old?.querySelector('[data-mbx-scroll]')?.scrollTop || 0, id: active?.id, from: active?.selectionStart, to: active?.selectionEnd, note: old?.querySelector('[data-mbx-note]')?.value };
    slot.innerHTML = html;
    const now = slot.querySelector('[data-mbx-pane]');
    if (!now) { // closed: back to the email it was opened from
      if (was && active) host().querySelector(was.startsWith('s:') ? `[data-mbx-sent="${CSS_ESC(was.slice(2))}"]` : `[data-mbx-open="${was}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (!old) now.classList.add('mbx-in');
    if (was !== now.dataset.mbxPane) { now.focus({ preventScroll: true }); return; }
    now.querySelector('[data-mbx-scroll]').scrollTop = keep.top;
    const note = now.querySelector('[data-mbx-note]');
    if (note && keep.note) note.value = keep.note;
    if (!active) return;
    const el = keep.id && document.getElementById(keep.id);
    (el || now).focus({ preventScroll: true });
    if (el && typeof keep.from === 'number') { try { el.setSelectionRange(keep.from, keep.to); } catch { /* not a text box */ } }
  }

  function render() {
    if (!host() || !bar()) return; // they have gone to another page
    if (bar().style) bar().style.marginRight = ''; // makeRoom() sets it again if a pane is open
    const d = state.data;
    if (!d || !d.available) return renderUnavailable();
    if (!(d.mailboxes || []).length) return renderConnect();
    const box = d.mailboxes.find((m) => m.id === state.mailboxId) || d.mailboxes[0];
    const prov = providerName(box.provider);
    const msgs = messagesFor(box.id);
    const statusChip = box.status === 'active'
      ? `<span class="tab-head-chip">${esc(box.address)}</span>`
      : `<span class="tab-head-chip" style="background:#fee2e2;color:#991b1b">${esc(box.address)} — needs reconnecting</span>`;
    const isOwner = !d.access || d.access === 'owner';
    const right = isOwner ? [
      `<button type="button" data-mbx-new class="tab-head-new btn-primary px-4 py-2 text-sm font-bold rounded-lg">${state.compose && !state.composing ? 'Back to your new email' : 'New email'}</button>`,
      window._tabSecBtn ? window._tabSecBtn('Refresh', 'data-mbx-refresh') : '',
      window._tabSecBtn ? window._tabSecBtn('Settings', `data-mbx-settings aria-expanded="${state.settingsOpen}"`) : '',
    ].join('') : '';
    bar().innerHTML = head({ chip: statusChip, right });
    if (!isOwner) {
      host().innerHTML = `<div class="tab-card p-6 text-sm text-gray-700">Support view: email is only shown to the mailbox's owner, never here.
        ${Number(box.total) || 0} emails sorted, ${Number(box.needsYou) || 0} waiting for them.</div>`;
      return;
    }
    const pills = pillDefs(msgs);
    if (!pills.some((p) => p.key === state.pill)) state.pill = 'all';
    const open = msgs.find((m) => m.id === state.openId);
    if (!open) state.openId = null;
    if (state.pill !== 'sent') state.openSent = null;
    const openSent = state.openSent && sentItems().find((m) => m.id === state.openSent);
    const lastRead = box.lastSyncAt ? `Last read ${when(box.lastSyncAt)}.` : 'Reading your inbox for the first time…';
    const problem = box.status !== 'active'
      ? `<div class="mx-4 mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">${esc(prov)} asked for this mailbox to be connected again. <a class="font-bold underline" href="${esc(connectUrl(box.provider))}">Reconnect</a></div>`
      : box.lastError ? `<p class="tab-help text-amber-700">${esc(box.lastError)}</p>` : '';
    const only = state.clientId && (d.clients || []).find((c) => c.id === state.clientId);
    const onlyBar = only ? `<div class="flex flex-wrap items-center gap-3 mb-3 text-sm text-gray-800"><span class="font-bold">Emails from ${esc(only.name)}</span><button type="button" class="tab-link" data-mbx-everyone>Show all email</button></div>` : '';
    // Several mailboxes: pick which one this tab shows. One mailbox: no picker.
    const many = d.mailboxes.length > 1;
    const switcher = many ? `
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <label for="mbx-switch" class="text-sm font-semibold text-gray-700">Mailbox</label>
        <select id="mbx-switch" data-mbx-switch class="text-sm border border-gray-200 rounded-lg px-2 py-1.5 bg-white">
          ${d.mailboxes.map((m) => `<option value="${m.id}"${m.id === box.id ? ' selected' : ''}>${esc(m.address)} (${esc(providerName(m.provider))})${m.status !== 'active' ? ' — needs reconnecting' : ''}</option>`).join('')}
        </select>
      </div>` : '';
    const settings = `
      <div class="tab-card p-5 mb-3 space-y-3"${state.settingsOpen ? '' : ' hidden'}>
        <div class="flex flex-wrap gap-4">
          <button type="button" class="tab-link" data-mbx-privlist>Private senders</button>
          <button type="button" class="tab-link" data-mbx-rules>Rules (${state.archiveRules.length})</button>
          <button type="button" class="tab-link" data-mbx-labels aria-pressed="${state.labelsOn}">Labels in ${esc(prov)}: ${state.labelsOn ? 'on' : 'off'}</button>
          <button type="button" class="tab-link" data-mbx-add aria-expanded="${state.addOpen}">Add another mailbox</button>
          <button type="button" class="tab-link" data-mbx-disconnect>Disconnect</button>
        </div>
        <p class="text-xs text-gray-600">Nothing in your ${esc(prov)} mailbox is sent, moved or deleted unless you press the button for it (or set a rule)${state.labelsOn ? `; each email gets a "Swan" ${box.provider === 'gmail' ? 'label' : 'category'} showing where it was sorted` : ''}.</p>
        ${state.addOpen ? `<div class="pt-3 border-t border-gray-100 space-y-3">
          <p class="text-sm text-gray-700">Connect another inbox you work from. Each mailbox is sorted on its own, and you switch between them here.</p>
          <div class="flex flex-wrap items-center gap-3">${connectButtons()}</div></div>` : ''}
      </div>`;
    const chip = (p) => `<button type="button" class="mbx-chip" aria-pressed="${p.key === state.pill}" data-mbx-pill="${esc(p.key)}">${esc(p.label)}${p.n == null ? '' : window._tabPillCount ? window._tabPillCount(p.n, !!p.waiting) : ` (${p.n})`}</button>`;
    const cats = pills.filter((p) => p.key.startsWith('cat:'));
    const views = pills.filter((p) => p.key === 'cleanup' || p.key === 'done');
    const isList = state.pill !== 'sent' && !views.some((p) => p.key === state.pill);
    const canSearch = isList || state.pill === 'sent';
    const main = `${switcher}${settings}${onlyBar}
      <div class="tab-card mbx-list">
        <div class="mbx-filters">
          <label class="sr-only" for="mbx-search">Search these emails</label>
          <input id="mbx-search" data-mbx-search type="search" value="${esc(state.search)}" placeholder="Search by name, address or subject" class="flex-1 text-sm border border-gray-200 rounded-lg px-3 py-1.5" style="min-width:12rem"${canSearch ? '' : ' disabled'}>
          <span class="inline-flex items-center gap-2 whitespace-nowrap"><label class="text-xs font-semibold text-gray-600" for="mbx-group">Group by</label>
          <select id="mbx-group" data-mbx-group class="mbx-pick"${isList ? '' : ' disabled'}>${groupDefs().map(([k, l]) => `<option value="${k}"${k === state.group ? ' selected' : ''}>${l}</option>`).join('')}</select></span>
        </div>
        <div class="mbx-filters" role="group" aria-label="Show">
          ${pills.filter((p) => !cats.includes(p) && !views.includes(p)).map(chip).join('')}
          ${cats.length ? `<label class="sr-only" for="mbx-catpick">Show one category</label>
          <select id="mbx-catpick" data-mbx-catpick class="mbx-pick"><option value="all">Any category</option>${cats.map((p) => `<option value="${esc(p.key)}"${p.key === state.pill ? ' selected' : ''}>${esc(p.label)} (${p.n})</option>`).join('')}</select>` : ''}
          <span class="ml-auto"></span>${views.map(chip).join('')}
        </div>
        ${problem}
        <div data-mbx-content>${contentHtml(msgs)}</div>
        <p class="tab-help">${state.pill === 'sent' ? `Everything sent from ${esc(box.address)}, here or in ${esc(prov)}. Read from your mailbox when you look, and not kept by us.` : esc(lastRead)}</p>
      </div>`;
    paint(main, state.composing ? composeHtml(prov) : openSent ? sentPane(openSent, prov) : open ? emailPane(open, prov, order(msgs)) : '');
    makeRoom();
  }

  /** Move the list and the buttons aside for an open pane, where that leaves a usable list. Otherwise the pane covers them. */
  function makeRoom() {
    const h = host(); const pane = h?.querySelector?.('[data-mbx-pane]');
    for (const el of [h?.querySelector?.('[data-mbx-main]'), bar()]) {
      if (!el || !el.style) continue;
      el.style.marginRight = '';
      if (!pane) continue;
      const r = el.getBoundingClientRect();
      const under = r.right - (window.innerWidth - pane.offsetWidth) + 16;
      if (under > 0 && r.width - under >= 360) el.style.marginRight = `${under}px`;
    }
  }

  async function post(body) {
    const res = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That did not work. Please try again.');
    return data;
  }

  /** Show an email in the side pane; pressing the one that is open closes it. */
  async function openEmail(id) {
    if (state.openId === id && !state.composing) { closePane(); return; }
    state.openId = id; state.composing = false; render();
    // Kept in this page's memory only, for this visit.
    await loadBody(id);
    await markRead(id, true);
  }

  function closePane() { state.openId = null; state.openSent = null; render(); }

  /** Close the new email. Anything written is only thrown away when they say so. */
  async function closeCompose() {
    const c = state.compose;
    if (c && c.body.trim() && !(await window.confirmModal('What you have written will be lost.', { title: 'Throw this email away?', confirmLabel: 'Throw away', tone: 'destructive' }))) return;
    state.compose = null; state.composing = false; render();
  }

  /** Read here is read in their mailbox too. Quiet when opening: the email is on screen either way. */
  async function markRead(id, isRead) {
    const m = (state.data.messages || []).find((x) => x.id === id);
    if (!m || m.isRead === isRead) return;
    try { await post({ action: 'mark_read', mailboxId: m.mailboxId, messageId: id, isRead }); m.isRead = isRead; render(); }
    catch (err) { if (!isRead) toast(err.message, 'error'); }
  }

  /** Archive or delete one email. No question first: it is one email, and Undo is on the message and in Done. */
  async function moveOne(id, op) {
    const mailboxId = state.mailboxId;
    state.busy = true;
    try {
      const out = await post({ action: 'cleanup', mailboxId, op, label: 'One email', messageIds: [id] });
      if (!out.moved) throw new Error('Your email provider didn’t move it. Try again in a moment.');
      if (state.openId === id) state.openId = null;
      const done = op === 'trash' ? 'Moved to trash.' : 'Archived.';
      const undo = async () => { try { toast(await undoAll(out.actionId, mailboxId)); await refresh(); } catch (err) { toast(err.message, 'error'); } };
      if (window.showToast) window.showToast(done, { icon: '✅', action: { label: 'Undo', onClick: undo } });
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { state.busy = false; }
  }

  async function startReply(id) {
    state.busy = true;
    try {
      const out = await post({ action: 'start_reply', mailboxId: state.mailboxId, messageId: id });
      await refresh();
      host()?.querySelector?.(`[data-mbx-draft="${out.actionId}"]`)?.focus();
    } catch (err) { toast(err.message, 'error'); }
    finally { state.busy = false; }
  }

  async function sendNew(how) {
    const c = state.compose;
    const box = (state.data.mailboxes || []).find((m) => m.id === state.mailboxId);
    if (!c || !box) return;
    if (how === 'send') {
      if (!c.to.trim() || !c.subject.trim() || !c.body.trim()) { toast('Fill in who it’s to, the subject and the message first.', 'error'); return; }
      const ok = await window.confirmModal(`Send this email to ${esc(c.to.trim())}? It goes from ${esc(box.address)}.`, { title: 'Send email', confirmLabel: 'Send', tone: 'primary' });
      if (!ok) return;
    }
    state.busy = true;
    try {
      const out = await post({ action: 'send_new', mailboxId: box.id, to: c.to, subject: c.subject, body: c.body, how });
      state.compose = null; state.composing = false; toast(out.message); forgetSent(); await refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { state.busy = false; }
  }

  /** A task on the Clients page, from this email. They see and edit the words first, because a team can see tasks. */
  async function addTask(id) {
    const m = (state.data.messages || []).find((x) => x.id === id);
    if (!m) return;
    const c = clientOf(m);
    const title = await window.promptModal(`It goes on your Clients page${c ? `, under ${esc(c.name)}` : ''}. Anyone in your workspace can see it there.`,
      { title: 'Add a task', inputLabel: 'What needs doing?', value: `${/^re:/i.test(m.subject || '') ? '' : 'Reply: '}${m.subject || ''}`.trim(), confirmLabel: 'Add task', required: true });
    if (!title || !title.trim()) return;
    try {
      const r = await fetch('/.netlify/functions/client-work', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_task', title: title.trim().slice(0, 500), owedBy: 'me', priority: 'normal', ...(c ? { clientId: c.id } : {}) }) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || 'The task wasn’t added. Please try again.');
      window._calForget?.();
      const open = () => { window._clientsInitial = { kind: 'task', id: out.id }; window.loadView?.('clients'); };
      window.showToast?.('Task added.', { icon: '✅', ...(out.id ? { action: { label: 'Open task', onClick: open } } : {}) });
    } catch (err) { toast(err.message, 'error'); }
  }

  async function loadBody(id) {
    if (state.bodies.has(id)) return;
    try {
      const res = await fetch(`${API}?mailboxId=${encodeURIComponent(state.mailboxId)}&${String(id).startsWith('s:') ? `sentId=${encodeURIComponent(id.slice(2))}` : `messageId=${encodeURIComponent(id)}`}`, { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) state.files.set(id, { attachments: data.attachments || [], hasAttachments: !!data.hasAttachments });
      state.bodies.set(id, res.ok ? (data.text || '(This email has no text.)') : (data.error || 'Could not fetch this email.'));
    } catch { state.bodies.set(id, 'Could not fetch this email.'); }
    render();
  }

  /** Ask the assistant for a draft (new, or Shorter / Longer / Redraft of the current one). Changes nothing in the mailbox. */
  async function draft(messageId, mode, answers) {
    const noteEl = host().querySelector(`[data-mbx-note="${messageId}"]`);
    const note = noteEl ? noteEl.value.trim() : '';
    const current = waitingReplyFor(messageId);
    // A redraft starts from what is in the editor now, not what was last saved.
    if (current && state.draftText.has(current.id)) {
      await post({ action: 'edit_reply', mailboxId: state.mailboxId, actionId: current.id, body: state.draftText.get(current.id) }).catch(() => undefined);
    }
    state.drafting.add(messageId); render();
    try {
      const out = await post({ action: 'draft_reply', mailboxId: state.mailboxId, messageId, mode, ...(note ? { note } : {}), ...(answers ? { answers } : {}) });
      state.draftText.delete(out.actionId); // typed answers are kept, in case the new text still asks
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { state.drafting.delete(messageId); render(); }
  }

  /** Send (or save to the mailbox's drafts) exactly the text on screen, after the owner confirms. */
  async function sendDraft(actionId, how) {
    const a = state.actions.find((x) => x.id === actionId);
    if (!a) return;
    const text = draftTextOf(a);
    const box = (state.data.mailboxes || []).find((m) => m.id === state.mailboxId);
    const prov = providerName(box && box.provider);
    if (how === 'send') {
      if (gapsIn(text).length) { // never sent with a gap in it: take them to the first question
        const first = host().querySelector(`[data-mbx-answer="${actionId}"]`);
        (first || host().querySelector(`[data-mbx-draft="${actionId}"]`))?.focus();
        toast(first ? 'Press “Finish my reply” first. Empty boxes are left out.' : 'Replace or delete the parts in square brackets first.', 'error');
        return;
      }
      const ok = window.confirmModal
        ? await window.confirmModal(`Send this reply to ${esc(a.to)}? It goes from your ${prov} mailbox, in the same conversation.`, { title: 'Send reply', confirmLabel: 'Send', tone: 'primary' })
        : window.confirm(`Send this reply to ${a.to}?`);
      if (!ok) return;
    }
    state.busy = true;
    try {
      const out = await post({ action: 'send_reply', mailboxId: state.mailboxId, actionId, body: text, how });
      state.draftText.delete(actionId);
      if (state.openId === a.messageId) state.openId = null; // answered: back to the list
      toast(out.message); forgetSent();
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { state.busy = false; }
  }

  /** Undo a whole clean-up: the server puts back a chunk per call, so call until none remain (or one call puts none back). */
  async function undoAll(actionId, mailboxId = state.mailboxId) {
    let restored = 0; let failed = 0;
    for (let guard = 0; guard < 50; guard++) {
      const out = await post({ action: 'undo_cleanup', mailboxId, actionId });
      restored += out.restored || 0; failed = out.failed || 0;
      if (!out.remaining || !out.restored) break;
    }
    return `Put back in your inbox: ${restored}.${failed ? ` ${failed} could not be put back — try Undo again.` : ''}`;
  }

  /** Archive or trash the ticked emails of one batch, after a confirm, in chunks the server accepts. */
  async function runCleanup(key) {
    const b = state.cleanup.find((x) => x.key === key);
    if (!b) return;
    const sel = state.cleanupSel.get(key) || new Set();
    const ids = b.messageIds.filter((id) => sel.has(id));
    if (!ids.length) return;
    const box = (state.data.mailboxes || []).find((m) => m.id === state.mailboxId);
    const prov = providerName(box && box.provider);
    const nEmails = `${ids.length} email${ids.length === 1 ? '' : 's'}`;
    const what = b.op === 'trash' ? `Move ${nEmails} to trash in ${prov}?` : `Archive ${nEmails} in ${prov}?`;
    const ok = window.confirmModal
      ? await window.confirmModal(`${what} ${b.op === 'trash' ? 'Your provider empties its trash later.' : 'They stay in your mailbox, out of the inbox.'} You can undo this for ${state.undoDays} days from the Done list.`,
          { title: b.op === 'trash' ? 'Move to trash' : 'Archive', confirmLabel: b.op === 'trash' ? 'Move to trash' : 'Archive', tone: b.op === 'trash' ? 'destructive' : 'primary' })
      : window.confirm(what);
    if (!ok) return;
    state.busy = true;
    let moved = 0; let failed = 0; let joinActionId = null;
    try {
      // One batch = one entry in Done: every chunk after the first joins the first chunk's entry.
      for (let i = 0; i < ids.length; i += state.cleanupChunk) {
        const out = await post({ action: 'cleanup', mailboxId: state.mailboxId, op: b.op, label: b.label, messageIds: ids.slice(i, i + state.cleanupChunk), ...(joinActionId ? { joinActionId } : {}) });
        moved += out.moved || 0; failed += out.failed || 0;
        if (!joinActionId && out.actionId) joinActionId = out.actionId;
      }
      toast(`${b.op === 'trash' ? 'Moved to trash' : 'Archived'}: ${moved}.${failed ? ` ${failed} could not be moved.` : ''} Undo from the Done list.`, failed ? 'error' : 'success');
    } catch (err) { toast(err.message, 'error'); }
    finally { state.busy = false; state.cleanupSel.delete(key); await refresh(); }
  }

  /** Save an archive rule for a sender, after the owner chooses the days (rules archive, never delete). */
  async function addRule(address) {
    const domain = address.includes('@') ? `@${address.split('@').pop()}` : address;
    const msg = `Archive email from ${esc(address)} (or type ${esc(domain)} for everyone at that domain) once it's this many days old. It's moved out of your inbox, never deleted, and anything that needs you stays. Each run can be undone from Done.`;
    const answer = window.promptModal ? await window.promptModal(msg, { title: 'Archive rule', placeholder: '7', inputLabel: 'Days (0 = as it arrives)', confirmLabel: 'Save rule' }) : window.prompt(msg, '7');
    if (answer == null || String(answer).trim() === '') return;
    let match = address; let days = String(answer).trim();
    const m = days.match(/^(@[^\s]+|[^\s@]+@[^\s]+)\s+(\d+)$/); // "@stripe.com 7" also accepted
    if (m) { match = m[1]; days = m[2]; }
    if (!/^\d+$/.test(days)) { toast('Enter a number of days, like 7.', 'error'); return; }
    try { const out = await post({ action: 'add_rule', mailboxId: state.mailboxId, match, afterDays: Number(days) }); toast(out.message); await refresh(); }
    catch (err) { toast(err.message, 'error'); }
  }

  async function manageRules() {
    const list = state.archiveRules.map((r) => `${r.match} — after ${r.afterDays} day${r.afterDays === 1 ? '' : 's'}`);
    const msg = `${list.length ? `Your archive rules:\n${list.join('\n')}\n\nTo remove one, type its sender (like @stripe.com).` : 'No rules yet. Open an email and press "Always archive from this sender…".'}`;
    if (!list.length) { if (window.alertModal) await window.alertModal(msg, { title: 'Archive rules' }); return; }
    const answer = window.promptModal ? await window.promptModal(msg, { title: 'Archive rules', placeholder: '@stripe.com', confirmLabel: 'Remove rule' }) : window.prompt(msg);
    if (!answer) return;
    try { const out = await post({ action: 'remove_rule', mailboxId: state.mailboxId, match: String(answer).trim() }); toast(out.message); await refresh(); }
    catch (err) { toast(err.message, 'error'); }
  }

  /** One-click unsubscribe after a confirm; without one-click, the sender's own link to open. */
  async function unsubscribe(messageId) {
    const ok = window.confirmModal
      ? await window.confirmModal('Unsubscribe from this sender? This tells them to stop sending — it can\'t be undone from here.', { title: 'Unsubscribe', confirmLabel: 'Unsubscribe', tone: 'primary' })
      : window.confirm('Unsubscribe from this sender?');
    if (!ok) return;
    try {
      const res = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unsubscribe', mailboxId: state.mailboxId, messageId }) });
      const out = await res.json().catch(() => ({}));
      if (out.manual) {
        const link = out.webUrl && /^https:\/\//i.test(out.webUrl) ? out.webUrl : out.mailto && /^mailto:/i.test(out.mailto) ? out.mailto : null;
        if (link && window.confirmModal && await window.confirmModal(`${out.message}`, { title: 'Unsubscribe', confirmLabel: 'Open their link', tone: 'primary' })) window.open(link, '_blank', 'noopener');
        else if (!link) toast(out.message, 'error');
        return;
      }
      if (!res.ok) throw new Error(out.error || 'That didn\'t work.');
      toast(out.message);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function managePrivate() {
    const list = (state.data.privateSenders || {})[state.mailboxId] || [];
    const msg = `Emails from private senders are never sent to AI — not even the subject. They are listed as "Private".\n\n${list.length ? `Private now:\n${list.join('\n')}\n\n` : ''}Add an address, or @ and a domain (like @mydoctor.co.uk). To remove one, type it with a minus in front (-@mydoctor.co.uk).`;
    const value = window.promptModal ? await window.promptModal(msg, { title: 'Private senders', placeholder: 'name@example.com or @example.com', confirmLabel: 'Save' }) : window.prompt(msg);
    if (!value) return;
    const v = String(value).trim();
    try {
      const out = await post(v.startsWith('-') ? { action: 'private_senders', mailboxId: state.mailboxId, remove: v.slice(1) } : { action: 'private_senders', mailboxId: state.mailboxId, add: v });
      toast(out.message); await refresh();
    } catch (e) { toast(e.message, 'error'); }
  }

  function bind() {
    const root = host(); const top = bar();
    if (!root || root.dataset.mbxBound) return;
    root.dataset.mbxBound = '1';
    if (document.head && !document.getElementById('mbx-style')) {
      const st = document.createElement('style'); st.id = 'mbx-style'; st.textContent = CSS; document.head.appendChild(st);
      // Esc closes the pane. A confirm or prompt on top holds the focus, so its own Esc is never ours.
      window.addEventListener('resize', makeRoom);
      document.addEventListener('keydown', (e) => {
        // In a box with something typed in it, Esc is the box's own.
        if (e.target.matches?.('input,textarea') && e.target.value) return;
        if (e.key !== 'Escape' || state.busy || !host() || !(e.target === document.body || host().contains(e.target))) return;
        if (state.composing) closeCompose(); else if (state.openId || state.openSent) closePane();
      });
    }
    const onClick = async (e) => {
      const t = e.target.closest('[data-mbx-new],[data-mbx-composeclose],[data-mbx-sendnew],[data-mbx-write],[data-mbx-move],[data-mbx-dealt],[data-mbx-unread],[data-mbx-task],[data-mbx-client],[data-mbx-makeclient],[data-mbx-everyone],[data-mbx-pill],[data-mbx-sent],[data-mbx-sentmore],[data-mbx-open],[data-mbx-private],[data-mbx-disconnect],[data-mbx-refresh],[data-mbx-privlist],[data-mbx-draftnew],[data-mbx-finish],[data-mbx-redraft],[data-mbx-send],[data-mbx-savedraft],[data-mbx-dismiss],[data-mbx-cleanup],[data-mbx-cleanupopen],[data-mbx-undo],[data-mbx-rule],[data-mbx-rules],[data-mbx-labels],[data-mbx-unsub],[data-mbx-add],[data-mbx-close],[data-mbx-step],[data-mbx-fold],[data-mbx-settings]');
      if (!t || state.busy) return;
      if (t.hasAttribute('data-mbx-new')) { state.compose = state.compose || { to: '', subject: '', body: '' }; state.composing = true; render(); host().querySelector?.('[data-mbx-compose] [name=to]')?.focus(); return; }
      if (t.hasAttribute('data-mbx-composeclose')) { await closeCompose(); return; }
      if (t.hasAttribute('data-mbx-close')) { closePane(); return; }
      if (t.dataset.mbxStep) { openEmail(Number(t.dataset.mbxStep)); return; }
      if (t.hasAttribute('data-mbx-settings')) { state.settingsOpen = !state.settingsOpen; state.addOpen = false; render(); return; }
      if (t.dataset.mbxFold) { const k = t.dataset.mbxFold; state.folded.has(k) ? state.folded.delete(k) : state.folded.add(k); render(); return; }
      if (t.dataset.mbxSendnew) { await sendNew(t.dataset.mbxSendnew); return; }
      if (t.dataset.mbxWrite) { await startReply(Number(t.dataset.mbxWrite)); return; }
      if (t.dataset.mbxMove) { await moveOne(Number(t.dataset.mbxMsg), t.dataset.mbxMove); return; }
      if (t.dataset.mbxUnread) { await markRead(Number(t.dataset.mbxUnread), false); return; }
      if (t.dataset.mbxDealt) {
        try { const out = await post({ action: 'dealt_with', mailboxId: state.mailboxId, messageId: Number(t.dataset.mbxDealt) }); state.openId = null; toast(out.message); await refresh(); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (t.dataset.mbxTask) { await addTask(Number(t.dataset.mbxTask)); return; }
      if (t.dataset.mbxClient) { window._clientsInitial = { kind: 'client', id: Number(t.dataset.mbxClient) }; window.loadView?.('clients'); return; }
      if (t.dataset.mbxMakeclient) {
        const m = (state.data.messages || []).find((x) => x.id === Number(t.dataset.mbxMakeclient));
        if (m) window.ClientLink.fromPerson({ name: m.fromName || '', email: m.fromAddress }, () => refresh());
        return;
      }
      if (t.hasAttribute('data-mbx-everyone')) { state.clientId = null; state.pill = 'all'; render(); return; }
      if (t.dataset.mbxPill) {
        // Pressing the filter that is on takes it off.
        state.pill = state.pill === t.dataset.mbxPill ? 'all' : t.dataset.mbxPill;
        if (state.pill === 'sent') { state.openId = null; loadSent(); }
        render(); return;
      }
      if (t.dataset.mbxSent) { await openSentEmail(t.dataset.mbxSent); return; }
      if (t.hasAttribute('data-mbx-sentmore')) { await loadSent(true); return; }
      if (t.dataset.mbxFinish) {
        const answers = [...t.closest('[data-mbx-gaps]').querySelectorAll('[data-mbx-answer]')].map((i) => ({ gap: i.dataset.gap, answer: i.value.trim() }));
        await draft(Number(t.dataset.mbxFinish), 'finish', answers); return;
      }
      if (t.dataset.mbxDraftnew || t.dataset.mbxRedraft) { await draft(Number(t.dataset.mbxDraftnew || t.dataset.mbxMsg), t.dataset.mbxRedraft || 'new'); return; }
      if (t.dataset.mbxSend || t.dataset.mbxSavedraft) { await sendDraft(Number(t.dataset.mbxSend || t.dataset.mbxSavedraft), t.dataset.mbxSend ? 'send' : 'drafts'); return; }
      if (t.dataset.mbxDismiss) {
        try { const out = await post({ action: 'dismiss_reply', mailboxId: state.mailboxId, actionId: Number(t.dataset.mbxDismiss) }); state.draftText.delete(Number(t.dataset.mbxDismiss)); toast(out.message); await refresh(); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (t.dataset.mbxRule) { await addRule(t.dataset.mbxRule); return; }
      if (t.hasAttribute('data-mbx-rules')) { await manageRules(); return; }
      if (t.hasAttribute('data-mbx-labels')) {
        const box = (state.data.mailboxes || []).find((m) => m.id === state.mailboxId);
        const turnOn = !state.labelsOn;
        const prov = providerName(box && box.provider);
        const ok = window.confirmModal
          ? await window.confirmModal(turnOn
            ? `Show each email's category in ${prov} too? New emails get a "Swan" ${box && box.provider === 'gmail' ? 'label' : 'category'} (like "Swan/Needs a reply"). Nothing is moved or deleted.`
            : `Stop writing categories into ${prov}? Labels already there stay until you remove them.`, { title: 'Labels', confirmLabel: turnOn ? 'Turn on' : 'Turn off', tone: 'primary' })
          : true;
        if (!ok) return;
        try { const out = await post({ action: 'set_labels', mailboxId: state.mailboxId, on: turnOn }); toast(out.message); await refresh(); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (t.dataset.mbxUnsub) { await unsubscribe(Number(t.dataset.mbxUnsub)); return; }
      if (t.dataset.mbxCleanupopen) { const k = t.dataset.mbxCleanupopen; state.cleanupOpen.has(k) ? state.cleanupOpen.delete(k) : state.cleanupOpen.add(k); render(); return; }
      if (t.dataset.mbxCleanup) { await runCleanup(t.dataset.mbxCleanup); return; }
      if (t.dataset.mbxUndo) {
        state.busy = true;
        try { toast(await undoAll(Number(t.dataset.mbxUndo))); await refresh(); }
        catch (err) { toast(err.message, 'error'); }
        finally { state.busy = false; }
        return;
      }
      if (t.dataset.mbxOpen) { openEmail(Number(t.dataset.mbxOpen)); return; }
      if (t.hasAttribute('data-mbx-privlist')) { managePrivate(); return; }
      if (t.hasAttribute('data-mbx-add')) { state.addOpen = !state.addOpen; state.settingsOpen = true; render(); return; }
      if (t.dataset.mbxPrivate) {
        try { const out = await post({ action: 'private_senders', mailboxId: state.mailboxId, add: t.dataset.mbxPrivate }); toast(out.message); await refresh(); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (t.hasAttribute('data-mbx-refresh')) {
        forgetSent();
        try { const out = await post({ action: 'refresh', mailboxId: state.mailboxId }); toast(out.message); }
        catch (err) { toast(err.message, 'error'); }
        return;
      }
      if (t.hasAttribute('data-mbx-disconnect')) {
        const box = (state.data.mailboxes || []).find((m) => m.id === state.mailboxId);
        const ok = window.confirmModal ? await window.confirmModal(`Disconnect ${box ? box.address : 'this mailbox'}? Your Email Assistant stops reading it, and everything Be More Swan stored from it is deleted straight away. Your emails in ${box ? providerName(box.provider) : 'your mailbox'} are not touched.`, { title: 'Disconnect mailbox', confirmLabel: 'Disconnect', tone: 'destructive' }) : window.confirm('Disconnect this mailbox?');
        if (!ok) return;
        state.busy = true;
        try { const out = await post({ action: 'disconnect', mailboxId: state.mailboxId }); state.mailboxId = null; state.openId = null; state.settingsOpen = false; state.bodies.clear(); await refresh(); if (window.alertModal) window.alertModal(out.message, { title: 'Mailbox disconnected' }); }
        catch (err) { toast(err.message, 'error'); }
        finally { state.busy = false; }
      }
    };
    root.addEventListener('click', onClick);
    top?.addEventListener('click', onClick);
    // The draft editor: keep the text as typed; save it when the box loses focus.
    root.addEventListener('submit', (e) => { e.preventDefault(); }); // Enter in To or Subject never sends
    root.addEventListener('input', (e) => {
      const box = e.target.closest('[data-mbx-compose]');
      if (box && state.compose) { state.compose[e.target.name] = e.target.value; return; }
      if (e.target.closest('[data-mbx-search]')) {
        state.search = e.target.value;
        root.querySelector('[data-mbx-content]').innerHTML = contentHtml(messagesFor(state.mailboxId));
        return;
      }
      const answer = e.target.closest('[data-mbx-answer]');
      if (answer) {
        const key = Number(answer.dataset.mbxAnswer);
        if (!state.gapAnswers.has(key)) state.gapAnswers.set(key, new Map());
        state.gapAnswers.get(key).set(answer.dataset.gap, answer.value);
        return;
      }
      const ta = e.target.closest('[data-mbx-draft]');
      if (!ta) return;
      const id = Number(ta.dataset.mbxDraft);
      state.draftText.set(id, ta.value);
      const note = root.querySelector(`[data-mbx-gaps="${id}"]`);
      const act = state.actions.find((x) => x.id === id);
      if (!note || !act) return;
      const mail = (state.data.messages || []).find((m) => m.id === act.messageId);
      note.innerHTML = gapsHtml(act, ta.value, act.messageId, mail?.category === 'private');
      const send = root.querySelector(`[data-mbx-send="${id}"]`);
      const ready = !gapsIn(ta.value).length;
      for (const [c, on] of [['btn-primary', ready], ['btn-secondary', !ready], ['border', !ready]]) send?.classList.toggle(c, on);
    });
    root.addEventListener('focusout', (e) => {
      const ta = e.target.closest('[data-mbx-draft]');
      if (!ta) return;
      post({ action: 'edit_reply', mailboxId: state.mailboxId, actionId: Number(ta.dataset.mbxDraft), body: ta.value }).catch(() => { /* kept on screen; saved with Send */ });
    });
    root.addEventListener('change', async (e) => {
      const sw = e.target.closest('[data-mbx-switch]');
      if (sw) {
        // A clean-up or undo is running chunk by chunk against state.mailboxId: finish it on this mailbox first.
        if (state.busy) { sw.value = String(state.mailboxId); toast('Please wait until the current action finishes.'); return; }
        // Drafts, clean-up and rules are per mailbox (actions=1 is fetched for the selected one), so reload.
        state.mailboxId = Number(sw.value); state.pill = 'all'; state.addOpen = false;
        state.openId = null; state.bodies.clear(); state.cleanupSel.clear(); state.cleanupOpen.clear();
        await refresh(); return;
      }
      const by = e.target.closest('[data-mbx-group]');
      if (by) {
        state.group = by.value; state.folded.clear();
        try { localStorage.setItem(GROUP_KEY, state.group); } catch { /* for this visit only */ }
        render(); document.getElementById('mbx-group')?.focus(); return;
      }
      const pick = e.target.closest('[data-mbx-catpick]');
      if (pick) { state.pill = pick.value; render(); document.getElementById('mbx-catpick')?.focus(); return; }
      const tick = e.target.closest('[data-mbx-cleanuptick]');
      if (tick) {
        const set = state.cleanupSel.get(tick.dataset.mbxCleanuptick) || new Set();
        tick.checked ? set.add(Number(tick.value)) : set.delete(Number(tick.value));
        state.cleanupSel.set(tick.dataset.mbxCleanuptick, set);
        render(); return;
      }
      const sel = e.target.closest('[data-mbx-cat]');
      if (!sel) return;
      try {
        const out = await post({ action: 'recategorise', mailboxId: state.mailboxId, messageId: Number(sel.dataset.mbxCat), category: sel.value });
        const m = (state.data.messages || []).find((x) => x.id === Number(sel.dataset.mbxCat));
        if (m) { m.category = sel.value; m.sortedBy = 'user'; }
        toast(out.message); render();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  /** Sent here to finish a draft: the first one is open and editable straight away. */
  function openWaitingDrafts() {
    const a = state.actions.find((x) => x.kind === 'reply' && x.status === 'waiting' && x.messageId);
    if (a) { state.openId = a.messageId; loadBody(a.messageId); }
  }

  // ── Review tab (docs/email-assistant-plan.md §5.3) ────────────────────────────────────────────
  // Lists what waits for the owner's say-so — drafted replies and clean-up batches, across their
  // mailboxes — and sends them to the Emails tab to act. Send, Save to drafts, clean-up ticks and
  // Undo live in ONE place (the Emails tab), so there's one confirm and one code path for each.
  // Only the owner sees anything: the server answers actions=1 for the mailbox's owner alone.
  async function reviewItems() {
    // No seen=1: looking at Review is not looking at the email, so "needs you now" stays.
    const res = await fetch(API, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not load your email.');
    if (data.available === false) return { state: 'unavailable', items: [] };
    if (data.access && data.access !== 'owner') return { state: 'not_owner', items: [] };
    const boxes = data.mailboxes || [];
    if (!boxes.length) return { state: 'no_mailbox', items: [] };
    const items = [];
    const failed = [];
    await Promise.all(boxes.map(async (box) => {
      const r = await fetch(`${API}?mailboxId=${encodeURIComponent(box.id)}&actions=1`, { credentials: 'same-origin' }).catch(() => null);
      const a = r ? await r.json().catch(() => ({})) : {};
      if (!r || !r.ok) { failed.push(box); return; }
      for (const d of (a.actions || []).filter((x) => x.kind === 'reply' && x.status === 'waiting')) items.push({ type: 'reply', box, d });
      for (const b of a.cleanup || []) items.push({ type: 'cleanup', box, b });
    }));
    // Replies first (a person is waiting), then clean-ups; one mailbox's items together.
    // A failed read must never look like "nothing waiting": all failed → an error; some → named.
    if (failed.length === boxes.length) throw new Error('Could not load your drafted replies and clean-ups. Please try again.');
    items.sort((x, y) => (x.type === y.type ? x.box.id - y.box.id : x.type === 'reply' ? -1 : 1));
    return { state: 'ok', items, many: boxes.length > 1, failed: failed.map((b) => b.address || 'a mailbox') };
  }

  /** Pure: the Review list's HTML. */
  function reviewHtml(r) {
    if (r.state === 'unavailable') return '<p class="text-sm text-gray-600 py-10 text-center">The Email Assistant is not switched on for this workspace yet.</p>';
    if (r.state === 'not_owner') return '<p class="text-sm text-gray-600 py-10 text-center">Only the mailbox\'s owner sees its drafted replies and clean-ups.</p>';
    if (r.state === 'no_mailbox') return '<p class="text-sm text-gray-600 py-10 text-center">Connect your mailbox on the Emails tab. Drafted replies and clean-ups wait here for your OK.</p>';
    const failedNote = (r.failed || []).length
      ? `<p class="text-sm font-semibold text-red-700 my-2">Could not load ${r.failed.map(esc).join(', ')} — what's waiting there isn't shown. Please try again.</p>` : '';
    if (!r.items.length) return failedNote + (failedNote ? '' : '<p class="text-sm text-gray-600 py-10 text-center">Nothing waiting for you. Open an email on the Emails tab and press "Draft a reply".</p>');
    const where = (box) => (r.many ? `<span class="text-xs text-gray-500"> · ${esc(box.address)}</span>` : '');
    const head = (t) => `<p class="text-xs font-bold text-gray-500 uppercase tracking-wide mt-4 mb-1">${t}</p>`;
    const replies = r.items.filter((i) => i.type === 'reply');
    const cleanups = r.items.filter((i) => i.type === 'cleanup');
    const replyRow = ({ box, d }) => {
      const gaps = (d.gaps || []).length;
      const first = String(d.body || '').replace(/\s+/g, ' ').trim();
      return `<li class="flex flex-wrap items-center gap-3 py-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold text-gray-900">Reply to ${esc(d.to || 'the sender')}${where(box)}</p>
          <p class="text-sm text-gray-700 truncate">${esc(d.subject || '(no subject)')}</p>
          ${first ? `<p class="text-xs text-gray-500 truncate">${esc(first.slice(0, 160))}</p>` : ''}
          ${gaps ? `<p class="text-xs font-semibold text-amber-800 mt-0.5">${gaps} gap${gaps === 1 ? '' : 's'} to fill before it can be sent</p>` : ''}
        </div>
        <button type="button" class="btn-primary px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-review="drafts" data-mbx-box="${box.id}">Check and send</button>
      </li>`;
    };
    const cleanupRow = ({ box, b }) => {
      const n = (b.messageIds || []).length;
      return `<li class="flex flex-wrap items-center gap-3 py-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold text-gray-900">${esc(b.label)}${where(box)}</p>
          <p class="text-xs text-gray-600">${n} email${n === 1 ? '' : 's'} to ${b.op === 'trash' ? 'move to trash' : 'archive'} · you can untick any, and undo for 30 days</p>
        </div>
        <button type="button" class="btn-secondary border px-3 py-1.5 text-sm font-bold rounded-lg" data-mbx-review="cleanup" data-mbx-box="${box.id}">Check clean-up</button>
      </li>`;
    };
    return failedNote + (replies.length ? head('Replies waiting for you') + `<ul class="divide-y divide-gray-100">${replies.map(replyRow).join('')}</ul>` : '')
      + (cleanups.length ? head('Ready to clear') + `<ul class="divide-y divide-gray-100">${cleanups.map(cleanupRow).join('')}</ul>` : '')
      + '<p class="text-xs text-gray-500 mt-4">Nothing is sent or moved until you press the button for it on the Emails tab.</p>';
  }

  /**
   * The Review tab's count and the compact header's Needs-you rows, for assistants.js
   * _prefetchDetailRqBadge: { count, items: [{ id, label, sub }] }, or null when it couldn't be read
   * (the caller then leaves the badge alone rather than saying 0). count 0 when not the owner.
   */
  async function reviewSummary() {
    let r;
    try { r = await reviewItems(); } catch { return null; }
    return {
      count: r.items.length,
      items: r.items.map((i) => (i.type === 'reply'
        ? { id: `reply-${i.d.id}`, label: `Reply to ${i.d.to || 'the sender'}`, sub: i.d.subject || '' }
        : { id: `cleanup-${i.box.id}-${i.b.key}`, label: i.b.label, sub: `${(i.b.messageIds || []).length} to clear` })),
    };
  }

  /**
   * Draw the Review list into the Review tab; returns the count it drew. `isCurrent` says whether this
   * load is still the newest (the container is shared by every role's Review tab), or null if not drawn.
   */
  async function renderReview(container, { isCurrent } = {}) {
    if (!container) return null;
    const current = () => !isCurrent || isCurrent();
    container.innerHTML = '<p class="text-sm text-gray-500 py-10 text-center">Loading…</p>';
    let r;
    try { r = await reviewItems(); }
    catch (err) {
      if (current()) container.innerHTML = `<p class="text-sm font-semibold text-red-700 py-10 text-center">${esc(err.message)}</p>`;
      return null;
    }
    if (!current()) return null;
    container.innerHTML = reviewHtml(r);
    if (!container.dataset.mbxReviewBound) {
      container.dataset.mbxReviewBound = '1';
      container.addEventListener('click', (e) => {
        const t = e.target.closest('[data-mbx-review]');
        if (!t) return;
        // Only this container's own buttons: the same element is reused by every role's Review tab.
        if (window._detailHubKind !== 'mailbox') return;
        state.mailboxId = Number(t.dataset.mbxBox) || state.mailboxId;
        state.pill = t.dataset.mbxReview;
        state.openDraftsAfterLoad = state.pill === 'drafts';
        window._activateMainTab?.('datahub'); // its activation refreshes this module, which then opens the drafts
      });
    }
    return r.items.length;
  }

  async function refresh() {
    if (!host() || (!state.inbox && !state.assistantId)) return;
    // The page is a single-page app: after leaving the Email Assistant for another assistant, this
    // module must not paint over that assistant's Data Hub.
    const current = window._detailCurrentData;
    if (!state.inbox && current && Number(current.id) !== Number(state.assistantId)) { state.assistantId = null; return; }
    try {
      // false: a newer load owns the screen, so this one draws nothing (review of #922).
      if (await load() === false) return;
      if (state.openDraftsAfterLoad) { state.openDraftsAfterLoad = false; openWaitingDrafts(); }
      render();
      if (state.showId) { host()?.querySelector?.(`[data-mbx-row="${state.showId}"]`)?.scrollIntoView({ block: 'center' }); state.showId = null; }
    }
    catch (err) { if (host()) host().innerHTML = `<div class="bg-red-50 border border-red-200 rounded-2xl p-6 text-sm font-semibold text-red-700">${esc(err.message)}</div>`; }
  }

  async function init({ assistantId, page, open }) {
    if (!assistantId && page !== 'inbox') return;
    state.inbox = page === 'inbox';
    state.assistantId = assistantId || null;
    state.openAfterLoad = open || null; state.clientId = null; state.search = ''; state.files.clear();
    state.pill = 'all'; state.openId = null; state.composing = false; state.settingsOpen = false; state.folded.clear(); state.bodies.clear(); state.mailboxId = null; state.addOpen = false;
    state.sent = null; state.openSent = null;
    state.draftText.clear(); state.gapAnswers.clear(); state.cleanupSel.clear(); state.cleanupOpen.clear(); state.drafting.clear();
    if (host()) host().innerHTML = '<p class="text-sm text-gray-500">Loading…</p>';
    bind();
    showConnectOutcome();
    await refresh();
  }

  /** For inbox.js: is anything open or half-written that redrawing the list would disturb? */
  const idle = () => !state.busy && !state.compose && !state.openId && !state.openSent && !state.settingsOpen && !state.drafting.size && !state.search && !state.addOpen;
  /** Ask for new mail in any mailbox not read in the last two minutes. True if any was asked. */
  async function readNow() {
    const stale = ((state.data || {}).mailboxes || []).filter((m) => m.status === 'active' && (!m.lastSyncAt || Date.now() - new Date(m.lastSyncAt) > 120000));
    await Promise.all(stale.map((m) => post({ action: 'refresh', mailboxId: m.id }).catch(() => undefined)));
    return stale.length > 0;
  }

  window.AssistantMailbox = { init, refresh, idle, readNow, renderReview, reviewSummary, _test: { pillDefs, filtered, grouped, esc, gapsIn, reviewHtml } };
})();
