// clients.js — the Clients page (clients.html): Today, Tasks, Clients and Invoices.
// Reads and saves through netlify/functions/client-work.ts, which decides what belongs in Today
// (src/config/client-work.ts buildToday). Behind the client_work feature flag: bmsClientsNav shows the
// side-menu item only where the server says it is on.
(function () {
  const API = '/.netlify/functions/client-work';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (p) => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const TABS = [['today', 'Today'], ['tasks', 'Tasks'], ['clients', 'Clients'], ['invoices', 'Invoices']];
  /** The pink Add button is the one that belongs to the open tab. */
  const MAIN_ADD = { today: 'task', tasks: 'task', clients: 'client', invoices: 'invoice' };
  const PRIORITY = { high: 'High', normal: 'Normal', low: 'Low' };
  const PROJECT = { active: 'Active', on_hold: 'On hold', done: 'Done' };
  const INVOICE = { to_send: 'To send', sent: 'Sent', paid: 'Paid' };
  let data = null;
  let tab = 'today';

  async function call(body) {
    const r = await fetch(API, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
    return j;
  }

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
      t.priority !== 'normal' ? esc(`${PRIORITY[t.priority]} priority`) : '',
      t.source === 'meeting' ? 'From a meeting' : '',
    ].filter(Boolean).join(' · ');
    return `<div class="cw-row ${t.status === 'done' ? 'cw-done' : ''}">
      <input type="checkbox" class="cw-check" data-cw-done="${t.id}" aria-label="${esc(`Done: ${t.title}`)}" ${t.status === 'done' ? 'checked' : ''} ${data.canEdit ? '' : 'disabled'}>
      <div class="cw-main">${opener('task', t.id, t.title)}<p class="cw-meta">${meta}</p></div></div>`;
  }

  function invoiceRow(i) {
    const late = i.status === 'sent' && i.dueDate && i.dueDate < data.today.date;
    const dated = i.status === 'to_send' ? (i.sendOn ? `Send on ${day(i.sendOn)}` : 'Ready to send') : i.dueDate ? `${late ? 'Was due' : 'Due'} ${day(i.dueDate)}` : '';
    const next = i.status === 'to_send' ? btn('Mark as sent', `data-cw-inv="${i.id}" data-status="sent"`) : i.status === 'sent' ? btn('Mark as paid', `data-cw-inv="${i.id}" data-status="paid"`) : '';
    return `<div class="cw-row"><div class="cw-main">${opener('invoice', i.id, `${money(i.amountPence)}${i.reference ? ` · ${i.reference}` : ''}`)}
      <p class="cw-meta">${esc(where(i))}${dated && i.status !== 'paid' ? ` · <span class="${late ? 'cw-late' : ''}">${esc(dated)}</span>` : ''}</p></div>${next}</div>`;
  }

  const group = (label, rows, draw, late) => (rows.length ? `<h3 class="cw-sub ${late ? 'cw-late' : ''}">${esc(label)} (${rows.length})</h3>${rows.map(draw).join('')}` : '');

  function emailBody() {
    const e = data.email || {};
    if (e.state === 'off') return empty('Email isn’t switched on for this workspace yet. When it is, emails that need you will appear here.');
    if (e.state === 'none') return empty('No mailbox connected yet. Connect yours on the Email Assistant’s Emails tab, and emails that need you will appear here.');
    if (e.state === 'private') return empty('Only the mailbox’s owner can see their email.');
    if (e.state !== 'ok') return empty('Your email couldn’t be read just now. Try again in a few minutes.');
    const rows = (e.items || []).map((m) => `<div class="cw-row"><div class="cw-main">
      ${m.webLink ? `<a class="cw-title cw-link" href="${esc(m.webLink)}" target="_blank" rel="noopener noreferrer">${esc(m.subject)}</a>` : `<span class="cw-title">${esc(m.subject)}</span>`}
      <p class="cw-meta">${esc(m.from)} · ${m.priority === 'now' ? 'Needs you now' : 'Needs you today'}</p></div></div>`).join('');
    return `${e.needsReconnect ? empty('A mailbox needs reconnecting, so this may be out of date. Reconnect it on the Email Assistant’s Emails tab.') : ''}${rows || empty('No emails need you right now.')}${e.total > (e.items || []).length ? `<p class="cw-meta">${e.total - e.items.length} more in your Email Assistant.</p>` : ''}`;
  }

  function feedbackCard() {
    const f = data.feedback;
    if (!f) return card('Feedback from your assistants', empty('Your Business Mentor’s weekly review will appear here, looking across all your clients.'));
    return card('Feedback from your assistants', `<p class="cw-title">${esc(f.summary)}</p>${f.attention ? `<h3 class="cw-sub">What needs attention</h3><p class="cw-empty" style="white-space:pre-line">${esc(f.attention)}</p>` : ''}
      <p class="cw-meta">Business Mentor’s weekly review${f.date ? `, ${esc(day(f.date.slice(0, 10)))}` : ''}</p>`,
      f.assistantId ? `<button type="button" class="btn-secondary cw-btn" data-cw-mentor="${f.assistantId}">Open review</button>` : '');
  }

  const views = {
    today() {
      const t = data.today;
      if (!data.clients.length && !data.tasks.length) {
        return card('Start with a client', empty(data.canEdit ? 'Add a client, then their projects, tasks and invoices. This page will show you what needs doing each morning.' : 'No clients have been added yet.'), addBtn('client', 'Add a client', '', 'btn-primary'));
      }
      const tasks = group('Overdue', t.overdue, taskRow, true) + group('Today', t.today, taskRow) + group('Next 7 days', t.week, taskRow);
      const inv = group('To chase', t.toChase, invoiceRow, true) + group('To send', t.toSend, invoiceRow);
      const undated = data.tasks.filter((x) => x.status === 'open' && x.owedBy === 'me' && !x.dueDate).length;
      return `<div class="cw-grid">${[
        card('Tasks', (tasks || empty('Nothing due in the next 7 days.')) + (undated ? `<p class="cw-meta">${undated} more with no date on the Tasks tab.</p>` : '')),
        card('Invoices', inv || empty('Nothing to send or chase.')),
        card('Emails', emailBody()),
        card('Waiting on others', t.waiting.length ? t.waiting.map(taskRow).join('') : empty('You’re not waiting on anyone.')),
      ].join('')}</div><div style="margin-top:1rem">${feedbackCard()}</div>`;
    },
    tasks() {
      const rank = { high: 0, normal: 1, low: 2 };
      const open = data.tasks.filter((t) => t.status === 'open').sort((a, b) => rank[a.priority] - rank[b.priority] || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id - b.id);
      const mine = open.filter((t) => t.owedBy === 'me'); const theirs = open.filter((t) => t.owedBy === 'them');
      const done = data.tasks.filter((t) => t.status === 'done');
      return `<div class="cw-grid">${card('For you to do', mine.length ? mine.map(taskRow).join('') : empty('Nothing on your list.'))}${card('Waiting on others', theirs.length ? theirs.map(taskRow).join('') : empty('You’re not waiting on anyone.'))}</div>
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
        return `<div class="cw-client">${card(c.name + (c.status === 'past' ? ' (past client)' : ''), `<p class="cw-meta">${esc(meta)}</p>${c.notes ? `<p class="cw-empty" style="white-space:pre-line">${esc(c.notes)}</p>` : ''}${rows || empty('No projects yet.')}`,
          `<div class="flex gap-2">${btn('Edit', `data-cw-edit="client" data-id="${c.id}" aria-label="${esc(`Edit ${c.name}`)}"`)}${addBtn('project', 'Add project', ` data-client="${c.id}"`)}</div>`)}</div>`;
      }).join('');
    },
    invoices() {
      const by = (s) => data.invoices.filter((i) => i.status === s);
      const sum = (rows) => money(rows.reduce((n, i) => n + i.amountPence, 0));
      const block = (title, rows, none) => card(rows.length ? `${title}: ${sum(rows)}` : title, rows.length ? rows.map(invoiceRow).join('') : empty(none));
      return `<p class="cw-empty">This keeps track of invoices. You still send them from your own invoicing app.</p><div class="cw-grid">${block('To send', by('to_send'), 'Nothing to send.')}${block('Sent, not paid', by('sent'), 'Nothing unpaid.')}</div>
        ${by('paid').length ? `<div style="margin-top:1rem">${block('Paid in the last 90 days', by('paid'), '')}</div>` : ''}`;
    },
  };

  function render() {
    const root = document.getElementById('cw-root');
    if (!root || !data) return;
    document.getElementById('cw-tabs').innerHTML = TABS.map(([k, label]) => `<button type="button" role="tab" id="cw-tab-${k}" aria-controls="cw-root" class="cw-tab" data-cw-tab="${k}" aria-selected="${k === tab}" tabindex="${k === tab ? 0 : -1}">${label}</button>`).join('');
    root.setAttribute('aria-labelledby', `cw-tab-${tab}`);
    document.getElementById('cw-add').innerHTML = data.clients.length
      ? [['client', 'Add client'], ['invoice', 'Add invoice'], ['task', 'Add task']].map(([k, label]) => addBtn(k, label, '', k === MAIN_ADD[tab] ? 'btn-primary' : undefined)).join('')
      : '';
    root.innerHTML = views[tab]();
  }

  // ── The add / edit dialog ───────────────────────────────────────────────────────
  const input = (label, name, value, attrs = '') => `<label class="cw-field">${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const select = (label, name, value, options) => `<label class="cw-field">${label}<select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value == null ? '' : value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const entries = (o) => Object.entries(o);
  const plain = (pence) => (pence == null ? '' : String(pence / 100));
  const clientOptions = (none) => [...(none ? [['', none]] : []), ...data.clients.map((c) => [c.id, c.name])];
  const projectOptions = (clientId) => [['', 'No project'], ...data.projects.filter((p) => String(p.clientId) === String(clientId || '')).map((p) => [p.id, p.name])];
  const FORMS = {
    client: { noun: 'client', action: 'save_client', list: () => data.clients, body: (x) => input('Name', 'name', x.name, 'required maxlength="160"') + input('Contact person', 'contactName', x.contactName, 'maxlength="160"') + input('Email', 'email', x.email, 'type="email" maxlength="254"')
      + `<label class="cw-field">Notes<textarea name="notes" rows="3" maxlength="4000">${esc(x.notes)}</textarea></label>` + select('Status', 'status', x.status || 'active', [['active', 'Active'], ['past', 'Past client']]) },
    project: { noun: 'project', action: 'save_project', list: () => data.projects, body: (x) => select('Client', 'clientId', x.clientId, clientOptions()) + input('Name', 'name', x.name, 'required maxlength="160"') + input('Fee (£)', 'fee', plain(x.feePence), 'inputmode="decimal"')
      + input('Hours spent so far', 'hoursSpent', x.hoursSpent, 'type="number" min="0" step="0.25"') + input('Due date', 'dueDate', x.dueDate, 'type="date"') + select('Status', 'status', x.status || 'active', entries(PROJECT)) },
    task: { noun: 'task', action: 'save_task', list: () => data.tasks, body: (x) => input('What needs doing?', 'title', x.title, 'required maxlength="500"') + select('Whose is it?', 'owedBy', x.owedBy || 'me', [['me', 'Mine to do'], ['them', 'I’m waiting on someone else']])
      + `<div data-cw-waiting>${input('Waiting on', 'waitingOn', x.waitingOn, 'maxlength="160"')}</div>` + select('Client', 'clientId', x.clientId, clientOptions('No client')) + select('Project', 'projectId', x.projectId, projectOptions(x.clientId))
      + input('Due date', 'dueDate', x.dueDate, 'type="date"') + select('Priority', 'priority', x.priority || 'normal', entries(PRIORITY)) },
    invoice: { noun: 'invoice', action: 'save_invoice', list: () => data.invoices, body: (x) => select('Client', 'clientId', x.clientId, clientOptions()) + select('Project', 'projectId', x.projectId, projectOptions(x.clientId || (data.clients[0] || {}).id)) + input('Amount (£)', 'amount', plain(x.amountPence), 'required inputmode="decimal"')
      + input('Invoice number', 'reference', x.reference, 'maxlength="80"') + select('Status', 'status', x.status || 'to_send', entries(INVOICE)) + input('Send on', 'sendOn', x.sendOn, 'type="date"') + input('Payment due', 'dueDate', x.dueDate, 'type="date"') },
  };

  function openForm(kind, item) {
    const f = FORMS[kind]; const x = item || {};
    const back = document.createElement('div');
    back.className = 'cw-back';
    back.innerHTML = `<div class="cw-dialog" role="dialog" aria-modal="true" aria-labelledby="cw-dlg-title"><h2 id="cw-dlg-title" class="cw-h">${x.id ? 'Edit' : 'Add'} ${f.noun}</h2>
      <form>${f.body(x)}<p class="cw-empty cw-late" role="alert" data-cw-error></p>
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
      if (e.target.name === 'clientId' && form.projectId) form.projectId.innerHTML = projectOptions(form.clientId.value).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    });
    const busy = (on) => form.querySelectorAll('button').forEach((b) => { b.disabled = on; });
    const send = async (body, said) => {
      busy(true); error.textContent = '';
      try { await call(body); } catch (err) { busy(false); error.textContent = err.message; return; }
      close(); window.showToast?.(said, { icon: '✓' }); await refresh();
    };
    back.querySelector('[data-cw-cancel]').addEventListener('click', close);
    form.addEventListener('submit', (e) => { e.preventDefault(); send({ action: f.action, id: x.id, ...Object.fromEntries(new FormData(form)) }, 'Saved'); });
    back.querySelector('[data-cw-delete]')?.addEventListener('click', async () => {
      const also = kind === 'client' ? ' Their projects, tasks and invoices will be deleted too.' : kind === 'project' ? ' Its tasks and invoices stay with the client.' : '';
      if (await window.confirmModal(`Delete this ${f.noun}?${also} This can’t be undone.`, { title: `Delete ${f.noun}`, confirmLabel: 'Delete' })) send({ action: 'delete', kind, id: x.id }, 'Deleted');
    });
  }

  async function refresh() {
    try { data = await call(); render(); }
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
    const el = e.target.closest?.('[data-cw-tab],[data-cw-new],[data-cw-edit],[data-cw-inv],[data-cw-mentor]');
    if (!el || !data) return;
    const d = el.dataset;
    if (d.cwTab) { tab = d.cwTab; render(); document.getElementById(`cw-tab-${tab}`)?.focus(); }
    else if (d.cwNew) openForm(d.cwNew, d.client ? { clientId: Number(d.client) } : null);
    else if (d.cwEdit) { const x = FORMS[d.cwEdit].list().find((i) => i.id === Number(d.id)); if (x) openForm(d.cwEdit, x); }
    else if (d.cwInv) act(el, { action: 'invoice_status', id: Number(d.cwInv), status: d.status }, d.status === 'sent' ? 'Marked as sent' : 'Marked as paid');
    else if (d.cwMentor) window.routeToAssistantDetail?.(d.cwMentor);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('[data-cw-tab]');
    if (!t || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const i = TABS.findIndex(([k]) => k === tab);
    tab = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length][0];
    render(); document.getElementById(`cw-tab-${tab}`)?.focus();
  });
  document.addEventListener('change', (e) => {
    const box = e.target.closest?.('[data-cw-done]');
    if (box) act(box, { action: 'task_done', id: Number(box.dataset.cwDone), done: box.checked }, box.checked ? 'Done' : 'Back on the list');
  });

  window.initClients = async function initClients() { tab = 'today'; await refresh(); };

  window.bmsClientsNav = async function bmsClientsNav() {
    try {
      const r = await fetch(`${API}?check=1`, { credentials: 'same-origin' });
      const el = document.getElementById('nav-clients');
      if (el && r.ok) el.style.display = '';
    } catch { /* the item simply stays hidden */ }
  };
})();
