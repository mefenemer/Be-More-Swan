// clients.js — the Clients page (clients.html): Today, Tasks, Clients, Projects, Invoices (with quotes, where they are on), Assistants, Reports and Advice.
// Reads and saves through netlify/functions/client-work.ts, which decides what belongs in Today
// (src/config/client-work.ts buildToday). Behind the client_work feature flag: bmsClientsNav shows the
// side-menu item only where the server says it is on.
(function () {
  const API = '/.netlify/functions/client-work';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (p) => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const TABS = [['today', 'Today'], ['tasks', 'Tasks'], ['clients', 'Clients'], ['projects', 'Projects'], ['invoices', 'Invoices'], ['assistants', 'Assistants'], ['reports', 'Reports'], ['advice', 'Advice']];
  /** The pink Add button is the one that belongs to the open tab. */
  const MAIN_ADD = { today: 'task', tasks: 'task', clients: 'client', projects: 'project', invoices: 'invoice' };
  const PRIORITY = { high: 'High', normal: 'Normal', low: 'Low' };
  /** The words of src/config/client-repeat.ts. */
  const REPEAT = { weekday: 'Every weekday', week: 'Every week', fortnight: 'Every 2 weeks', month: 'Every month', quarter: 'Every 3 months', year: 'Every year' };
  const PROJECT = { active: 'Active', on_hold: 'On hold', done: 'Done' };
  const INVOICE = { to_send: 'To send', sent: 'Sent', paid: 'Paid', cancelled: 'Cancelled' };
  const QUOTE = { draft: 'Not sent yet', sent: 'Waiting for an answer', changes: 'Change asked for', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn' };
  const VAT = [['20', '20%'], ['5', '5%'], ['0', '0%'], ['exempt', 'Exempt']];
  let data = null;
  let tab = 'today';
  let advice = null;
  let poll = null;
  let calendar = null;
  let team = null;
  let older = null;
  /** Tasks as a list or a board, remembered on this device. */
  let asBoard = false;
  try { asBoard = localStorage.getItem('bms-clients-board') === '1'; } catch { /* the list */ }
  let boardClient = '';
  const openProjects = new Set();

  async function call(body) {
    const r = await fetch(API, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
    if (body) window._calForget?.(); // the menu Calendar shows these too
    return j;
  }

  const toCalendar = '<button type="button" class="btn-secondary cw-btn" data-cw-calendar>View in calendar</button>';

  const client = (id) => data.clients.find((c) => c.id === id);
  const project = (id) => data.projects.find((p) => p.id === id);
  const btn = (label, attrs, kind = 'btn-secondary') => (data.canEdit ? `<button type="button" class="${kind} cw-btn" ${attrs}>${esc(label)}</button>` : '');
  const addBtn = (kind, label, extra = '', style) => btn(label, `data-cw-new="${kind}"${extra}`, style);
  /** A row's name: opens the editor, or plain text for someone who can only view. */
  const opener = (kind, id, text) => (data.canEdit
    ? `<button type="button" class="cw-title cw-link" data-cw-edit="${kind}" data-id="${id}">${esc(text)}</button>`
    : `<span class="cw-title">${esc(text)}</span>`);
  const empty = (text) => `<p class="cw-empty">${esc(text)}</p>`;
  const card = (title, body, action = '') => `<section class="cw-card"><div class="cw-head"><h2 class="cw-h">${esc(title)}</h2>${action}</div>${body}</section>`;

  function where(x) {
    const c = client(x.clientId); const p = project(x.projectId);
    return [c && c.name, p && p.name].filter(Boolean).join(' · ');
  }

  function taskRow(t) {
    const late = t.status === 'open' && t.dueDate && t.dueDate < data.today.date;
    const meta = [
      esc(where(t)),
      t.owedBy === 'them' ? esc(`Waiting on ${t.waitingOn || (client(t.clientId) || {}).name || 'someone else'}`) : '',
      t.dueDate ? `<span class="${late ? 'cw-late' : ''}">${esc(late ? `Was due ${day(t.dueDate)}` : `Due ${day(t.dueDate)}`)}</span>` : (t.dueNote ? esc(`Due: ${t.dueNote}`) : ''),
      t.repeat ? esc(`Repeats ${REPEAT[t.repeat].toLowerCase()}`) : '',
      t.priority !== 'normal' ? esc(`${PRIORITY[t.priority]} priority`) : '',
      t.source === 'meeting' ? 'From a meeting' : '',
      shown(t) ? (t.clientAnswer ? '' : t.clientView === 'approve' ? 'Waiting for your client’s approval' : 'On the client’s page') : '',
    ].filter(Boolean).join(' · ');
    return `<div class="cw-row ${t.status === 'done' ? 'cw-done' : ''}">
      <input type="checkbox" class="cw-check" data-cw-done="${t.id}" aria-label="${esc(`Done: ${t.title}`)}" ${t.status === 'done' ? 'checked' : ''} ${data.canEdit ? '' : 'disabled'}>
      <div class="cw-main">${opener('task', t.id, t.title)}<p class="cw-meta">${meta}</p>${t.notes ? `<p class="cw-meta cw-note">${esc(t.notes)}</p>` : ''}${answered(t)}</div></div>`;
  }

  /** On its project's client page (client-share.ts), while that has a link. */
  const shown = (t) => !!t.clientView && !!(project(t.projectId) || {}).shared;
  function answered(t) {
    const a = t.clientAnswer;
    if (!a) return '';
    return `<p class="cw-meta ${a.answer === 'changes' && t.status === 'open' ? 'cw-late' : ''}">${esc(`${a.answer === 'approved' ? 'Approved' : 'Change asked for'} by ${a.by}, ${stamp(a.at)}${a.title !== t.title ? `, when it was called “${a.title}”` : ''}${a.note ? `: “${a.note}”` : ''}`)}</p>`;
  }

  const stamp = (at) => day(new Date(at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }));
  function invoiceRow(i) {
    const late = i.status === 'sent' && i.dueDate && i.dueDate < data.today.date;
    const dated = i.status === 'to_send' ? (i.sendOn ? `Send on ${day(i.sendOn)}` : 'Ready to send') : i.dueDate ? `${late ? 'Was due' : 'Due'} ${day(i.dueDate)}` : '';
    const called = esc(`${money(i.amountPence)}${i.reference ? ` ${i.reference}` : ''}`);
    // Until the invoice details are filled in, this may only be keeping track of invoices sent from another app.
    const next = i.status === 'to_send' ? (data.invoicing.ready ? '' : btn('Mark as sent', `data-cw-inv="${i.id}" data-status="sent" aria-label="Mark as sent: ${called}"`)) + btn('Review and send', `data-cw-send="${i.id}" aria-label="Review and send: ${called}"`)
      : i.status === 'sent' ? (late ? btn('Send reminder', `data-cw-remind="${i.id}" aria-label="Send reminder: ${called}"`) : '') + btn('Mark as paid', `data-cw-inv="${i.id}" data-status="paid" aria-label="Mark as paid: ${called}"`) : '';
    const paid = i.cardPayments || [];
    const told = paid.some((p) => p.extra && !p.refundedPence) ? 'Paid by card after it was closed: check whether to refund it' : paid.some((p) => p.refundedPence) ? 'Card payment refunded' : i.status === 'paid' && paid.length ? 'Paid by card'
      : i.status === 'sent' && i.reminders ? `Reminded ${i.reminders === 1 ? 'once' : `${i.reminders} times`}, last ${stamp(i.remindedAt)}` : i.status === 'sent' && i.emailedAt ? `Emailed ${stamp(i.emailedAt)}` : '';
    return `<div class="cw-row cw-inv"><div class="cw-main">${opener('invoice', i.id, `${money(i.amountPence)}${i.reference ? ` · ${i.reference}` : ''}`)}
      <p class="cw-meta">${esc(where(i))}${dated && i.status !== 'paid' ? ` · <span class="${late ? 'cw-late' : ''}">${esc(dated)}</span>` : ''}${i.status === 'cancelled' ? ' · Cancelled' : ''}${told ? ` · ${esc(told)}` : ''}</p></div><div class="cw-btns">${next}</div></div>`;
  }

  // ── Quotes (rules: src/config/client-quote.ts). Turned on in Business Information ▸ Quotes ────────────
  const canQuote = () => !!data.quoting?.on;
  const allQuotes = () => data.quotes || [];
  const showQuotes = () => canQuote() || allQuotes().length > 0;
  const ranOut = (q) => (q.status === 'sent' || q.status === 'changes') && !!q.validUntil && q.validUntil < data.today.date;
  const quoteFor = (q) => (q.clientId ? where(q) : `${q.toName} (not a client yet)`);
  function quoteRow(q) {
    const a = q.answer; const gone = ranOut(q); const chase = q.status === 'sent' && !gone && q.chaseOn && q.chaseOn <= data.today.date;
    const called = esc(`${money(q.amountPence)} ${q.title}`);
    const state = q.status === 'draft' ? (q.reference ? 'Being changed, so they can’t answer it' : QUOTE.draft)
      : q.status === 'changes' ? `Change asked for by ${a?.by}: “${a?.note}”`
      : q.status === 'accepted' || q.status === 'declined' ? `${QUOTE[q.status]} by ${a?.by}, ${stamp(a?.at)}${q.status === 'accepted' && q.invoiceId ? ', invoice made' : ''}`
      : q.status === 'withdrawn' ? QUOTE.withdrawn : gone ? `Ran out ${day(q.validUntil)} with no answer` : `${chase ? 'No answer yet. ' : ''}Lasts until ${day(q.validUntil)}`;
    const next = q.status === 'draft' ? btn('Review and send', `data-cw-quote-send="${q.id}" aria-label="Review and send quote: ${called}"`)
      : q.status === 'changes' || gone ? btn('Change and send again', `data-cw-quote-change="${q.id}" aria-label="Change and send again: ${called}"`)
      : chase ? btn('Send reminder', `data-cw-quote-remind="${q.id}" aria-label="Send reminder about quote: ${called}"`)
      : q.status === 'accepted' && !q.invoiceId ? btn('Make invoice', `data-cw-quote-invoice="${q.id}" aria-label="Make invoice: ${called}"`) : '';
    const told = q.status === 'sent' && q.reminders ? `Reminded ${q.reminders === 1 ? 'once' : `${q.reminders} times`}, last ${stamp(q.remindedAt)}` : '';
    return `<div class="cw-row cw-inv"><div class="cw-main">${opener('quote', q.id, `${money(q.amountPence)} · ${q.title}`)}
      <p class="cw-meta">${esc([quoteFor(q), q.reference].filter(Boolean).join(' · '))} · <span class="${q.status === 'changes' || gone || chase ? 'cw-late' : ''}">${esc(state)}</span>${told ? ` · ${esc(told)}` : ''}</p></div><div class="cw-btns">${next}</div></div>`;
  }
  function quotesPart() {
    if (!showQuotes()) return '';
    const q = allQuotes(); const pick = (...s) => q.filter((x) => s.includes(x.status));
    const sum = (rows) => money(rows.reduce((n, x) => n + x.amountPence, 0));
    const block = (title, rows, none) => card(rows.length ? `${title}: ${sum(rows)}` : title, rows.length ? rows.map(quoteRow).join('') : empty(none));
    const waiting = q.filter((x) => x.status === 'sent' && !ranOut(x)); const act = q.filter((x) => x.status === 'draft' || x.status === 'changes');
    const ready = pick('accepted').filter((x) => !x.invoiceId);
    const rest = q.filter((x) => ![...waiting, ...act, ...ready].includes(x));
    const off = canQuote() ? '' : '<p class="cw-empty">Quotes are switched off in Business Information, so no new ones can be added or sent.</p>';
    return `<div class="cw-head"><h2 class="cw-h cw-state" style="margin:0">Quotes</h2>${data.quoting?.canSetUp ? btn('Quote settings', 'data-cw-quote-settings') : ''}</div>${off}
      ${q.length ? `<div class="cw-grid">${block('To send', act, 'No quotes to send.')}${block('Waiting for an answer', waiting, 'No quotes are waiting for an answer.')}</div>
      ${ready.length ? `<div style="margin-top:1rem">${block('Accepted, ready to invoice', ready, '')}</div>` : ''}${rest.length ? `<details class="cw-card cw-report" style="margin-top:1rem"><summary class="cw-title">Finished quotes (${rest.length})</summary>${rest.map(quoteRow).join('')}</details>` : ''}`
        : card('No quotes yet', empty('Send a quote to a client, or to someone who isn’t one yet. They can accept it, ask for a change or say no from a private link, and a new person becomes a client when they accept.'), canQuote() ? addBtn('quote', 'Add a quote', '', 'btn-primary') : '')}
      <h2 class="cw-h cw-state">Invoices</h2>`;
  }

  const group = (label, rows, draw, late) => (rows.length ? `<h3 class="cw-sub ${late ? 'cw-late' : ''}">${esc(label)} (${rows.length})</h3>${rows.map(draw).join('')}` : '');

  function emailBody() {
    const e = data.email || {};
    if (e.state === 'off') return empty('Email isn’t switched on for this workspace yet. When it is, emails that need you will appear here.');
    if (e.state === 'none') return empty('No mailbox connected yet. Connect yours in your Inbox, and emails that need you will appear here.');
    if (e.state === 'private') return empty('Only the mailbox’s owner can see their email.');
    if (e.state !== 'ok') return empty('Your email couldn’t be read just now. Try again in a few minutes.');
    const rows = (e.items || []).map((m) => `<div class="cw-row"><div class="cw-main">
      <button type="button" class="cw-title cw-link" data-cw-mail="${Number(m.id)}" data-box="${Number(m.mailboxId)}">${esc(m.subject)}</button>
      <p class="cw-meta">${esc([m.from, (client(m.clientId) || {}).name, m.priority === 'now' ? 'Needs you now' : 'Needs you today'].filter((x, i, all) => x && all.indexOf(x) === i).join(' · '))}</p></div></div>`).join('');
    return `${e.needsReconnect ? empty('A mailbox needs reconnecting, so this may be out of date. Reconnect it in your Inbox.') : ''}${rows || empty('No emails need you right now.')}${e.total > (e.items || []).length ? `<p class="cw-meta">${e.total - e.items.length} more in your Inbox.</p>` : ''}`;
  }

  const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const FROM = { booking: 'Booking', class: 'Class or event', notes: '', calendar: '', busy: '' };
  function eventRow(e, withDay) {
    const when = [withDay ? day(e.date) : '', !e.start ? 'All day' : e.source === 'notes' ? clock(e.start) : `${clock(e.start)} to ${clock(e.end)}`].filter(Boolean).join(', ');
    const link = /^https:\/\//i.test(e.joinUrl || '') ? `<a class="btn-secondary cw-btn" href="${esc(e.joinUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(`Join: ${e.title}`)}">Join</a>` : '';
    return `<div class="cw-row"><div class="cw-main"><span class="cw-title">${esc(e.title)}</span><p class="cw-meta">${esc([when, FROM[e.source], (client(e.clientId) || {}).name, e.place, e.noteTaker ? 'Note Taker is joining' : ''].filter(Boolean).join(' · '))}</p></div>${link}</div>`;
  }

  function calendarBody() {
    const c = calendar;
    if (!c) return empty('Loading…');
    if (c.state === 'failed') return empty('Your calendar couldn’t be read just now. Try again in a few minutes.');
    const connect = '<a class="cw-link" style="text-decoration:underline" href="/workspace.html?view=assets&tab=bookings">Business Information ▸ Bookings</a>';
    const note = {
      none: `Connect your Google or Outlook calendar on ${connect} to see your events here.`,
      busy: `Only busy times can be read from a pasted calendar address. Connect Google or Outlook on ${connect} to see event names.`,
      private: 'Only the person who connected the calendar sees its event names.',
      reconnect: `Your calendar needs connecting again on ${connect}.`,
      error: 'Your calendar couldn’t be read just now, so its events are missing. Try again in a few minutes.',
    }[c.state];
    const rows = group('Today', c.today, (e) => eventRow(e)) + group('Next 7 days', c.week, (e) => eventRow(e, true));
    return (rows || (note ? '' : empty('Nothing in the next 7 days.'))) + (note ? `<p class="cw-empty">${note}</p>` : '');
  }

  /** On its own, after the page: it waits on Google or Microsoft, and the tasks shouldn't. */
  async function loadCalendar() {
    try {
      const r = await fetch(`${API}?calendar=1`, { credentials: 'same-origin' });
      if (!r.ok) throw new Error();
      calendar = await r.json();
    } catch { calendar = { state: 'failed' }; }
    const el = document.getElementById('cw-calendar');
    if (el) el.innerHTML = calendarBody();
    if (tab === 'clients' && data && !document.querySelector('.cw-back')) render();
  }

  function feedbackCard() {
    const f = data.feedback;
    if (!f) return card('Feedback from your assistants', empty('Your Business Mentor’s weekly review will appear here, looking across all your clients.'));
    return card('Feedback from your assistants', `<p class="cw-title">${esc(f.summary)}</p>${f.attention ? `<h3 class="cw-sub">What needs attention</h3><p class="cw-empty" style="white-space:pre-line">${esc(f.attention)}</p>` : ''}
      <p class="cw-meta">Business Mentor’s weekly review${f.date ? `, ${esc(day(f.date.slice(0, 10)))}` : ''}</p>`,
      f.assistantId ? `<button type="button" class="btn-secondary cw-btn" data-cw-mentor="${f.assistantId}">Open review</button>` : '');
  }

  const STATE = { subscribed: 'gets your emails', unsubscribed: 'unsubscribed from your emails', pending: 'hasn’t confirmed your emails yet' };
  /** The client's people in the Audience. An unsubscribed one can be asked back (client-link.js). */
  function audience(clientId) {
    return (data.contacts || []).filter((p) => p.clientId === clientId).map((p) => `<div class="cw-row"><div class="cw-main"><p class="cw-meta">${esc(`In your Audience: ${p.name}, ${STATE[p.status] || 'can’t be emailed'}`)}</p></div>${
      p.status === 'unsubscribed' ? btn('Ask to re-subscribe', `data-cw-again="${p.id}" aria-label="${esc(`Ask ${p.name} to re-subscribe`)}"`) : ''}</div>`).join('');
  }

  /** Coming up with this client: a booking by them, or an event with their name in it. Matched here, never saved. */
  function meetings(c) {
    if (!calendar || !calendar.today) return '';
    const theirs = [...calendar.today, ...calendar.week].filter((e) => (e.clientId !== undefined ? e.clientId === c.id : e.source !== 'busy' && inWords(e.title).some((x) => x.id === c.id)));
    return theirs.length ? `<h3 class="cw-sub">Meetings in the next 7 days</h3>${theirs.map((e) => eventRow(e, true)).join('')}` : '';
  }
  function linkedWork(c) {
    const all = (data.linked || []).filter((l) => l.clientId === c.id);
    return all.length ? `<h3 class="cw-sub">From your assistants</h3>${all.slice(0, 5).map((l) => `<div class="cw-row"><div class="cw-main"><span class="cw-title">${esc(l.title)}</span><p class="cw-meta">${esc(stamp(l.at))}</p></div>${data.canEdit ? btn('Unlink', `data-cw-unlink="${esc(l.key)}" aria-label="${esc(`Unlink: ${l.title}`)}"`) : ''}</div>`).join('')}${
      all.length > 5 ? `<p class="cw-meta">${all.length - 5} earlier. See them by month on the Reports tab.</p>` : ''}` : '';
  }

  // ── The monthly income goal, on Today and Reports (sums: src/config/client-goal.ts) ─────────────────
  function goalCard(g) {
    if (!g || !data.income) return ''; // the page can be newer than the server for a moment during a deploy
    const name = monthName(g.month); const now = g.month === data.income.month;
    if (!g.goalPence) {
      return now && data.canEdit ? `<section class="cw-card cw-goal"><div class="cw-head" style="margin:0"><p class="cw-empty">Set a monthly income goal to see what’s paid, what’s due and what’s still to find.</p>${btn('Set a goal', 'data-cw-goal')}</div></section>` : '';
    }
    const got = g.paidPence + g.duePence; const over = g.paidPence - g.goalPence;
    const share = (p) => `style="width:${Math.min(100, (p / Math.max(g.goalPence, got)) * 100)}%"`;
    const key = [['cw-paid', 'Paid', g.paidPence], ...(now ? [['cw-due', 'Invoiced and due', g.duePence]] : []), ['', now ? 'Still to find' : 'Short of the goal', g.toFindPence]];
    const notes = [
      over >= 0 ? `Goal reached${over ? `, with ${money(over)} over` : ''}.` : now && !g.toFindPence ? 'You’ll reach your goal if everything due is paid this month.' : '',
      g.laterPence ? `${money(g.laterPence)} more is invoiced, but due after this month.` : '',
      data.invoicing?.vat ? 'Amounts include VAT.' : '',
    ].filter(Boolean).join(' ');
    return `<section class="cw-card cw-goal"><div class="cw-head"><h2 class="cw-h">${esc(name)} income goal</h2>${now ? btn('Change goal', 'data-cw-goal') : ''}</div>
      <p><span class="cw-stat">${esc(money(g.paidPence))}</span> <span class="cw-meta">paid of ${esc(money(g.goalPence))}</span></p>
      <div class="cw-bar" aria-hidden="true"><span class="cw-paid" ${share(g.paidPence)}></span><span class="cw-due" ${share(g.duePence)}></span></div>
      <div class="cw-key">${key.map(([c, l, p]) => `<span><i class="${c}" aria-hidden="true"></i>${l}: <strong>${esc(money(p))}</strong></span>`).join('')}</div>
      ${g.overduePence ? `<p class="cw-meta" style="margin-top:.5rem"><span class="cw-late">${esc(money(g.overduePence))} of what’s due is overdue.</span></p>` : ''}${notes ? `<p class="cw-meta" style="margin-top:.5rem">${esc(notes)}</p>` : ''}</section>`;
  }

  function openGoal() {
    const has = data.income.goalPence;
    const d = openDialog('Monthly income goal', `<p class="cw-empty">What you’d like your clients to pay you each month. It counts invoices marked as paid, less card refunds${data.invoicing?.vat ? ', and includes VAT' : ''}.</p>${input('Goal for each month (£)', 'amount', plain(has), 'inputmode="decimal" required')}
      <p class="cw-meta" style="margin-top:.5rem">It applies from this month until you change it. Earlier months keep the goal they had.</p>`,
    `${has ? '<button type="button" class="btn-secondary cw-btn" data-cw-goal-off>Remove goal</button>' : ''}${spring}${cancelBtn()}<button type="submit" class="btn-primary cw-btn">Save</button>`, async (form) => {
      await call({ action: 'save_goal', amount: form.amount.value }); d.close(); await done('Income goal saved');
    });
    d.form.querySelector('[data-cw-goal-off]')?.addEventListener('click', () => d.run(async () => { await call({ action: 'save_goal', amount: '' }); d.close(); await done('Income goal removed'); }));
  }

  const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  function fileRow(f, withProject) {
    const at = f.url || `${API}?file=${Number(f.id)}`;
    const site = f.url ? new URL(f.url).hostname.replace(/^www\./, '') : '';
    return `<div class="cw-row cw-inv"><div class="cw-main"><a class="cw-title cw-link" href="${esc(at)}" target="_blank" rel="noopener noreferrer">${esc(f.name)}</a>
      <p class="cw-meta">${esc([f.url ? (site === f.name ? 'Link' : `Link to ${site}`) : size(f.sizeBytes), `Added ${stamp(f.createdAt)}`, withProject && (project(f.projectId) || {}).name, f.clientSees && (project(f.projectId) || {}).shared && 'On the client’s page'].filter(Boolean).join(' · '))}</p></div><div class="cw-btns">${/^(image\/(jpeg|png|gif|webp)|video\/)/.test(f.mimeType || '') ? btn('Copy to My Content', `data-cw-copy="${f.id}" aria-label="${esc(`Copy ${f.name} to My Content`)}"`) : ''}${btn('Edit', `data-cw-edit="file" data-id="${f.id}" aria-label="${esc(`Edit ${f.name}`)}"`)}</div></div>`;
  }
  /** Newest first, with a long list folded after five. */
  function fileList(rows, withProject) {
    if (!rows.length) return '';
    const draw = (f) => fileRow(f, withProject);
    return `<h3 class="cw-sub">Files (${rows.length})</h3>${rows.slice(0, 5).map(draw).join('')}${rows.length > 5 ? `<details class="cw-report"><summary class="cw-title">${rows.length - 5} more</summary>${rows.slice(5).map(draw).join('')}</details>` : ''}`;
  }

  const views = {
    today() {
      const t = data.today;
      if (!data.clients.length && !data.tasks.length && !allQuotes().length) {
        return card('Start with a client', empty(data.canEdit ? 'Add a client, then their projects, tasks and invoices. This page will show you what needs doing each morning.' : 'No clients have been added yet.'), `<div class="cw-btns">${canQuote() ? addBtn('quote', 'Add a quote') : ''}${addBtn('client', 'Add a client', '', 'btn-primary')}</div>`);
      }
      const tasks = group('Overdue', t.overdue, taskRow, true) + group('Today', t.today, taskRow) + group('Next 7 days', t.week, taskRow);
      const inv = group('To chase', t.toChase, invoiceRow, true) + group('To send', t.toSend, invoiceRow);
      const undated = data.tasks.filter((x) => x.status === 'open' && x.owedBy === 'me' && !x.dueDate).length;
      return `${goalCard(data.income)}<div class="cw-grid">${[
        card('Calendar', `<div id="cw-calendar" aria-live="polite">${calendarBody()}</div>`, toCalendar),
        card('Tasks', (tasks || empty('Nothing due in the next 7 days.')) + (undated ? `<p class="cw-meta">${undated} more with no date on the Tasks tab.</p>` : ''), toCalendar),
        card('Invoices', inv || empty('Nothing to send or chase.')),
        ...(showQuotes() ? [card('Quotes', (group('Change asked for', t.quotesToChange || [], quoteRow, true) + group('No answer yet', t.quotesToChase || [], quoteRow)) || empty('No quotes need you.'))] : []),
        card('Emails', emailBody(), ['ok', 'none'].includes((data.email || {}).state) ? '<button type="button" class="btn-secondary cw-btn" data-cw-mail>Open Inbox</button>' : ''),
        card('Waiting on others', t.waiting.length ? t.waiting.map(taskRow).join('') : empty('You’re not waiting on anyone.')),
      ].join('')}</div><div style="margin-top:1rem">${feedbackCard()}</div>`;
    },
    tasks() {
      const rank = { high: 0, normal: 1, low: 2 };
      const order = (a, b) => rank[a.priority] - rank[b.priority] || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id - b.id;
      const layout = `<div class="cw-head cw-tools"><div class="cw-btns" role="group" aria-label="Show tasks as">${[['', 'List'], ['1', 'Board']].map(([v, l]) => `<button type="button" class="btn-secondary cw-btn cw-view" data-cw-board="${v}" aria-pressed="${asBoard === !!v}">${l}</button>`).join('')}</div>${asBoard ? boardTools() : ''}</div>`;
      if (asBoard) return layout + board(order);
      const open = data.tasks.filter((t) => t.status === 'open').sort(order);
      const mine = open.filter((t) => t.owedBy === 'me'); const theirs = open.filter((t) => t.owedBy === 'them');
      const done = data.tasks.filter((t) => t.status === 'done');
      return `${layout}<div class="cw-grid">${card('For you to do', mine.length ? mine.map(taskRow).join('') : empty('Nothing on your list.'), toCalendar)}${card('Waiting on others', theirs.length ? theirs.map(taskRow).join('') : empty('You’re not waiting on anyone.'))}</div>
        ${done.length ? `<div style="margin-top:1rem">${card('Done in the last 14 days', done.map(taskRow).join(''))}</div>` : ''}`;
    },
    clients() {
      if (!data.clients.length) return card('No clients yet', empty('Add your first client to get started.'), addBtn('client', 'Add a client', '', 'btn-primary'));
      const order = [...data.clients].sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1));
      return order.map((c) => {
        const ps = data.projects.filter((p) => p.clientId === c.id);
        const open = data.tasks.filter((t) => t.clientId === c.id && t.status === 'open').length;
        const owed = data.invoices.filter((i) => i.clientId === c.id && i.status === 'sent').reduce((s, i) => s + i.amountPence, 0);
        const meta = [c.contactName, c.email, `${open} open task${open === 1 ? '' : 's'}`, owed ? `${money(owed)} unpaid` : ''].filter(Boolean).join(' · ');
        const rows = ps.map((p) => {
          const rate = p.feePence !== null && p.hoursSpent ? `${money(Math.round(p.feePence / p.hoursSpent))} an hour${p.status === 'done' ? '' : ' so far'}` : '';
          return `<div class="cw-row"><div class="cw-main">${opener('project', p.id, p.name)}<p class="cw-meta">${esc([PROJECT[p.status], p.dueDate ? `Due ${day(p.dueDate)}` : '', p.feePence !== null ? `Fee ${money(p.feePence)}` : '', p.hoursSpent !== null ? `${p.hoursSpent} hours` : '', rate].filter(Boolean).join(' · '))}</p></div></div>`;
        }).join('');
        return `<div class="cw-client" id="cw-client-${c.id}">${card(c.name + (c.status === 'past' ? ' (past client)' : ''), `<p class="cw-meta">${esc(meta)}</p>${c.notes ? `<p class="cw-empty" style="white-space:pre-line">${esc(c.notes)}</p>` : ''}${audience(c.id)}${rows || empty('No projects yet.')}${fileList((data.files || []).filter((f) => f.clientId === c.id), true)}${meetings(c)}${linkedWork(c)}`,
          `<div class="cw-btns">${(data.email || {}).state === 'ok' ? `<button type="button" class="btn-secondary cw-btn" data-cw-mail data-client="${c.id}" aria-label="${esc(`Emails from ${c.name}`)}">Emails</button>` : ''}${btn('Edit', `data-cw-edit="client" data-id="${c.id}" aria-label="${esc(`Edit ${c.name}`)}"`)}${addBtn('project', 'Add project', ` data-client="${c.id}"`)}${canQuote() ? addBtn('quote', 'Add quote', ` data-client="${c.id}" aria-label="${esc(`Add quote for ${c.name}`)}"`) : ''}${addBtn('file', 'Add file', ` data-client="${c.id}" aria-label="${esc(`Add file for ${c.name}`)}"`)}</div>`)}</div>`;
      }).join('');
    },
    projects() {
      if (!data.projects.length) return card('No projects yet', empty(data.clients.length ? 'A project is one piece of work for a client, such as a new website. Add its fee, due date and hours here, and keep its tasks and invoices together.' : 'Add a client first, then their projects.'), data.clients.length ? addBtn('project', 'Add a project', '', 'btn-primary') : addBtn('client', 'Add a client', '', 'btn-primary'));
      const byDue = (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id - b.id;
      return entries(PROJECT).map(([status, label]) => {
        const rows = data.projects.filter((p) => p.status === status).sort(byDue);
        return rows.length ? `<h2 class="cw-h cw-state">${label} (${rows.length})</h2>${rows.map(projectCard).join('')}` : '';
      }).join('');
    },
    invoices() {
      const by = (s) => data.invoices.filter((i) => i.status === s);
      const sum = (rows) => money(rows.reduce((n, i) => n + i.amountPence, 0));
      const block = (title, rows, none) => card(rows.length ? `${title}: ${sum(rows)}` : title, rows.length ? rows.map(invoiceRow).join('') : empty(none));
      const v = data.invoicing;
      const setUp = v.ready ? (v.canSetUp ? `<div class="cw-head"><p class="cw-empty">Invoices go from your own email address, and only when you press Send.</p>${btn('Invoice details', 'data-cw-setup')}</div>` : '')
        : `<div style="margin-bottom:1rem">${card('Send invoices from here', empty(v.canSetUp ? 'Add your business details and how clients should pay you, once. Then you can send numbered PDF invoices and payment reminders from your own email address.' : 'An owner or admin needs to add your business’s invoice details first.'), v.canSetUp ? btn('Set up invoices', 'data-cw-setup', 'btn-primary') : '')}</div>`;
      const k = v.card || {};
      const cards = !v.ready || !v.canSetUp ? '' : `<div class="cw-head"><p class="cw-empty">${k.on ? 'Clients can pay by card: a link goes in each invoice email and on the PDF. The money goes to your own Stripe account, less Stripe’s fee.'
        : k.connected && !k.canTake ? 'Stripe needs a little more from you before clients can pay by card.' : 'Let clients pay by card from a link on each invoice. The money goes to your own Stripe account, less Stripe’s fee.'}</p>${
        k.on ? btn('Turn off card payments', 'data-cw-card="off"') : k.canTake ? btn('Turn on card payments', 'data-cw-card="on"') : btn(k.connected ? 'Finish setting up Stripe' : 'Set up card payments', 'data-cw-card="connect"')}</div>`;
      const old = !older ? '<button type="button" class="btn-secondary cw-btn" data-cw-older>Show older and cancelled invoices</button>'
        : card('Older and cancelled', older.length ? older.map(invoiceRow).join('') : empty('None yet.'));
      return `${quotesPart()}${setUp}${cards}<div class="cw-grid">${block('To send', by('to_send'), 'Nothing to send.')}${block('Sent, not paid', by('sent'), 'Nothing unpaid.')}</div>
        ${by('paid').length ? `<div style="margin-top:1rem">${block('Paid in the last 90 days', by('paid'), '')}</div>` : ''}<div style="margin-top:1rem">${old}</div>`;
    },
  };

  /** One project with its tasks and invoices, folded until opened. */
  function projectCard(p) {
    const tasks = data.tasks.filter((t) => t.projectId === p.id); const invoices = data.invoices.filter((i) => i.projectId === p.id);
    const open = tasks.filter((t) => t.status === 'open'); const finished = tasks.filter((t) => t.status === 'done');
    const late = p.status !== 'done' && p.dueDate && p.dueDate < data.today.date;
    const owner = client(p.clientId) || {};
    const figures = [p.feePence !== null ? `Fee ${money(p.feePence)}` : '', p.hoursSpent !== null ? `${p.hoursSpent} hour${p.hoursSpent === 1 ? '' : 's'}` : '',
      p.feePence !== null && p.hoursSpent ? `${money(Math.round(p.feePence / p.hoursSpent))} an hour${p.status === 'done' ? '' : ' so far'}` : ''].filter(Boolean).join(' · ');
    const due = p.dueDate ? `<span class="${late ? 'cw-late' : ''}">${esc(`${late ? 'Was due' : 'Due'} ${day(p.dueDate)}`)}</span>` : '';
    const adds = ` data-client="${p.clientId}" data-project="${p.id}"`;
    return `<details class="cw-card cw-report cw-client" data-cw-project="${p.id}" ${openProjects.has(p.id) ? 'open' : ''}><summary><div class="cw-main"><h3 class="cw-h">${esc(p.name)}</h3>
      <p class="cw-meta">${[esc(owner.name || ''), due, `${open.length} open task${open.length === 1 ? '' : 's'}`, esc(figures)].filter(Boolean).join(' · ')}</p></div></summary>
      ${p.notes ? `<p class="cw-empty" style="white-space:pre-line">${esc(p.notes)}</p>` : ''}
      <div class="cw-btns" style="justify-content:flex-start;margin-top:.5rem">${btn('Edit project', `data-cw-edit="project" data-id="${p.id}"`)}${addBtn('task', 'Add task', adds)}${canQuote() ? addBtn('quote', 'Add quote', adds) : ''}${addBtn('invoice', 'Add invoice', adds)}${addBtn('file', 'Add file', adds)}${btn(p.shared ? 'Client’s page: on' : 'Share with client', `data-cw-share="${p.id}" aria-label="${esc(`${p.shared ? 'Client’s page' : 'Share with client'}: ${p.name}`)}"`)}</div>
      ${group('Tasks', open, taskRow) || `<h3 class="cw-sub">Tasks</h3>${empty('No open tasks.')}`}${group('Done in the last 14 days', finished, taskRow)}${group('Quotes', allQuotes().filter((q) => q.projectId === p.id), quoteRow)}${group('Invoices', invoices, invoiceRow)}${fileList((data.files || []).filter((f) => f.projectId === p.id))}<p class="cw-meta" style="margin-top:.75rem">Cancelled invoices, and any paid over 90 days ago, are on the Invoices tab.</p></details>`;
  }

  // ── A project's private page for its client. Its rules are in src/config/client-share.ts ─────────
  const VIEWS = [['', 'Not shown'], ['see', 'Shown'], ['approve', 'Ask for approval']];
  async function openShare(id) {
    const p = project(id);
    if (!p) return;
    let url = null; let done = [];
    if (p.shared) { try { ({ url, done } = await call({ action: 'share_link', id })); } catch (err) { window.alertModal?.(err.message); return; } }
    const listed = data.tasks.filter((t) => t.projectId === id);
    const tasks = [...listed, ...done.filter((t) => !listed.some((x) => x.id === t.id))].sort((a, b) => (a.status === b.status ? a.id - b.id : a.status === 'open' ? -1 : 1));
    const who = (client(p.clientId) || {}).name || 'your client';
    const pick = (t) => `<div class="cw-row cw-inv"><div class="cw-main"><p class="cw-title">${esc(t.title)}</p>${t.status === 'done' ? '<p class="cw-meta">Done</p>' : ''}</div><select class="cw-pick" data-cw-view="${t.id}" aria-label="${esc(`On the client’s page: ${t.title}`)}">${
      VIEWS.filter(([v]) => v !== 'approve' || t.status === 'open' || t.clientView === 'approve').map(([v, l]) => `<option value="${v}" ${v === (t.clientView || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
    const files = (data.files || []).filter((f) => f.projectId === id);
    const pickFile = (f) => `<label class="cw-row cw-inv" style="cursor:pointer"><span class="cw-main cw-title">${esc(f.name)}</span><input type="checkbox" data-cw-file="${f.id}" style="width:1.25rem;height:1.25rem" ${f.clientSees ? 'checked' : ''}></label>`;
    const d = openDialog(`${who}’s page for ${p.name}`, `<p class="cw-text">A private page your client opens without signing in. It shows the project’s name, status and due date, and the tasks and files you choose, in the words you gave them. Fees, hours, notes and invoices are never on it.</p>
      <p class="cw-text">Anyone with the link can see it and approve, so send it only to people who should. We don’t send it for you.</p>
      ${url ? `<label class="cw-field">The link<input readonly value="${esc(url)}" data-cw-url></label><div class="cw-btns" style="justify-content:flex-start;margin-top:.5rem"><button type="button" class="btn-secondary cw-btn" data-do="copy">Copy link</button><a class="btn-secondary cw-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">See what they see</a></div>` : ''}
      <h3 class="cw-sub">Tasks on the page</h3>${tasks.length ? tasks.map(pick).join('') : empty('This project has no tasks yet. You can make the link now and add them later.')}<p class="cw-meta" style="margin-top:.5rem">New tasks aren’t shown until you choose them here.</p>
      ${files.length ? `<h3 class="cw-sub">Files on the page</h3>${files.map(pickFile).join('')}<p class="cw-meta" style="margin-top:.5rem">Your client can open and download the ones you tick. A link opens only if its own site lets them in.</p>` : ''}`,
    `${url ? '<button type="button" class="btn-destructive cw-btn" data-do="off">Turn off link</button>' : ''}${spring}${cancelBtn(url ? 'Close' : 'Cancel')}<button type="submit" class="btn-primary cw-btn">${url ? 'Save' : 'Make the link'}</button>`, async (form) => {
      await call({ action: 'save_share', id, on: true, tasks: [...form.querySelectorAll('[data-cw-view]')].map((s) => ({ id: Number(s.dataset.cwView), view: s.value })),
        files: [...form.querySelectorAll('[data-cw-file]')].map((c) => ({ id: Number(c.dataset.cwFile), show: c.checked })) });
      d.close(); window.showToast?.(url ? 'Saved' : 'The link is ready', { icon: '✓' }); await refresh();
      if (!url) openShare(id);
    }, true);
    d.form.addEventListener('click', async (e) => {
      const what = e.target.closest('[data-do]')?.dataset.do;
      if (what === 'copy') {
        const box = d.form.querySelector('[data-cw-url]');
        try { await navigator.clipboard.writeText(url); window.showToast?.('Link copied', { icon: '✓' }); } catch { box.focus(); box.select(); }
      }
      if (what === 'off' && await window.confirmModal('Turn off this link? It stops working straight away, and can’t be turned back on. You can make a new one later.', { title: 'Turn off link', confirmLabel: 'Turn off', cancelLabel: 'Keep it' })) {
        d.run(async () => { await call({ action: 'save_share', id, on: false }); d.close(); window.showToast?.('The link is off', { icon: '✓' }); await refresh(); });
      }
    });
  }

  // ── The task board. Its rules are in src/config/client-board.ts ────────────────────────────
  /** The same rule as the server's columnOf. */
  const columnOf = (t) => {
    const has = (id) => data.board.some((c) => c.id === id);
    if (t.status === 'done') return 'done';
    return t.boardColumn && t.boardColumn !== 'done' && has(t.boardColumn) ? t.boardColumn : t.owedBy === 'them' && has('waiting') ? 'waiting' : data.board[0].id;
  };
  function boardTools() {
    return `<div class="cw-btns"><select class="cw-pick" data-cw-board-client aria-label="Show tasks for">${[['', 'All clients'], ...data.clients.map((c) => [String(c.id), c.name])].map(([v, l]) => `<option value="${v}" ${v === boardClient ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${btn('Edit columns', 'data-cw-columns')}</div>`;
  }
  function board(order) {
    const tasks = data.tasks.filter((t) => !boardClient || String(t.clientId) === boardClient).sort(order);
    return `<div class="cw-board" role="group" aria-label="Task board">${data.board.map((c) => {
      const mine = tasks.filter((t) => columnOf(t) === c.id);
      return `<section class="cw-col" data-cw-col="${esc(c.id)}" aria-label="${esc(c.name)}"><h2 class="cw-h">${esc(c.name)} <span class="cw-meta">${mine.length}</span></h2>${c.id === 'done' ? '<p class="cw-meta">Last 14 days</p>' : ''}${mine.map((t) => boardCard(t, c.id)).join('') || empty('No tasks.')}</section>`;
    }).join('')}</div>`;
  }
  function boardCard(t, at) {
    return `<div class="cw-tile" ${data.canEdit ? `draggable="true" data-cw-task="${t.id}"` : ''}>${taskRow(t)}${data.canEdit ? `<select class="cw-pick" data-cw-move="${t.id}" aria-label="${esc(`Column for ${t.title}`)}">${data.board.map((c) => `<option value="${esc(c.id)}" ${c.id === at ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : ''}</div>`;
  }
  /** Shown moved at once; if it can't be saved, the refresh puts it back. */
  async function moveTask(id, column, held) {
    const t = data.tasks.find((x) => x.id === id);
    if (!t || columnOf(t) === column) return;
    if (column === 'done') t.status = 'done'; else { t.status = 'open'; t.boardColumn = column; }
    const left = document.querySelector('.cw-board')?.scrollLeft || 0;
    const settle = () => { const b = document.querySelector('.cw-board'); if (b) b.scrollLeft = left; if (held) document.querySelector(`[data-cw-move="${id}"]`)?.focus(); };
    render(); settle();
    try { await call({ action: 'move_task', id, column }); } catch (err) { window.alertModal?.(err.message); }
    await refresh(); settle();
  }
  function editColumns() {
    const row = (c) => `<div class="cw-colrow" data-col="${esc(c.id || '')}"><input class="cw-colname" maxlength="40" value="${esc(c.name)}" aria-label="Column name">${c.id === 'done' ? '<span class="cw-meta">Finished tasks. Always last.</span>'
      : '<button type="button" class="btn-secondary cw-btn" data-col-up aria-label="Move earlier">↑</button><button type="button" class="btn-secondary cw-btn" data-col-down aria-label="Move later">↓</button><button type="button" class="btn-secondary cw-btn" data-col-remove aria-label="Remove this column">✕</button>'}</div>`;
    const d = openDialog('Edit columns', `<p class="cw-text">Everyone in this workspace sees the same columns. Tasks in a column you remove go back to the start of the board.</p><div data-cols>${data.board.map(row).join('')}</div>
      <button type="button" class="btn-secondary cw-btn" data-col-add style="margin-top:.75rem">Add a column</button>`, `${spring}${cancelBtn()}<button type="submit" class="btn-primary cw-btn">Save</button>`, async (form) => {
      await call({ action: 'save_board', columns: [...form.querySelectorAll('.cw-colrow')].map((r) => ({ id: r.dataset.col || undefined, name: r.querySelector('input').value })) });
      d.close(); window.showToast?.('Saved', { icon: '✓' }); await refresh();
    });
    const box = d.form.querySelector('[data-cols]');
    d.form.addEventListener('click', (e) => {
      const r = e.target.closest('.cw-colrow'); const last = box.lastElementChild;
      if (e.target.closest('[data-col-add]')) { last.insertAdjacentHTML('beforebegin', row({ name: '' })); last.previousElementSibling.querySelector('input').focus(); }
      else if (e.target.closest('[data-col-up]')) { if (r.previousElementSibling) r.previousElementSibling.before(r); e.target.focus(); }
      else if (e.target.closest('[data-col-down]')) { if (r.nextElementSibling !== last) r.nextElementSibling.after(r); e.target.focus(); }
      else if (e.target.closest('[data-col-remove]')) { const next = r.nextElementSibling; r.remove(); next.querySelector('input').focus(); }
    });
  }
  let dragged = null;
  const overCol = (e) => (dragged ? e.target.closest?.('[data-cw-col]') : null);
  const unmark = () => document.querySelectorAll('.cw-over').forEach((c) => c.classList.remove('cw-over'));
  document.addEventListener('dragstart', (e) => {
    const t = e.target.closest?.('[data-cw-task]');
    if (!t) return;
    dragged = Number(t.dataset.cwTask); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '');
  });
  document.addEventListener('dragover', (e) => {
    const c = overCol(e); if (!dragged) return;
    if (c) e.preventDefault();
    if (!c?.classList.contains('cw-over')) { unmark(); c?.classList.add('cw-over'); }
  });
  document.addEventListener('drop', (e) => { const c = overCol(e); if (!c) return; e.preventDefault(); const id = dragged; dragged = null; unmark(); moveTask(id, c.dataset.cwCol); });
  document.addEventListener('dragend', () => { dragged = null; unmark(); });

  // ── Assistants: what the team is doing, from the same three feeds as the dashboard ──────────
  const TEAM_FEEDS = { stream: 'dashboard-action-stream', recent: 'client-work?work=1', booked: 'dashboard-agenda' };
  const when = (iso) => `${day(new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }))}, ${clock(iso)}`;
  /** Clients whose full name is in the words of the item. A hint only: a link is what the user picks. */
  function inWords(text) {
    const words = ` ${String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    return data.clients.filter((c) => {
      const n = c.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return n.length > 2 && words.includes(` ${n} `);
    });
  }
  const named = (text) => inWords(text).map((c) => `Mentions ${c.name}`);
  /** Finished work, with the client it is for. */
  function doneRow(i) {
    const pick = data.canEdit && data.clients.length ? `<select class="cw-pick" data-cw-link="${esc(i.key)}" data-assistant="${Number(i.assistantId)}" aria-label="${esc(`Client for: ${i.description}`)}">${[['', 'No client'], ...data.clients.map((c) => [c.id, c.name])].map(([v, l]) => `<option value="${v}" ${v === (i.clientId || '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : '';
    const who = i.clientId ? (pick ? [] : [(client(i.clientId) || {}).name]) : named(i.description);
    return `<div class="cw-row cw-inv"><div class="cw-main"><p class="cw-title">${esc(i.description)}</p><p class="cw-meta">${esc([i.assistantName, when(i.createdAt), ...who].filter(Boolean).join(' · '))}</p></div><div class="cw-btns">${pick}${openAssistant(i)}</div></div>`;
  }
  async function linkWork(key, assistantId, clientId, el) {
    el.disabled = true;
    try { await call({ action: 'link_work', key, assistantId, clientId }); window.showToast?.(clientId ? `Linked to ${(client(clientId) || {}).name}` : 'No longer linked to a client', { icon: '✓' }); }
    catch (err) { window.alertModal?.(err.message); }
    await refresh();
    if (tab === 'assistants') { await loadTeam(); [...document.querySelectorAll('[data-cw-link]')].find((x) => x.dataset.cwLink === key)?.focus(); }
  }
  document.addEventListener('change', (e) => { const el = e.target; if (data && el.matches?.('[data-cw-link]')) linkWork(el.dataset.cwLink, Number(el.dataset.assistant), el.value ? Number(el.value) : null, el); });
  const workRow = (title, meta, text, action = '') => `<div class="cw-row"><div class="cw-main"><p class="cw-title">${esc(title)}</p><p class="cw-meta">${esc([...meta, ...named(text)].filter(Boolean).join(' · '))}</p></div>${action}</div>`;
  const openAssistant = (x) => (x.assistantId ? `<button type="button" class="btn-secondary cw-btn" data-cw-assistant="${Number(x.assistantId)}" aria-label="${esc(`Open ${x.assistantName || 'this assistant'}`)}">Open</button>` : '');

  views.assistants = () => {
    if (!team) return empty('Loading…');
    const part = (feed, rows, none) => (team[feed] ? (rows(team[feed]).join('') || empty(none)) : empty('This couldn’t be loaded just now. Try again in a few minutes.'));
    return `<div class="cw-grid">${[
      card('Working on now', part('stream', (s) => s.working.map((w) => workRow(w.label, [w.assistantName, `Since ${when(w.since)}`], w.label)), 'Nothing in progress right now.')),
      card('Waiting for your OK', part('stream', (s) => s.attention.map((a) => workRow(a.title, [a.assistantName, a.when ? `Planned for ${when(a.when)}` : ''], `${a.title} ${a.preview || ''}`)), 'Nothing is waiting for you.'), '<button type="button" class="btn-secondary cw-btn" data-cw-review>Open Review</button>'),
      card('Done in the last 14 days', part('recent', (r) => r.items.map(doneRow), 'Nothing finished in the last 14 days.') + (team.recent?.unread?.length ? empty(`Couldn’t be read just now: ${team.recent.unread.map(esc).join(', ')}.`) : '')),
      card('Booked for the next 7 days', part('booked', (b) => b.items.map((i) => workRow(i.label, [i.assistantName, when(i.at)], i.label)), 'Nothing is booked to go out.')
        + (team.booked && team.booked.total > team.booked.items.length ? `<p class="cw-meta">${team.booked.total - team.booked.items.length} more in your calendar.</p>` : ''), toCalendar),
    ].join('')}</div><div style="margin-top:1rem">${feedbackCard()}</div>`;
  };

  async function loadTeam() {
    const got = await Promise.all(Object.entries(TEAM_FEEDS).map(async ([key, fn]) => {
      try { const r = await fetch(`/.netlify/functions/${fn}`, { credentials: 'same-origin' }); return [key, r.ok ? await r.json() : null]; } catch { return [key, null]; }
    }));
    team = Object.fromEntries(got);
    if (tab === 'assistants') render();
  }

  // ── Advice: the Business Mentor's suggestions, with the hourly figures they rest on ─────────
  const KIND = { earn: 'Earn more', waiting: 'Money waiting', streamline: 'Save time', improve: 'Improve' };
  const about = (s) => (s.clientId === null ? '' : where(s));

  views.advice = () => {
    if (!advice) return empty('Loading…');
    if (advice.error) return `<p class="cw-empty cw-late">${esc(advice.error)}</p>`;
    const { figures: f, latest, running, failed } = advice;
    const row = (s) => {
      const i = latest.suggestions.indexOf(s);
      return `<div class="cw-row cw-advice"><div class="cw-main"><p class="cw-meta">${esc([KIND[s.kind], about(s)].filter(Boolean).join(' · '))}</p><h3 class="cw-title">${esc(s.title)}</h3>
        <p class="cw-text">${esc(s.why)}</p><p class="cw-text"><strong>Next step:</strong> ${esc(s.step)}</p></div>${btn('Add to tasks', `data-cw-advice-task="${i}" aria-label="${esc(`Add to tasks: ${s.title}`)}"`)}</div>`;
    };
    // A client or project deleted since the advice was written: its suggestions go too.
    const list = latest ? latest.suggestions.filter((s) => (s.clientId === null || client(s.clientId)) && (s.projectId === null || project(s.projectId))) : [];
    const whole = list.filter((s) => s.clientId === null); const each = list.filter((s) => s.clientId !== null);
    const cost = window.taskCost ? window.taskCost('client_advice') : '1 task';
    const ask = running ? '' : btn(`${latest ? 'Get fresh advice' : 'Get advice'} · ${cost}`, 'data-cw-advice-get', 'btn-primary');
    const status = running ? '<p class="cw-empty" role="status">Your Business Mentor is looking across your clients. This takes about a minute, and you can leave this page.</p>'
      : failed ? `<p class="cw-empty cw-late">${esc(failed)}</p>` : '';
    const intro = latest ? `${latest.summary ? `<p class="cw-text">${esc(latest.summary)}</p>` : ''}<p class="cw-meta">Written ${esc(new Date(latest.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' }))}, from the figures on this page at the time.</p>`
      : running ? '' : empty('Your Business Mentor looks at every client and project together, and suggests how to earn more, save time and get paid sooner.');
    const rates = f.projects.length ? `${f.projects.map((p) => `<div class="cw-row"><div class="cw-main">${opener('project', p.id, p.name)}<p class="cw-meta">${esc(`${p.client} · ${money(p.feePence)} for ${p.hours} hours`)}</p></div><span class="cw-title">${esc(`${money(p.pencePerHour)} an hour${p.status === 'done' ? '' : ' so far'}`)}</span></div>`).join('')}
      ${f.projects.length > 1 ? `<p class="cw-meta" style="margin-top:.5rem">Average: ${money(f.averagePencePerHour)} an hour.</p>` : ''}` : empty('Add a fee and hours to a project to see what it earns an hour.');
    const need = { fee: 'needs a fee', hours: 'needs hours', both: 'needs a fee and hours' };
    const gaps = f.missing.length ? `<h3 class="cw-sub">Not compared yet</h3>${f.missing.map((p) => `<div class="cw-row"><div class="cw-main">${opener('project', p.id, p.name)}<p class="cw-meta">${esc(`${p.client} · ${need[p.needs]}`)}</p></div></div>`).join('')}` : '';
    const share = f.clients.length > 1 ? card('Where your fees come from', f.clients.map((c) => `<div class="cw-row"><div class="cw-main"><span class="cw-title">${esc(c.name)}</span></div><span class="cw-meta">${esc(`${money(c.feePence)} · ${c.sharePercent}%`)}</span></div>`).join('')) : '';
    return `${card('Advice from your Business Mentor', status + intro, ask)}
      ${whole.length ? `<div style="margin-top:1rem">${card('Your business as a whole', whole.map(row).join(''))}</div>` : ''}
      ${each.length ? `<div style="margin-top:1rem">${card('Clients and projects', each.map(row).join(''))}</div>` : ''}
      <div class="cw-grid" style="margin-top:1rem">${card('What each project earns', rates + gaps)}${share}</div>`;
  };

  // ── Reports: one month's work done, hours and money, for the whole business and each client ─────────
  let report = null; let reportMonth = ''; let reportAsk = 0;
  const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const many = (n, one) => `${n.toLocaleString('en-GB')} ${one}${n === 1 ? '' : 's'}`;

  views.reports = () => {
    if (!report) return empty('Loading…');
    if (report.error) return `<p class="cw-empty cw-late">${esc(report.error)}</p>`;
    const { total: t, before: b } = report;
    const last = monthName(addMonth(report.month, -1));
    const stat = (label, value, note, late) => `<div class="cw-card"><p class="cw-meta">${label}</p><p class="cw-stat">${esc(value)}</p><p class="cw-meta ${late ? 'cw-late' : ''}">${esc(note)}</p></div>`;
    const list = (title, rows) => (rows.length ? `<h3 class="cw-sub">${title}</h3>${rows.map(([what, meta]) => `<div class="cw-row"><div class="cw-main"><span class="cw-title">${esc(what)}</span><p class="cw-meta">${esc(meta)}</p></div></div>`).join('')}` : '');
    const one = (c) => {
      const line = [c.tasks ? `${many(c.tasks, 'task')} done` : '', c.hoursLogged ? many(c.hours, 'hour') : '', c.inPence || c.payments.length ? `${money(c.inPence)} in` : '', c.owedPence ? `${money(c.owedPence)} owed now` : ''].filter(Boolean).join(' · ');
      const detail = list('Work done', c.done.filter((d) => !d.theirs).map((d) => [d.title, [d.project, day(d.on)].filter(Boolean).join(' · ')]))
        + list('Received from others', c.done.filter((d) => d.theirs).map((d) => [d.title, [d.project, day(d.on)].filter(Boolean).join(' · ')]))
        + list('From your assistants', c.work.map((x) => [x.title, day(x.on)]))
        + list('Hours', c.projects.map((p) => [p.name, many(p.hours, 'hour')]))
        + list('Money in', c.payments.map((p) => [money(p.pence), [p.reference, day(p.on), p.refundedPence ? `after ${money(p.refundedPence)} refunded` : ''].filter(Boolean).join(' · ')]));
      const head = `<div class="cw-main"><h3 class="cw-title">${esc(c.name)}</h3><p class="cw-meta">${esc(line || 'Nothing finished')}${c.overduePence ? ` · <span class="cw-late">${esc(`${money(c.overduePence)} overdue`)}</span>` : ''}</p></div>`;
      return detail ? `<details class="cw-report" style="border-top:1px solid #f3f4f6"><summary>${head}</summary><div style="padding:0 0 .75rem 1.25rem">${detail}</div></details>` : `<div class="cw-row" style="padding-left:1.25rem">${head}</div>`;
    };
    const team = report.assistants.map((a) => `<div class="cw-row"><div class="cw-main"><h3 class="cw-title">${esc(a.name)}</h3><p class="cw-meta">${esc(a.failed ? 'Couldn’t be read just now' : a.atLeast && !a.count ? 'Too much done since then to look back this far' : `${a.atLeast ? 'At least ' : ''}${many(a.count, 'thing')} done`)}</p>${a.latest.map((d) => `<p class="cw-text">${esc(d)}</p>`).join('')}</div></div>`).join('');
    return `<label class="cw-field cw-month" style="max-width:16rem">Month<select data-cw-month>${report.months.map((m) => `<option value="${m}" ${m === report.month ? 'selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></label>
      <div class="cw-stats">${stat('Tasks done', String(t.tasks), `${b.tasks} in ${last}`)}${stat('Hours', t.hoursLogged ? t.hours.toLocaleString('en-GB') : 'None recorded', b.hoursLogged ? `${b.hours.toLocaleString('en-GB')} in ${last}` : `None recorded in ${last}`)}${
        stat('Money in', money(t.inPence), `${money(b.inPence)} in ${last}`)}${stat('Owed to you now', money(t.owedPence), t.overduePence ? `${money(t.overduePence)} overdue` : 'Nothing overdue', t.overduePence > 0)}</div>
      ${goalCard(report.income)}
      ${card('Each client', report.clients.length ? report.clients.map(one).join('') : empty(`Nothing recorded for ${monthName(report.month)}.`))}
      <div style="margin-top:1rem">${card('What your assistants did', team || empty(`Nothing finished in ${monthName(report.month)}.`))}</div>
      <p class="cw-meta" style="margin-top:1rem">Hours count when you change a project’s hours, not the hours it had when you added it. Money in is invoices marked as paid, less card refunds${data.invoicing?.vat ? ', and includes VAT' : ''}.</p>`;
  };
  const addMonth = (m, n) => { const d = new Date(`${m}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

  async function loadReport() {
    const ask = ++reportAsk; let next;
    try {
      const r = await fetch(`${API}?report=1${reportMonth ? `&month=${reportMonth}` : ''}`, { credentials: 'same-origin' });
      next = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(next.error || 'The report couldn’t be loaded. Please try again.');
    } catch (err) { next = { error: err.message }; }
    if (ask !== reportAsk) return; // another month was chosen meanwhile
    report = next;
    if (tab !== 'reports' || !document.getElementById('cw-root')) return;
    const onSelect = document.activeElement?.matches?.('[data-cw-month]');
    render();
    if (onSelect) document.querySelector('[data-cw-month]')?.focus();
  }
  document.addEventListener('change', (e) => { if (e.target.matches?.('[data-cw-month]')) { reportMonth = e.target.value; loadReport(); } });

  async function loadAdvice() {
    clearTimeout(poll);
    const before = JSON.stringify(advice);
    try {
      const r = await fetch(`${API}?advice=1`, { credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The advice couldn’t be loaded. Please try again.');
      advice = j;
    } catch (err) { advice = { error: err.message }; }
    if (tab !== 'advice' || !document.getElementById('cw-root')) return;
    // Redraw only on news, so waiting never takes the focus away from what someone is using.
    if (JSON.stringify(advice) !== before) render();
    if (advice.running) poll = setTimeout(loadAdvice, 5000);
  }

  async function askAdvice(el) {
    el.disabled = true;
    try { await call({ action: 'get_advice' }); } catch (err) { window.alertModal?.(err.message); }
    advice = null; // always redraw: the button was disabled above
    await loadAdvice();
  }

  function openTab(next) {
    tab = next; render(); document.getElementById(`cw-tab-${tab}`)?.focus();
    if (tab === 'advice') loadAdvice(); else clearTimeout(poll);
    if (tab === 'assistants') loadTeam();
    if (tab === 'reports') { report = null; render(); loadReport(); }
  }

  function render() {
    const root = document.getElementById('cw-root');
    if (!root || !data) return;
    document.getElementById('cw-tabs').innerHTML = TABS.map(([k, label]) => `<button type="button" role="tab" id="cw-tab-${k}" aria-controls="cw-root" class="cw-tab" data-cw-tab="${k}" aria-selected="${k === tab}" tabindex="${k === tab ? 0 : -1}">${k === 'invoices' && showQuotes() ? 'Quotes &amp; invoices' : label}</button>`).join('');
    root.setAttribute('aria-labelledby', `cw-tab-${tab}`);
    const quoteToo = canQuote() && (tab === 'invoices' || !data.clients.length) ? addBtn('quote', 'Add quote') : '';
    document.getElementById('cw-add').innerHTML = (data.mentor && window.ChatPane?.available?.() ? '<button type="button" class="btn-secondary cw-btn" data-cw-chat>Ask your Mentor</button>' : '') + (data.clients.length
      ? [['client', 'Add client'], ['invoice', 'Add invoice'], ['task', 'Add task'], ...(tab === 'projects' ? [['project', 'Add project']] : [])].map(([k, label]) => addBtn(k, label, '', k === MAIN_ADD[tab] ? 'btn-primary' : undefined)).join('')
      : '') + quoteToo;
    root.innerHTML = views[tab]();
  }

  // ── The add / edit dialog ───────────────────────────────────────────────────────
  const input = (label, name, value, attrs = '') => `<label class="cw-field">${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const select = (label, name, value, options) => `<label class="cw-field">${label}<select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value == null ? '' : value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const area = (label, name, value, max, attrs = '') => `<label class="cw-field">${label}<textarea name="${name}" rows="3" maxlength="${max}" ${attrs}>${esc(value)}</textarea></label>`;
  const entries = (o) => Object.entries(o);
  const plain = (pence) => (pence == null ? '' : String(pence / 100));
  const clientOptions = (none) => [...(none ? [['', none]] : []), ...data.clients.map((c) => [c.id, c.name])];
  const projectOptions = (clientId, none = 'No project') => [['', none], ...data.projects.filter((p) => String(p.clientId) === String(clientId || '')).map((p) => [p.id, p.name])];
  const linesField = (lines) => `<fieldset class="cw-lines"><legend class="cw-field">What it’s for</legend><div data-cw-lines>${lines.map(lineRow).join('')}</div>
        <div class="cw-head"><button type="button" class="btn-secondary cw-btn" data-cw-line-add>Add a line</button><p class="cw-title" role="status" data-cw-total></p></div></fieldset>`;
  const NEW_WORK = 'A new project, made when they accept';
  const FORMS = {
    quote: { noun: 'quote', action: 'quote_save', wide: true, noProject: NEW_WORK, list: allQuotes, body: (x) => select('Who is it for?', 'clientId', x.clientId, clientOptions('Someone who isn’t a client yet'))
      + `<div data-cw-person>${input('Their name, or their business’s name', 'toName', x.toName, 'maxlength="160"')}${input('Contact person (optional)', 'toContact', x.toContact, 'maxlength="160"')}${input('Email', 'toEmail', x.toEmail, 'type="email" maxlength="254"')}${area('Address (optional)', 'toAddress', x.toAddress, 500)}<p class="cw-meta" style="margin-top:.25rem">They’re added to your clients only if they accept.</p></div>`
      + `<div data-cw-work>${select('Which project is it for?', 'projectId', x.projectId, projectOptions(x.clientId, NEW_WORK))}<p class="cw-meta" style="margin-top:.25rem">If you choose a project, its fee goes up by this quote when they accept.</p></div>`
      + input('What is the quote for?', 'title', x.title, 'required maxlength="160" placeholder="New website"') + linesField(x.lines?.length ? x.lines : [{}])
      + input('Lasts until', 'validUntil', x.validUntil, `type="date" min="${data.today.date}"`) + `<p class="cw-meta" style="margin-top:.25rem">Leave blank for ${Number(data.quoting?.validDays) || 30} days from when you send it.</p>` + area('Notes on the quote, such as what isn’t included', 'note', x.note, 2000),
      wire: (form, x) => {
        wireLines(form, x);
        const sync = () => {
          const own = !form.elements.clientId.value;
          form.querySelector('[data-cw-person]').style.display = own ? '' : 'none'; form.querySelector('[data-cw-work]').style.display = own ? 'none' : '';
          form.elements.toName.required = own;
        };
        form.addEventListener('change', (e) => { if (e.target.name === 'clientId') sync(); }); sync();
      },
      // A single price needs no description of its own.
      collect: (form) => { const lines = readRows(form); if (lines.length === 1 && !lines[0].description.trim() && lines[0].price.trim()) lines[0].description = form.elements.title.value; return { lines }; } },
    client: { noun: 'client', action: 'save_client', list: () => data.clients, body: (x) => input('Name', 'name', x.name, 'required maxlength="160"') + input('Contact person', 'contactName', x.contactName, 'maxlength="160"') + input('Email', 'email', x.email, 'type="email" maxlength="254"')
      + area('Address, for invoices', 'billingAddress', x.billingAddress, 500) + `<label class="cw-field">Notes<textarea name="notes" rows="3" maxlength="4000">${esc(x.notes)}</textarea></label>` + select('Status', 'status', x.status || 'active', [['active', 'Active'], ['past', 'Past client']]) },
    project: { noun: 'project', action: 'save_project', list: () => data.projects, body: (x) => select('Client', 'clientId', x.clientId, clientOptions()) + input('Name', 'name', x.name, 'required maxlength="160"') + input('Fee (£)', 'fee', plain(x.feePence), 'inputmode="decimal"')
      + input('Hours spent so far', 'hoursSpent', x.hoursSpent, 'type="number" min="0" step="0.25"') + input('Due date', 'dueDate', x.dueDate, 'type="date"') + area('Notes', 'notes', x.notes, 4000) + select('Status', 'status', x.status || 'active', entries(PROJECT)) },
    task: { noun: 'task', action: 'save_task', list: () => data.tasks, body: (x) => input('What needs doing?', 'title', x.title, 'required maxlength="500"') + select('Whose is it?', 'owedBy', x.owedBy || 'me', [['me', 'Mine to do'], ['them', 'I’m waiting on someone else']])
      + `<div data-cw-waiting>${input('Waiting on', 'waitingOn', x.waitingOn, 'maxlength="160"')}</div>` + select('Client', 'clientId', x.clientId, clientOptions('No client')) + select('Project', 'projectId', x.projectId, projectOptions(x.clientId))
      + area('Notes, only for you and your team', 'notes', x.notes, 4000) + input('Due date', 'dueDate', x.dueDate, 'type="date"') + (x.status === 'done' ? '' : select('Repeats', 'repeat', x.repeat, [['', 'Doesn’t repeat'], ...entries(REPEAT)]) + '<p class="cw-meta" style="margin-top:.25rem">When you tick it off, the next one is added to your list.</p>') + select('Priority', 'priority', x.priority || 'normal', entries(PRIORITY)) },
    file: { noun: 'file', action: 'save_file', list: () => data.files || [], body: (x) => input('Name', 'name', x.name, 'required maxlength="200"') + (x.url ? input('Link', 'url', x.url, 'required maxlength="2000"') : '')
      + select('Client', 'clientId', x.clientId, clientOptions()) + select('Project', 'projectId', x.projectId, projectOptions(x.clientId)) },
    invoice: { noun: 'invoice', action: 'save_invoice', wide: true, list: () => data.invoices, body: (x) => select('Client', 'clientId', x.clientId, clientOptions()) + select('Project', 'projectId', x.projectId, projectOptions(x.clientId || (data.clients[0] || {}).id))
      + linesField(x.lines?.length ? x.lines : [{ description: x.amountPence ? (project(x.projectId) || {}).name || '' : '', quantity: 1, unitPence: x.amountPence && data.invoicing.vat ? Math.round(x.amountPence / 1.2) : x.amountPence }])
      + input('Invoice number', 'reference', x.reference, 'maxlength="80" placeholder="Leave blank for the next number"') + select('Status', 'status', x.status || 'to_send', [['to_send', 'To send'], ['sent', 'Already sent from another app'], ['paid', 'Paid']]) + input('Send on', 'sendOn', x.sendOn, 'type="date"')
      + input('Payment due', 'dueDate', x.dueDate, 'type="date"') + input('When the work was done, if not the day you send it', 'suppliedOn', x.suppliedOn, 'type="date"') + area('Note on the invoice, such as a purchase order number', 'note', x.note, 1000),
      wire: wireLines,
      // An amount kept without lines stays as it is unless they write the lines, or are about to send it.
      collect: (form, x, sending) => {
        if (x.id && !x.lines?.length && !sending && !('linesChanged' in form.dataset)) return { amount: plain(x.amountPence) };
        const lines = readRows(form);
        if (form.status.value !== 'to_send') lines.forEach((l) => { if (!l.description.trim() && l.price.trim()) l.description = 'Invoice sent from another app'; });
        return { lines };
      } },
  };

  // ── Adding files. What is allowed is in src/config/client-files.ts ────────────────────────
  const FILE_ENDINGS = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.png,.jpg,.jpeg,.gif,.webp,.heic';
  function openFiles({ clientId, projectId }) {
    const sent = new Set(); // after a failure, the ones already added aren't sent again
    const d = openDialog('Add files', `<p class="cw-text">For ${esc([(client(clientId) || {}).name, (project(projectId) || {}).name].filter(Boolean).join(', '))}. Only you and your team can see them${projectId ? ', unless you choose to show one on the client’s page' : ''}. Your assistants never read them.</p>
      <label class="cw-field">Files from this device<input type="file" name="files" multiple accept="${FILE_ENDINGS}"></label><p class="cw-meta" style="margin-top:.25rem">PDF, Word, Excel, PowerPoint, text or pictures, up to 25 MB each.</p>
      <div class="cw-btns" style="justify-content:flex-start;margin-top:.5rem"><button type="button" class="btn-secondary cw-btn" data-cw-mine>Choose from My Content</button></div>
      ${input('Or a link, such as Google Drive or Dropbox', 'url', '', 'maxlength="2000" inputmode="url" placeholder="https://"')}${input('Name for the link (optional)', 'name', '', 'maxlength="200"')}<p class="cw-text" role="status" data-cw-progress></p>`,
    `${spring}${cancelBtn()}<button type="submit" class="btn-primary cw-btn">Add</button>`, async (form) => {
      const files = [...form.files.files]; const url = form.url.value.trim(); const said = form.querySelector('[data-cw-progress]');
      if (!files.length && !url) throw new Error('Choose a file, or paste a link.');
      try {
        for (const [i, file] of files.entries()) {
          if (sent.has(file)) continue;
          said.textContent = files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : 'Uploading…';
          try {
            const to = await call({ action: 'start_upload', name: file.name, size: file.size, clientId, projectId });
            const put = await fetch(to.uploadUrl, { method: 'PUT', headers: { 'Content-Type': to.mimeType }, body: file }).catch(() => null);
            if (!put || !put.ok) throw new Error('The upload didn’t finish. Please try again.');
            await call({ action: 'file_uploaded', id: to.id });
          } catch (err) { throw new Error(`${file.name}: ${err.message}`); }
          sent.add(file);
        }
        if (url) await call({ action: 'save_file', url, name: form.name.value, clientId, projectId });
      } catch (err) { said.textContent = ''; if (sent.size) await refresh(); throw err; }
      if (projectId) openProjects.add(projectId);
      d.close(); window.showToast?.(files.length + (url ? 1 : 0) > 1 ? 'Files added' : 'Added', { icon: '✓' }); await refresh();
    });
    d.form.querySelector('[data-cw-mine]').addEventListener('click', () => d.run(async () => { const items = await loadMine(); d.close(); openMine({ clientId, projectId }, items); }));
  }

  // ── Copies to and from My Content. Its rules are in src/utils/client-content.ts ────────────────
  const KINDS = { image: 'Picture', video: 'Video', audio: 'Audio', document: 'PDF', link: 'Link' };
  async function loadMine() {
    const r = await fetch('/.netlify/functions/content-assets', { credentials: 'same-origin' });
    if (!r.ok) throw new Error('My Content couldn’t be opened. Please try again.');
    const { pending = [], scheduled = [], posted = [] } = (await r.json()).assets || {};
    const items = [...pending, ...scheduled, ...posted].sort((a, b) => b.id - a.id);
    if (!items.length) throw new Error('There’s nothing in My Content yet.');
    return items;
  }
  function openMine({ clientId, projectId }, items) {
    const sent = new Set();
    const row = (a) => {
      const src = a.assetType === 'image' ? a.storageUrl : a.previewUrl;
      return `<label class="cw-row" data-cw-name="${esc(String(a.name).toLowerCase())}" style="cursor:pointer"><input type="checkbox" value="${Number(a.id)}" style="width:1.25rem;height:1.25rem;flex:none">
        ${/^https:/.test(src || '') ? `<img src="${esc(src)}" alt="" loading="lazy" style="width:3rem;height:3rem;object-fit:cover;border-radius:.4rem;flex:none">` : ''}<span class="cw-main"><span class="cw-title">${esc(a.name)}</span><span class="cw-meta" style="display:block">${esc([KINDS[a.assetType] || 'File', a.fileSize ? size(a.fileSize) : ''].filter(Boolean).join(' · '))}</span></span></label>`;
    };
    const d = openDialog('Choose from My Content', `<p class="cw-text">For ${esc([(client(clientId) || {}).name, (project(projectId) || {}).name].filter(Boolean).join(', '))}. This adds a copy, so deleting one later doesn’t affect the other.</p>
      ${items.length > 8 ? input('Find by name', 'find', '', 'type="search"') : ''}<div data-cw-items style="max-height:22rem;overflow:auto;margin-top:.75rem">${items.map(row).join('')}</div><p class="cw-text" role="status" data-cw-progress></p>`,
    `${spring}${cancelBtn()}<button type="submit" class="btn-primary cw-btn">Add</button>`, async (form) => {
      const ids = [...form.querySelectorAll('[data-cw-items] input:checked')].map((i) => Number(i.value)); const said = form.querySelector('[data-cw-progress]');
      if (!ids.length) throw new Error('Choose at least one.');
      try {
        for (const [i, id] of ids.entries()) {
          if (sent.has(id)) continue;
          said.textContent = ids.length > 1 ? `Copying ${i + 1} of ${ids.length}…` : 'Copying…';
          try { await call({ action: 'add_from_content', assetId: id, clientId, projectId }); } catch (err) { throw new Error(`${items.find((a) => a.id === id).name}: ${err.message}`); }
          sent.add(id);
        }
      } catch (err) { said.textContent = ''; if (sent.size) await refresh(); throw err; }
      if (projectId) openProjects.add(projectId);
      d.close(); window.showToast?.(ids.length > 1 ? 'Files added' : 'Added', { icon: '✓' }); await refresh();
    }, true);
    d.form.find?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // searching isn't adding
    d.form.find?.addEventListener('input', () => { const q = d.form.find.value.trim().toLowerCase(); d.form.querySelectorAll('[data-cw-name]').forEach((r) => { r.style.display = r.dataset.cwName.includes(q) ? '' : 'none'; }); });
  }
  async function copyToMine(el, id) {
    const f = (data.files || []).find((x) => x.id === id);
    if (!f || !await window.confirmModal(`Put a copy of “${f.name}” in My Content? Your assistants can then use it in your own posts, so check that ${(client(f.clientId) || {}).name || 'your client'} is happy with that first.`, { title: 'Copy to My Content', confirmLabel: 'Copy', cancelLabel: 'Cancel', tone: 'primary' })) return;
    el.disabled = true;
    try { await call({ action: 'copy_to_content', id }); window.showToast?.('Copied to My Content', { icon: '✓' }); } catch (err) { window.alertModal?.(err.message); }
    el.disabled = false;
  }

  // ── An invoice's lines ──────────────────────────────────────────────────────────
  const lineRow = (l) => `<div class="cw-line"><label class="cw-field cw-line-what">Description<input data-l="description" maxlength="500" value="${esc(l.description)}"></label>
    <label class="cw-field">Quantity<input data-l="quantity" type="number" min="0.01" step="0.01" value="${esc(l.quantity ?? 1)}"></label>
    <label class="cw-field">Price (£)<input data-l="price" inputmode="decimal" value="${esc(plain(l.unitPence))}"></label>
    ${data.invoicing.vat ? `<label class="cw-field">VAT<select data-l="vat">${VAT.map(([v, t]) => `<option value="${v}" ${v === (l.vat === null ? 'exempt' : String(l.vat ?? 20)) ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}
    <button type="button" class="btn-secondary cw-btn" data-cw-line-remove aria-label="Remove this line">Remove</button></div>`;
  const readRows = (form) => [...form.querySelectorAll('.cw-line')].map((r) => Object.fromEntries([...r.querySelectorAll('[data-l]')].map((i) => [i.dataset.l, i.value])));
  function wireLines(form, x) {
    const box = form.querySelector('[data-cw-lines]');
    // The same sums as the server's totalsOf, for show: the server works out what is saved.
    const total = () => {
      const byRate = {}; let bad = false;
      readRows(form).forEach((r) => {
        const price = Number(r.price.replace(/[£,\s]/g, '')); const qty = Number(r.quantity || 1);
        if (!Number.isFinite(price) || !Number.isFinite(qty)) { bad = true; return; }
        const rate = r.vat === undefined || r.vat === 'exempt' ? 0 : Number(r.vat);
        byRate[rate] = (byRate[rate] || 0) + Math.round(Math.round(qty * 100) * Math.round(price * 100) / 100);
      });
      const sum = Object.entries(byRate).reduce((n, [rate, net]) => n + net + Math.round(net * rate / 100), 0);
      form.querySelector('[data-cw-total]').textContent = bad ? 'Check the quantities and prices' : `Total: ${money(sum)}${data.invoicing.vat ? ' including VAT' : ''}`;
    };
    form.addEventListener('input', (e) => { if (e.target.dataset.l) form.dataset.linesChanged = ''; total(); });
    form.addEventListener('change', (e) => {
      // A new invoice for a project starts with the project's name and fee.
      const first = readRows(form)[0]; const p = e.target.name === 'projectId' && project(Number(e.target.value));
      if (!x.id && p && !form.elements.toName && form.querySelectorAll('.cw-line').length === 1 && !first.description && !first.price) box.innerHTML = lineRow({ description: p.name, quantity: 1, unitPence: p.feePence });
      total();
    });
    form.addEventListener('click', (e) => {
      if (e.target.closest('[data-cw-line-add],[data-cw-line-remove]')) form.dataset.linesChanged = '';
      if (e.target.closest('[data-cw-line-add]')) { box.insertAdjacentHTML('beforeend', lineRow({})); box.lastElementChild.querySelector('input').focus(); }
      else if (e.target.closest('[data-cw-line-remove]')) {
        e.target.closest('.cw-line').remove();
        if (!box.children.length) box.innerHTML = lineRow({});
        box.lastElementChild.querySelector('input').focus(); total();
      }
    });
    total();
  }

  /** A dialog over the page. `onSubmit` gets the form; throwing shows the message and leaves it open. */
  function openDialog(title, body, buttons, onSubmit, wide) {
    const back = document.createElement('div');
    back.className = 'cw-back';
    back.innerHTML = `<div class="cw-dialog${wide ? ' cw-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="cw-dlg-title"><h2 id="cw-dlg-title" class="cw-h">${esc(title)}</h2>
      <form>${body}<p class="cw-empty cw-late" role="alert" data-cw-error></p><div class="cw-actions">${buttons}</div></form></div>`;
    document.body.appendChild(back);
    const form = back.querySelector('form'); const error = back.querySelector('[data-cw-error]');
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, form.querySelector('input, select, textarea, button')) : () => {};
    const close = () => { document.removeEventListener('keydown', onKey); back.remove(); release(); };
    const onKey = (e) => { if (e.key === 'Escape' && !document.getElementById('aura-confirm-modal')) close(); };
    document.addEventListener('keydown', onKey);
    /** Run one thing at a time: the buttons are off while it works. */
    const run = async (work) => {
      form.querySelectorAll('button').forEach((b) => { b.disabled = true; }); error.textContent = '';
      try { await work(); } catch (err) { form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); error.textContent = err.message; }
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); if (onSubmit) run(() => onSubmit(form)); });
    form.querySelector('[data-cw-cancel]')?.addEventListener('click', close);
    return { form, close, run };
  }
  const cancelBtn = (label = 'Cancel') => `<button type="button" class="btn-secondary cw-btn" data-cw-cancel>${label}</button>`;
  const spring = '<span style="flex:1"></span>';
  const pdfLink = (id, label, attrs = '') => `<a class="btn-secondary cw-btn" href="${API}?invoice_pdf=${Number(id)}" target="_blank" rel="noopener" ${attrs}>${label}</a>`;
  const findInvoice = (id) => data.invoices.find((i) => i.id === id) || (older || []).find((i) => i.id === id);
  async function done(said, warning) {
    if (warning) window.alertModal?.(warning); else window.showToast?.(said, { icon: '✓' });
    if (older) await loadOlder(false);
    await refresh();
  }

  /** What every invoice shows. `then` carries on with what they were doing. */
  function openSetup(then) {
    if (!data.invoicing.canSetUp) { window.alertModal?.('An owner or admin needs to add your business’s invoice details first.'); return; }
    const s = data.invoicing.settings || {};
    const d = openDialog('Invoice details', `<p class="cw-empty">${canQuote() ? 'These are printed on every invoice and quote you send. How to pay you is only on invoices.' : 'These are printed on every invoice you send.'}</p>${
      input('Business name', 'businessName', s.businessName, 'required maxlength="160"')}${input('Your own name, or your company’s registered name, if different', 'legalName', s.legalName, 'maxlength="160"')}${area('Address', 'address', s.address, 500, 'required')
      }${input('Email for replies', 'email', s.email, 'type="email" maxlength="254"')}${input('Phone (optional)', 'phone', s.phone, 'maxlength="40"')}${input('Company number, if you’re a limited company', 'companyNumber', s.companyNumber, 'maxlength="20"')
      }${input('VAT number, only if you’re VAT registered', 'vatNumber', s.vatNumber, 'maxlength="20"')}${area('How to pay you', 'paymentDetails', s.paymentDetails, 600, 'required placeholder="Bank transfer: account name, sort code and account number"')
      }${input('Days to pay', 'termsDays', s.termsDays ?? 30, 'type="number" min="0" max="365"')}${input('Invoice numbers start with', 'numberPrefix', s.numberPrefix ?? 'INV-', 'maxlength="20"')}${input('Next invoice number', 'nextNumber', s.nextNumber ?? 1, 'type="number" min="1"')}`,
    `${spring}${cancelBtn()}<button type="submit" class="btn-primary cw-btn">Save</button>`, async (form) => {
      await call({ action: 'invoice_settings', ...Object.fromEntries(new FormData(form)) });
      d.close(); await done('Invoice details saved');
      then?.();
    });
  }

  /** Back from Stripe's own set-up. */
  async function cardReturn() {
    try {
      if ((await call({ action: 'invoice_card_check' })).ready) window.showToast?.('Stripe is connected. Clients can now pay by card.', { icon: '✓' });
      else window.alertModal?.('Stripe isn’t ready to take payments yet. If you stopped part way, press Finish setting up Stripe. If you finished, Stripe may still be checking your details, so look again later.');
    } catch (err) { window.alertModal?.(err.message); }
  }
  async function cardPayments(el, what) {
    if (what === 'off' && !(await window.confirmModal('Turn off card payments? Links in invoices you’ve already sent will stop taking payments too.', { title: 'Turn off card payments', confirmLabel: 'Turn off', cancelLabel: 'Keep on' }))) return;
    if (what !== 'connect') { await act(el, { action: 'invoice_card', on: what === 'on' }, what === 'on' ? 'Card payments are on' : 'Card payments are off'); return; }
    el.disabled = true;
    try { window.location.href = (await call({ action: 'invoice_card_connect' })).url; } catch (err) { el.disabled = false; window.alertModal?.(err.message); }
  }

  /** Check, then send: kind 'invoice' or 'reminder'. `again` emails one already sent. */
  async function openSend(id, kind, again) {
    const i = findInvoice(id);
    if (!i) return;
    if (!data.invoicing.ready && !i.issued) { openSetup(() => openSend(id, kind, again)); return; }
    const c = client(i.clientId) || {};
    if (kind === 'invoice' && !i.issued) {
      if (!i.lines?.length) { openForm('invoice', i, () => openSend(id, kind)); return; }
      if (!c.billingAddress) { openForm('client', c, () => openSend(id, kind), 'Add this client’s address: every invoice must show it.'); return; }
    }
    let r;
    try { r = await call({ action: 'invoice_review', id, kind }); } catch (err) { window.alertModal?.(err.message); return; }
    const remind = kind === 'reminder';
    const body = `<p class="cw-text">${esc([r.number, money(r.totalPence), r.dueDate ? `payment due ${day(r.dueDate)}` : ''].filter(Boolean).join(' · '))}</p>
      ${r.attached ? `<p style="margin-top:.5rem">${pdfLink(id, 'Check the PDF')}</p>` : ''}
      ${r.canEmail ? `${input('To', 'to', r.to, 'type="email" required maxlength="254"')}${input('Subject', 'subject', r.subject, 'required maxlength="200"')}${area('Message', 'message', r.message, 5000, 'required').replace('rows="3"', 'rows="9"')}${r.attached ? `<p class="cw-meta" style="margin-top:.5rem">The PDF is attached.${remind || again ? '' : ' Once it’s sent, the invoice can’t be changed, only cancelled.'}</p>` : ''}`
        : `<p class="cw-empty">To email it from here, verify a sending domain or connect your Gmail or Outlook in Email Studio ▸ Sending.${remind ? '' : ' Or send the PDF yourself.'}</p>`}`;
    const byHand = !remind && !again ? '<button type="button" class="btn-secondary cw-btn" data-cw-hand>I’ll send the PDF myself</button>' : '';
    const d = openDialog(remind ? 'Send a payment reminder' : again ? 'Email this invoice again' : 'Send this invoice', body, `${byHand}${spring}${cancelBtn()}${r.canEmail ? `<button type="submit" class="btn-primary cw-btn">${remind ? 'Send reminder' : 'Send invoice'}</button>` : ''}`, async (form) => {
      const sent = await call({ action: remind ? 'invoice_remind' : 'invoice_send', id, again: !!again, number: r.number, totalPence: r.totalPence, ...Object.fromEntries(new FormData(form)) });
      d.close(); await done(remind ? 'Reminder sent' : 'Invoice sent', sent.warning);
    }, true);
    d.form.querySelector('[data-cw-hand]')?.addEventListener('click', () => d.run(async () => {
      await call({ action: 'invoice_send', by: 'hand', id, number: r.number, totalPence: r.totalPence });
      d.close(); await done(`${r.number} is ready and marked as sent`);
      openIssued(id);
    }));
  }

  /** An invoice made here: look, pay, chase or cancel. What the client has can't be edited. */
  function openIssued(id) {
    const i = findInvoice(id);
    if (!i) return;
    const facts = [INVOICE[i.status], where(i), i.issuedOn ? `Dated ${day(i.issuedOn)}` : '', i.dueDate ? `Payment due ${day(i.dueDate)}` : '', i.emailedAt ? `Emailed to ${i.emailedTo}, ${stamp(i.emailedAt)}` : '', i.reminders ? `Last reminder ${stamp(i.remindedAt)}` : '',
      ...(i.cardPayments || []).map((p) => `${money(p.pence)} paid by card ${stamp(p.at)}${p.refundedPence ? `, ${money(p.refundedPence)} refunded` : p.extra ? '. This came after the invoice was already paid or cancelled, so check whether to refund it in Stripe' : ''}`)].filter(Boolean);
    const b = (label, what) => `<button type="button" class="btn-secondary cw-btn" data-do="${what}">${label}</button>`;
    const d = openDialog(`${i.reference}: ${money(i.amountPence)}`, `${facts.map((f) => `<p class="cw-text">${esc(f)}</p>`).join('')}
      <div class="cw-actions" style="flex-wrap:wrap">${pdfLink(id, 'Open the PDF')}<a class="btn-secondary cw-btn" href="${API}?invoice_pdf=${id}&download=1">Download</a>${i.status === 'sent' ? b('Email it again', 'again') + b('Send reminder', 'remind') + b('Mark as paid', 'paid') : i.status === 'paid' ? b('Mark as not paid', 'sent') : ''}</div>`,
    `${i.status === 'sent' ? '<button type="button" class="btn-destructive cw-btn" data-do="cancel">Cancel invoice</button>' : ''}${spring}${cancelBtn('Close')}`);
    d.form.addEventListener('click', async (e) => {
      const what = e.target.closest('[data-do]')?.dataset.do;
      if (!what) return;
      if (what === 'again' || what === 'remind') { d.close(); openSend(id, what === 'remind' ? 'reminder' : 'invoice', what === 'again'); return; }
      if (what === 'cancel' && !(await window.confirmModal(`Cancel ${i.reference}? It stays in your records as cancelled, and its number isn’t used again. Your client isn’t told, so let them know if they’ve had it. This can’t be undone.`, { title: 'Cancel invoice', confirmLabel: 'Cancel invoice', cancelLabel: 'Keep it' }))) return;
      d.run(async () => {
        await call(what === 'cancel' ? { action: 'invoice_cancel', id } : { action: 'invoice_status', id, status: what });
        d.close(); await done(what === 'cancel' ? 'Invoice cancelled' : what === 'paid' ? 'Marked as paid' : 'Marked as not paid');
      });
    });
  }

  const quotePdf = (id, label) => pdfLink(id, label).replace('invoice_pdf=', 'quote_pdf=');
  /** Check a quote, then send it, or a reminder about it. `again` emails one already sent. */
  async function openSendQuote(id, remind, again) {
    const q = allQuotes().find((x) => x.id === id);
    if (!q) return;
    if (!data.invoicing.ready && !q.issued) { openSetup(() => openSendQuote(id, remind, again)); return; }
    let r;
    try { r = await call({ action: 'quote_review', id, ...(remind ? { kind: 'reminder' } : {}) }); } catch (err) { window.alertModal?.(err.message); return; }
    const first = !remind && !again;
    const body = `<p class="cw-text">${esc([r.number, money(r.totalPence), `lasts until ${day(r.validUntil)}`].join(' · '))}</p><p style="margin-top:.5rem">${quotePdf(id, 'Check the PDF')}</p>
      ${r.canEmail ? `${input('To', 'to', r.to, 'type="email" required maxlength="254"')}${input('Subject', 'subject', r.subject, 'required maxlength="200"')}${area('Message', 'message', r.message, 5000, 'required').replace('rows="3"', 'rows="10"')}
        <p class="cw-meta" style="margin-top:.5rem">The PDF is attached.${first && !r.url ? ' The link is put in when you send it, and goes to the page where they can answer.' : ''}</p>`
        : `<p class="cw-empty">To email it from here, verify a sending domain or connect your Gmail or Outlook in Email Studio ▸ Sending.${first ? ' Or get its link and pass that on yourself.' : ''}</p>`}`;
    const d = openDialog(remind ? 'Follow up on this quote' : again ? 'Email this quote' : 'Send this quote', body, `${first ? '<button type="button" class="btn-secondary cw-btn" data-cw-hand>I’ll pass it on myself</button>' : ''}${spring}${cancelBtn()}${r.canEmail ? `<button type="submit" class="btn-primary cw-btn">${remind ? 'Send reminder' : 'Send quote'}</button>` : ''}`, async (form) => {
      const sent = await call({ action: remind ? 'quote_remind' : 'quote_send', id, again: !!again, number: r.number, totalPence: r.totalPence, validUntil: r.validUntil, ...Object.fromEntries(new FormData(form)) });
      d.close(); await done(remind ? 'Reminder sent' : 'Quote sent', sent.warning);
    }, true);
    d.form.querySelector('[data-cw-hand]')?.addEventListener('click', () => d.run(async () => {
      await call({ action: 'quote_send', by: 'hand', id, number: r.number, totalPence: r.totalPence, validUntil: r.validUntil });
      d.close(); await done(`${r.number} is ready. Copy its link to pass it on.`);
      openQuote(id);
    }));
  }

  /** A quote that has gone out: its link, and what can be done with it now. */
  async function openQuote(id) {
    const q = allQuotes().find((x) => x.id === id);
    if (!q) return;
    let url = null;
    if (q.status === 'sent' || q.status === 'changes') { try { url = (await call({ action: 'quote_link', id })).url; } catch (err) { window.alertModal?.(err.message); return; } }
    const gone = ranOut(q); const waiting = q.status === 'sent' && !gone; const a = q.answer;
    const facts = [gone ? `Ran out ${day(q.validUntil)}` : QUOTE[q.status], quoteFor(q), q.issuedOn ? `Dated ${day(q.issuedOn)}` : '', waiting ? `Lasts until ${day(q.validUntil)}` : '', q.emailedAt ? `Emailed to ${q.emailedTo}, ${stamp(q.emailedAt)}` : '', q.reminders ? `Last reminder ${stamp(q.remindedAt)}` : '',
      a ? `${a.by} answered ${stamp(a.at)}${a.note ? `: “${a.note}”` : ''}` : ''].filter(Boolean);
    const b = (label, what, style = 'btn-secondary') => `<button type="button" class="${style} cw-btn" data-do="${what}">${label}</button>`;
    const d = openDialog(`${q.reference}: ${q.title}, ${money(q.amountPence)}`, `${facts.map((f) => `<p class="cw-text">${esc(f)}</p>`).join('')}
      ${url ? `<label class="cw-field">Private link to the quote<input readonly data-cw-url value="${esc(url)}"></label><p class="cw-meta" style="margin-top:.25rem">Anyone with this link can read the quote and answer it.</p>` : ''}
      <div class="cw-actions" style="flex-wrap:wrap">${url ? b('Copy link', 'copy') : ''}${q.issued ? quotePdf(id, 'Open the PDF') : ''}${canQuote() && waiting ? b(q.emailedAt ? 'Email it again' : 'Email it', 'again') + b('Send reminder', 'remind') : ''}${canQuote() && q.status !== 'accepted' ? b('Change and send again', 'change') : ''}${q.status === 'accepted' ? (q.invoiceId ? (findInvoice(q.invoiceId) ? b('Open the invoice', 'see_invoice') : '') : b('Make invoice', 'invoice', 'btn-primary')) : ''}</div>`,
    `${q.status === 'sent' || q.status === 'changes' ? b('Withdraw quote', 'withdraw', 'btn-destructive') : q.status === 'accepted' ? '' : b('Delete', 'delete', 'btn-destructive')}${spring}${cancelBtn('Close')}`);
    d.form.addEventListener('click', async (e) => {
      const what = e.target.closest('[data-do]')?.dataset.do;
      if (!what) return;
      if (what === 'copy') {
        const box = d.form.querySelector('[data-cw-url]');
        try { await navigator.clipboard.writeText(url); window.showToast?.('Link copied', { icon: '✓' }); } catch { box.focus(); box.select(); }
        return;
      }
      if (what === 'again' || what === 'remind') { d.close(); openSendQuote(id, what === 'remind', what === 'again'); return; }
      if (what === 'see_invoice') { d.close(); openForm('invoice', findInvoice(q.invoiceId)); return; }
      if (what === 'change') { d.close(); changeQuote(id); return; }
      if (what === 'invoice') { d.run(async () => { await invoiceQuote(id, d.close); }); return; }
      const ask = what === 'withdraw' ? [`Withdraw ${q.reference}? They won’t be able to accept it. They aren’t told, so let them know.`, 'Withdraw quote'] : [`Delete ${q.reference}? Its link stops working. This can’t be undone.`, 'Delete quote'];
      if (!(await window.confirmModal(ask[0], { title: ask[1], confirmLabel: what === 'withdraw' ? 'Withdraw' : 'Delete', cancelLabel: 'Keep it' }))) return;
      d.run(async () => {
        await call(what === 'withdraw' ? { action: 'quote_withdraw', id } : { action: 'delete', kind: 'quote', id });
        d.close(); await done(what === 'withdraw' ? 'Quote withdrawn' : 'Deleted');
      });
    });
  }
  /** Back to a draft, open to edit, then on to sending. */
  async function changeQuote(id) {
    const q = allQuotes().find((x) => x.id === id);
    if (q && q.status === 'sent' && !ranOut(q) && !(await window.confirmModal(`Change ${q.reference}? They can’t read or accept it until you send it again.`, { title: 'Change this quote', confirmLabel: 'Change it', cancelLabel: 'Cancel', tone: 'primary' }))) return;
    try { await call({ action: 'quote_revise', id }); } catch (err) { window.alertModal?.(err.message); await refresh(); return; }
    await refresh();
    const now = allQuotes().find((x) => x.id === id);
    if (now) openForm('quote', now, () => openSendQuote(id), q?.status === 'changes' && q.answer ? `${q.answer.by} asked: “${q.answer.note}”` : '');
  }
  async function invoiceQuote(id, then) {
    const made = (await call({ action: 'quote_invoice', id })).id;
    then?.(); await refresh();
    if (tab !== 'invoices') openTab('invoices');
    const i = findInvoice(made);
    if (i) openForm('invoice', i);
  }

  async function loadOlder(draw = true) {
    try {
      const r = await fetch(`${API}?older=1`, { credentials: 'same-origin' });
      if (!r.ok) throw new Error();
      older = (await r.json()).invoices;
    } catch { window.alertModal?.('The older invoices couldn’t be loaded. Please try again.'); }
    if (draw) render();
  }

  /** `then` runs after a save, and `why` says what is needed for it. */
  function openForm(kind, item, then, why) {
    const f = FORMS[kind]; const x = item || {};
    if (kind === 'invoice' && x.issued) { openIssued(x.id); return; }
    if (kind === 'quote' && x.id && x.status !== 'draft') { openQuote(x.id); return; }
    const back = document.createElement('div');
    back.className = 'cw-back';
    back.innerHTML = `<div class="cw-dialog${f.wide ? ' cw-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="cw-dlg-title"><h2 id="cw-dlg-title" class="cw-h">${x.id ? 'Edit' : 'Add'} ${f.noun}</h2>
      <form>${why ? `<p class="cw-text">${esc(why)}</p>` : ''}${f.body(x)}<p class="cw-empty cw-late" role="alert" data-cw-error></p>
      <div class="cw-actions">${x.id ? '<button type="button" class="btn-destructive cw-btn" data-cw-delete>Delete</button>' : ''}<span style="flex:1"></span>
      <button type="button" class="btn-secondary cw-btn" data-cw-cancel>Cancel</button><button type="submit" class="btn-primary cw-btn">Save</button></div></form></div>`;
    document.body.appendChild(back);
    const form = back.querySelector('form'); const error = back.querySelector('[data-cw-error]');
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, form.querySelector('input, select')) : () => {};
    const onKey = (e) => { if (e.key === 'Escape' && !document.getElementById('aura-confirm-modal')) close(); };
    const close = () => { document.removeEventListener('keydown', onKey); back.remove(); release(); };
    document.addEventListener('keydown', onKey);
    const syncWaiting = () => { const w = form.querySelector('[data-cw-waiting]'); if (w) w.style.display = form.owedBy.value === 'them' ? '' : 'none'; };
    syncWaiting();
    form.addEventListener('change', (e) => {
      if (e.target.name === 'owedBy') syncWaiting();
      if (e.target.name === 'clientId' && form.projectId) form.projectId.innerHTML = projectOptions(form.clientId.value, f.noProject).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    });
    f.wire?.(form, x);
    const busy = (on) => form.querySelectorAll('button').forEach((b) => { b.disabled = on; });
    const send = async (body, said) => {
      busy(true); error.textContent = '';
      try { await call(body); } catch (err) { busy(false); error.textContent = err.message; return; }
      close(); window.showToast?.(said, { icon: '✓' }); await refresh();
      if (body.action !== 'delete') then?.();
    };
    back.querySelector('[data-cw-cancel]').addEventListener('click', close);
    form.addEventListener('submit', (e) => { e.preventDefault(); send({ action: f.action, id: x.id, ...Object.fromEntries(new FormData(form)), ...(f.collect?.(form, x, !!then) || {}) }, 'Saved'); });
    back.querySelector('[data-cw-delete]')?.addEventListener('click', async () => {
      const also = kind === 'client' ? ' Their projects, tasks, files, quotes and invoices will be deleted too.' : kind === 'project' ? ' Its tasks, files, quotes and invoices stay with the client.' : kind === 'quote' ? (x.reference ? ' Its link stops working.' : '') : x.repeat ? ' It will stop repeating.' : '';
      if (await window.confirmModal(`Delete this ${f.noun}?${also} This can’t be undone.`, { title: `Delete ${f.noun}`, confirmLabel: 'Delete' })) send({ action: 'delete', kind, id: x.id }, 'Deleted');
    });
  }

  // The Business Mentor's chat beside the page, as on the other assistants' tabs: the same conversation as its
  // own page's. What it adds or changes comes as a card, and saving one refreshes the page (clients:changed).
  let dock = null;
  function dockChat() {
    const work = document.getElementById('cw-work');
    if (!work || !data.mentor || !window.ChatPane?.available?.() || dock?.connected()) return;
    const m = data.mentor;
    dock = window.ChatPane.dock(work, {
      prefix: 'clients', storageKey: 'bms-clients-chat-on',
      pane: () => ({
        assistantId: m.id, assistantName: m.name || 'Business Mentor', roleKey: 'business_mentor', rememberKey: `bms-mentorplan-chat:${m.id}`, collapseKey: 'bms-chatpane-folded:bms-clients-chat',
        placeholder: data.canEdit ? 'Ask, or say what to add or change' : 'Ask your Mentor…',
        starterPrompts: ['What should I do first today?', 'Who should I chase this week?', 'How did last month go?', ...(data.canEdit ? ['Help me add a task'] : [])],
      }),
    });
    if (dock.wanted()) dock.setOn(true);
  }
  document.addEventListener('clients:changed', () => { if (document.getElementById('cw-root')) refresh(); });

  async function refresh() {
    try { data = await call(); render(); dockChat(); if (tab === 'advice') await loadAdvice(); if (tab === 'reports') await loadReport(); }
    catch (err) {
      const root = document.getElementById('cw-root');
      if (root) root.innerHTML = `<p class="cw-empty cw-late">${esc(err.message)}</p>`;
    }
  }

  async function act(el, body, said) {
    el.disabled = true;
    try { await call(body); window.showToast?.(said, { icon: '✓' }); }
    catch (err) { window.alertModal?.(err.message); }
    await refresh();
  }

  // Bound once, on the document (the view is re-rendered by the router; never bind from render).
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-cw-share],[data-cw-board],[data-cw-columns],[data-cw-goal],[data-cw-tab],[data-cw-chat],[data-cw-new],[data-cw-edit],[data-cw-inv],[data-cw-send],[data-cw-remind],[data-cw-setup],[data-cw-card],[data-cw-older],[data-cw-mentor],[data-cw-calendar],[data-cw-review],[data-cw-assistant],[data-cw-advice-get],[data-cw-advice-task],[data-cw-again],[data-cw-unlink],[data-cw-mail],[data-cw-copy],[data-cw-quote-send],[data-cw-quote-remind],[data-cw-quote-change],[data-cw-quote-invoice],[data-cw-quote-settings]');
    if (!el || !data) return;
    const d = el.dataset;
    if (d.cwTab) openTab(d.cwTab);
    else if ('cwBoard' in d) { asBoard = !!d.cwBoard; try { localStorage.setItem('bms-clients-board', d.cwBoard); } catch { /* not remembered */ } render(); document.querySelector(`[data-cw-board="${d.cwBoard}"]`)?.focus(); }
    else if (d.cwShare) openShare(Number(d.cwShare));
    else if (d.cwQuoteSend) openSendQuote(Number(d.cwQuoteSend));
    else if (d.cwQuoteRemind) openSendQuote(Number(d.cwQuoteRemind), true);
    else if (d.cwQuoteChange) changeQuote(Number(d.cwQuoteChange));
    else if (d.cwQuoteInvoice) { el.disabled = true; invoiceQuote(Number(d.cwQuoteInvoice)).catch((err) => { el.disabled = false; window.alertModal?.(err.message); }); }
    else if ('cwQuoteSettings' in d) { window._bizinfoInitialTab = 'quotes'; window.loadView?.('assets'); }
    else if (d.cwCopy) copyToMine(el, Number(d.cwCopy));
    else if ('cwColumns' in d) editColumns();
    else if ('cwGoal' in d) openGoal();
    else if ('cwChat' in d) { dockChat(); dock?.setOn(true, true); }
    else if ('cwReview' in d) window.loadView?.('review-queue');
    else if (d.cwAssistant) window.routeToAssistantDetail?.(d.cwAssistant);
    else if ('cwCalendar' in d) window.loadView?.('calendar');
    else if ('cwMail' in d) { window._inboxInitial = { messageId: Number(d.cwMail) || null, mailboxId: Number(d.box) || null, clientId: Number(d.client) || null }; window.loadView?.('inbox'); }
    else if ('cwAdviceGet' in d) askAdvice(el);
    else if (d.cwAdviceTask) { const s = advice.latest.suggestions[Number(d.cwAdviceTask)]; openForm('task', { title: s.step, clientId: s.clientId, projectId: s.projectId }); }
    else if (d.cwAgain) window.ClientLink?.askAgain(Number(d.cwAgain));
    else if (d.cwUnlink) linkWork(d.cwUnlink, null, null, el);
    else if (d.cwNew === 'file') openFiles({ clientId: Number(d.client), projectId: d.project ? Number(d.project) : null });
    else if (d.cwNew) openForm(d.cwNew, d.client ? { clientId: Number(d.client), projectId: d.project ? Number(d.project) : null } : null);
    else if (d.cwEdit) { const x = d.cwEdit === 'invoice' ? findInvoice(Number(d.id)) : FORMS[d.cwEdit].list().find((i) => i.id === Number(d.id)); if (x) openForm(d.cwEdit, x); }
    else if (d.cwInv) act(el, { action: 'invoice_status', id: Number(d.cwInv), status: d.status }, d.status === 'sent' ? 'Marked as sent' : 'Marked as paid');
    else if (d.cwCard) cardPayments(el, d.cwCard);
    else if (d.cwSend) openSend(Number(d.cwSend), 'invoice');
    else if (d.cwRemind) openSend(Number(d.cwRemind), 'reminder');
    else if ('cwSetup' in d) openSetup();
    else if ('cwOlder' in d) loadOlder();
    else if (d.cwMentor) window.routeToAssistantDetail?.(d.cwMentor);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('[data-cw-tab]');
    if (!t || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const i = TABS.findIndex(([k]) => k === tab);
    openTab(TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0]);
  });
  document.addEventListener('change', (e) => {
    const move = e.target.closest?.('[data-cw-move]');
    if (move) { moveTask(Number(move.dataset.cwMove), move.value, true); return; }
    if (e.target.matches?.('[data-cw-board-client]')) { boardClient = e.target.value; render(); document.querySelector('[data-cw-board-client]')?.focus(); return; }
    const box = e.target.closest?.('[data-cw-done]');
    if (box) act(box, { action: 'task_done', id: Number(box.dataset.cwDone), done: box.checked }, box.checked ? 'Done' : 'Back on the list');
  });

  document.addEventListener('toggle', (e) => {
    const id = Number(e.target.dataset?.cwProject);
    if (id) openProjects[e.target.open ? 'add' : 'delete'](id);
  }, true);

  /** One place on the page: a tab, an item, or one of its boxes. The places are OPEN_PLACES in src/config/client-chat.ts. */
  function openAt({ place, id, person }) {
    if (TABS.some(([k]) => k === place)) { openTab(place); return; }
    const on = (key) => { if (tab !== key) openTab(key); };
    if (place === 'client') { on('clients'); document.getElementById(`cw-client-${id}`)?.scrollIntoView({ block: 'start' }); }
    else if (place === 'project') { openProjects.add(id); tab = 'projects'; render(); document.querySelector(`[data-cw-project="${id}"]`)?.scrollIntoView({ block: 'start' }); }
    else if (place === 'invoice_details') { on('invoices'); openSetup(); }
    else if (!data.canEdit) on(place === 'task' ? 'tasks' : place === 'client_page' ? 'projects' : 'invoices');
    else if (place === 'task') { on('tasks'); const t = data.tasks.find((x) => x.id === id); if (t) openForm('task', t); }
    else if (place === 'client_page') { on('projects'); openShare(id); }
    else if (place === 'new_quote') {
      on('invoices');
      if (!canQuote()) { window.alertModal?.('Quotes are switched off. Turn them on in Business Information ▸ Quotes.'); return; }
      const p = person || {}; const email = (p.email || '').toLowerCase();
      const known = client(p.clientId) || (email && data.clients.find((c) => (c.email || '').toLowerCase() === email));
      openForm('quote', known ? { clientId: known.id } : { toName: p.company || p.name || p.email, toContact: p.company ? p.name : '', toEmail: p.email });
    } else if (place === 'quote' || place === 'send_quote' || place === 'send_quote_reminder') {
      on('invoices'); const q = allQuotes().find((x) => x.id === id);
      if (q) { if (place === 'quote') openForm('quote', q); else openSendQuote(id, place === 'send_quote_reminder', place === 'send_quote' && q.status !== 'draft'); }
    } else {
      on('invoices'); const i = findInvoice(id);
      if (!i) return;
      if (place === 'invoice') openForm('invoice', i); else openSend(id, place === 'send_reminder' ? 'reminder' : 'invoice');
    }
  }
  /** From the Mentor's chat, when the page is already open. */
  window.openClientsAt = async (to) => { await refresh(); if (data) openAt(to); };

  /** window._clientsInitial = { kind, id } or, from the Mentor's chat, { place, id }: opened from the menu Calendar or an Audience contact, on that item. */
  window.initClients = async function initClients() {
    const first = window._clientsInitial; window._clientsInitial = null;
    const back = window._clientsPaymentsReturn; window._clientsPaymentsReturn = null;
    tab = first?.kind ? { task: 'tasks', client: 'clients', project: 'projects', invoice: 'invoices' }[first.kind] : 'today';
    dock?.destroy(); dock = null;
    advice = null; calendar = null; team = null; older = null; loadCalendar();
    if (back) { tab = 'invoices'; await cardReturn(); }
    await refresh();
    if (first?.place) { if (data) openAt(first); return; }
    const item = first && data && data.canEdit && FORMS[first.kind].list().find((x) => x.id === first.id);
    // A client is shown with its projects; anything else opens ready to change.
    if (first?.kind === 'client') document.getElementById(`cw-client-${Number(first.id)}`)?.scrollIntoView({ block: 'start' });
    else if (item) openForm(first.kind, item);
  };

  window.bmsClientsNav = async function bmsClientsNav() {
    try {
      const r = await fetch(`${API}?check=1`, { credentials: 'same-origin' });
      const el = document.getElementById('nav-clients');
      if (r.ok) window._quotesOn = !!(await r.json().catch(() => ({}))).quotes; // client-link.js offers quotes only then
      if (r.ok) window._clientsOn = true; // client-link.js and lead-outcome-modal.js offer clients only then
      if (el && r.ok) el.style.display = '';
    } catch { /* the item simply stays hidden */ }
  };
})();
