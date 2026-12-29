/**
 * src/components/assistant-engagement.js
 * Engagement tab — the Social Media assistant's one place for talking with people (owner, 2026-12-21).
 * It replaced three tabs (Comments, Engage, Messages) with one tab in two sections:
 *
 *   Replies             — people who came to you: comments on your posts (assistant-comments.js) and
 *                          Facebook / Instagram messages (assistant-messages.js), one queue under one
 *                          Waiting / Replied / Dismissed filter. Messages first: Meta closes them 24 hours
 *                          after the person's last message. Here the app posts AS your Page, on your click.
 *   Join conversations  — you going to others: posts worth commenting on (assistant-engage.js). Nothing
 *                          here posts — you copy the comment and post it yourself.
 *
 * They are sections, not one mixed list, on purpose: the buttons do different things (the app posts a
 * reply; you post an Engage comment yourself), and a message with a 24-hour clock must not sink under a
 * day's Engage posts. The weekly report sits above both (assistant-engage.js renders it into
 * #engage-report-host).
 *
 * This file owns the shell only — the tab badge, the section switch, the Replies heading, filter and
 * empty state. The three components still own their data, cards and handlers, render into their own
 * hosts, and call update() whenever their counts or state change. Old tab names ('comments',
 * 'messages', 'engage') still work: assistants.js maps them to a section (SECTION_OF).
 *
 * Vanilla IIFE assigning window.AssistantEngagement. Handlers are bound ONCE to `document`.
 */
