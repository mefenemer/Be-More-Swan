// src/components/meeting-panel.js
// One meeting, in a panel that slides in from the right: who it is for, the call, the Note Taker, then the minutes to approve.
//   window.MeetingPanel.open({ event? , botId?, recordId?, onChange? })
// `event` is a Calendar item (src/config/client-calendar.ts). Its name stays on this page: a connected calendar's event names
// are never sent or saved (privacy.html), so a client is kept only once there is a Note Taker visit or minutes to keep it with.
// Reads netlify/functions/meeting-panel.ts; sends the Note Taker through meeting-bots.ts and approves through
// assistant-records.ts, as everywhere else. All server values are escaped.
(function () {
  const API = '/.netlify/functions/meeting-panel';
  const BOTS = '/.netlify/functions/meeting-bots';
  const RECORDS = '/.netlify/functions/assistant-records';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const INPUT = 'w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm bg-white';
  const ZONE = { timeZone: 'Europe/London' };
  const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...ZONE });
  const dayOf = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...ZONE });
  const https = (u) => /^https:\/\//i.test(u || '');
  const COMING = ['joining', 'waiting_room', 'in_call'];
  const SEND_NOW_MS = 60 * 60 * 1000;
  const REFRESH_MS = 20000;
  const CSS = `
    .mtp{position:fixed;top:64px;right:0;bottom:0;width:min(34rem,100vw);z-index:45;display:flex;flex-direction:column;background:#fff;border-left:1px solid #e5e7eb;box-shadow:-12px 0 32px rgba(17,24,39,.12);outline:none;animation:mtp-in .2s ease-out}
    body:has(.mtp) #setup-wizard-fab{visibility:hidden}
    @keyframes mtp-in{from{transform:translateX(100%)}to{transform:none}}
    .mtp-bar{display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:.5rem 1.25rem;border-bottom:1px solid #e5e7eb}
    .mtp-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:1.25rem}
    .mtp-body>*+*{margin-top:1.25rem}
    .mtp-foot{border-top:1px solid #e5e7eb;padding:.75rem 1.25rem;display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
    .mtp-foot:empty{display:none}
    .mtp-btn{min-height:44px;padding:.5rem 1rem;font-size:.875rem;font-weight:700;border-radius:.5rem;cursor:pointer;display:inline-flex;align-items:center}
    .mtp-btn:disabled{opacity:.6;cursor:default}
    .mtp h3{font-size:.875rem;font-weight:800;color:#111827;margin-bottom:.375rem}
    .mtp-tag{display:inline-block;border-radius:999px;padding:.125rem .625rem;font-size:.75rem;font-weight:700;border:1px solid #e5e7eb;color:#374151;background:#f9fafb}
    .mtp-tag.wait{background:#fffbeb;border-color:#fde68a;color:#92400e}
    .mtp-tag.ok{background:#ecfdf5;border-color:#a7f3d0;color:#065f46}
    .mtp-check{display:flex;align-items:flex-start;gap:.625rem;padding:.5rem 0;min-height:44px;cursor:pointer;font-size:.875rem;color:#111827}
    .mtp-check input{margin-top:.2rem;width:1.05rem;height:1.05rem;flex:none}
    .mtp-box .mtp-check input{margin-top:0}
    .mtp-box{border:1px solid #e5e7eb;border-radius:.75rem;padding:.875rem 1rem;background:#f9fafb}
    @media (max-width:767px){.mtp{top:0;width:100vw;z-index:60;border-left:0}}
    @media (prefers-reduced-motion:reduce){.mtp{animation:none}}`;

  async function call(url, body, method = 'POST') {
    const r = await fetch(url, body ? { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
    return j;
  }

  /** The one client whose full name is in the text, as src/config/client-items.ts clientNamed. */
  const words = (s) => ` ${String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  function named(title, clients) {
    const t = words(title);
    const hits = (clients || []).filter((c) => { const n = words(c.name); return n.trim().length > 2 && t.includes(n); });
    return hits.length === 1 ? hits[0].id : null;
  }

  /** What the Note Taker is doing about this call, in the same words everywhere. Pure. */
  function botLine(bot) {
    if (!bot) return '';
    const why = window.MeetingBots?._reason?.(bot) || '';
    if (bot.status === 'scheduled') return `The Note Taker joins at ${clock(bot.joinAt)}, even if the call starts early.`;
    if (bot.status === 'joining') return 'The Note Taker is joining the call.';
    if (bot.status === 'waiting_room') return 'Waiting to be let in. Admit the Note Taker from the call.';
    if (bot.status === 'in_call') return 'Taking notes.';
    if (bot.status === 'ended') return 'Writing the minutes. They usually take a minute or two.';
    if (bot.status === 'done') return bot.writeUp === 'writing' ? 'Writing the minutes. They usually take a minute or two.' : why;
    if (bot.status === 'cancelled') return 'The Note Taker isn’t coming to this call.';
    return `It couldn’t join. ${why}`.trim();
  }

  const costWords = (nt) => window.MeetingBots?._costWords?.(nt) || '';
  const clientSelect = (s) => {
    if (!s.data.clients || (!s.data.bot && !s.data.minutes && !canTake(s))) return '';
    const off = s.data.canEdit ? '' : 'disabled';
    return `<div><label class="block text-sm font-bold text-gray-900">Belongs to<select data-mtp-client class="${INPUT} mt-1 font-normal" ${off}><option value="">No client</option>${s.data.clients.map((c) => `<option value="${c.id}" ${c.id === s.clientId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <p class="text-xs text-gray-600 mt-1" data-mtp-for>${forWords(s)}</p></div>`;
  };
  const forWords = (s) => {
    const c = (s.data.clients || []).find((x) => x.id === s.clientId);
    return c ? `The minutes and tasks go with ${esc(c.name)} on the Clients page.` : 'The tasks go on your own list, and nothing shows under a client.';
  };

  /** A video call still to come, or going on, that nobody is taking notes in. */
  function canTake(s) {
    const e = s.event; const nt = s.data.noteTaker;
    if (!e || !nt || !s.data.canEdit || s.data.minutes || !https(e.joinUrl) || !e.start || e.source === 'busy') return false;
    return new Date(e.end || e.start).getTime() > Date.now() && new Date(e.start).getTime() < Date.now() + 59 * 86_400_000;
  }
  const open = (bot) => bot && ['scheduled', ...COMING].includes(bot.status);

  function notesHtml(s) {
    const { bot, noteTaker: nt } = s.data;
    if (s.data.minutes) return '';
    const switchable = open(bot) || canTake(s);
    const line = botLine(bot);
    if (!switchable && !line) return '';
    const zoomFirst = !bot && nt && /\bzoom\.us$/i.test(hostOf(s.event?.joinUrl)) && !nt.zoom;
    const why = nt?.why || (zoomFirst ? 'Connect Zoom first, so the Note Taker can join.' : '');
    const soon = bot?.status === 'scheduled' && new Date(bot.joinAt).getTime() - Date.now() <= SEND_NOW_MS;
    return `<section class="mtp-box">
      ${switchable ? `<label class="mtp-check" style="padding:0;align-items:center"><input type="checkbox" role="switch" data-mtp-notes ${open(bot) ? 'checked' : ''} ${s.data.canEdit && !(why && !open(bot)) ? '' : 'disabled'}><span class="font-bold">Take notes</span></label>` : '<h3>Note Taker</h3>'}
      ${line ? `<p class="text-sm text-gray-700" role="status">${esc(line)}</p>` : `<p class="text-sm text-gray-700">${esc(why || 'The Note Taker joins the call, records it and writes the minutes for you to approve. Tell everyone in the call that it’s recording.')}</p>`}
      ${switchable && nt ? `<p class="text-xs text-gray-600 mt-1">${esc(costWords(nt))}</p>` : ''}
      ${bot?.status === 'done' && bot.writeUp === 'waiting_for_tasks' ? '<p class="text-sm"><a class="underline font-bold" href="/workspace.html?view=billing">See plans</a></p>' : ''}
      ${soon && s.data.canEdit ? '<button type="button" data-mtp-now class="mtp-btn btn-primary mt-2">Send it now</button>' : ''}
    </section>`;
  }
  const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

  const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const bullets = (list) => `<ul class="text-sm text-gray-800 space-y-1" style="list-style:disc;padding-left:1.1rem">${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  const area = (label, name, value, rows) => `<label class="block text-sm font-bold text-gray-900">${label}<textarea name="${name}" rows="${rows}" class="${INPUT} mt-1 font-normal">${esc(value)}</textarea></label>`;
  const kept = (s) => s.data.minutes.tasks.filter((_t, i) => !s.dropped.has(i));
  const addresses = (m) => m.attendees.filter((a) => /^\S+@\S+\.\S+$/.test(a.email.trim()));

  function minutesHtml(s) {
    const m = s.data.minutes;
    if (!m) return '';
    const waiting = m.approvalStatus === 'pending_approval' && s.data.canEdit;
    if (s.editing) {
      return `<form data-mtp-edit class="space-y-3">${`<label class="block text-sm font-bold text-gray-900">Name<input name="title" maxlength="300" value="${esc(m.title)}" class="${INPUT} mt-1 font-normal"></label>`}
        ${area('Summary', 'summary', m.summary, 7)}${area('Decisions, one on each line', 'decisions', m.decisions.join('\n'), 3)}${area('Risks, one on each line', 'risks', m.risks.join('\n'), 2)}
        ${m.tasks.length ? `<fieldset class="space-y-2"><legend class="text-sm font-bold text-gray-900">Tasks</legend>${m.tasks.map((t, i) => `<input name="task-${i}" maxlength="500" aria-label="Task ${i + 1}" value="${esc(t.description)}" class="${INPUT}">`).join('')}</fieldset>` : ''}</form>`;
    }
    const who = (t) => [t.assignee && t.assignee !== 'Unassigned' ? t.assignee : '', t.dueDate ? `due ${/^\d{4}-\d\d-\d\d$/.test(t.dueDate) ? dayOf(`${t.dueDate}T12:00:00Z`) : t.dueDate}` : ''].filter(Boolean).join(', ');
    const tasks = m.tasks.map((t, i) => {
      const body = `<span>${esc(t.description)}${who(t) ? `<span class="block text-xs text-gray-600">${esc(who(t))}</span>` : ''}</span>`;
      return waiting ? `<label class="mtp-check"><input type="checkbox" data-mtp-task="${i}" ${s.dropped.has(i) ? '' : 'checked'}>${body}</label>` : `<div class="mtp-check" style="cursor:default">${body}</div>`;
    }).join('');
    return `${m.summary ? `<section><h3>Summary</h3><p class="text-sm text-gray-800 whitespace-pre-line">${esc(m.summary)}</p></section>` : ''}
      ${m.decisions.length ? `<section><h3>Decisions</h3>${bullets(m.decisions)}</section>` : ''}
      ${m.risks.length ? `<section><h3>Risks</h3>${bullets(m.risks)}</section>` : ''}
      <section><h3>Tasks</h3>${tasks ? `${waiting ? '<p class="text-xs text-gray-600">Untick any you don’t want. They’re left out of the minutes.</p>' : ''}${tasks}` : '<p class="text-sm text-gray-600">No tasks came out of this meeting.</p>'}</section>
      ${waiting ? emailHtml(s) : m.followup.sent ? '<p class="text-sm text-gray-700">The follow-up email has been sent.</p>' : ''}
      ${waiting && m.sendsTo.length ? `<p class="text-xs text-gray-600">Approving also sends it to ${esc(m.sendsTo.join(', '))}.</p>` : ''}`;
  }

  /** Off unless ticked. Offered only where it would really go. */
  function emailHtml(s) {
    const m = s.data.minutes; const to = addresses(m);
    if (!m.followup.on || !m.followup.body || !to.length) return '';
    const names = to.map((a) => a.name || a.email).join(', ');
    if (!m.followup.mailbox) return `<p class="text-xs text-gray-600">To email the summary to ${esc(names)}, connect your Gmail or Outlook first.</p>`;
    return `<section class="mtp-box"><label class="mtp-check" style="padding:0;align-items:center"><input type="checkbox" data-mtp-email ${s.email ? 'checked' : ''}><span class="font-bold">Email the summary to ${esc(names)}</span></label>
      ${s.email ? `<div class="space-y-2 mt-2"><p class="text-xs text-gray-600">To ${esc(to.map((a) => a.email).join(', '))}. Check it says what you want before you approve.</p>
        <input data-mtp-subject aria-label="Subject" maxlength="300" value="${esc(s.subject)}" class="${INPUT}"><textarea data-mtp-message aria-label="Message" rows="9" class="${INPUT}">${esc(s.message)}</textarea></div>` : '<p class="text-xs text-gray-600">Nobody is emailed unless you tick this.</p>'}</section>`;
  }

  function approveWords(s) {
    const n = kept(s).length;
    if (!s.data.clients || !n) return s.email ? 'Approve and email' : 'Approve';
    return `Approve and add ${n === 1 ? '1 task' : `${n} tasks`}`;
  }
  function footHtml(s) {
    const m = s.data.minutes;
    if (!m || !s.data.canEdit) return '';
    if (s.editing) return '<button type="button" data-mtp-save class="mtp-btn btn-primary">Save changes</button><button type="button" data-mtp-cancel class="mtp-btn btn-secondary border">Cancel</button>';
    if (m.approvalStatus !== 'pending_approval') return '';
    return `<button type="button" data-mtp-approve class="mtp-btn btn-primary">${approveWords(s)}</button><button type="button" data-mtp-change class="mtp-btn btn-secondary border">Edit</button>
      <button type="button" data-mtp-reject class="mtp-btn text-gray-700 underline" style="padding-left:.25rem;padding-right:.25rem">Don’t keep these minutes</button>`;
  }

  function headHtml(s) {
    const { bot, minutes: m } = s.data; const e = s.event;
    const title = m?.title || e?.title || bot?.title || 'Meeting';
    const day = e?.date ? dayOf(`${e.date}T12:00:00Z`) : '';
    const when = e ? (e.start ? `${day}, ${clock(e.start)}${e.end && e.source !== 'notes' ? ` to ${clock(e.end)}` : ''}` : `${day}, all day`)
      : bot ? `${dayOf(bot.joinAt)}, ${clock(bot.joinAt)}` : m ? `Written up ${dayOf(m.at)}` : '';
    const tag = !m ? '' : m.approvalStatus === 'pending_approval' ? '<span class="mtp-tag wait">Waiting for your approval</span>'
      : m.approvalStatus === 'rejected' ? '<span class="mtp-tag">Not kept</span>' : '<span class="mtp-tag ok">Approved</span>';
    const link = e?.joinUrl || bot?.meetingUrl;
    const over = m || ['ended', 'done'].includes(bot?.status) || (e?.end && e.source !== 'notes' && !open(bot) && new Date(e.end) < new Date());
    return `<div>${tag}<h2 id="mtp-title" class="text-xl font-extrabold text-gray-900 break-words ${tag ? 'mt-2' : ''}">${esc(title)}</h2>
      <p class="text-sm text-gray-600">${esc([when, e?.place].filter(Boolean).join(' · '))}</p>
      ${!over && https(link) ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer" class="mtp-btn btn-primary mt-3">Join call</a>` : ''}</div>`;
  }

  let st = null;

  function paint() {
    const s = st;
    if (!s) return;
    const body = s.el.querySelector('.mtp-body'); const top = body.scrollTop;
    const on = document.activeElement; const key = s.el.contains(on) && [...on.attributes].find((a) => a.name.startsWith('data-mtp-'));
    if (!s.data) body.innerHTML = s.error ? `<p class="text-sm text-red-700" role="alert">${esc(s.error)}</p>` : `<h2 id="mtp-title" class="text-xl font-extrabold text-gray-900">${esc(s.event?.title || 'Meeting')}</h2><p class="text-sm text-gray-600">Loading…</p>`;
    else {
      body.innerHTML = `${headHtml(s)}${s.editing ? '' : notesHtml(s) + clientSelect(s)}${minutesHtml(s)}<p class="text-sm text-red-700" role="alert" data-mtp-error>${esc(s.error)}</p>`;
      s.el.querySelector('.mtp-foot').innerHTML = footHtml(s);
    }
    body.scrollTop = top;
    if (key) s.el.querySelector(`[${key.name}${key.value ? `="${key.value}"` : ''}]`)?.focus({ preventScroll: true });
  }
  /** Only the words change, so nothing typed is lost. */
  const fail = (text) => { if (!st) return; st.error = text; const p = st.el.querySelector('[data-mtp-error]'); if (p) p.textContent = text; else paint(); st.el.querySelector('[data-mtp-error]')?.scrollIntoView({ block: 'nearest' }); };

  async function load() {
    const s = st;
    const q = s.recordId ? `?recordId=${s.recordId}` : s.botId ? `?botId=${s.botId}` : '';
    const data = await call(API + q);
    if (st !== s) return;
    // Someone may be typing: what they have changed here stays.
    const same = s.data?.minutes && data.minutes && s.data.minutes.id === data.minutes.id;
    s.data = data; s.error = '';
    if (data.minutes) s.recordId = data.minutes.id;
    if (!same) {
      s.dropped = new Set(); s.email = false; s.subject = data.minutes?.followup.subject || ''; s.message = data.minutes?.followup.body || '';
      // Chosen before, or else who the name says. Nothing is saved until it is chosen here, or the minutes are approved.
      if (!s.picked) s.clientId = data.chosen ? data.clientId : data.clientId ?? s.event?.clientId ?? named(s.event?.title || data.bot?.title, data.clients);
    }
    paint(); again();
  }
  /** While a call is on, or its minutes are being written. */
  function again() {
    const s = st; if (!s) return;
    clearTimeout(s.timer);
    const b = s.data?.bot;
    if (s.data?.minutes || !b || !(COMING.includes(b.status) || b.status === 'ended' || (b.status === 'done' && b.writeUp === 'writing') || (b.status === 'scheduled' && new Date(b.joinAt).getTime() - Date.now() < 10 * 60_000))) return;
    s.timer = setTimeout(async () => { const was = JSON.stringify(s.data); await load().catch(() => again()); if (st === s && JSON.stringify(s.data) !== was) s.onChange?.(); }, REFRESH_MS);
  }

  /** One thing at a time; the reason shows when it didn't work. */
  async function act(run, button) {
    const s = st;
    if (!s || s.busy) return;
    s.busy = true; s.error = '';
    const text = button?.textContent;
    if (button) { button.disabled = true; if (button.matches('button')) button.textContent = 'One moment…'; }
    try { await run(s); s.busy = false; if (st === s) paint(); } catch (err) {
      s.busy = false;
      if (button) { button.disabled = false; if (button.matches('button')) button.textContent = text; }
      if (st === s) fail(err.message); else window.showToast?.(err.message, { icon: '⚠️' });
    }
  }

  const keepClient = (s) => call(API, { action: 'set_client', clientId: s.clientId, ...(s.data.minutes ? { recordId: s.data.minutes.id } : { botId: s.data.bot.id }) });

  async function takeNotes(s, on) {
    if (!on) {
      if (COMING.includes(s.data.bot.status) && !(await window.confirmModal?.('The Note Taker will leave the call. What it heard so far is still written up.', { title: 'Stop taking notes?', confirmLabel: 'Stop taking notes', cancelLabel: 'Keep it in the call' }))) return;
      await call(BOTS, { action: 'remove', botId: s.data.bot.id });
    } else {
      const e = s.event; const start = new Date(e.start).getTime(); const mins = e.end ? (new Date(e.end).getTime() - Math.max(start, Date.now())) / 60_000 : 60;
      // No name goes with it: this event may be from a connected calendar, whose names are never saved.
      const r = await call(BOTS, {
        action: 'send', assistantId: s.data.noteTaker.id, meetingUrl: e.joinUrl, source: 'link', joinAt: start > Date.now() + 60_000 ? new Date(start).toISOString() : null,
        lengthLimitMinutes: [60, 120, 180, 240].find((m) => m >= mins + 15) || 240, ...(s.data.clients ? { clientId: s.clientId } : {}),
      });
      s.botId = r.bot.id;
      if (r.warning) window.showToast?.(r.warning, { icon: '⚠️' });
    }
    await load(); s.onChange?.();
  }

  async function approve(s) {
    const m = s.data.minutes; const n = kept(s).length;
    if (s.data.clients) await keepClient(s);
    const email = s.email && m.followup.on;
    await call(RECORDS, {
      id: m.id, approvalStatus: 'approved', holdFollowup: !email,
      dataMerge: { tasks: kept(s), ...(email ? { followupEmail: { subject: s.subject, body: s.message } } : {}) },
    }, 'PATCH');
    const c = (s.data.clients || []).find((x) => x.id === s.clientId);
    const where = !s.data.clients || !n ? '' : ` ${n === 1 ? '1 task' : `${n} tasks`} added to ${c ? `${c.name}’s list` : 'your list'}.`;
    window.showToast?.(`Minutes approved.${where}${email ? ' The summary is being emailed.' : ''}`, { icon: '✓' });
    s.onChange?.(); close();
  }

  async function saveEdit(s) {
    const m = s.data.minutes; const f = new FormData(s.el.querySelector('[data-mtp-edit]'));
    const title = String(f.get('title') || '').trim();
    if (!title) throw new Error('Give the meeting a name.');
    const tasks = m.tasks.map((t, i) => ({ ...t, description: String(f.get(`task-${i}`) || '').trim() }));
    const gone = tasks.map((t, i) => (t.description ? -1 : i)).filter((i) => i >= 0);
    await call(RECORDS, { id: m.id, title, dataMerge: { summary: String(f.get('summary') || '').trim(), meetingSummary: String(f.get('summary') || '').trim(), decisionsMade: lines(f.get('decisions')), identifiedRisks: lines(f.get('risks')), tasks: tasks.filter((t) => t.description) } }, 'PATCH');
    // Ticks follow their task when an emptied one goes.
    s.dropped = new Set([...s.dropped].filter((i) => !gone.includes(i)).map((i) => i - gone.filter((g) => g < i).length));
    s.editing = false;
    await load(); s.onChange?.();
  }

  async function reject() {
    const s = st;
    if (!(await window.confirmModal?.('They’re moved to the Note Taker’s archive, and no tasks are added. You can restore them there.', { title: 'Don’t keep these minutes?', confirmLabel: 'Don’t keep them', cancelLabel: 'Go back' }))) return;
    if (st !== s) return;
    await act(async () => { await call(RECORDS, { id: s.data.minutes.id, approvalStatus: 'rejected' }, 'PATCH'); window.showToast?.('Minutes not kept.', { icon: '✓' }); s.onChange?.(); close(); });
  }

  function onClick(e) {
    const hit = (a) => e.target.closest(`[data-mtp-${a}]`);
    if (hit('close')) leave();
    else if (hit('now')) act(async (s) => { const r = await call(BOTS, { action: 'send_now', botId: s.data.bot.id }); s.botId = r.bot.id; if (r.warning) window.showToast?.(r.warning, { icon: '⚠️' }); await load(); s.onChange?.(); }, hit('now'));
    else if (hit('approve')) act(approve, hit('approve'));
    else if (hit('change')) { st.editing = true; paint(); st.el.querySelector('[data-mtp-edit] input')?.focus(); } else if (hit('cancel')) { st.editing = false; paint(); st.el.querySelector('[data-mtp-change]')?.focus(); } else if (hit('save')) act(saveEdit, hit('save'));
    else if (hit('reject')) reject();
  }
  function onInput(e) {
    const t = e.target; const s = st;
    if (t.matches('[data-mtp-subject]')) s.subject = t.value;
    if (t.matches('[data-mtp-message]')) s.message = t.value;
    if (e.type !== 'change') return;
    if (t.matches('[data-mtp-task]')) { const i = Number(t.dataset.mtpTask); if (t.checked) s.dropped.delete(i); else s.dropped.add(i); paint(); }
    if (t.matches('[data-mtp-email]')) { s.email = t.checked; paint(); }
    if (t.matches('[data-mtp-notes]')) { const on = t.checked; act((x) => takeNotes(x, on), t).then(() => { if (st === s) paint(); }); }
    if (t.matches('[data-mtp-client]')) {
      const was = s.clientId;
      s.clientId = Number(t.value) || null; s.picked = true;
      if (!s.data.bot && !s.data.minutes) { paint(); return; }
      act(async () => { try { await keepClient(s); } catch (err) { s.clientId = was; throw err; } s.onChange?.(); });
    }
  }

  async function leave() {
    const s = st;
    if (s?.editing && !(await window.confirmModal?.('Your changes to the minutes haven’t been saved.', { title: 'Leave without saving?', confirmLabel: 'Leave', cancelLabel: 'Keep editing' }))) return;
    if (st === s) close();
  }
  function close() {
    const s = st;
    if (!s) return;
    st = null;
    clearTimeout(s.timer);
    document.removeEventListener('keydown', s.onKey);
    s.el.remove(); s.release();
  }

  function openPanel(o) {
    close();
    if (!document.getElementById('mtp-css')) { const c = document.createElement('style'); c.id = 'mtp-css'; c.textContent = CSS; document.head.appendChild(c); }
    const el = document.createElement('section');
    el.className = 'mtp'; el.tabIndex = -1;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-labelledby', 'mtp-title');
    el.innerHTML = '<div class="mtp-bar"><span class="text-sm font-bold text-gray-700">Meeting</span><button type="button" data-mtp-close aria-label="Close" class="mtp-btn" style="padding:.25rem .5rem;font-size:1.5rem;line-height:1">&times;</button></div><div class="mtp-body"></div><div class="mtp-foot"></div>';
    document.body.appendChild(el);
    const before = document.activeElement;
    st = {
      el, event: o.event || null, botId: o.botId || o.event?.visit?.botId || null, recordId: o.recordId || o.event?.visit?.recordId || null, onChange: o.onChange,
      data: null, error: '', clientId: null, picked: false, dropped: new Set(), email: false, subject: '', message: '', editing: false, busy: false, timer: null,
      release: () => { if (before?.isConnected) before.focus?.(); },
      // A box over the panel takes Escape first.
      onKey: (e) => { if (e.key === 'Escape' && !e.defaultPrevented && ![...document.querySelectorAll('[role=dialog][aria-modal=true]')].some((d) => d.getClientRects().length)) leave(); },
    };
    document.addEventListener('keydown', st.onKey);
    el.addEventListener('click', onClick); el.addEventListener('change', onInput); el.addEventListener('input', onInput);
    el.addEventListener('submit', (e) => { e.preventDefault(); act(saveEdit, el.querySelector('[data-mtp-save]')); });
    paint(); el.focus({ preventScroll: true });
    load().catch((err) => { if (st?.el === el) { st.error = err.message; paint(); } });
  }

  window.MeetingPanel = { open: openPanel, close, _botLine: botLine, _named: named };
})();
