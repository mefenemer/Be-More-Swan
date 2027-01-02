// src/components/calendar-add.js
// "Add" on the menu Calendar: click any day, or the Add button, and choose what to put there.
//   window.CalendarAdd.open({ date: 'YYYY-MM-DD', assistants, post?, onSaved, pick? })   pick: 'task' | 'meeting' goes straight to that form
// Tasks go to the Clients page (netlify/functions/client-work.ts). A meeting goes in the person's own connected Google or
// Outlook calendar, which sends the invitations; the Note Taker is then sent through meeting-bots.ts, as from its own Inbox.
// Tasks and meetings are offered only where the Clients page is on. All server values are escaped.
(function () {
  const API = '/.netlify/functions/client-work';
  const BOTS = '/.netlify/functions/meeting-bots';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BTN = 'px-3 py-2 text-sm font-bold border rounded-lg cursor-pointer';
  const INPUT = 'w-full px-3 py-2.5 rounded-lg border border-gray-300 focus:ring-2 focus:ring-emerald-700 outline-none text-sm bg-white';
  const LABEL = 'block text-xs font-bold text-gray-700';
  const SET_UP = '<a class="underline font-bold" href="/workspace.html?view=assets&tab=bookings">Business Information ▸ Bookings</a>';
  /** The calls the Note Taker can join (meeting-bot.ts botPlatformOf has the last word). */
  const BOT_HOSTS = /^(meet\.google\.com|teams\.(microsoft|live)\.com|([\w-]+\.)*zoom\.us)$/i;
  const ukToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const dayName = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

  async function call(url, body) {
    const r = await fetch(url, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong. Please try again.'), { code: j.code });
    return j;
  }

  function dialog(title, body) {
    const back = document.createElement('div');
    back.className = 'fixed inset-0 bg-gray-900/60 z-50 flex items-center justify-center p-4';
    back.setAttribute('data-cal-add', '');
    back.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-y-auto p-5" style="max-height:90vh" role="dialog" aria-modal="true" aria-labelledby="ca-title">
      <h2 id="ca-title" class="text-lg font-bold text-gray-900 mb-3">${esc(title)}</h2><form class="space-y-3" novalidate>${body}
      <p class="text-sm text-red-700" role="alert" data-ca-error></p>
      <div class="flex justify-end gap-2"><button type="button" data-ca-close class="btn-secondary ${BTN}">Cancel</button><button type="submit" class="btn-primary ${BTN}">Save</button></div></form></div>`;
    document.body.appendChild(back);
    const release = window.holdDialogFocus ? window.holdDialogFocus(back, back.querySelector('input, select')) : () => {};
    const ui = { back, form: back.querySelector('form'), busy: false };
    const onKey = (e) => { if (e.key === 'Escape') ui.close(); };
    ui.close = () => { if (ui.busy) return; document.removeEventListener('keydown', onKey); back.remove(); release(); };
    ui.error = (text) => { back.querySelector('[data-ca-error]').textContent = text; };
    document.addEventListener('keydown', onKey);
    back.querySelector('[data-ca-close]').addEventListener('click', ui.close);
    /** One press at a time; the box stays open, with the reason, when it didn't work. */
    ui.onSave = (run) => ui.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (ui.busy) return;
      const save = ui.form.querySelector('[type=submit]');
      const words = save.textContent;
      ui.error(''); ui.busy = true; save.disabled = true; save.textContent = 'Saving…';
      let after = null;
      try { after = await run(Object.fromEntries(new FormData(ui.form))); } catch (err) { ui.error(err.message); }
      ui.busy = false; save.disabled = false; save.textContent = words;
      if (after) { ui.close(); after(); }
    });
    return ui;
  }

  const field = (label, name, value, extra = '') => `<label class="${LABEL}">${label}<input name="${name}" value="${esc(value)}" class="${INPUT} mt-1 font-normal" ${extra}></label>`;
  const select = (label, name, options, value) => `<label class="${LABEL}">${label}<select name="${name}" class="${INPUT} mt-1 font-normal">${options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  const active = (clients) => clients.filter((c) => c.status === 'active').sort((a, b) => a.name.localeCompare(b.name));

  function addTask(o, work, forClient) {
    const clients = active(work.clients);
    const ui = dialog(forClient && !o.pick ? 'Add a client task' : 'Add a task', `${field('What needs doing', 'title', '', 'maxlength="300"')}
      ${forClient ? `${select('Client', 'clientId', [['', o.pick ? 'No client' : 'Choose a client'], ...clients.map((c) => [c.id, c.name])], '')}<div data-ca-projects></div>` : ''}
      <div class="grid grid-cols-2 gap-3">${field('Due', 'dueDate', o.date, 'type="date"')}${select('Priority', 'priority', [['high', 'High'], ['normal', 'Normal'], ['low', 'Low']], 'normal')}</div>
      <p class="text-xs text-gray-600">It also shows on the Clients page, under Tasks.</p>`);
    if (forClient) {
      ui.form.elements.clientId.addEventListener('change', () => {
        const mine = work.projects.filter((p) => String(p.clientId) === ui.form.elements.clientId.value && p.status !== 'done');
        ui.back.querySelector('[data-ca-projects]').innerHTML = mine.length ? select('Project', 'projectId', [['', 'No project'], ...mine.map((p) => [p.id, p.name])], '') : '';
      });
    }
    ui.onSave(async (v) => {
      if (!v.title.trim()) throw new Error('Say what needs doing.');
      if (forClient && !o.pick && !v.clientId) throw new Error('Choose a client.');
      await call(API, { action: 'save_task', title: v.title, owedBy: 'me', clientId: v.clientId || null, projectId: v.projectId || null, dueDate: v.dueDate || null, priority: v.priority });
      return () => { window.showToast?.('Task added.', { icon: '✓' }); o.onSaved?.(); };
    });
  }

  /** 10 in the morning, or for today the next half hour, which late at night is tomorrow. */
  function firstSlot(date) {
    if (date > ukToday()) return [date, '10:00'];
    const t = new Date(Math.ceil((Date.now() + 60_000) / 1_800_000) * 1_800_000);
    return [t.toLocaleDateString('en-CA', { timeZone: 'Europe/London' }), t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })];
  }
  /** The Note Taker can be booked up to 60 days ahead (meeting-bot.ts). */
  const tooFar = (date) => Date.parse(`${date}T12:00:00Z`) > Date.now() + 59 * 86_400_000;

  /** Which Note Taker could come, and why it can't if it can't. null = nothing to offer. */
  async function noteTaker(assistants) {
    const nt = assistants.find((a) => a.roleKey === 'meeting_note_taker');
    if (!nt) return null;
    const s = await call(`${BOTS}?assistantId=${nt.id}`).catch(() => null);
    if (!s?.available) return null;
    return {
      id: nt.id, zoom: !!s.zoom?.connected, name: nt.name || 'Your Note Taker', cost: window.MeetingBots?._costWords?.(s) || '',
      why: !s.dpaAccepted ? 'An owner or admin needs to accept the updated Data Processing Agreement first.' : !s.termsAccepted ? 'Accept the updated Terms of Service first: reload the page to see them.' : '',
    };
  }

  function needCalendar(state) {
    const text = state === 'private' ? 'Someone else connected this workspace’s calendar, so only they can add meetings to it.'
      : state === 'reconnect' ? `Your calendar needs connecting again under ${SET_UP}.`
      : `A meeting goes in your own Google or Outlook calendar, which sends the invitations. Connect it first under ${SET_UP}.`;
    window.alertModal?.(text, { title: state === 'private' ? 'You can’t add a meeting here' : 'Connect your calendar' });
  }

  async function addMeeting(o, work) {
    const [cal, bot] = await Promise.all([call(`${API}?meeting=1`), noteTaker(o.assistants)]);
    if (cal.state !== 'ok') { needCalendar(cal.state); return; }
    const clients = active(work.clients);
    const [firstDate, firstTime] = firstSlot(o.date);
    // First in the list is what's chosen to begin with, so never a Zoom that still has to be connected.
    const zoom = ['off', 'private'].includes(cal.zoom) ? [] : [['zoom', 'Zoom: the link is made for you']];
    const where = [...(cal.video ? [['video', `${cal.video}: the link is made for you`]] : []), ...(cal.zoom === 'ok' ? zoom : []), ['link', 'Another video link of your own'], ['place', cal.video ? 'In person, or by phone' : 'In person, or by phone, or decide later'], ...(cal.zoom === 'ok' ? [] : zoom)];
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const ui = dialog('Add a meeting', `${clients.length ? select('Client', 'clientId', [['', 'Not about a client'], ...clients.map((c) => [c.id, c.name])], '') : ''}
      ${field('Name of the meeting', 'title', '', 'maxlength="200"')}
      <div class="grid grid-cols-2 gap-3">${field('Date', 'date', firstDate, `type="date" min="${ukToday()}"`)}${field('Starts (UK time)', 'time', firstTime, 'type="time"')}</div>
      ${select('How long', 'minutes', [[15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [90, '1½ hours'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours']], 30)}
      <div class="grid grid-cols-2 gap-3">${select('Repeats', 'repeat', [['', 'Doesn’t repeat'], ['weekdays', 'Every weekday'], ['week', 'Every week'], ['fortnight', 'Every 2 weeks'], ['month', 'Every month']], '')}<div data-ca-until>${field('Until (optional)', 'until', '', 'type="date"')}</div></div>
      <label class="${LABEL}">Invite people<textarea name="guests" rows="2" class="${INPUT} mt-1 font-normal" placeholder="Their email addresses, with commas between them"></textarea></label>
      ${select('Where', 'where', where, where[0][0])}
      <div data-ca-where="zoom"><p class="text-xs text-gray-600" data-ca-zoom></p></div>
      <div data-ca-where="link">${field('Your video link', 'link', '', 'type="url" maxlength="500" placeholder="https://"')}<p class="text-xs text-gray-600 mt-1">${cal.provider === 'google' ? 'A Teams link can only be made for you when a work Outlook calendar is connected.' : cal.video ? 'A Google Meet link can only be made for you when a Google calendar is connected.' : 'Your Outlook account can’t make Teams links: that needs a work or school account.'}</p></div>
      <div data-ca-where="place">${field('Place or phone number (optional)', 'place', '', 'maxlength="200"')}</div>
      <label class="${LABEL}">Message (optional)<textarea name="message" rows="2" maxlength="2000" class="${INPUT} mt-1 font-normal"></textarea></label>
      ${bot ? `<div class="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5"><label class="flex items-start gap-2 text-sm font-bold text-gray-900 cursor-pointer"><input type="checkbox" name="noteTaker" class="mt-1"><span>Invite ${esc(bot.name)}, your Note Taker</span></label>
        <p class="text-xs text-gray-600 mt-1" data-ca-bot></p></div>` : ''}
      <p class="text-xs text-gray-600" data-ca-sends></p>`);
    const f = ui.form.elements;
    const count = () => new Set(f.guests.value.toLowerCase().split(/[\s,;]+/).filter(Boolean)).size;
    /** The words the page put in by itself are replaced when the client changes; words typed are kept. */
    let gaveTitle = ''; let gaveGuest = ''; let zoomLink = null;
    const host = () => { try { return new URL(f.link.value.trim()).hostname; } catch { return ''; } };
    const canJoin = () => !!bot && !bot.why && !tooFar(f.date.value) && (f.where.value === 'video' || (f.where.value === 'zoom' && cal.zoom === 'ok') || (f.where.value === 'link' && BOT_HOSTS.test(host()) && (bot.zoom || !/zoom\.us$/i.test(host()))));
    /** Zoom's own sign-in opens in another tab, so nothing typed here is lost; coming back looks again. */
    const zoomWords = () => (cal.zoom === 'ok' ? 'The link is made on your own Zoom account.'
      : `${cal.zoom === 'reconnect' ? 'Connect Zoom again, so it can make links for you.' : 'Connect your Zoom account once.'} <a class="underline font-bold" href="/api/oauth/zoom/connect?returnTo=calendar" target="_blank" rel="noopener">Connect Zoom</a>, then come back to this tab.`);
    const onFocus = async () => {
      if (!ui.back.isConnected) { window.removeEventListener('focus', onFocus); return; }
      if (cal.zoom === 'ok' || f.where.value !== 'zoom') return;
      const now = await call(`${API}?meeting=1`).catch(() => null);
      if (now?.zoom) { cal.zoom = now.zoom; if (bot && now.zoom === 'ok') bot.zoom = true; sync(); }
    };
    window.addEventListener('focus', onFocus);
    const sync = () => {
      ui.back.querySelectorAll('[data-ca-where]').forEach((d) => { d.style.display = d.dataset.caWhere === f.where.value ? '' : 'none'; });
      ui.back.querySelector('[data-ca-until]').style.display = f.repeat.value ? '' : 'none';
      f.until.min = f.date.value;
      ui.back.querySelector('[data-ca-zoom]').innerHTML = zoomWords();
      if (bot) {
        const ok = canJoin();
        f.noteTaker.disabled = !ok; if (!ok) f.noteTaker.checked = false;
        ui.back.querySelector('[data-ca-bot]').textContent = bot.why || (ok ? `It joins the call, records it and writes the minutes for you to approve. The invitation tells your guests.${f.repeat.value ? ' For a repeating meeting it’s booked for the next 60 days, up to the first 10 calls.' : ''}${f.where.value === 'zoom' || /zoom\.us$/i.test(host()) ? ' Zoom lets it in only while you’re in the call.' : ''} ${bot.cost}`
          : tooFar(f.date.value) ? 'It can be booked up to 60 days ahead, so choose an earlier date to invite it.'
          : f.where.value === 'zoom' || (f.where.value === 'link' && /zoom\.us$/i.test(host())) ? 'Connect Zoom first, so it can join.'
          : 'It can join a Google Meet, Teams or Zoom call, so choose a video call to invite it.');
      }
      const n = count();
      ui.form.querySelector('[type=submit]').textContent = n ? 'Send invitations' : 'Add meeting';
      const book = cal.provider === 'google' ? 'Google' : 'Outlook';
      ui.back.querySelector('[data-ca-sends]').textContent = n ? `This adds it to your ${book} calendar, and ${book} emails the invitation to ${n === 1 ? '1 person' : `${n} people`}.` : `This adds it to your ${book} calendar.`;
    };
    f.clientId?.addEventListener('change', () => {
      const c = clients.find((x) => String(x.id) === f.clientId.value);
      if (f.title.value === gaveTitle) { gaveTitle = c ? `Meeting with ${c.name}` : ''; f.title.value = gaveTitle; }
      if (f.guests.value.trim() === gaveGuest) { gaveGuest = c?.email || ''; f.guests.value = gaveGuest; }
      sync();
    });
    ui.form.addEventListener('input', sync); ui.form.addEventListener('change', sync); sync();

    ui.onSave(async (v) => {
      const wantsBot = !!bot && f.noteTaker.checked && canJoin();
      const body = { key, title: v.title, date: v.date, time: v.time, minutes: Number(v.minutes), repeat: v.repeat || null, until: v.repeat ? v.until || null : null, guests: v.guests, where: v.where, link: v.link, place: v.place, message: v.message, noteTaker: wantsBot };
      if (v.where === 'zoom') {
        if (cal.zoom !== 'ok') throw new Error('Connect Zoom first, or choose another way to meet.');
        // Kept, so pressing again after a problem uses the same Zoom meeting.
        const about = JSON.stringify([v.title, v.date, v.time, v.minutes, v.repeat]);
        if (zoomLink?.about !== about) {
          try { zoomLink = { about, url: (await call(API, { ...body, action: 'create_zoom_link' })).joinUrl }; } catch (err) { if (/Connect Zoom again/.test(err.message)) { cal.zoom = 'reconnect'; sync(); } throw err; }
        }
        body.where = 'link'; body.link = zoomLink.url;
      }
      const made = await call(API, { ...body, action: 'create_meeting' });
      // The meeting is made and its invitations have gone: from here nothing may look as if it failed.
      let trouble = made.warning || '';
      if (wantsBot) {
        try {
          if (!made.joinUrl) throw new Error('there was no video link to give it yet');
          const limit = [60, 120, 180, 240].find((m) => m >= Number(v.minutes) + 15) || 240;
          const send = (joinAt) => call(BOTS, { action: 'send', assistantId: bot.id, meetingUrl: made.joinUrl, title: v.title, joinAt, lengthLimitMinutes: limit, source: 'link', ...(clients.length ? { clientId: v.clientId || null } : {}) });
          // The first by itself: whatever stops it would stop the others too.
          await send(made.starts[0]);
          const rest = await Promise.allSettled(made.starts.slice(1).map(send));
          const missed = rest.filter((r) => r.status === 'rejected');
          if (missed.length) trouble = `${trouble ? `${trouble} ` : ''}${bot.name} is booked for ${made.starts.length - missed.length} of the first ${made.starts.length} calls: ${missed[0].reason.message} Use “Send to a call” in its Inbox for the others.`;
        } catch (err) { trouble = `${trouble ? `${trouble} ` : ''}${bot.name} couldn’t be booked: ${err.message} Use “Send to a call” in its Inbox to try again.`; }
      }
      return () => {
        o.onSaved?.();
        const said = made.guests ? `Meeting added, and ${made.guests === 1 ? '1 person' : `${made.guests} people`} invited.` : 'Meeting added.';
        if (trouble) window.alertModal?.(esc(`${said} ${trouble}`), { title: 'Meeting added' });
        else window.showToast?.(wantsBot ? `${said} ${bot.name} will join at ${v.time}.` : said, { icon: '✓' });
      };
    });
  }

  async function askAssistant(o) {
    const pick = await window.choiceModal('It opens in chat with the date filled in. Say what you need, then send it.', o.assistants.map((a) => ({ value: a.id, label: esc(a.name || 'Assistant'), description: esc(a.role || '') })), { title: 'Which assistant?' });
    if (pick) window.openAssistantChat?.({ assistantId: pick, draft: `For ${dayName(o.date)}: ` });
  }

  /** The Clients page's lists, or null where it is off or can't be changed by this person. */
  const loadWork = () => call(API).then((w) => (w.canEdit ? w : null)).catch((err) => { if (err.code === 'off') return null; throw err; });
  let opening = false;

  async function open(o) {
    if (opening) return;
    opening = true;
    let work = null; let failed = '';
    try { work = await loadWork(); } catch { failed = 'Tasks and meetings couldn’t be loaded just now. Try again in a minute.'; }
    opening = false;
    if (o.pick) {
      if (!work) { window.alertModal?.(failed || 'You can’t add to this workspace.'); return; }
      try {
        if (o.pick === 'task') addTask(o, work, active(work.clients).length > 0); else await addMeeting(o, work);
      } catch (err) { window.alertModal?.(esc(err.message)); }
      return;
    }
    const past = o.date < ukToday();
    const options = [
      ...(work ? [{ value: 'task', label: 'My own task', description: 'Something for you to do' }] : []),
      ...(work && active(work.clients).length ? [{ value: 'client', label: 'A client task', description: 'For one of your clients or their projects' }] : []),
      ...(work && !past ? [{ value: 'meeting', label: 'A meeting', description: 'Invite people, and your Note Taker' }] : []),
      ...(o.post && !past ? [{ value: 'post', label: 'A post', description: 'Draft a post for this day' }] : []),
      ...(o.assistants.length ? [{ value: 'assistant', label: 'Something from an assistant', description: 'Choose who, and say what you need' }] : []),
    ];
    if (!options.length) { window.alertModal?.(failed || 'There’s nothing you can add here yet.'); return; }
    const pick = await window.choiceModal(failed || (past && work ? 'This day has passed, so a meeting can’t be added to it.' : ''), options, { title: `Add to ${esc(dayName(o.date))}` });
    try {
      if (pick === 'task') addTask(o, work, false);
      else if (pick === 'client') addTask(o, work, true);
      else if (pick === 'meeting') await addMeeting(o, work);
      else if (pick === 'post') o.post(o.date);
      else if (pick === 'assistant') await askAssistant(o);
    } catch (err) { window.alertModal?.(esc(err.message)); }
  }

  window.CalendarAdd = { open };
})();