(function () {
  /** An old tab name → the section it lives in now. */
  const SECTION_OF = { comments: 'replies', messages: 'replies', engage: 'join', engagement: null };

  const state = {
    assistantId: null,
    assistantName: '',
    /** 'replies' | 'join' once chosen (a click or a link); null = pick by what is waiting. */
    section: null,
    /** The Replies filter, shared by comments and messages: 'new' | 'replied' | 'dismissed'. */
    filter: 'new',
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const $ = (id) => document.getElementById(id);
  const isOpen = () => document.querySelector('.main-tab-btn.active-tab')?.dataset.maintab === 'engagement';

  function sources() {
    const cmt = window.AssistantComments?.summary?.() || null;
    const msg = window.AssistantMessages?.summary?.() || null;
    const eng = window.AssistantEngage?.summary?.() || null;
    return {
      cmt: cmt && cmt.available ? cmt : null,
      msg: msg && msg.available ? msg : null,
      eng: eng && eng.available ? eng : null,
      loaded: (!cmt || cmt.loaded) && (!msg || msg.loaded),
      /** Every source has answered, so "what is waiting" is final. */
      settled: (!cmt || cmt.loaded) && (!msg || msg.loaded) && (!eng || eng.loaded),
    };
  }

  const sum = (key, ...xs) => xs.reduce((n, x) => n + (x ? (x.counts[key] || 0) : 0), 0);

  /** The section to show: the one chosen, else Replies when anyone waits (or Engage is off), else Join.
   *  The pick is made ONCE per visit (lock() below): re-picking on every count change would jump the
   *  user to the other section the moment they cleared the last card in this one. */
  function current(s) {
    if (!s.eng) return 'replies';
    if (state.section) return state.section;
    if (sum('new', s.cmt, s.msg) > 0) return 'replies';
    return (s.eng.counts.new || 0) > 0 ? 'join' : 'replies';
  }

  function setBadge(id, n) {
    const b = $(id);
    if (!b) return;
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', !n);
    b.style.display = n ? '' : 'none';
  }

  function pill(n) {
    return n ? `<span class="ml-1.5 min-w-[1.25rem] h-4 px-1 bg-amber-100 text-amber-700 text-[10px] font-black rounded-full inline-flex items-center justify-center">${esc(n > 99 ? '99+' : n)}</span>` : '';
  }

  function switchHtml(s, section) {
    if (!s.eng) return '';
    const btn = (key, label, n) => `
      <button type="button" data-engm-section="${key}" aria-pressed="${section === key}"
        class="inline-flex items-center px-4 py-2 text-sm font-bold rounded-md transition ${section === key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}">${label}${pill(n)}</button>`;
    return `
      <div class="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-gray-100" role="group" aria-label="Show">
        ${btn('replies', 'Replies', sum('new', s.cmt, s.msg))}
        ${btn('join', 'Join conversations', s.eng.counts.new || 0)}
      </div>
      <p class="text-xs text-gray-600 mt-2">${section === 'replies'
        ? 'People who commented on your posts or messaged you. Your reply goes out as your Page when you press Post reply or Send.'
        : 'Other people’s posts worth a comment from you. Nothing is posted for you: copy the comment and post it yourself.'}</p>`;
  }

  function repliesHeadHtml(s) {
    const name = esc(state.assistantName || 'Your assistant');
    const what = s.msg ? 'Comments and messages' : 'Comments on your posts';
    const where = s.cmt && s.cmt.metaComments ? 'your LinkedIn, Facebook and Instagram posts' : 'your LinkedIn Page posts';
    const chip = (key, label) => `
      <button type="button" data-engm-filter="${key}" aria-pressed="${state.filter === key}" class="px-3 py-1.5 text-xs font-bold rounded-full border transition ${state.filter === key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'}">${label} (${esc(sum(key, s.cmt, s.msg))})</button>`;
    const syncing = s.cmt && s.cmt.syncing;
    return `
      <section class="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <h3 class="text-base font-bold text-gray-900">${what}</h3>
            <p class="text-sm text-gray-600 mt-1">Comments on ${where}${s.msg ? ' and private messages to your Facebook Page and Instagram account' : ''} arrive here. ${name} drafts a reply in your brand’s voice. You edit it and press “Post reply” or “Send”, and nothing goes out until you do.${s.msg ? ' Meta only lets you answer a message within 24 hours of the person’s last one, so messages come first.' : ''}</p>
          </div>
          ${s.cmt ? `<button type="button" data-engm-sync class="btn-secondary border px-4 py-2 text-sm font-bold rounded-lg transition disabled:opacity-50" ${syncing || !s.cmt.canSync ? 'disabled' : ''}>${syncing ? 'Checking…' : 'Check for new comments'}</button>` : ''}
        </div>
      </section>
      <div class="flex flex-wrap gap-2" role="group" aria-label="Show replies">${chip('new', 'Waiting')}${chip('replied', 'Replied')}${chip('dismissed', 'Dismissed')}</div>`;
  }

  function emptyText(s) {
    if (state.filter === 'replied') return 'Comments and messages you’ve answered are kept here.';
    if (state.filter === 'dismissed') return 'Comments and messages you dismiss are kept here, in case you change your mind.';
    return s.msg
      ? 'Nobody is waiting for a reply. New comments on your posts and messages to your Page appear here.'
      : 'No new comments. Comments on the posts this assistant published in the last 30 days appear here.';
  }

  /** Repaint the shell and the badges. Called by each component after it renders or its counts move. */
  /** Settle the landing section while the tab is open, as soon as every source has answered. */
  function lock(s) {
    if (!state.section && s.settled && isOpen()) state.section = current(s);
  }

  function update() {
    const s = sources();
    lock(s);
    setBadge('engagement-badge', sum('new', s.cmt, s.msg, s.eng));
    const section = current(s);
    const sw = $('engagement-switch');
    if (sw) {
      sw.innerHTML = switchHtml(s, section);
      sw.classList.toggle('hidden', !s.eng);
    }
    $('engagement-replies')?.classList.toggle('hidden', section !== 'replies');
    $('engagement-join')?.classList.toggle('hidden', section !== 'join');
    const head = $('engagement-replies-head');
    if (head) head.innerHTML = s.cmt || s.msg ? repliesHeadHtml(s) : '';
    const empty = $('engagement-replies-empty');
    if (empty) {
      const shown = (s.cmt ? s.cmt.shown : 0) + (s.msg ? s.msg.shown : 0);
      const none = s.loaded && (s.cmt || s.msg) && !shown;
      empty.innerHTML = none ? `<p class="text-sm text-gray-600 bg-white border border-gray-200 rounded-xl p-6">${esc(emptyText(s))}</p>` : '';
    }
  }

  function paintSection() {
    lock(sources());
    const section = current(sources());
    if (section === 'join') window.AssistantEngage?.activate();
    else { window.AssistantMessages?.activate(); window.AssistantComments?.activate(); }
    // The weekly report is Engage's, and shows above both sections.
    window.AssistantEngage?.renderReport?.();
    update();
  }

  document.addEventListener('click', (e) => {
    const tab = $('maintab-engagement');
    if (!tab || !tab.contains(e.target)) return;
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.engmSection) { state.section = b.dataset.engmSection; paintSection(); return; }
    if (b.dataset.engmFilter) {
      state.filter = b.dataset.engmFilter;
      window.AssistantMessages?.setFilter?.(state.filter);
      window.AssistantComments?.setFilter?.(state.filter);
      update();
      return;
    }
    if (b.hasAttribute('data-engm-sync')) window.AssistantComments?.sync?.();
  });

  window.AssistantEngagement = {
    SECTION_OF,
    init({ assistantId, assistantName }) {
      state.assistantName = assistantName || '';
      if (state.assistantId !== assistantId) Object.assign(state, { assistantId, section: null, filter: 'new' });
      update();
    },
    rename(name) { state.assistantName = name || state.assistantName; update(); },
    /** Open the tab's panel content. `oldName` is the tab name a link asked for ('comments', 'engage', …). */
    activate(oldName) {
      const section = oldName ? SECTION_OF[oldName] : null;
      if (section) state.section = section;
      // A link to a comment or a message means the waiting ones.
      if (section === 'replies' && state.filter !== 'new') {
        state.filter = 'new';
        window.AssistantMessages?.setFilter?.('new');
        window.AssistantComments?.setFilter?.('new');
      }
      paintSection();
    },
    /** The shared Replies filter, for the components' first render. */
    filter: () => state.filter,
    update,
    isOpen,
  };
})();
