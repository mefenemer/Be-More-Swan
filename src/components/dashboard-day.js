// src/components/dashboard-day.js
// The person's own day on the Dashboard: meetings and tasks for today or this week, for a client or not (owner, 2027-01-02:
// the Dashboard is the day, the Clients page is only client work).
//   window.DashboardDay.mount(host, { onDay, onChange })
// `onDay(day)` gets the emails that need them, for the "Needs you" box; `onChange()` runs after minutes change in a meeting.
// Reads netlify/functions/client-work.ts (?day=1, and ?calendar=1 on its own because it waits on Google or Microsoft). Stays
// hidden where the Clients page is off. Event names are shown here and never sent or saved. All server values are escaped.
(function () {
  const API = '/.netlify/functions/client-work';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ukToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const SET_UP = '<a class="dd-link" href="/workspace.html?view=assets&tab=bookings">Business Information ▸ Bookings</a>';
  const NOTE = {
    none: `Connect your Google or Outlook calendar on ${SET_UP} to see your meetings here.`,
    busy: `Only busy times can be read from a pasted calendar address. Connect Google or Outlook on ${SET_UP} to see event names.`,
    private: 'Only the person who connected the calendar sees its event names.',
    reconnect: `Your calendar needs connecting again on ${SET_UP}.`,
    error: 'Your calendar couldn’t be read just now, so its events are missing. Try again in a few minutes.',
    failed: 'Your calendar couldn’t be read just now. Try again in a few minutes.',
  };
  const CSS = `
    .dd{margin-bottom:2rem;container-type:inline-size}
    .dd-top,.dd-head{display:flex;align-items:center;justify-content:space-between;gap:.75rem;flex-wrap:wrap}
    .dd-top{margin-bottom:.75rem}
    .dd-top h2{font-size:1.125rem;font-weight:800;color:#111827}
    .dd-grid{display:grid;gap:1rem;grid-template-columns:minmax(0,1fr)}
    @container (min-width:720px){.dd-grid{grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start}}
    .dd-card{background:#fff;border:1px solid #e5e7eb;border-radius:.75rem;padding:1rem 1.25rem;min-width:0}
    .dd-card h3{font-size:1rem;font-weight:700;color:#111827}
    .dd-card h4{font-size:.75rem;font-weight:700;color:#374151;margin-top:.75rem}
    .dd-row{display:flex;align-items:center;gap:.75rem;padding:.5rem 0;border-top:1px solid #f3f4f6}
    .dd-head+.dd-list>.dd-row:first-child,.dd-card h4+.dd-row{border-top:0}
    .dd-main{flex:1 1 auto;min-width:0}
    .dd-title{font-size:.875rem;font-weight:600;color:#111827;text-align:left;cursor:pointer;overflow-wrap:anywhere}
    .dd-title:hover{text-decoration:underline}
    .dd-meta,.dd-empty{font-size:.75rem;color:#5c564b}
    .dd-empty{font-size:.875rem;padding:.5rem 0}
    .dd-late,.dd-card h4.dd-late{color:#b91c1c}
    .dd-done .dd-title{text-decoration:line-through;color:#6b7280}
    .dd-link{text-decoration:underline;color:#a80054}
    .dd-check{width:1.25rem;height:1.25rem;accent-color:#d6006b;flex:none;cursor:pointer}
    .dd-btn{padding:.375rem .75rem;min-height:36px;font-size:.75rem;font-weight:700;border-radius:.5rem;border-width:1px;flex:none;display:inline-flex;align-items:center;cursor:pointer}
    .dd-btn[aria-pressed="true"]{background:#1f1e1b;color:#fff;border-color:#1f1e1b}
    @media (pointer:coarse){.dd-btn{min-height:44px}}`;
  /** Today or this week, kept while the app is open. */
  let wide = false;

  const ended = (e) => !!e.end && Date.parse(e.end) < Date.now();
  /** What the Note Taker has to say about a meeting, in a few words. Pure. */
  function notesLine(e) {
    const v = e.visit;
    if (v?.waiting) return 'Minutes ready to approve';
    if (v?.recordId) return 'Minutes approved';
    if (v?.status === 'in_call') return 'Taking notes';
    if (v?.status === 'ended') return 'Writing the minutes';
    return e.noteTaker && !ended(e) ? 'Note Taker is joining' : '';
  }
  /** The client chosen for it, or the one named in it. "No client" only where that was chosen. Pure. */
  function clientLine(e, clients) {
    if (e.clientId === null) return 'No client';
    const id = e.clientId !== undefined ? e.clientId : e.source === 'busy' ? null : window.MeetingPanel?._named?.(e.title, clients);
    return (clients.find((c) => c.id === id) || {}).name || '';
  }

  function mount(host, { onDay, onChange } = {}) {
    let data = null; let cal = null; let shown = [];
    const here = () => host.isConnected;

    const taskRow = (t) => {
      const late = t.dueDate < data.tasks.date;
      const meta = [esc(t.client || 'No client'), t.project ? esc(t.project) : '', `<span class="${late ? 'dd-late' : ''}">${late ? `Was due ${day(t.dueDate)}` : t.dueDate === data.tasks.date ? 'Due today' : `Due ${day(t.dueDate)}`}</span>`,
        t.priority === 'high' ? 'High priority' : '', t.fromMeeting ? 'From a meeting' : ''].filter(Boolean).join(' · ');
      return `<div class="dd-row ${t.done ? 'dd-done' : ''}"><input type="checkbox" class="dd-check" data-dd-done="${Number(t.id)}" aria-label="${esc(`Done: ${t.title}`)}" ${t.done ? 'checked' : ''} ${data.canEdit ? '' : 'disabled'}>
        <div class="dd-main"><button type="button" class="dd-title" data-dd-task="${Number(t.id)}">${esc(t.title)}</button><p class="dd-meta">${meta}</p></div></div>`;
    };
    const meetingRow = (e) => {
      const when = [e.date === data.tasks.date ? '' : day(e.date), !e.start ? 'All day' : e.source === 'notes' || !e.end ? clock(e.start) : `${clock(e.start)} to ${clock(e.end)}`].filter(Boolean).join(', ');
      const join = /^https:\/\//i.test(e.joinUrl || '') && !ended(e) ? `<a class="btn-secondary dd-btn" href="${esc(e.joinUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(`Join: ${e.title}`)}">Join</a>` : '';
      const i = shown.push(e) - 1;
      return `<div class="dd-row"><div class="dd-main"><button type="button" class="dd-title" data-dd-event="${i}">${esc(e.title)}</button><p class="dd-meta">${esc([when, clientLine(e, data.clients), notesLine(e)].filter(Boolean).join(' · '))}</p></div>${join}</div>`;
    };
    const group = (label, rows, draw, late) => (rows.length ? `<h4 class="${late ? 'dd-late' : ''}">${label} (${rows.length})</h4>${rows.map(draw).join('')}` : '');

    function meetings() {
      if (!cal) return '<p class="dd-empty">Loading…</p>';
      const today = cal.today || []; const week = cal.week || [];
      const rows = wide ? group('Today', today, meetingRow) + group('Next 7 days', week, meetingRow) : today.map(meetingRow).join('');
      const note = NOTE[cal.state];
      return (rows || (note ? '' : `<p class="dd-empty">${wide ? 'No meetings in the next 7 days.' : 'No meetings today.'}</p>`)) + (note ? `<p class="dd-empty">${note}</p>` : '');
    }
    function tasks() {
      const t = data.tasks;
      const rows = group('Overdue', t.overdue, taskRow, true) + (wide || t.overdue.length ? group('Today', t.today, taskRow) : t.today.map(taskRow).join('')) + (wide ? group('Next 7 days', t.week, taskRow) : '');
      const later = !wide && t.week.length ? `${t.week.length} more due this week.` : '';
      const undated = t.undated ? `${t.undated} with no date, on the Clients page under Tasks.` : '';
      return (rows || `<p class="dd-empty">${wide ? 'Nothing due in the next 7 days.' : 'Nothing due today.'}</p>`) + (later || undated ? `<p class="dd-meta" style="margin-top:.5rem">${[later, undated].filter(Boolean).join(' ')}</p>` : '');
    }
    function draw() {
      if (!here() || !data) return;
      shown = [];
      const held = document.activeElement?.closest?.('[data-dd-range]')?.dataset.ddRange;
      const add = (what, label) => (data.canEdit ? `<button type="button" class="btn-secondary dd-btn" data-dd-add="${what}">${label}</button>` : '');
      host.innerHTML = `<style>${CSS}</style><div class="dd"><div class="dd-top"><h2>${wide ? 'Your week' : 'Your day'}</h2><div class="flex gap-2" role="group" aria-label="Show">${
        [['day', 'Today', !wide], ['week', 'This week', wide]].map(([v, l, on]) => `<button type="button" class="btn-secondary dd-btn" data-dd-range="${v}" aria-pressed="${on}">${l}</button>`).join('')}</div></div>
        <div class="dd-grid"><section class="dd-card" aria-label="Meetings"><div class="dd-head"><h3>Meetings</h3>${add('meeting', 'Add meeting')}</div><div class="dd-list" aria-live="polite">${meetings()}</div></section>
        <section class="dd-card" aria-label="Tasks"><div class="dd-head"><h3>Tasks</h3>${add('task', 'Add task')}</div><div class="dd-list">${tasks()}</div></section></div></div>`;
      host.style.display = '';
      if (held) host.querySelector(`[data-dd-range="${held}"]`)?.focus();
    }

    async function loadCalendar() {
      try {
        const r = await fetch(`${API}?calendar=1`, { credentials: 'same-origin' });
        if (!r.ok) throw new Error();
        cal = await r.json();
      } catch { cal = { state: 'failed' }; }
      draw();
    }
    async function loadDay() {
      try {
        const r = await fetch(`${API}?day=1`, { credentials: 'same-origin' });
        const j = r.ok ? await r.json() : null;
        if (!Array.isArray(j?.tasks?.overdue)) return false; // off here, or a server older than this page for a moment in a deploy, which answers with the whole Clients page
        data = j;
      } catch { return false; }
      draw();
      if (here()) onDay?.(data);
      return true;
    }

    async function setDone(box) {
      const id = Number(box.dataset.ddDone); const done = box.checked;
      const t = [...data.tasks.overdue, ...data.tasks.today, ...data.tasks.week].find((x) => x.id === id);
      box.disabled = true;
      try {
        const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'task_done', id, done }) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'That didn’t save. Please try again.');
        t.done = done; window._calForget?.(); // crossed out, not removed, so a slip can be undone
      } catch (err) { box.checked = !done; window.alertModal?.(esc(err.message)); }
      box.disabled = false;
      box.closest('.dd-row')?.classList.toggle('dd-done', !!t.done);
    }

    host.onclick = (e) => {
      const el = e.target.closest('[data-dd-range],[data-dd-event],[data-dd-task],[data-dd-add]');
      if (!el) return;
      const d = el.dataset;
      if (d.ddRange) { wide = d.ddRange === 'week'; draw(); }
      else if (d.ddEvent) window.MeetingPanel?.open({ event: shown[Number(d.ddEvent)], onChange: () => { window._calForget?.(); loadCalendar(); loadDay(); onChange?.(); } });
      else if (d.ddTask) { window._clientsInitial = { kind: 'task', id: Number(d.ddTask) }; window.loadView?.('clients'); }
      else if (d.ddAdd) addNew(d.ddAdd);
    };
    host.onchange = (e) => { if (e.target.matches('[data-dd-done]')) setDone(e.target); };
    async function addNew(pick) {
      let assistants = [];
      if (pick === 'meeting') {
        try {
          const r = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants'));
          assistants = ((await r.json()).assistants || []).filter((a) => a.lifecycleStatus !== 'archived');
        } catch { /* the meeting can be added without the Note Taker */ }
      }
      window.CalendarAdd?.open({ date: ukToday(), assistants, pick, onSaved: () => { window._calForget?.(); loadCalendar(); loadDay(); } });
    }

    loadDay().then((on) => { if (on) loadCalendar(); });
  }

  window.DashboardDay = { mount, _notesLine: notesLine, _clientLine: clientLine };
})();
