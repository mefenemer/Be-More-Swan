/**
 * src/components/assistant-engage.js
 * Engage tab — the Social Media assistant's "posts worth commenting on" (registry `engageTab`,
 * docs/engage-tab-plan.md).
 *
 * Other people's public LinkedIn posts in this business's niche, and from accounts it watches, found by a
 * daily scan, each with a comment drafted in the brand's voice and steered by the assistant's SMART goals.
 * The person posts the comment themselves: "Copy comment & open post" puts it on the clipboard and opens
 * the post, and "Mark commented" files it. NOTHING here comments, likes or posts anywhere — see
 * src/config/engage.ts for why that is the design. Above the list, the weekly report: followers, the
 * week's posts, comments made and the goals Engage serves.
 *
 * Since 2026-12-21 this is the "Join conversations" section of the Engagement tab (assistant-engagement.js),
 * beside Replies (comments + messages). The weekly report renders above both sections, into
 * #engage-report-host.
 *
 * Behind the `engage_tab` feature flag: the endpoint answers 404 { code: 'off' } and the section (and the
 * report) are hidden; the Engagement tab is then Replies alone.
 *
 * Backed by netlify/functions/engage.ts. Vanilla IIFE assigning window.AssistantEngage. Handlers are bound
 * ONCE to `document` and scoped to the host, never from render(). Every server value is escaped: post
 * titles and summaries are strangers' words from the public web.
 */
(function () {
  const API = '/.netlify/functions/engage';
  /** Re-read while a scan is running — it takes a minute or two. */
  const POLL_MS = 6000;

  const state = {
    assistantId: null,
    assistantName: '',
    /** Notes from the last "Suggest for me" (what couldn't be filled). */
    suggestNotes: [],
    suggestions: [],
    counts: { new: 0, commented: 0, dismissed: 0 },
    watch: null,
    report: null,
    limits: { maxTopics: 5, maxAccounts: 10, maxPlaces: 10, minDailyLimit: 1, maxDailyLimit: 20 },
    filter: 'new',
    loaded: false,
    off: false,
    notSetUp: false,
    error: null,
    // id → the text in its comment box, while it differs from what is saved.
    edits: {},
    // id (or 'watch' / 'scan') of the control waiting on the server.
    busy: null,
    // The "What to look for" form while it is being edited, so a re-render keeps what was typed.
    watchDraft: null,
    // The "Found a post yourself?" form.
    paste: { url: '', text: '', author: '' },
    pollTimer: null,
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const host = () => document.getElementById('engage-host');
  const reportHost = () => document.getElementById('engage-report-host');
  const toastOk = (m) => window.showToast?.(m, { icon: '✅' });
  const toastErr = (m) => window.showToast?.(m, { icon: '⚠️' });
  const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-GB'));
  const signed = (n) => (n == null ? '' : n > 0 ? `+${num(n)}` : n < 0 ? `−${num(Math.abs(n))}` : '±0');

  async function call(action, extra) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action, assistantId: state.assistantId, ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `That didn’t work (HTTP ${res.status}).`), { code: data.code, status: res.status });
    return data;
  }

  const PLATFORM_NAMES = { linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook' };

  async function load() {
    if (!state.assistantId) return;
    try {
      const data = await call('list');
      state.suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
      state.counts = data.counts || state.counts;
      state.watch = data.watch || null;
      state.report = data.report || null;
      state.limits = data.limits || state.limits;
      state.off = false;
      state.notSetUp = false;
      state.error = null;
    } catch (err) {
      state.off = err.code === 'off';
      state.notSetUp = err.code === 'not_set_up';
      state.error = state.off || state.notSetUp ? null : err.message;
    } finally {
      state.loaded = true;
    }
    setBadge();
    schedulePoll();
    render();
  }

  // The tab badge is the Engagement tab's: it adds these to the comments and messages waiting.
  function setBadge() { window.AssistantEngagement?.update?.(); }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (state.watch && state.watch.scanning) state.pollTimer = setTimeout(load, POLL_MS);
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  function when(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function dateOnly(ymd) {
    if (!ymd) return '';
    return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  const STATUS_CHIP = {
    on_track: ['On track', 'bg-emerald-100 text-emerald-800'],
    at_risk: ['At risk', 'bg-amber-100 text-amber-800'],
    off_track: ['Off track', 'bg-red-100 text-red-800'],
    pending: ['Waiting for data', 'bg-gray-100 text-gray-700'],
    data_disconnected: ['Data disconnected', 'bg-gray-100 text-gray-700'],
    awaiting_update: ['Waiting for an update', 'bg-gray-100 text-gray-700'],
  };

  function reportHtml() {
    const r = state.report;
    if (!r) return '';
    const followers = r.followers.length ? r.followers.map((f) => `
          <li class="flex items-baseline justify-between gap-3 py-1">
            <span class="text-sm text-gray-800">${esc(f.label)}</span>
            <span class="text-sm"><span class="font-bold text-gray-900">${esc(num(f.now))}</span>
              ${f.change == null ? '<span class="text-xs text-gray-500 ml-1">baseline</span>' : `<span class="text-xs font-bold ml-1 ${f.change > 0 ? 'text-emerald-700' : f.change < 0 ? 'text-red-700' : 'text-gray-500'}">${esc(signed(f.change))}</span>`}</span>
          </li>`).join('') : '<li class="text-sm text-gray-600 py-1">No follower figures yet. Connect your accounts, or type your LinkedIn figure on the Overview tab.</li>';
    const posts = r.posts.length ? r.posts.map((p) => `
          <li class="py-1 text-sm text-gray-800">
            <span class="font-bold">${esc(p.label)}</span>: ${esc(p.posts)} post${p.posts === 1 ? '' : 's'}
            · reach ${esc(num(p.reach))}${p.reachChange != null ? ` <span class="text-xs text-gray-500">(${esc(signed(p.reachChange))})</span>` : ''}
            · interactions ${esc(num(p.interactions))}${p.interactionsChange != null ? ` <span class="text-xs text-gray-500">(${esc(signed(p.interactionsChange))})</span>` : ''}
          </li>`).join('') : '<li class="text-sm text-gray-600 py-1">No post figures for this week yet.</li>';
    const goals = r.goals.length ? r.goals.map((g) => {
      const [label, cls] = STATUS_CHIP[g.status] || STATUS_CHIP.pending;
      return `
          <li class="flex flex-wrap items-center justify-between gap-2 py-1">
            <span class="text-sm text-gray-800">${esc(g.title || g.label)}${g.title ? ` <span class="text-xs text-gray-500">· ${esc(g.label)}</span>` : ''}</span>
            <span class="flex items-center gap-2 text-xs">
              <span class="text-gray-600">${esc(num(g.latestValue))} of ${esc(num(g.targetValue))}${g.targetDate ? ` by ${esc(dateOnly(g.targetDate))}` : ''}</span>
              <span class="px-2 py-0.5 rounded-full font-bold ${cls}">${esc(label)}</span>
            </span>
          </li>`;
    }).join('') : '<li class="text-sm text-gray-600 py-1">No follower, reach or engagement goals yet. Set one on the Results tab and Engage will work toward it.</li>';
    const byPlatform = Object.entries(r.comments.byPlatform || {}).map(([p, n]) => `${esc(n)} on ${esc(PLATFORM_NAMES[p] || p)}`).join(', ');
    return `
      <section class="bg-white border border-gray-200 rounded-xl p-5 shadow-sm" aria-labelledby="engage-report-heading">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="engage-report-heading" class="text-base font-bold text-gray-900">This week</h3>
          <p class="text-xs text-gray-500">${esc(dateOnly(r.periodStart))} – ${esc(dateOnly(r.periodEnd))}</p>
        </div>
        <div class="grid gap-4 mt-3 md:grid-cols-3">
          <div>
            <p class="text-xs font-bold text-gray-700">Followers</p>
            <ul>${followers}</ul>
          </div>
          <div>
            <p class="text-xs font-bold text-gray-700">Comments you made</p>
            <p class="text-2xl font-black text-gray-900 mt-1">${esc(r.comments.total)}</p>
            <p class="text-xs text-gray-600">${byPlatform ? `${byPlatform} · ` : ''}${esc(r.comments.lastWeek)} the week before</p>
          </div>
          <div>
            <p class="text-xs font-bold text-gray-700">Your posts</p>
            <ul>${posts}</ul>
          </div>
        </div>
        <p class="text-xs font-bold text-gray-700 mt-4">Goals Engage works toward</p>
        <ul class="divide-y divide-gray-100">${goals}</ul>
        <p class="text-sm text-gray-800 mt-3"><span class="font-bold">Next:</span> ${esc(r.suggestion)}</p>
        <p class="text-xs text-gray-500 mt-1">The platforms don’t say which comment brought which follower, so these sit side by side rather than claiming cause and effect.</p>
      </section>`;
  }

  function lastScanLine(w) {
    if (w.scanning) return '<span class="font-bold text-gray-900">Looking now…</span> new posts appear here in a minute or two.';
    const ls = w.lastScan || {};
    if (ls.error) return `<span class="text-amber-800">${esc(ls.error)}</span>`;
    if (!w.lastScannedAt) return (w.topics.length || w.accounts.length) ? 'Not looked yet — press “Find posts now”, or the morning scan picks it up tomorrow.' : 'Add a topic or an account to start.';
    const parts = [];
    if (ls.found != null) parts.push(`${ls.found} post${ls.found === 1 ? '' : 's'} found`);
    if (ls.kept != null) parts.push(`${ls.kept} worth a comment`);
    if (ls.goal) parts.push(`leaning toward ${ls.goal}`);
    const ig = Array.isArray(ls.instagram) && ls.instagram.length
      ? ` <span class="text-amber-800">Instagram: ${esc(ls.instagram.join(' '))}</span>` : '';
    return `Last looked ${esc(when(w.lastScannedAt))}${parts.length ? ` — ${esc(parts.join(', '))}` : ''}.${ig}`;
  }

  function placesHtml(w) {
    if (!w.places || !w.places.length) return '';
    return `
          <ul class="mt-2 space-y-1">${w.places.map((p) => `
            <li class="text-sm"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="text-blue-700 hover:underline break-all">Open ${esc(p.label)}</a></li>`).join('')}
          </ul>`;
  }

  function pasteHtml() {
    const p = state.paste;
    const busy = state.busy === 'paste';
    return `
      <section class="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
        <h3 class="text-base font-bold text-gray-900">Found a post yourself?</h3>
        <p class="text-sm text-gray-600 mt-1">Paste its address and words from LinkedIn, Instagram or Facebook (a group post, say), and you’ll get a drafted comment card like the others.</p>
        <div class="grid gap-3 mt-3 md:grid-cols-2">
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-paste-url">Post address</label>
            <input id="eng-paste-url" data-eng-paste-url type="url" value="${esc(p.url)}" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="https://www.facebook.com/groups/…/posts/…">
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-paste-author">Who posted it (optional)</label>
            <input id="eng-paste-author" data-eng-paste-author type="text" value="${esc(p.author)}" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="Jane Doe">
          </div>
        </div>
        <label class="block text-xs font-bold text-gray-700 mt-3" for="eng-paste-text">The post’s words</label>
        <textarea id="eng-paste-text" data-eng-paste-text rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="Copy the post’s text and paste it here.">${esc(p.text)}</textarea>
        <div class="flex flex-wrap items-center gap-3 mt-3">
          <button type="button" data-eng-paste class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${busy || !p.url.trim() || p.text.trim().length < 20 ? 'disabled' : ''}>${busy ? 'Drafting…' : 'Draft a comment'}</button>
          <p class="text-xs text-gray-600">Each draft costs one helper task.</p>
        </div>
      </section>`;
  }

  function watchHtml() {
    const w = state.watch || { topics: [], accounts: [], places: [], dailyLimit: 8, enabled: true, scanning: false };
    const d = state.watchDraft || {
      topics: w.topics.join('\n'),
      accounts: w.accounts.filter((a) => a.startsWith('linkedin:')).map((a) => a.replace(/^linkedin:/, '')).join('\n'),
      instagramAccounts: w.accounts.filter((a) => a.startsWith('instagram:')).map((a) => '@' + a.replace(/^instagram:/, '')).join('\n'),
      places: (w.places || []).map((p) => p.url).join('\n'),
      dailyLimit: w.dailyLimit, enabled: w.enabled,
    };
    const L = state.limits;
    const nothing = emptyWatch(d);
    return `
      <section class="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <h3 class="text-base font-bold text-gray-900">What to look for</h3>
            <p class="text-sm text-gray-600 mt-1">LinkedIn and Instagram posts from the last week. Topics are what your audience posts about; accounts are people or brands your ideal followers already follow.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-eng-suggest class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${state.busy === 'suggest' ? 'disabled' : ''} title="Fill these boxes from what ${esc(state.assistantName || 'your assistant')} knows about your business. Nothing is saved until you press Save.">${state.busy === 'suggest' ? 'Suggesting…' : 'Suggest for me'}</button>
            <button type="button" data-eng-scan class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${w.scanning || state.busy === 'scan' || nothing ? 'disabled' : ''}>${w.scanning ? 'Looking…' : 'Find posts now'}</button>
          </div>
        </div>
        ${state.openWatchOnce ? '<span hidden data-fold-open></span>' : ''}
        ${state.suggestNotes.length ? `<div class="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">${state.suggestNotes.map((n) => `<p>${esc(n)}</p>`).join('')}</div>` : ''}
        <div class="grid gap-4 mt-4 md:grid-cols-2">
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-topics">Topics (up to ${esc(L.maxTopics)}, one per line)</label>
            <textarea id="eng-topics" data-eng-topics rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="small business marketing&#10;hiring your first employee">${esc(d.topics)}</textarea>
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-accounts">LinkedIn accounts to watch (up to ${esc(L.maxAccounts)}, one per line)</label>
            <textarea id="eng-accounts" data-eng-accounts rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="linkedin.com/in/jane-doe&#10;linkedin.com/company/acme">${esc(d.accounts)}</textarea>
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-ig">Instagram accounts to watch (up to ${esc(L.maxAccounts)}, one per line)</label>
            <textarea id="eng-ig" data-eng-ig rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="@acme&#10;instagram.com/another.brand">${esc(d.instagramAccounts)}</textarea>
            <p class="text-xs text-gray-500 mt-1">Business and creator accounts only, read through your connected Instagram account.</p>
          </div>
          <div>
            <label class="block text-xs font-bold text-gray-700" for="eng-places">Facebook groups and Pages (up to ${esc(L.maxPlaces || 10)}, one per line)</label>
            <textarea id="eng-places" data-eng-places rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="facebook.com/groups/smallbusinessuk&#10;facebook.com/SomePage">${esc(d.places)}</textarea>
            <p class="text-xs text-gray-500 mt-1">Facebook doesn’t let apps read groups, so these are quick links. Open one, find a post, and paste it below for a drafted comment.</p>
            ${placesHtml(w)}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-4 mt-3">
          <label class="inline-flex items-center gap-2 text-sm text-gray-800">
            Up to
            <input type="number" data-eng-limit min="${esc(L.minDailyLimit)}" max="${esc(L.maxDailyLimit)}" value="${esc(d.dailyLimit)}" class="w-16 border border-gray-300 rounded-lg px-2 py-1 text-sm" aria-label="Posts suggested a day">
            posts a day
          </label>
          <label class="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
            <input type="checkbox" data-eng-enabled ${d.enabled ? 'checked' : ''} class="rounded border-gray-300">
            Look every morning
          </label>
        </div>
        <div class="flex flex-wrap items-center gap-3 mt-3">
          <button type="button" data-eng-save-watch class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${state.busy === 'watch' || !state.watchDraft ? 'disabled' : ''}>Save</button>
          <p class="text-xs text-gray-600">${lastScanLine(w)} Each look costs one task.</p>
        </div>
      </section>`;
  }

  function rulesHtml() {
    return `
      <div class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span class="font-bold">You post, not us.</span> Copy a comment, open the post and comment from your own profile or Page. LinkedIn, Instagram and Facebook all ban automated comments, so ${esc(state.assistantName || 'your assistant')} only finds the posts and drafts the words. Tweak them so they sound like you.
      </div>`;
  }

  function chipsHtml() {
    const chip = (key, label) => `
      <button type="button" data-eng-filter="${key}" aria-pressed="${state.filter === key}" class="px-3 py-1.5 text-xs font-bold rounded-full border transition ${state.filter === key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'}">${label} (${esc(state.counts[key] || 0)})</button>`;
    return `<div class="flex flex-wrap gap-2" role="group" aria-label="Show posts">${chip('new', 'New')}${chip('commented', 'Commented')}${chip('dismissed', 'Dismissed')}</div>`;
  }

  function cardHtml(t) {
    const text = state.edits[t.id] !== undefined ? state.edits[t.id] : (t.draftComment || '');
    const dirty = state.edits[t.id] !== undefined && state.edits[t.id] !== (t.draftComment || '');
    const busy = state.busy === t.id;
    const dis = busy ? 'disabled' : '';
    const actions = t.status === 'new' ? `
        <button type="button" data-eng-copy="${t.id}" class="btn-primary px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${dis}>Copy comment &amp; open post</button>
        <button type="button" data-eng-status="${t.id}" data-status="commented" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${dis}>Mark commented</button>
        <button type="button" data-eng-redraft="${t.id}" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${dis}>Redraft</button>
        <button type="button" data-eng-status="${t.id}" data-status="dismissed" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${dis}>Dismiss</button>`
      : `
        <a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition">Open post</a>
        <button type="button" data-eng-status="${t.id}" data-status="new" class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${dis}>Put back in New</button>`;
    return `
      <article class="bg-white border border-gray-200 rounded-xl p-5 shadow-sm" data-eng-card="${t.id}">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="px-2 py-0.5 rounded-full bg-gray-100 text-gray-800 font-bold">${esc(t.platformLabel)}</span>
          <span class="px-2 py-0.5 rounded-full ${t.reason === 'watched_account' ? 'bg-purple-100 text-purple-800' : t.reason === 'pasted' ? 'bg-gray-100 text-gray-800' : 'bg-blue-100 text-blue-800'} font-bold">${esc(t.reasonLabel)}${t.matched ? `: ${esc(t.matched)}` : ''}</span>
          ${t.goalLabel ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">For: ${esc(t.goalLabel)}</span>` : ''}
          ${t.reason === 'pasted' ? '' : `<span class="text-gray-600">Score ${esc(t.score)}</span>`}
          ${t.postedLabel ? `<span class="text-gray-500">· ${esc(t.postedLabel)}</span>` : ''}
          ${t.status !== 'new' && t.decidedAt ? `<span class="text-gray-500">· ${t.status === 'commented' ? 'Commented' : 'Dismissed'} ${esc(when(t.decidedAt))}</span>` : ''}
        </div>
        <h4 class="text-base font-bold text-gray-900 mt-2 break-words"><a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer" class="hover:underline">${esc(t.title)}</a></h4>
        ${t.author ? `<p class="text-xs text-gray-600 mt-0.5">by ${esc(t.author)}</p>` : ''}
        ${t.snippet ? `<p class="text-sm text-gray-600 mt-1 break-words">${esc(t.snippet)}</p>` : ''}
        ${t.why ? `<p class="text-sm text-gray-800 mt-2"><span class="font-bold">Why this one:</span> ${esc(t.why)}</p>` : ''}
        ${t.platform === 'linkedin' && t.reason !== 'pasted' ? '<p class="text-xs text-amber-800 mt-2">Drafted from Google’s summary of the post. Read the post before you comment.</p>' : ''}
        <label class="block text-xs font-bold text-gray-700 mt-3" for="eng-comment-${t.id}">Your comment</label>
        <textarea id="eng-comment-${t.id}" data-eng-comment="${t.id}" rows="4" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" ${t.status !== 'new' ? 'readonly' : ''}>${esc(text)}</textarea>
        ${dirty ? `<button type="button" data-eng-save-draft="${t.id}" class="btn-secondary border px-3 py-1.5 mt-2 text-xs font-bold rounded-lg transition disabled:opacity-50" ${dis}>Save my changes</button>` : ''}
        <div class="flex flex-wrap items-center gap-2 mt-3">${actions}</div>
      </article>`;
  }

  /** The weekly report, above both sections of the Engagement tab. Nothing while Engage is off. */
  function renderReport() {
    const el = reportHost();
    if (!el) return;
    el.innerHTML = state.loaded && !state.off && !state.notSetUp ? reportHtml() : '';
  }

  function render() {
    renderReport();
    const el = host();
    if (!el) return;
    if (!state.loaded) { el.innerHTML = '<p class="text-sm text-gray-600 p-4">Loading…</p>'; return; }
    if (state.off) { el.innerHTML = ''; return; }
    if (state.notSetUp) {
      el.innerHTML = '<div class="bg-white border border-gray-200 rounded-xl p-6 text-sm text-gray-700">Engage isn’t set up on this server yet.</div>';
      return;
    }
    const list = state.suggestions.filter((t) => t.status === state.filter);
    const w = state.watch;
    const empty = state.filter === 'new'
      ? (w && (w.topics.length || w.accounts.length)
          ? 'No new posts right now. The morning scan looks again tomorrow, or press “Find posts now”.'
          : 'Add the topics your audience posts about, or accounts to watch, then press “Find posts now”.')
      : state.filter === 'commented' ? 'Posts you mark as commented are kept here, and counted in the weekly report.' : 'Posts you dismiss are kept here, in case you change your mind.';
    // Focus survives a re-render only by id — innerHTML replaces the element the user is typing in.
    const focused = document.activeElement && el.contains(document.activeElement) ? document.activeElement.id : null;
    const caret = focused && document.activeElement.selectionStart;
    el.innerHTML = `
      <div class="space-y-4">
        ${state.error ? `<p class="text-sm text-red-600" role="alert">${esc(state.error)}</p>` : ''}
        ${watchHtml()}
        ${pasteHtml()}
        ${rulesHtml()}
        ${chipsHtml()}
        ${list.length ? list.map(cardHtml).join('') : `<p class="text-sm text-gray-600 bg-white border border-gray-200 rounded-xl p-6">${esc(empty)}</p>`}
      </div>`;
    // One repaint only: after that fold.js remembers the card is open, and the user can close it again.
    state.openWatchOnce = false;
    if (focused) {
      const f = document.getElementById(focused);
      if (f) { f.focus(); if (typeof caret === 'number' && f.setSelectionRange) try { f.setSelectionRange(caret, caret); } catch { /* not a text field */ } }
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function find(id) { return state.suggestions.find((t) => t.id === id) || null; }

  function replace(s) {
    const i = state.suggestions.findIndex((t) => t.id === s.id);
    const before = i >= 0 ? state.suggestions[i] : null;
    if (i >= 0) state.suggestions[i] = s; else state.suggestions.unshift(s);
    if (!before) {
      state.counts[s.status] = (state.counts[s.status] || 0) + 1;
      setBadge();
    } else if (before.status !== s.status) {
      state.counts[before.status] = Math.max(0, (state.counts[before.status] || 0) - 1);
      state.counts[s.status] = (state.counts[s.status] || 0) + 1;
      setBadge();
    }
  }

  async function withBusy(key, fn) {
    state.busy = key;
    render();
    try { await fn(); } catch (err) { toastErr(err.message); } finally { state.busy = null; render(); }
  }

  /** Places alone can't be searched, so they don't switch on "Find posts now". */
  function emptyWatch(d) { return !d.topics.trim() && !d.accounts.trim() && !d.instagramAccounts.trim(); }

  function readWatchForm() {
    const el = host();
    return {
      topics: el.querySelector('[data-eng-topics]')?.value || '',
      accounts: el.querySelector('[data-eng-accounts]')?.value || '',
      instagramAccounts: el.querySelector('[data-eng-ig]')?.value || '',
      places: el.querySelector('[data-eng-places]')?.value || '',
      dailyLimit: Number(el.querySelector('[data-eng-limit]')?.value) || (state.watch ? state.watch.dailyLimit : 8),
      enabled: !!el.querySelector('[data-eng-enabled]')?.checked,
    };
  }

  async function saveWatch() {
    const d = state.watchDraft || readWatchForm();
    await withBusy('watch', async () => {
      const r = await call('save_watch', {
        topics: d.topics.split('\n'), accounts: d.accounts.split('\n'), instagramAccounts: d.instagramAccounts.split('\n'),
        places: d.places.split('\n'), dailyLimit: d.dailyLimit, enabled: d.enabled,
      });
      state.watch = r.watch;
      state.watchDraft = null;
      state.suggestNotes = [];
      toastOk('Saved.');
    });
  }

  function pasteReady() { return !!state.paste.url.trim() && state.paste.text.trim().length >= 20; }

  async function draftFromPaste() {
    const p = state.paste;
    await withBusy('paste', async () => {
      const r = await call('draft_from_paste', { url: p.url, text: p.text, author: p.author });
      replace(r.suggestion);
      state.paste = { url: '', text: '', author: '' };
      state.filter = 'new';
      toastOk('Drafted. It’s at the top of New.');
    });
  }

  /** Adds `extra` to the box's lines, skipping repeats (case-insensitive), up to `max` lines. */
  function appendLines(current, extra, max) {
    const lines = String(current || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const seen = new Set(lines.map((l) => l.toLowerCase().replace(/^@/, '')));
    for (const e of extra) {
      if (lines.length >= max) break;
      const k = String(e).toLowerCase().replace(/^@/, '');
      if (!seen.has(k)) { lines.push(e); seen.add(k); }
    }
    return lines.join('\n');
  }

  /** "Suggest for me": fills the boxes as unsaved edits — the owner reviews them and presses Save. */
  async function suggestWatch() {
    await withBusy('suggest', async () => {
      const r = await call('suggest_watch');
      const s = r.suggestions || {};
      const d = state.watchDraft || readWatchForm();
      const L = state.limits;
      const next = {
        ...d,
        topics: appendLines(d.topics, s.topics || [], L.maxTopics),
        accounts: appendLines(d.accounts, (s.linkedin || []).map((a) => a.handle), L.maxAccounts),
        instagramAccounts: appendLines(d.instagramAccounts, (s.instagram || []).map((u) => '@' + u), L.maxAccounts),
        places: appendLines(d.places, (s.facebook || []).map((p) => p.url), L.maxPlaces || 10),
      };
      const added = ['topics', 'accounts', 'instagramAccounts', 'places'].some((k) => next[k] !== d[k]);
      state.suggestNotes = Array.isArray(s.notes) ? s.notes : [];
      // What to look for starts folded (fold.js): open it once so the filled boxes and notes are seen.
      state.openWatchOnce = true;
      if (added) {
        state.watchDraft = next;
        toastOk('Suggestions added to the boxes. Check them, remove any you don’t want, then press Save.');
      } else {
        toastOk('No new suggestions this time. Your boxes already cover what I’d look for, or they’re full.');
      }
    });
  }

  async function scanNow() {
    // Unsaved edits are saved first — "Find posts now" means look for what is on screen.
    if (state.watchDraft) { await saveWatch(); if (state.watchDraft) return; }
    await withBusy('scan', async () => {
      const r = await call('scan_now');
      state.watch = r.watch;
      toastOk('Looking now — new posts appear here in a minute or two.');
      schedulePoll();
    });
  }

  function copyAndOpen(id) {
    const t = find(id);
    if (!t) return;
    const text = state.edits[id] !== undefined ? state.edits[id] : (t.draftComment || '');
    // Opened inside the click itself, before anything awaits, or the browser blocks the new tab.
    window.open(t.url, '_blank', 'noopener');
    const done = () => toastOk('Comment copied. Paste it under the post, then press “Mark commented”.');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => toastErr('Couldn’t copy the comment — select it in the box and copy it yourself.'));
    } else {
      toastErr('Couldn’t copy the comment — select it in the box and copy it yourself.');
    }
  }

  async function setStatus(id, status) {
    await withBusy(id, async () => {
      const r = await call('set_status', { id, status });
      delete state.edits[id];
      replace(r.suggestion);
      // "Commented" moves this week's count: refresh the report behind it.
      if (status === 'commented' || status === 'new') call('report').then((x) => { state.report = x.report; render(); }).catch(() => { /* the next load has it */ });
    });
  }

  async function saveDraft(id) {
    const text = state.edits[id];
    if (text === undefined) return;
    await withBusy(id, async () => {
      const r = await call('save_draft', { id, draft: text });
      delete state.edits[id];
      replace(r.suggestion);
      toastOk('Saved.');
    });
  }

  async function redraft(id) {
    const instruction = await window.promptModal?.('What should change? Leave it blank to just improve it.', {
      title: 'Redraft this comment', confirmLabel: 'Redraft', multiline: true, placeholder: 'e.g. shorter, and ask them a question',
    });
    if (instruction === null || instruction === undefined) return;
    await withBusy(id, async () => {
      const r = await call('redraft', { id, instruction: instruction.trim() || undefined });
      delete state.edits[id];
      replace(r.suggestion);
      toastOk('Rewritten.');
    });
  }

  // Bound once, to document, scoped to the host — render() replaces everything inside it.
  document.addEventListener('click', (e) => {
    const el = host();
    if (!el || !el.contains(e.target)) return;
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.engFilter) { state.filter = b.dataset.engFilter; render(); return; }
    if (b.hasAttribute('data-eng-suggest')) { suggestWatch(); return; }
    if (b.hasAttribute('data-eng-scan')) { scanNow(); return; }
    if (b.hasAttribute('data-eng-save-watch')) { saveWatch(); return; }
    if (b.hasAttribute('data-eng-paste')) { draftFromPaste(); return; }
    if (b.dataset.engCopy) { copyAndOpen(Number(b.dataset.engCopy)); return; }
    if (b.dataset.engStatus) { setStatus(Number(b.dataset.engStatus), b.dataset.status); return; }
    if (b.dataset.engRedraft) { redraft(Number(b.dataset.engRedraft)); return; }
    if (b.dataset.engSaveDraft) { saveDraft(Number(b.dataset.engSaveDraft)); }
  });

  document.addEventListener('input', (e) => {
    const el = host();
    if (!el || !el.contains(e.target)) return;
    if (e.target.dataset.engComment) {
      const id = Number(e.target.dataset.engComment);
      const t = find(id);
      const before = state.edits[id] !== undefined && state.edits[id] !== (t?.draftComment || '');
      state.edits[id] = e.target.value;
      const after = e.target.value !== (t?.draftComment || '');
      // Re-render only when the Save button has to appear or go.
      if (before !== after) render();
      return;
    }
    if (e.target.matches('[data-eng-topics], [data-eng-accounts], [data-eng-ig], [data-eng-places], [data-eng-limit]')) {
      const prev = state.watchDraft;
      state.watchDraft = readWatchForm();
      // Re-render only when Save or "Find posts now" has to switch on or off.
      if (!prev || emptyWatch(prev) !== emptyWatch(state.watchDraft)) render();
      return;
    }
    if (e.target.matches('[data-eng-paste-url], [data-eng-paste-text], [data-eng-paste-author]')) {
      const before = pasteReady();
      state.paste = {
        url: el.querySelector('[data-eng-paste-url]')?.value || '',
        text: el.querySelector('[data-eng-paste-text]')?.value || '',
        author: el.querySelector('[data-eng-paste-author]')?.value || '',
      };
      if (before !== pasteReady()) render();
    }
  });

  document.addEventListener('change', (e) => {
    const el = host();
    if (!el || !el.contains(e.target)) return;
    if (e.target.matches('[data-eng-enabled]')) { state.watchDraft = readWatchForm(); render(); }
  });

  window.AssistantEngage = {
    /** Loads eagerly — the tab badge is the count of new posts, and a 404 hides the tab. Paints on activate(). */
    init({ assistantId, assistantName }) {
      state.assistantName = assistantName || '';
      if (state.assistantId !== assistantId) {
        Object.assign(state, {
          assistantId, suggestions: [], counts: { new: 0, commented: 0, dismissed: 0 }, watch: null, report: null,
          filter: 'new', loaded: false, off: false, notSetUp: false, error: null, edits: {}, busy: null, watchDraft: null,
          paste: { url: '', text: '', author: '' }, suggestNotes: [],
        });
        clearTimeout(state.pollTimer);
      }
      load();
    },
    /** The assistant was renamed: this tab says the new name. */
    rename(name) { state.assistantName = name || state.assistantName; render(); },
    activate() {
      render();
      if (state.loaded) load();
    },
    reload: load,
    renderReport,
    /** For the Engagement tab's shell: whether "Join conversations" shows, and its count of new posts. */
    summary() { return { available: state.loaded && !state.off, loaded: state.loaded, counts: state.counts }; },
  };
})();
