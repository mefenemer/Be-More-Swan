// ==========================================
// GLOBAL STATE
// ==========================================
window.activeAssistantId = null;
window.cachedContext = {};

// ── Assistant identity colour, applied to the detail page's hero avatar ────
// Split out as a global because three places repaint it: the initial load, the colour picker, and
// the name-generator/rename path that rewrites the avatar's letter. window._detailAvatarColor holds
// the RESOLVED colour (an explicit choice, or the id-derived fallback for an assistant nobody has
// styled), so this function never has to know which of the two it is drawing.
// The hero avatar's letter: the user's custom one (configuration.avatarLetter, edited from the
// avatar's own menu) else the current name's initial.
window._paintDetailAvatarLetter = function () {
    const el = document.getElementById('detail-avatar');
    if (!el) return;
    const name = document.getElementById('detail-name-input')?.value || '';
    const own = window.AssistantColors?.cleanLetter(window._detailChosenLetter || '') || '';
    el.textContent = own || (Array.from(name.trim())[0] || 'A').toUpperCase();
};

// The name input is sized to its text, so the pencil and the swan sit right after the name.
/**
 * The new name reaches everything on the page holding the old one, as the save lands (owner, 2026-11-06:
 * it took a browser refresh). The tabs were handed the name once, at init; each has rename(), which repaints
 * it. The shared list is dropped so the assistants list, the chat and the other pages read the new name.
 */
function _assistantRenamed(assistantId, name) {
    window._currentAssistantName = name;
    const data = window._detailCurrentData;
    if (data && Number(data.id) === assistantId) data.name = name;
    window._assistantProfileTitle = `${name}'s Settings`;
    const backBtn = document.getElementById('brief-drawer-back');
    const title = document.getElementById('brief-drawer-title');
    // The settings home names the assistant (a section's title doesn't); the back arrow is hidden only there.
    if (title && backBtn && backBtn.hidden && document.body.classList.contains('brief-drawer-open')) title.textContent = window._assistantProfileTitle;
    window.bmsCachedFetch?.invalidate?.();
    window.ChatPane?.renameAll?.(assistantId, name);
    [window.AssistantDataHub, window.AssistantCampaigns, window.AssistantMentorOverview, window.AssistantMentorPlan, window.MentorCommitments,
        window.AssistantBriefs, window.AssistantVideos, window.AssistantSiteEditor, window.AssistantSiteAudit, window.AssistantDiscussions, window.AssistantComments, window.AssistantEngage, window.AssistantMessages, window.AssistantEngagement, window.AssistantWatchList, window.AssistantInspo]
        .forEach((m) => { try { m?.rename?.(name); } catch (e) { console.warn('[assistant-detail] a tab could not take the new name', e); } });
    document.dispatchEvent(new CustomEvent('assistant:renamed', { detail: { assistantId, name } }));
}

window._fitDetailNameInput = function () {
    const i = document.getElementById('detail-name-input');
    if (!i) return;
    const len = Math.max(4, (i.value || i.placeholder || '').length);
    i.style.width = `calc(${len}ch + 0.5rem)`;
};

window._applyDetailAvatarColor = function () {
    const el = document.getElementById('detail-avatar');
    if (!el) return;
    const color = window._detailAvatarColor;
    const swatch = document.getElementById('assistant-color-current');
    if (swatch && color) swatch.style.background = color;
    if (!color) return;
    // The markup ships an emerald default so the avatar isn't blank before the record loads; both
    // of those classes have to come off or they'd win over the inline background/text colour.
    el.classList.remove('bg-emerald-100', 'text-emerald-700');
    el.classList.add('text-white');
    el.style.background = color;
};

// ── Magic Wand click sound — synthesized "magical whoosh" (Web Audio API, no
// binary asset needed) played whenever the Swan & Wand icon is clicked, on
// every page it appears on (delegated listener, so drawer/detail content
// injected later is covered too). ──────────────────────────────────────────
window._playMagicWandSound = function () {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = window._wandAudioCtx || (window._wandAudioCtx = new Ctx());
        if (ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;

        // Whoosh: band-pass filtered noise sweeping up then settling back down.
        const noiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.5), ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = 0.8;
        filter.frequency.setValueAtTime(300, now);
        filter.frequency.exponentialRampToValueAtTime(3200, now + 0.22);
        filter.frequency.exponentialRampToValueAtTime(500, now + 0.5);

        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.0001, now);
        noiseGain.gain.exponentialRampToValueAtTime(0.3, now + 0.15);
        noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);

        noise.connect(filter).connect(noiseGain).connect(ctx.destination);
        noise.start(now);
        noise.stop(now + 0.5);

        // Sparkle: a few high chimes shimmering near the top of the sweep.
        [1760, 2349, 3136].forEach((freq, i) => {
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.value = freq;
            const gain = ctx.createGain();
            const start = now + 0.16 + i * 0.05;
            gain.gain.setValueAtTime(0.0001, start);
            gain.gain.exponentialRampToValueAtTime(0.1, start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
            osc.connect(gain).connect(ctx.destination);
            osc.start(start);
            osc.stop(start + 0.4);
        });
    } catch { /* audio is a nice-to-have; never block the click it's attached to */ }
};

document.addEventListener('click', (e) => {
    const onWand = e.target.closest('.ai-wand-img') ||
        e.target.closest('button, a, [role="button"]')?.querySelector?.('.ai-wand-img');
    if (onWand) window._playMagicWandSound();
});

// ==========================================
// 1. SHARED CARD GENERATOR (Dashboard & Directory)
// ==========================================
// Platform display helpers used by card and detail metrics
window._PLATFORM_ICONS = {
    instagram: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>`,
    facebook: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
    linkedin: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>`,
    x: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.737-8.835L1.254 2.25H8.08l4.253 5.622 5.911-5.622zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`,
    youtube: `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.121 2.136c1.872.505 9.377.505 9.377.505s7.505 0 9.376-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`,
};
window._PLATFORM_LABEL = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', x: 'X', youtube: 'YouTube', threads: 'Threads' };

// ── Shared lifecycle badge resolver (Epic 1 AC1.1.2) ──────────────────────────
// Single source of truth for the "My Assistants" list card and the Assistant Details pill,
// so they can't diverge again. A `working` lifecycle refines into an operational sub-state
// from live signals: a mid-flight job → "Executing Task"; else drafts awaiting the user →
// "Needs you"; else "Idle".
window._LIFECYCLE_BADGES = {
    blocked:        { cls: 'bg-amber-50 text-amber-700 border-amber-200',      dot: 'bg-amber-500',                 label: 'Action Required',    toggle: 'Initiate Kick-Off' },
    provisioning:   { cls: 'bg-amber-50 text-amber-700 border-amber-200',      dot: 'bg-amber-500 animate-pulse',   label: 'Setup in Progress',  toggle: 'Pause Assistant' },
    ready_for_work: { cls: 'bg-blue-50 text-blue-700 border-blue-200',          dot: 'bg-blue-500',                  label: 'Ready for Work',     toggle: 'Initiate Kick-Off' },
    working:        { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500 animate-pulse', label: 'Working',            toggle: 'Pause Assistant' },
    paused:         { cls: 'bg-gray-100 text-gray-600 border-gray-200',         dot: 'bg-gray-400',                  label: 'Paused',             toggle: 'Resume Assistant' },
    system_paused:  { cls: 'bg-red-50 text-red-700 border-red-200',             dot: 'bg-red-500 animate-pulse',     label: 'Attention Required', toggle: 'Resume Assistant' },
    archived:       { cls: 'bg-gray-100 text-gray-500 border-gray-200',         dot: 'bg-gray-300',                  label: 'Archived',           toggle: 'Resume Assistant' },
};

window._resolveAssistantBadge = function(data, opSignals) {
    // Lifecycle state machine (assistant-lifecycle-epic). Fall back to legacy fields.
    // A gate-blocked assistant reads as lifecycle 'provisioning' but needs user action, so it gets
    // its own "Action Required" badge instead of the passive "Setup in Progress" spinner.
    const lifecycle = data.status === 'blocked' ? 'blocked' : (data.lifecycleStatus
      || (data.status === 'pending' ? 'provisioning' : (data.isActive === false ? 'paused' : 'working')));
    let p = window._LIFECYCLE_BADGES[lifecycle] || window._LIFECYCLE_BADGES.working;

    if (lifecycle === 'working') {
        const sig = opSignals || {};
        if (sig.activeJobCount > 0) {
            p = { ...p, cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500 animate-pulse', label: 'Executing Task' };
        } else if (sig.pendingReview > 0) {
            p = { ...p, cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500', label: 'Needs you' };
        } else {
            p = { ...p, cls: 'bg-gray-100 text-gray-600 border-gray-200', dot: 'bg-gray-400', label: 'Idle' };
        }
    }
    return p;
};

/**
 * The goal block on the dashboard / My Assistants card.
 *
 * ── Why ONE bar and not N ────────────────────────────────────────────────────────────────
 * Nothing caps goals per assistant, so any layout with a row per goal is a layout that breaks at
 * six. The card also sits in a 2-up grid already carrying a status pill, a metrics strip, quick
 * actions and a footer. So: one headline goal drawn properly (the server picks it — see
 * src/utils/goal-summary.ts, which is also what orders the detail page's Goal Progress card, so the
 * two can never disagree on which goal leads), and everything else collapsed into counts. The full
 * list lives on the Goals tab, one click away.
 *
 * ── Why two separate rows of counts ──────────────────────────────────────────────────────
 * On track / at risk / off track are performance verdicts and get colour. `awaiting_update` and
 * `data_disconnected` are NOT verdicts — they mean the measurement stopped, one waiting on a figure
 * the user types in, the other on an integration to re-authenticate. They get a quieter muted row of
 * their own. Previously both were bucketed into a red "Off Track", which read as "your assistant is
 * failing" when the actual message was "we need a number from you".
 */
/**
 * The next step under an "Off Track" / "At Risk" headline goal. A red word with nothing after it
 * told the user their assistant was failing and gave them nowhere to go (3 of Marvin's 4 goals on the
 * prod dashboard, 2026-10-09). Says how far there is to go — in the goal's own direction — and opens
 * the Goals tab, where the goal can be changed or its figure updated. Nothing when on track or unmeasured.
 */
function _goalNextStep(h, latest, target, goalsTab) {
    if (h && h.deadlineOutcome === 'missed') {
        return `
            <button type="button" onclick="${goalsTab}" class="link text-[11px] font-semibold mt-1 text-left">
                The deadline has passed — open the goal to set a new one →
            </button>`;
    }
    if (h && h.deadlineOutcome === 'reached') return '';
    if (!h || (h.status !== 'off_track' && h.status !== 'at_risk') || latest == null || !(target > 0)) return '';
    const down = h.direction === 'decrease';
    const gap = down ? latest - target : target - latest;
    if (!(gap > 0)) return '';
    const amount = _escapeHtml(_fmtGoalValue(Math.round(gap * 100) / 100, h.unit));
    return `
            <button type="button" onclick="${goalsTab}" class="link text-[11px] font-semibold mt-1 text-left">
                ${down ? `${amount} above target` : `${amount} to go`} — open the goal to adjust it →
            </button>`;
}

window._buildAssistantCardGoals = function (assistant) {
    // No goals for a role that hides them (its campaigns carry the targets) — the prompt to add one
    // would deep-link to a tab that is not there.
    if (window.AssistantDashboardRegistry?.get(assistant.roleKey)?.hideGoals) return '';
    const gs = assistant.goalSummary || {};
    const total = gs.total || 0;
    const goalsTab = `event.stopPropagation(); window._assistantDetailInitialTab='goals'; window.routeToAssistantDetail('${assistant.id}')`;

    if (total === 0) {
        return `
        <button type="button" onclick="${goalsTab}"
            class="link flex items-center gap-2 text-xs font-semibold mb-5 text-left">
            <svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v8m4-4H8m13 0a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
            No goals set yet — add goals to track performance
        </button>`;
    }

    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const h = assistant.headlineGoal;
    const meta = (h && _GOAL_STATUS_META[_goalShownStatus(h)]) || _GOAL_STATUS_META.pending;

    // ── Headline goal ────────────────────────────────────────────────────────
    let headlineHtml = '';
    if (h) {
        const target = Number(h.targetValue);
        const latest = h.latestValue != null ? Number(h.latestValue) : null;
        const pct = (latest != null && target > 0) ? Math.max(0, Math.min(100, Math.round((latest / target) * 100))) : 0;
        const label = h.title || h.metricLabel || h.metricKey;
        // No reading yet is stated plainly rather than drawn as 0% — an empty bar reads as failure.
        const figures = latest != null
            ? _escapeHtml(_fmtGoalPair(latest, target, h.unit))
            : `Target ${_escapeHtml(_fmtGoalValue(target, h.unit))} — no reading yet`;
        headlineHtml = `
            <div class="flex items-center justify-between gap-2 text-xs mb-1.5">
                <span class="font-bold text-gray-700 truncate" title="${_escapeHtml(label)}">${_escapeHtml(label)}</span>
                <span class="inline-flex items-center gap-1.5 font-bold shrink-0 ${meta.text}"><span class="w-2 h-2 rounded-full ${meta.dot}"></span>${meta.label}</span>
            </div>
            <div class="h-1.5 w-full bg-gray-100 rounded-full overflow-hidden">
                <div class="h-full ${meta.dot} transition-all" style="width:${pct}%"></div>
            </div>
            <p class="text-[11px] text-gray-500 mt-1">${figures}</p>${_goalNextStep(h, latest, target, goalsTab)}`;
    }

    // ── Performance counts (coloured) ────────────────────────────────────────
    // Suppressed for a single goal — the headline above already said it — and when nothing has been
    // assessed yet, where "0 on track" would be a misleading way to say "we haven't measured".
    const pills = [
        gs.onTrack  ? `<span class="inline-flex items-center gap-1 text-green-600"><span class="w-1.5 h-1.5 rounded-full bg-green-500"></span>${gs.onTrack} on track</span>` : '',
        gs.atRisk   ? `<span class="inline-flex items-center gap-1 text-amber-600"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>${gs.atRisk} at risk</span>` : '',
        gs.offTrack ? `<span class="inline-flex items-center gap-1 text-red-600"><span class="w-1.5 h-1.5 rounded-full bg-red-500"></span>${gs.offTrack} off track</span>` : '',
        // Deadline over: counted as how it ended, the way the headline and the goal cards say it (review of #1071).
        gs.reached ? `<span class="inline-flex items-center gap-1 text-emerald-600"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>${gs.reached} target reached</span>` : '',
        gs.deadlinePassed ? `<span class="inline-flex items-center gap-1 text-gray-600"><span class="w-1.5 h-1.5 rounded-full bg-gray-400"></span>${gs.deadlinePassed} deadline passed</span>` : '',
    ].filter(Boolean).join('');
    const pillsHtml = (total > 1 && gs.assessed && pills) ? `
        <div class="flex items-center gap-3 flex-wrap text-[11px] font-semibold mt-2">
            <span class="text-gray-500">${plural(total, 'goal')}:</span>${pills}
        </div>` : '';

    // Goals sit at 'pending' until the run-rate engine has enough observations
    // (RUN_RATE_THRESHOLDS.minObservationDays). Saying so beats "0 on track | 0 off track" (issue #135).
    const pendingHtml = (!gs.assessed && gs.pending > 0) ? `
        <div class="flex items-center gap-2 text-[11px] font-semibold text-gray-500 mt-2">
            <span class="w-1.5 h-1.5 rounded-full bg-gray-300"></span>Awaiting first progress check-in
        </div>` : '';

    // ── Measurement gaps (muted, deliberately not a verdict) ─────────────────
    // Kept apart from each other as well as from the pills: one is fixed by typing a number in, the
    // other by re-authenticating an integration, so a merged "2 need attention" would be useless.
    const attention = [
        gs.awaitingUpdate   ? `${plural(gs.awaitingUpdate, 'figure')} to update` : '',
        gs.dataDisconnected ? `${plural(gs.dataDisconnected, 'goal')} needs reconnecting` : '',
    ].filter(Boolean).join(' · ');
    const attentionHtml = attention ? `
        <button type="button" onclick="${goalsTab}"
            class="flex items-center gap-1.5 text-[11px] font-medium text-gray-500 hover:text-gray-600 mt-2 cursor-pointer transition-colors text-left">
            <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
            ${attention}
        </button>` : '';

    return `<div class="mb-5">${headlineHtml}${pillsHtml}${pendingHtml}${attentionHtml}</div>`;
};

// An assistant's icon letter, identity colour and status badge — shared by the full card and the
// Dashboard's one-line roster, so the two can never show the same assistant differently.
window._assistantIdentity = function(assistant) {
    // The user's custom icon letter when they set one, else the name's initial.
    window.AssistantColors?.remember(assistant);
    const initial = String(window.AssistantColors?.letterFor(assistant.id, assistant.name, assistant.avatarLetter)
        || (assistant.name ? assistant.name.charAt(0).toUpperCase() : 'A')).replace(/[<>&"']/g, '') || 'A';
    // The identity colour — the same one its detail hero, its calendar chips and its notifications
    // use. Cached (remember, above) as well as read, because the calendar and the inbox often render
    // before/without their own assistants fetch and resolve by id.
    const iconColor = window.AssistantColors?.colorFor(assistant.id, assistant.avatarColor) || '#9ca3af';
    const db = window._resolveAssistantBadge(assistant, assistant.opSignals);
    const statusHtml = `<span class="inline-flex items-center gap-1.5 py-1 px-2.5 rounded-md text-xs font-bold ${db.cls}"><span class="w-1.5 h-1.5 rounded-full ${db.dot}"></span> ${db.label}</span>`;
    return { initial, iconColor, statusHtml };
};

window.generateAssistantCardHTML = function(assistant) {
    const { initial, iconColor, statusHtml } = window._assistantIdentity(assistant);
    const role = assistant.role || 'Custom Assistant';

    // SMART Goals AC2.1.1 — the goal block: one headline goal with a real progress bar, then what
    // the remaining goals add up to. See _buildGoalBlock for the layout rules.
    // When no goals exist yet, show a prompt that deep-links to the assistant's Goals tab so the
    // user is nudged (and able) to set measurable targets.
    const goalsHtml = window._buildAssistantCardGoals(assistant);

    // Post metrics strip
    const pm = assistant.postMetrics || {};
    const totalCreated = pm.totalCreated || 0;
    const totalScheduled = pm.totalScheduled || 0;
    const totalPublished = pm.totalPublished || 0;
    const hoursSaved = pm.hoursSaved || 0;
    const gbpSaved = pm.gbpSaved ?? null;

    // Per-platform icons row (only platforms with at least one post)
    const byPlatform = pm.byPlatform || {};
    const platformPills = Object.entries(byPlatform)
        .filter(([, v]) => v.created > 0)
        .map(([p, v]) => {
            const icon = window._PLATFORM_ICONS[p] || '';
            const label = window._PLATFORM_LABEL[p] || p;
            return `<span class="inline-flex items-center gap-1 text-gray-500" title="${label}: ${v.created} created, ${v.published} published">
                ${icon}<span class="text-xs font-semibold">${v.published}/${v.created}</span>
            </span>`;
        }).join('');

    // ── The activity strip, for roles that file RECORDS rather than publish posts ────────────
    //
    // ⚠️ This whole strip used to be gated on `totalCreated > 0` — a count of scheduled_posts. A
    // Lead Generator publishes nothing, so the gate never opened and its card carried no activity
    // figures and, worse, no "~Xh saved / £Y ROI" line, while the Social Media Assistant card
    // beside it carried all of them. The ROI numbers were never missing: roi-activity.ts has priced
    // assistant_records since 2026-08-16 and get-assistants has always sent hoursSaved/gbpSaved.
    // They were simply behind a question about posts.
    //
    // So the strip now takes whichever set of counts this assistant HAS, and the ROI footer below
    // is shared by both — it is the same figure computed the same way for every role, and it is the
    // one line on the card that should never depend on which kind of work the assistant does.
    const rm = assistant.recordMetrics || null;
    const hasRecordActivity = !!rm && rm.total > 0;

    // Per-type wording. Keyed on the record type, NOT the roleKey: the type is what was actually
    // counted, and a role whose configuration.type has drifted still gets an honest strip.
    //
    // The three lead words are lifted verbatim from the surfaces they link to, so the card and the
    // page agree: "found" is what the All leads tab holds, "awaiting you" is the Outreach ▸ Review
    // column, and "cleared for outreach" is Approved + Awaiting reply — the same two states the
    // qualified_leads goal counts. Deliberately NOT "qualified": that word means two different
    // things on the detail page already (a live count on the goal, a 90-day count on the
    // Performance card) and a third copy on a card would make it worse.
    const _RECORD_WORDS = {
        lead:       { total: 'leads found',      pending: 'awaiting you', cleared: 'cleared for outreach' },
        meeting:    { total: 'meetings',         pending: 'awaiting you', cleared: 'actioned' },
        invoice:    { total: 'invoices',         pending: 'awaiting you', cleared: 'approved' },
        ticket:     { total: 'tickets',          pending: 'awaiting you', cleared: 'resolved' },
        enrichment: { total: 'records enriched', pending: 'awaiting you', cleared: 'approved' },
    };
    const words = (rm && _RECORD_WORDS[rm.recordType]) || { total: 'records', pending: 'awaiting you', cleared: 'approved' };

    const recordCountsHtml = hasRecordActivity ? `
                <div class="flex items-center gap-3 flex-wrap">
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Everything this assistant has filed and scored, excluding anything moved to Deleted">
                        <svg class="w-3.5 h-3.5 text-emerald-700" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                        ${rm.total} ${words.total}
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold ${rm.pending ? 'text-amber-700' : 'text-gray-700'}" title="Waiting on your decision in the Review Queue">
                        <svg class="w-3.5 h-3.5 ${rm.pending ? 'text-amber-500' : 'text-blue-500'}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                        ${rm.pending} ${words.pending}
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Approved, plus anything already acted on — the same two states the Approved column shows">
                        <svg class="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
                        ${rm.cleared} ${words.cleared}
                    </span>
                </div>` : '';

    const postCountsHtml = totalCreated > 0 ? `
                <div class="flex items-center gap-3 flex-wrap">
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Posts created by this assistant">
                        <svg class="w-3.5 h-3.5 text-emerald-700" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                        ${totalCreated} created
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Posts scheduled or awaiting approval">
                        <svg class="w-3.5 h-3.5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                        ${totalScheduled} scheduled
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Posts successfully published">
                        <svg class="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
                        ${totalPublished} published
                    </span>
                </div>` : '';

    // ── The activity strip, for the LONG-FORM roles (Blog Writer, Email Marketing Assistant) ─────
    //
    // ⚠️ The third table this card has to know about, and the reason it was added: a Blog Writer
    // writes to blog_posts and an Email Marketing Assistant to newsletter_issues — never to
    // scheduled_posts, never to assistant_records. So BOTH strips above stayed empty for them, and
    // because the "~Xh saved / £Y ROI" footer is rendered inside the strip, their cards carried no
    // ROI line either, while the Social Media Assistant and Lead Generator beside them carried
    // everything. The ROI figures were never missing: roi-activity.ts prices blog posts and
    // newsletter issues, and get-assistants sends hoursSaved/gbpSaved for every role. They were
    // simply behind a question about posts and records.
    //
    // One branch for both roles, keyed on `lm.kind` from the server: they are the same pipeline
    // (write → wait for a human → send it somewhere), so only the last verb differs.
    const lm = assistant.longformMetrics || null;
    const hasLongformActivity = !!lm && lm.total > 0;

    const _LONGFORM_WORDS = {
        blog:       { total: 'written', inFlight: 'scheduled', delivered: 'published', totalTitle: 'Blog posts drafted by this assistant', deliveredTitle: 'Blog posts live on your site' },
        newsletter: { total: 'written', inFlight: 'scheduled', delivered: 'sent',      totalTitle: 'Emails drafted by this assistant', deliveredTitle: 'Emails delivered to your subscribers' },
    };
    const lWords = (lm && _LONGFORM_WORDS[lm.kind]) || _LONGFORM_WORDS.blog;

    const longformCountsHtml = hasLongformActivity ? `
                <div class="flex items-center gap-3 flex-wrap">
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="${lWords.totalTitle}">
                        <svg class="w-3.5 h-3.5 text-emerald-700" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                        ${lm.total} ${lWords.total}
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="Scheduled or awaiting your approval">
                        <svg class="w-3.5 h-3.5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                        ${lm.inFlight} ${lWords.inFlight}
                    </span>
                    <span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700" title="${lWords.deliveredTitle}">
                        <svg class="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
                        ${lm.delivered} ${lWords.delivered}
                    </span>
                </div>` : '';

    // ── The Campaign Assistant and Brand Designer: their own three counts (get-assistants
    // summaryMetrics). The Campaign card used to show its order mirrors as "records / approved";
    // the Brand Designer card showed nothing at all. Ahead of the records strip for that reason.
    const sm = assistant.summaryMetrics || null;
    const summaryCountsHtml = sm && Array.isArray(sm.items) && sm.items.some((i) => i.n > 0) ? `
                <div class="flex items-center gap-3 flex-wrap">
                    ${sm.items.map((i) => `
                    <span class="inline-flex items-center gap-1 text-xs font-semibold ${i.attention ? 'text-amber-700' : 'text-gray-700'}" title="${_escapeHtml(i.title)}">
                        <span class="w-1.5 h-1.5 rounded-full ${i.attention ? 'bg-amber-500' : 'bg-green-500'}"></span>
                        ${Number(i.n) || 0} ${_escapeHtml(i.label)}
                    </span>`).join('')}
                </div>` : '';

    // Posts win when an assistant somehow has both: a role that publishes is described by what it
    // published. In practice the three are mutually exclusive — the registry gives a role a posts
    // queue, a records queue or a long-form queue, never two of them.
    const countsHtml = postCountsHtml || summaryCountsHtml || recordCountsHtml || longformCountsHtml;

    const metricsHtml = countsHtml ? `
        <div class="mt-3 mb-4 p-3 rounded-xl bg-gray-50 border border-gray-100">
            <div class="flex items-center justify-between gap-2 mb-2">
                ${countsHtml}
            </div>
            ${postCountsHtml && platformPills ? `<div class="flex items-center gap-3 mb-2">${platformPills}</div>` : ''}
            <div class="flex items-center justify-between pt-2 border-t border-gray-200">
                <span class="inline-flex items-center gap-1 text-xs font-semibold text-green-700" title="Time saved this month — matches this assistant's Impact & ROI tab">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    ~${hoursSaved}h saved
                </span>
                ${gbpSaved !== null
                    ? `<span class="text-xs font-bold text-green-700 bg-green-50 px-2 py-0.5 rounded-full">≈ £${gbpSaved.toLocaleString('en-GB', {minimumFractionDigits: 0, maximumFractionDigits: 0})} ROI</span>`
                    : `<button type="button" class="text-xs text-gray-500 cursor-pointer hover:text-green-600 transition" onclick="event.stopPropagation(); window.loadView && window.loadView('settings')" title="Set your hourly rate to see financial ROI">Set rate → ROI</button>`
                }
            </div>
        </div>` : '';

    // Issue #178: per-assistant Quick Actions — replaces the old dashboard-wide "Quick
    // actions" widget with shortcuts scoped to this assistant, using the same per-role
    // labels as its own Data Hub / Review Queue tabs (AssistantDashboardRegistry), so a
    // lead_qualifier card links to "Leads" while a tier1_support_agent links to "Tickets".
    const dReg = window.AssistantDashboardRegistry ? window.AssistantDashboardRegistry.get(assistant.roleKey) : null;
    // The Lead Generator's Leads board (docs/lead-board-plan.md) replaces All leads + Outreach when on.
    const leadBoardChip = !!(dReg && dReg.leadBoard && window.LeadBoardFlag?.isOn(dReg.leadBoard));
    const quickActions = dReg ? [
        ...(leadBoardChip ? [['🎯', dReg.leadBoard.label || 'Leads', 'leadboard']] : []),
        ...(dReg.hideDataHub || leadBoardChip ? [] : [['🗂️', dReg.hubTab?.label || 'Data Hub', 'datahub']]),
        ...(dReg.mentorTab ? [['🧭', dReg.mentorTab.label || 'Suggestions', 'mentor']] : []),
        ...(dReg.mentorPlanTab ? [['🗺️', dReg.mentorPlanTab.label || 'Plan', 'mentorplan']] : []),
        ...(dReg.briefsTab ? [['🎨', dReg.briefsTab.label || 'Briefs', 'briefs']] : []),
        ...(dReg.videosTab ? [['🎬', dReg.videosTab.label || 'Videos', 'videos']] : []),
        ...(dReg.siteAuditTab ? [['🔍', dReg.siteAuditTab.label || 'Website', 'website']] : []),
        ...(dReg.siteEditorTab ? [['🌐', dReg.siteEditorTab.label || 'Website', 'sitebuilder']] : []),
        ...(dReg.hideReviewQueue || leadBoardChip ? [] : [['✅', dReg.reviewQueue?.label || 'Review', 'review-queue']]),
        ...(dReg.hideCalendar ? [] : [['📅', 'Calendar', 'calendar']]),
    ] : [];
    const quickActionsHtml = quickActions.length ? `
        <div class="flex items-center gap-2 flex-wrap mb-4 pt-4 border-t border-gray-50">
            ${quickActions.map(([icon, label, tab]) => `
            <button type="button" onclick="event.stopPropagation(); window._assistantDetailInitialTab='${tab}'; window.routeToAssistantDetail('${assistant.id}')"
                class="btn-secondary px-2.5 py-1.5 text-xs font-semibold border rounded-lg transition">${icon} ${label}</button>`).join('')}
        </div>` : '';

    return `
    <div class="bg-white rounded-2xl border border-gray-200 shadow-sm hover:shadow-md transition-shadow p-6 flex flex-col cursor-pointer group" onclick="window.routeToAssistantDetail('${assistant.id}')">
        <div class="flex justify-between items-start mb-4">
            <div class="w-12 h-12 rounded-xl text-white flex items-center justify-center font-bold text-lg shadow-sm" style="background:${iconColor}">
                ${initial}
            </div>
            ${statusHtml}
        </div>
        <h3 class="text-lg font-bold text-gray-900">${_escapeHtml(assistant.name || '')}</h3>
        <p class="text-sm text-gray-500 mb-4">${_escapeHtml(role)}</p>
        ${goalsHtml}
        ${metricsHtml}
        ${quickActionsHtml}
        <div class="mt-auto pt-4 border-t border-gray-50 flex justify-between items-center">
            <!-- Name and role travel as data attributes: inlined into the onclick, a ' or " in a
                 user-chosen name broke the handler (&#39; decodes back to ' before the JS runs). -->
            <button type="button" data-chat-name="${_escapeHtml(assistant.name || 'Your assistant')}" data-chat-role="${_escapeHtml(role)}" data-chat-role-key="${_escapeHtml(assistant.roleKey || '')}"
               onclick="event.stopPropagation(); const d = this.dataset; window.openAssistantChatModal ? window.openAssistantChatModal('${assistant.id}', d.chatName, d.chatRole, d.chatRoleKey, { resume: true }) : (window.location.href = 'assistant-chat.html?assistantId=${assistant.id}')"
               class="btn-assistant px-3.5 py-1.5 text-xs font-bold border rounded-lg transition cursor-pointer">💬 Chat</button>
            <!-- A real button so keyboard users can open the assistant; the card's own click stays a mouse shortcut. -->
            <button type="button" class="link text-sm font-bold" onclick="event.stopPropagation(); window.routeToAssistantDetail('${assistant.id}')">View Details &rarr;</button>
        </div>
    </div>`;
};

// ==========================================
// 0. HIRE — ONE ENTRY POINT
// ==========================================
// Every "Hire an assistant" button lands on the catalogue (owner, 2026-10-22). With a team already
// working, it goes through SetupWizard.openForNewAssistant, which ALSO lands on the catalogue but
// first scopes the wizard to the new hire (held back until a role is picked) — before, only the My
// Assistants header did that and the other buttons skipped it. A workspace with no working assistant
// is still on its first-hire onboarding, which the plain catalogue route already drives.
window.openHireCatalogue = function() {
    if (window._hasWorkingAssistants && window.SetupWizard?.openForNewAssistant) {
        window.SetupWizard.openForNewAssistant();
        return;
    }
    window.loadView && window.loadView('catalog');
};

// ==========================================
// 1a. DASHBOARD ROSTER + FIRST-HIRE CARD
// ==========================================
// One row per assistant: icon, name, role and the same status badge as its card. Styled by the
// scoped .dash-roster-* CSS in dashboard-content.html.
window.generateTeamRosterHTML = function(assistants) {
    const rows = assistants.map((a) => {
        const { initial, iconColor, statusHtml } = window._assistantIdentity(a);
        return `
        <li>
            <button type="button" class="dash-roster-row" onclick="window.routeToAssistantDetail('${a.id}')">
                <span class="dash-roster-ico" style="background:${iconColor}" aria-hidden="true">${initial}</span>
                <span class="dash-roster-name">
                    <span class="dash-roster-title">${_escapeHtml(a.name || 'Your assistant')}</span>
                    <span class="dash-roster-role">${_escapeHtml(a.role || 'Custom Assistant')}</span>
                </span>
                ${statusHtml}
                <span class="dash-roster-go" aria-hidden="true">&rarr;</span>
            </button>
        </li>`;
    }).join('');
    return `<ul class="dash-roster" aria-label="Your assistants">${rows}</ul>`;
};

// A workspace with no working assistant: one invitation instead of a page of zeros.
window.generateFirstHireCardHTML = function() {
    return `
    <div class="dash-first-hire">
        <h2 class="dash-first-hire-title">Hire your first assistant</h2>
        <p class="dash-first-hire-sub">Each assistant takes one job off your plate — social posts, blog articles, email marketing or finding new leads.</p>
        <button type="button" class="btn-golive px-6 py-3 text-sm font-bold rounded-lg" onclick="window.loadView && window.loadView('catalog')">Hire an assistant</button>
    </div>`;
};

// ==========================================
// 1b. "ADD NEW ASSISTANT" PLACEHOLDER CARD
// ==========================================
// Inviting empty-state / trailing card that guides the user into the hire flow. Styled with the
// scoped plain CSS in assistants-directory.html (.add-asst-*), so it is immune to the prebuilt
// Tailwind build. The copy rotates by index to keep multiple placeholders feeling fresh.
window._ADD_ASSISTANT_COPY = [
    { title: 'Your Next Assistant',   sub: 'Bring a new AI teammate on board to take a task off your plate.' },
    { title: 'Grow Your Team',        sub: 'Expand your AI workforce and delegate even more of your day.' },
    { title: 'Automate Another Task', sub: 'Find the right assistant for your next repetitive chore.' },
];

window.generateAddAssistantPlaceholderHTML = function(index) {
    const pool = window._ADD_ASSISTANT_COPY;
    const copy = pool[(((index || 0) % pool.length) + pool.length) % pool.length];
    const plus = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>`;
    return `
    <div class="add-asst-card" role="button" tabindex="0" aria-label="${copy.title}"
         onclick="window.openHireCatalogue()"
         onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.openHireCatalogue();}">
        <div class="add-asst-ico">${plus}</div>
        <h3 class="add-asst-title">${copy.title}</h3>
        <p class="add-asst-sub">${copy.sub}</p>
        <span class="add-asst-cta">${plus}Hire an assistant</span>
    </div>`;
};

// ==========================================
// 2. FETCH & RENDER ENGINE
// ==========================================
// THE SINGLE renderer for both team grids — the Dashboard's #dashboard-assistants-grid and My
// Assistants' #directory-assistants-grid.
//
// ⚠️ workspace.html used to carry a SECOND copy of this function (plus its own
// generateAssistantCardHTML / initDashboard / initAssistantsDirectory). Because assistants.js loads
// after workspace.html's inline script, these window.* assignments silently overwrote that copy — so
// which half of the behaviour a user actually got was decided by nothing more than the order of two
// <script> tags. Each copy had features the other lacked, so the live product was missing whichever
// features happened to live in the losing file (the setup-wizard auto-open, the in-progress cards
// and the provisioning re-poll among them). The copies were merged here and deleted there. Do not
// reintroduce a definition of any of these four functions in workspace.html.
//
// options.placeholders — render inviting "Add New Assistant" cards (My Assistants page).
window.fetchAndRenderAssistants = async function(containerId, options) {
    const opts = options || {};
    const container = document.getElementById(containerId);
    if (!container) return;

    try {
        // Issue #110 (follow-up): request the SAME window as the assistant detail page's
        // Impact & ROI tab, so these cards' ~Xh / £Y ROI figures match it. That window is
        // now 'all' (see _fetchAndRenderAssistantMetrics) — it was 'month', and before that
        // the server's 'week' default, each of which made a card and the detail tab report
        // the same assistant over different windows and disagree. Keep this in lockstep
        // with _fetchAndRenderAssistantMetrics's default; that is the whole point of it
        // being explicit here.
        // (The merged-away workspace.html copy omitted the period, which is how the two grids could
        // flip back to a week window after an archive/pause re-render.)
        const [res, ipRes] = await Promise.all([
            // Shared, write-invalidated cache (src/components/cached-fetch.js): the dashboard and the
            // directory both open on this list. The provisioning poll passes { fresh: true }.
            window.bmsCachedFetch
                ? window.bmsCachedFetch.assistants({ fresh: !!(options && options.fresh) })
                : fetch('/.netlify/functions/get-assistants?period=all'),
            fetch('/.netlify/functions/get-in-progress-assistants'),
        ]);
        if (!res.ok) throw new Error("Failed to fetch");

        const data = await res.json();
        const ipData = ipRes.ok ? await ipRes.json() : { items: [] };
        const inProgress = ipData.items || [];
        container.innerHTML = ''; // Clear the "Gathering your team..." placeholder

        // AC1.4: any assistant at all — even one still provisioning — means onboarding is done, so
        // unlock the nav live rather than waiting for the next page load.
        if ((data.assistants || []).length > 0) window.markOnboardingComplete?.();

        // US1 AC1.1: in-progress "Onboarding" cards render at the TOP of both grids. Their markup and
        // action handlers stay in workspace.html (window.generateInProgressCardHTML / _inProgressItems).
        window._inProgressItems = window._inProgressItems || {};
        inProgress.forEach(it => {
            const key = it.kind === 'draft' ? `draft-${it.draftId}` : `val-${it.assistantId}`;
            window._inProgressItems[key] = it;
            if (window.generateInProgressCardHTML) {
                container.insertAdjacentHTML('beforeend', window.generateInProgressCardHTML(it, key));
            }
        });

        // US6 AC5.3: archived assistants are removed from active views (history kept server-side).
        // pending/failed/blocked are excluded because they render as in-progress cards above — without
        // that filter a provisioning assistant appears TWICE, once in each form.
        const visible = (data.assistants || []).filter(a =>
            a.lifecycleStatus !== 'archived' && a.status !== 'cancelled' &&
            a.status !== 'pending' && a.status !== 'failed' && a.status !== 'blocked');

        // US4: keep polling while anything is still validating, and toast when one goes ready. Lives in
        // workspace.html because it owns the toast + validation-meta state; called here because this is
        // the render it needs to re-trigger.
        const startPoll = () => window._maybeStartProvisioningPoll?.(containerId, inProgress);
        // Read by openHireCatalogue: "add another assistant" vs a first hire.
        window._hasWorkingAssistants = visible.length > 0;

        // The Dashboard's grid is a one-line-per-assistant roster (layout review, 2026-10-22): the
        // full cards live on My Assistants. Read from the container, not only `opts`, because
        // workspace.html and the provisioning poll re-render this grid by id with no options.
        if (opts.roster || container.dataset.render === 'roster') {
            // No working assistant yet → the Dashboard swaps its value tiles, heatmap and widgets
            // (all zeros) for a hire card. In-progress cards above still show while one is set up.
            document.getElementById('dash-root')?.classList.toggle('dash-first-visit', visible.length === 0);
            if (visible.length === 0) {
                if (inProgress.length === 0) container.insertAdjacentHTML('beforeend', window.generateFirstHireCardHTML());
            } else {
                container.insertAdjacentHTML('beforeend', window.generateTeamRosterHTML(visible));
            }
            startPoll();
            return;
        }

        if (opts.placeholders) {
            // My Assistants always guides the user with placeholder cards instead of empty text.
            // Empty team → a full row of 3 invitations. With assistants present, show them and
            // fill the first row to 3 (1 active → 2 placeholders, 2 → 1), and always keep at least
            // one trailing "Add New" placeholder once there are 3+ assistants.
            visible.forEach(assistant => {
                container.insertAdjacentHTML('beforeend', window.generateAssistantCardHTML(assistant));
            });
            const placeholderCount = visible.length === 0 ? 3 : (visible.length < 3 ? 3 - visible.length : 1);
            for (let i = 0; i < placeholderCount; i++) {
                container.insertAdjacentHTML('beforeend', window.generateAddAssistantPlaceholderHTML(i));
            }
            startPoll();
            return;
        }

        // "Your team is empty" only when there is genuinely nothing to show. An assistant mid-setup is
        // NOT an empty team, and this branch assigns innerHTML — writing it here would wipe the
        // in-progress cards inserted above and tell the user they have no team while one is provisioning.
        if (visible.length === 0 && inProgress.length === 0) {
            container.innerHTML = `
              <div class="col-span-full py-12 text-center text-gray-500 font-medium bg-white rounded-2xl border border-gray-100 shadow-sm">
                  Your team is currently empty. <a href="#" onclick="window.openHireCatalogue(); return false" class="link">Hire an assistant</a>.
              </div>`;
            return;
        }

        visible.forEach(assistant => {
            container.insertAdjacentHTML('beforeend', window.generateAssistantCardHTML(assistant));
        });
        startPoll();
    } catch (error) {
        container.innerHTML = `
          <div class="col-span-full py-10 text-center bg-white rounded-2xl border border-gray-100 shadow-sm">
              <p class="text-sm font-bold text-gray-900">We couldn't load your team</p>
              <p class="text-sm text-gray-500 mt-1">Check your connection and try again.</p>
              <button type="button" data-team-retry class="btn-secondary mt-3 px-4 py-2 text-sm font-bold border rounded-lg cursor-pointer">Try again</button>
          </div>`;
        container.querySelector('[data-team-retry]')?.addEventListener('click', () => window.fetchAndRenderAssistants(containerId, options));
    }
};

// ==========================================
// 3. SPA ROUTER INITIALIZATION HOOKS
// ==========================================
// Merged from the shadowed workspace.html copy — see the note on fetchAndRenderAssistants above. The
// engagement widget, the welcome heading and the setup-wizard auto-open all lived ONLY in that copy,
// so while it was being overwritten none of the three ran on the dashboard.
window.initDashboard = async function() {
    // Independent: the engagement cards (onboarding sync + Time Saved) and the assistants grid share
    // nothing, and awaiting one before the other put up to four round trips in a row in front of
    // the grid.
    await Promise.all([
        window._renderDashboardEngagement?.(),
        window.fetchAndRenderAssistants('dashboard-assistants-grid'),
    ]);

    // Show "Welcome." for first-time visitors; "Welcome back." for returning users.
    const welcomeEl = document.getElementById('dash-welcome-heading');
    if (welcomeEl) {
        if (!window._firstLoginWelcomeSeen) {
            welcomeEl.textContent = 'Welcome.';
            // Mark as seen so subsequent visits show "Welcome back."
            window._firstLoginWelcomeSeen = true;
            fetch('/.netlify/functions/update-profile', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fieldKey: 'firstLoginWelcomeSeen', value: true }),
            }).catch(() => {});
        } else {
            welcomeEl.textContent = 'Welcome back.';
        }
    }

    // US1 AC1 — the setup wizard auto-slides in for users still onboarding when the dashboard loads
    // (unless they've collapsed it or already finished).
    if (window.SetupWizard && typeof window.SetupWizard.refresh === 'function') {
        window.SetupWizard.refresh({ autoOpen: true });
    }
};

window.initAssistantsDirectory = async function(loadViewCb) {
    await window.fetchAndRenderAssistants('directory-assistants-grid', { placeholders: true });

    const catalogBtn = document.getElementById('route-to-catalog-from-dir');
    // dataset.bound, from the merged-away copy: this initialiser re-runs on every navigation to My
    // Assistants, and addEventListener stacks — without the guard the wizard opened once per visit
    // the user had made this session.
    if (catalogBtn && !catalogBtn.dataset.bound) {
        catalogBtn.dataset.bound = 'true';
        // US8 AC3 — the catalogue first; see openHireCatalogue.
        catalogBtn.addEventListener('click', () => window.openHireCatalogue());
    }

    // Issue #134: disabled ("coming soon") in the markup — no click routing to wire up.
};

// ==========================================
// 4. ASSISTANT DETAIL CONTROLLER (The Control Room)
// ==========================================

// Name generator pool
const _namePool = [
    'Aria', 'Nova', 'Echo', 'Sage', 'Luna', 'Atlas', 'Ember', 'Orion',
    'Lyra', 'Zara', 'Finn', 'Cleo', 'Rex', 'Mira', 'Axel', 'Skye',
    'Juno', 'Blaze', 'Ivy', 'Max', 'Stella', 'Cole', 'Pip', 'Dawn',
    'Felix', 'Nova', 'Cyra', 'Dex', 'Wren', 'Lux'
];
let _namePoolIdx = Math.floor(Math.random() * _namePool.length);

function _detailSetVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val || '';
}

// Posting Frequency is now a discrete <select>. A legacy/custom stored value (free text like
// "twice a day", or a key like "3x_week") won't match a built-in option, so inject it as a
// selectable option to preserve it — the backend cadence parser still understands it.
// A stored frequency that isn't one of the options still has to be shown — dropping it would
// silently rewrite the user's setting the next time they saved anything else on this form.
//
// But it must not be shown as if it were a valid choice. It gets appended LABELLED as unreadable,
// so the one place a broken cadence is guaranteed to be seen says so. (Before: appended verbatim,
// which made a sentence the scheduler could not parse look exactly like "3 times a week".)
function _setFrequencySelect(val) {
    const sel = document.getElementById('edit_frequency');
    if (!sel) return;

    // Populate from the scheduler's catalogue on first use. Markup carries no options of its own:
    // a hardcoded list here is a copy that can fall out of step with what the engine understands.
    if (!sel.childElementCount) {
        for (const c of (window.PostingCadence?.all || [])) {
            const opt = document.createElement('option');
            opt.value = c.label;
            opt.textContent = c.postsPerWeek > 0 ? c.label : `${c.label} (no automatic scheduling)`;
            sel.appendChild(opt);
        }
    }

    const value = (val || '').toString();
    if (value && !Array.from(sel.options).some(o => o.value === value)) {
        const opt = document.createElement('option');
        opt.value = value;
        const readable = window.PostingCadence?.isActive?.(value);
        opt.textContent = readable ? value : `${value} — not readable, pick one above`;
        sel.appendChild(opt);
    }
    sel.value = value;
}

// ── Posting Schedule (frequency + days + times + timezone) ──────────────────────────────
// Stored on onboarding_context: posting_frequency, posting_days[], posting_times[], posting_timezone.
const _POSTING_DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const _POSTING_DEFAULT_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const _POSTING_DEFAULT_TIMES = ['09:00'];
const _POSTING_DEFAULT_TZ = 'Europe/London';
const _POSTING_DEFAULT_FREQ = '3 times a week';

function _normaliseTime(v) {
    const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// Build one removable time-input row. Inputs/removal notify the autosave via the global hook.
function _addPostingTimeRow(value) {
    const list = document.getElementById('posting-times-list');
    if (!list) return;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:0.5rem';
    row.innerHTML = `
        <input type="time" value="${_normaliseTime(value) || '09:00'}" class="posting-time-input border border-gray-300 rounded-lg p-2.5 text-sm bg-white focus:ring-2 focus:ring-emerald-700 transition shadow-sm">
        <button type="button" class="posting-time-remove text-gray-500 hover:text-red-500 transition cursor-pointer" title="Remove time" aria-label="Remove time">✕</button>`;
    row.querySelector('.posting-time-input').addEventListener('input', () => window._postingScheduleChanged && window._postingScheduleChanged());
    row.querySelector('.posting-time-remove').addEventListener('click', () => {
        row.remove();
        window._postingScheduleChanged && window._postingScheduleChanged();
    });
    list.appendChild(row);
}

function _renderPostingTimes(times) {
    const list = document.getElementById('posting-times-list');
    if (!list) return;
    list.innerHTML = '';
    const clean = (Array.isArray(times) ? times : []).map(_normaliseTime).filter(Boolean);
    (clean.length ? clean : _POSTING_DEFAULT_TIMES).forEach(t => _addPostingTimeRow(t));
}

function _collectPostingTimes() {
    const inputs = Array.from(document.querySelectorAll('#posting-times-list .posting-time-input'));
    const seen = new Set();
    const out = [];
    inputs.forEach(el => {
        const t = _normaliseTime(el.value);
        if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    });
    return out.sort();
}

function _collectPostingDays() {
    return _POSTING_DAY_KEYS.filter(d => document.getElementById('edit_day_' + d)?.checked);
}

// Write the schedule the engine will ACTUALLY run, under the Preferred Days checkboxes, live as the
// controls change.
//
// The controls read as additive — tick five days, get five posts — and they are not: the FREQUENCY
// sets the rate, and selectWeeklySlots picks which of the ticked days carry it. A Blog Writer set to
// "Weekly" with Mon-Fri ticked publishes once, on Wednesday, and nothing on this page said so. The
// user finds out by watching four days a week stay empty.
//
// ⚠️ The pattern comes from window.PostingCadence.weeklyPattern — the scheduler's own
// selectWeeklySlots, stringified into the constants bundle. Do NOT reimplement the day-picking here;
// a private copy that disagrees with the engine is exactly the bug this page has already had once,
// when a hand-rolled regex reported a dead autopilot as Active for weeks.
window._syncScheduleOutcome = function () {
    const outcomeEl = document.getElementById('posting-days-outcome');
    const narrowEl = document.getElementById('posting-days-narrowed');
    if (!outcomeEl) return;
    const hideNarrow = () => { if (narrowEl) { narrowEl.textContent = ''; narrowEl.classList.add('hidden'); } };

    const freq = document.getElementById('edit_frequency')?.value || '';
    const days = _collectPostingDays();
    const times = _collectPostingTimes();

    // Fail safe: without the constants bundle, say nothing rather than guess.
    const cadence = window.PostingCadence;
    if (!cadence?.read || !cadence?.weeklyPattern) {
        outcomeEl.textContent = 'Days you allow posting on. Your frequency decides how many of them are used.';
        hideNarrow();
        return;
    }

    const reading = cadence.read(freq);
    if (reading.kind === 'on_demand') {
        outcomeEl.textContent = 'On demand — nothing is drafted automatically, so these days aren’t used.';
        hideNarrow();
        return;
    }
    if (reading.kind === 'unrecognised') {
        // Their choice was not "off" — we simply can't parse it. Say so here rather than letting the
        // days line imply a working schedule.
        outcomeEl.textContent = 'Days you allow posting on.';
        if (narrowEl) {
            narrowEl.textContent = `We can’t read “${freq}” as a posting rate, so nothing will be drafted. Pick a frequency from the list above.`;
            narrowEl.classList.remove('hidden');
        }
        return;
    }

    if (!days.length || !times.length) {
        outcomeEl.textContent = 'Pick at least one day and one time, or nothing can be scheduled.';
        hideNarrow();
        return;
    }

    const pattern = cadence.weeklyPattern(days, times, freq);
    const usedDays = _POSTING_DAY_KEYS.filter(d => pattern.some(p => p.day === d));
    const dayNames = usedDays.map(d => _AUTOPILOT_DAY_LABEL[d]).join(', ');
    const n = pattern.length;
    const timesLabel = Array.from(new Set(pattern.map(p => p.time))).sort().join(', ');
    // weeklyPattern rounds a sub-weekly cadence up to one slot; computeScheduleSlots then only uses
    // it in every Nth week. Saying "1 post a week" for a fortnightly or monthly rate overstates it
    // by that factor, which is the same kind of gap this whole outcome line exists to close.
    const stride = reading.postsPerWeek < 1 ? Math.max(2, Math.round(1 / reading.postsPerWeek)) : 1;
    outcomeEl.textContent = stride > 1
        ? `${n} post${n === 1 ? '' : 's'} every ${stride} weeks — ${dayNames} at ${timesLabel}.`
        : `${n} post${n === 1 ? '' : 's'} a week — ${dayNames} at ${timesLabel}.`;

    // Ticked more days than the rate can fill. Not an error, but it is the whole misunderstanding,
    // so name the unused days and the control that would use them.
    const unused = days.filter(d => !usedDays.includes(d));
    if (unused.length && narrowEl) {
        narrowEl.textContent = `${unused.map(d => _AUTOPILOT_DAY_LABEL[d]).join(', ')} won’t be used at this frequency — raise the frequency above to publish on more of the days you’ve picked.`;
        narrowEl.classList.remove('hidden');
    } else {
        hideNarrow();
    }
};

// Content Pillars are stored as a discrete array. Parse the comma/semicolon/newline-separated
// entry field into a deduped, trimmed list of up to 5 themes.
// The shared splitter (src/public/content-pillars.js), so these chips are exactly the pillars the
// post writer rotates through. The inline fallback only covers the script failing to load.
function _parsePillars(raw) {
    if (window.ContentPillars) return window.ContentPillars.parsePillars(raw);
    return String(Array.isArray(raw) ? raw.join(',') : raw ?? '').split(/[,;\n·•|]/).map(p => p.trim()).filter(Boolean).slice(0, 5);
}


// Brief fields that auto-grow with their content. These can hold a lot of text (especially the
// AI-wand fields), so they're rendered as textareas that expand to keep everything visible —
// no inner scrollbar, no truncation. Heights must be recomputed when a hidden tab is revealed,
// since scrollHeight is 0 while the panel is display:none.
/**
 * A GET through the shared, write-invalidated cache (src/components/cached-fetch.js), for lists the
 * detail page and its Settings sections both read: the page load read the assistant's rules twice,
 * and opening Settings read them (and the notification choices) again. Any write clears the cache,
 * so a change the user makes is never answered from an old copy.
 */
function _cachedGet(url) {
    return window.bmsCachedFetch ? window.bmsCachedFetch(url, { ttlMs: 300000 }) : fetch(url);
}

/**
 * One-shot prefetch for the detail page. initAssistantDetail used to wait for get-assistant-context
 * before starting any of the page's other reads, so on a first visit two waves of cold functions ran
 * one after the other (measured on staging 2026-11-06: ~1.7 s, then 1.4–3.6 s more). The reads that
 * need only the assistant's id start beside it instead; each loader takes its answer ONCE, and any
 * later call (a refresh, a period toggle) goes to the network as before, so nothing is served stale.
 */
const _detailPrefetched = new Map();
function _prefetchDetail(urls) {
    _detailPrefetched.clear();
    urls.forEach((u) => _detailPrefetched.set(u, fetch(u, { credentials: 'same-origin' }).catch(() => null)));
}
function _fetchPrefetched(url) {
    const p = _detailPrefetched.get(url);
    if (!p) return fetch(url);
    _detailPrefetched.delete(url);
    return p.then((r) => r || fetch(url));
}

const _AUTOGROW_FIELDS = ['edit_problem', 'edit_core_message', 'edit_audience', 'edit_tone', 'edit_objections'];

// The Website Assistant's editor (src/components/assistant-site-editor.js, ~2,000 lines) is loaded the
// first time a Website Assistant needs it, not on every workspace page. Calls made while it loads run
// in order once it has (init before activate). media-picker.js and dialogs.js stay on the page: the
// chat and the asset library use them too.
let _siteEditorLoading = null;
function siteEditor(fn) {
    if (window.AssistantSiteEditor) { fn(window.AssistantSiteEditor); return; }
    if (!_siteEditorLoading) {
        _siteEditorLoading = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = '/src/components/assistant-site-editor.js';
            s.onload = () => resolve(window.AssistantSiteEditor);
            s.onerror = () => { _siteEditorLoading = null; s.remove(); reject(new Error('The website editor didn\'t load.')); };
            document.head.appendChild(s);
        });
    }
    _siteEditorLoading.then((ed) => ed && fn(ed)).catch((err) => {
        const host = document.querySelector('[data-site-host="website"]');
        if (host && !host.children.length) host.innerHTML = `<p class="text-sm text-gray-700 text-center p-5">${err.message} Reload the page to try again.</p>`;
    });
}

function _autoGrowField(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
}

function _initBriefAutoGrow() {
    _AUTOGROW_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        if (!el || el.dataset.autogrow) return;
        el.dataset.autogrow = '1';
        el.addEventListener('input', () => _autoGrowField(el));
    });
    // Pillars are records (src/components/pillar-list.js). Nobody types in the hidden #edit_pillars:
    // only the AI wand and the strategy fix write text there. Mark it so the next autosave sends
    // that text and the server reconciles the records to it; otherwise the save leaves them alone.
    const pillarsEl = document.getElementById('edit_pillars');
    if (pillarsEl && !pillarsEl.dataset.textsync) {
        pillarsEl.dataset.textsync = '1';
        pillarsEl.addEventListener('input', () => { window._pillarsTextDirty = true; });
    }
}

function _resizeBriefAutoGrow() {
    _AUTOGROW_FIELDS.forEach(id => _autoGrowField(document.getElementById(id)));
    // Per-assistant Assistant Rules rows (#tab-rules) are built dynamically and hit the
    // same display:none / scrollHeight:0 problem — recompute their height too.
    document.querySelectorAll('#assistant-rules-editor .ar-input, #strict-rules-list .sr-input').forEach(_autoGrowField);
}

// ── Assistant-detail tab switching (event delegation) ─────────────────────────
// Two levels of tabs on the detail page:
//   • Main tabs (.main-tab-btn → #maintab-*): Overview / Goals / Automation / Configuration.
//   • Child tabs (.detail-tab-btn → #tab-*): the Configuration sub-sections, nested inside
//     the Configuration main tab.
// Both are bound ONCE at module load on the document, not per-button inside initAssistantDetail.
// The detail view is re-injected via innerHTML on every navigation, so per-button
// addEventListener handlers attached during init are brittle: they break if init
// throws before reaching them, if the buttons are re-rendered after binding, or if a
// stale set of nodes is matched. Delegation resolves the target at click time, so it
// works regardless of when/whether init ran and survives any view re-injection.

// Activate a main tab by name ('datahub' | 'goals' | 'activity'). Exposed so other code
// (deep-links, attention CTAs, child-tab clicks) can surface the right section.
// Set up, Design, Pages and Publish are the Website tab's sub tabs (owner, 2026-11-06). An old name opens that sub tab.
/** Tab names retired into the Engagement tab's sections (assistant-engagement.js SECTION_OF). */
const _ENGAGEMENT_OLD_TABS = ['comments', 'messages', 'engage'];
const _SITE_SUBTAB_OF = { sitesetup: 'setup', sitedesign: 'design', sitepages: 'pages', sitepublish: 'publish' };
// The chat docked on the right of the assistant page (owner, 2026-11-06, first beside the Social Media Assistant's
// Posts). Fix pipeline #114 (prod, 2026-12-01): on EVERY main tab of every role, not a per-role list of tabs — the
// registry's chatDocksOn is the one rule. The tabs are moved into ONE box and that box is docked (ChatPane.dock), so
// switching tabs keeps the same conversation on screen, mid-sentence. A tab that docks its own chat beside its own
// work (registry OWN_CHAT_TABS: Briefs, Videos, Campaigns, the Mentor's two, Website) is left out of the box, and
// this panel steps aside there for that tab's own pane (the same ChatPane, with the same header). No draftTarget:
// nothing is open here, so a post drafted in this chat is saved as a new post, as in the pop-up chat. The page's
// Chat button brings up whichever docked chat is on screen (ChatPane.focusOnScreen). The view is re-injected per
// load, so nothing here needs undoing.
let _tabChat = null;
function _setupTabChat(cfg, data) {
    _tabChat?.dock.destroy();
    _tabChat = null;
    const reg = window.AssistantDashboardRegistry;
    const root = document.getElementById('assistant-detail-content');
    if (!reg?.chatDocksOn || !root || !window.ChatPane?.available?.()) return;
    const tabOf = (p) => p.id.replace(/^maintab-/, '');
    // Set up again on the same page (a second call): the box from last time is reused, never nested.
    const panels = [...root.querySelectorAll(':scope > .main-tab-content[role="tabpanel"], #tabchat-work > .main-tab-content[role="tabpanel"]')]
        .filter((p) => reg.chatDocksOn(cfg, tabOf(p)));
    if (!panels.length) return;
    let work = document.getElementById('tabchat-work');
    if (!work) {
        work = document.createElement('div');
        work.id = 'tabchat-work';
        panels[0].parentNode.insertBefore(work, panels[0]);
    }
    panels.forEach((p) => { if (p.parentNode !== work) work.appendChild(p); });
    _tabChat = {
        docksOn: (tab) => reg.chatDocksOn(cfg, tab),
        dock: window.ChatPane.dock(work, {
            prefix: 'tabchat', storageKey: 'bms-tab-chat-on',
            pane: () => ({
                assistantId: data.id, assistantName: data.name, roleKey: data.roleKey,
                rememberKey: `bms-tab-chat:${data.id}`,
                placeholder: cfg.tabChat?.placeholder,
                draftTarget: () => null,
            }),
        }),
    };
    // The tab the page is about to land on (the HTML default is still active here): a role landing on a tab with
    // its own chat must not open a hidden second one. _activateMainTab syncs again on every switch.
    _syncTabChat(window._detailDefaultMainTab || document.querySelector('.main-tab-btn.active-tab')?.dataset.maintab);
}
function _syncTabChat(name) {
    if (!_tabChat) return;
    const here = _tabChat.docksOn(name);
    // Inline: the dock's own CSS sets display:grid, which would beat the hidden attribute.
    _tabChat.dock.layout.style.display = here ? '' : 'none';
    if (here && !_tabChat.dock.isOn() && _tabChat.dock.wanted()) _tabChat.dock.setOn(true, false);
}
window._activateMainTab = function(name) {
    // Leads board on: All leads / Outreach / Conversations are replaced, so any request for them
    // (notification, dashboard, inbox reconnect, an old link, in-app jumps) lands on Leads.
    name = window.AssistantLeadBoard?.redirectTab?.(name) ?? name;
    const siteSubtab = _SITE_SUBTAB_OF[name];
    if (siteSubtab) name = 'sitebuilder';
    // The retired Conversations tab is now stages 2–4 of a staged Outreach tab. Old links,
    // bookmarks and in-app buttons still say 'conversations'; they land on Outreach instead.
    if (name === 'conversations' && window.AssistantLeadOutreach?.isStaged()) {
        name = 'review-queue';
        window._assistantDetailInitialRqStatus = window._assistantDetailInitialRqStatus || 'conversations';
    }
    // The retired Comments, Engage and Messages tabs are sections of the Engagement tab (2026-12-21).
    // Notifications, chat links and bookmarks still say the old names; they open the right section.
    const engagementSection = _ENGAGEMENT_OLD_TABS.includes(name) ? name : null;
    if (engagementSection) name = 'engagement';
    // The strip belongs to the landing tab only; re-judged after the tab has switched.
    setTimeout(() => window._renderNeedsYou?.(), 0);
    _syncTabChat(name);
    // A link from a docked chat can change tab while one is full screen: its panel hides, and the page must scroll again.
    const fullPanel = document.querySelector('.main-tab-content[data-rq-full]');
    if (fullPanel && fullPanel.id !== `maintab-${name}`) window._tabSetFull(fullPanel.id.replace('maintab-', ''), false);
    document.querySelectorAll('.main-tab-btn').forEach(b => {
        const on = b.dataset.maintab === name;
        b.classList.toggle('active-tab', on);
        // The class is only the look; a screen reader reads which tab is open from aria-selected,
        // and roving tabindex keeps Tab to one stop on the strip (arrows move between tabs).
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('.main-tab-content').forEach(c => c.classList.toggle('hidden', c.id !== 'maintab-' + name));
    // Leads board (step 4): a finder tab opened from "Find more leads" gets its Back to leads bar, and
    // Leads stays highlighted while its own button is tucked away. No-op unless the board is on.
    window.AssistantLeadBoard?.onTab?.(name);
    // Which tabs a role shows is settled by now, so the strips' widths are final.
    _syncTabScrollerFade();
    // Recompute auto-grow heights now panels are visible (scrollHeight was 0 while hidden).
    _resizeBriefAutoGrow();
    // Signal Inbox renders lazily — init() already fetched (its counts feed the tab badge), so
    // this only paints. Cheap and idempotent.
    if (name === 'signals') window.AssistantSignalInbox?.activate();
    // Discussions likewise — init() already fetched for the new-threads badge.
    if (name === 'discussions') window.AssistantDiscussions?.activate();
    // Engagement likewise — its three sources already fetched for the badge. An old tab name
    // ('comments' / 'messages' / 'engage', mapped above) opens its section.
    if (name === 'engagement') window.AssistantEngagement?.activate(engagementSection);
    if (name === 'watchlist') window.AssistantWatchList?.activate();
    if (name === 'leadboard') window.AssistantLeadBoard?.activate();
    // Campaigns renders lazily for the same reason — init() already fetched, because the count
    // feeds both the tab badge and the control strip above the tab bar.
    if (name === 'campaigns') window.AssistantCampaigns?.activate();
    if (name === 'email-campaigns') window.AssistantEmailCampaigns?.activate();
    // Briefs (Brand Designer) renders lazily too — init() already fetched for the badge.
    if (name === 'briefs') window.AssistantBriefs?.activate();
    if (name === 'videos') window.AssistantVideos?.activate();
    // Overview (Business Mentor) — init() already fetched; this only repaints.
    if (name === 'mentor') window.AssistantMentorOverview?.activate();
    // Plan (Business Mentor, Phase 2) — init() already fetched; this repaints and resumes any poll.
    if (name === 'mentorplan') window.AssistantMentorPlan?.activate();
    // Website (Mystery Shopper) likewise — init() already fetched for the badge.
    if (name === 'website') window.AssistantSiteAudit?.activate();
    // Website (Website Assistant) — the editor and preview; init() already fetched the site.
    // No sub tab named: it comes back on the one that was open.
    if (name === 'sitebuilder') siteEditor((ed) => ed.activate('website', siteSubtab));
    // …and what the site brings in, each its own tab, rendered by the same editor.
    if (name === 'siteenquiries') siteEditor((ed) => ed.activate('enquiries'));
    if (name === 'siteorders') siteEditor((ed) => ed.activate('orders'));
    if (name === 'sitebookings') siteEditor((ed) => ed.activate('bookings'));
    if (name === 'sitelistings') siteEditor((ed) => ed.activate('listings'));
    // Strategy resolved its gate (and loaded) on init — activation only paints.
    if (name === 'strategy') window.AssistantStrategy?.activate();
    // A hub whose rows change in the background (the Campaign Assistant's Orders) re-reads on open.
    if (name === 'datahub') window.AssistantDataHub?.activate?.();
    // Load the assistant-scoped review queue when the tab is first opened. detailRqOpenStatus
    // branches on window._detailReviewQueue.kind (posts vs records) internally.
    if (name === 'review-queue') {
        // A deep-link can name the COLUMN as well as the tab. The outreach mailbox connect flow
        // uses it to come back on Approved, where the lead being sent now sits — landing on Review
        // would show a list that lead has just left. Validated against the column table and
        // consumed once, so a later tab switch goes back to the default.
        const wantedCol = window._assistantDetailInitialRqStatus;
        window._assistantDetailInitialRqStatus = null;
        // A staged Outreach tab (the Lead Generator) draws its own stage strip and picks what goes
        // under it; it understands the old column names too ('approved' from the mailbox connect
        // return, 'conversations' from the retired tab).
        const staged = window.AssistantLeadOutreach?.isStaged();
        if (staged) window.AssistantLeadOutreach.activate(wantedCol);
        const renderDone = staged ? null : detailRqOpenStatus(_DETAIL_RQ_COLUMNS[wantedCol] ? wantedCol : 'review');
        // Populate every lifecycle column's count, not just the one being rendered.
        window._detailRqRefreshColumnCounts?.();
        // Issue #180 follow-up: a chat "review & approve" link can name the exact post it
        // just drafted (window._assistantDetailInitialPostId, set by workspace.html's
        // ?postId= deep-link) — pop the review modal to it once the list has rendered and
        // warmed the post cache (openPostReview falls back to its own fetch either way).
        const openPostId = window._assistantDetailInitialPostId;
        if (openPostId != null) {
            window._assistantDetailInitialPostId = null;
            Promise.resolve(renderDone).then(() => window.openPostReview?.(openPostId));
        }
    }
    // Re-read the Data Hub each time it's opened, so records produced after page-load —
    // discovery-promoted leads, chat/integration records, Review-Queue approvals — appear
    // without a full reload. init() already ran at page setup; this only refetches.
    if (name === 'datahub') {
        // A "post failed to publish" notification deep-links to the exact post (Request 6).
        // Register the focus before refreshing so it lands on the render that follows.
        const focusPostId = window._assistantDetailFocusPostId;
        if (focusPostId != null) {
            window._assistantDetailFocusPostId = null;
            window.AssistantDataHub?.focusRecord(focusPostId);
        }
        // Each tab kind refreshes only its own module: a Data Hub left over from an assistant opened
        // earlier in this single-page session must not paint over the Emails or Shop tab.
        const hubKind = window._detailHubKind;
        if (hubKind === 'mailbox') window.AssistantMailbox?.refresh?.();
        else if (hubKind === 'shop') window.AssistantShop?.refresh?.();
        else window.AssistantDataHub?.refresh();
    }
    // Render the per-assistant Calendar on first open (component scopes calendar.js to this assistant).
    if (name === 'calendar') window.AssistantCalendar?.show();
    // Render the My Content library on first open (component reuses my-content.html/.js).
    if (name === 'mycontent') window.AssistantMyContent?.show();
};

/** Mark which edges of a tab strip have tabs scrolled out of view (all strips when none given). */
// Widths aren't final when a tab first opens (fonts, role tabs being shown), so each strip is also
// watched for size changes. The view is re-injected per navigation; the WeakSet observes each new
// strip once, and a detached one is simply never resized again.
const _tabScrollerSeen = new WeakSet();
const _tabScrollerRO = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => entries.forEach((e) => {
        const s = e.target.closest('.tab-scroller');
        if (s) _syncTabScrollerFade(s);
    }))
    : null;
function _syncTabScrollerFade(el) {
    (el ? [el] : document.querySelectorAll('.tab-scroller')).forEach((s) => {
        if (_tabScrollerRO && !_tabScrollerSeen.has(s)) {
            _tabScrollerSeen.add(s);
            // The strip itself, plus each tab: a tab a role un-hides widens the content without
            // resizing the strip, and only the tab's own box reports that.
            [s, ...s.querySelectorAll('[role="tab"]')].forEach((n) => _tabScrollerRO.observe(n));
        }
        s.classList.toggle('is-clipped-start', s.scrollLeft > 4);
        s.classList.toggle('is-clipped-end', s.scrollLeft + s.clientWidth < s.scrollWidth - 4);
    });
}

// Overview-card links into a Posts column ("Waiting for your review", "N posts failed to publish").
// The column goes through the tab's own deep-link, so ONE load runs: activating the tab and then
// opening the column separately started two, and the slower one painted over the column the user
// asked for. The panel sits screens below the card on a phone, so bring it into view and put focus
// on the column — otherwise the click looks like it did nothing.
window._openDetailRqColumn = function(statusKey) {
    window._assistantDetailInitialRqStatus = statusKey;
    window._activateMainTab('review-queue');
    // An instant jump, not smooth: a smooth scroll is dropped when the page is repainting under it,
    // and the tab switch above does exactly that, so it could leave the user where they were.
    document.getElementById('maintab-review-queue')?.scrollIntoView({ block: 'start' });
    // The column strip scrolls sideways on a phone and Needs attention sits off its right edge.
    const col = document.querySelector(`.detail-rq-col[data-status="${statusKey}"]`);
    col?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    col?.focus({ preventScroll: true });
};

// Open the role's landing tab (SMM/Blog → 'review-queue'; everyone else the markup default,
// Data Hub). Falls back to the first tab the role actually shows, so a role that hides its
// default can never leave the page with every panel closed.
function _activateDefaultMainTab() {
    const wanted = window._detailDefaultMainTab;
    _syncTabScrollerFade(); // the early return below skips _activateMainTab, which also does this
    const visible = (n) => n && document.querySelector(`.main-tab-btn[data-maintab="${n}"]:not(.hidden)`);
    const name = visible(wanted) ? wanted
        : (document.querySelector('.main-tab-btn:not(.hidden)')?.dataset.maintab || null);
    if (!name) return;
    // Already where we want to be (the markup default, Data Hub, for roles that keep it) — don't
    // re-activate, or the tab's on-open hooks would refetch what init() just loaded.
    const btn = document.querySelector(`.main-tab-btn[data-maintab="${name}"]`);
    const panel = document.getElementById('maintab-' + name);
    if (btn?.classList.contains('active-tab') && panel && !panel.classList.contains('hidden')) return;
    window._activateMainTab(name);
}

// ── Assistant-detail scoped Review Queue ─────────────────────────────────────
// Mirrors the global rqOpenStatus/rqRenderGroups in workspace.html but scopes all
// fetches to window._currentAssistantId so only this assistant's content shows.

/**
 * Amber count on the Review tab button.
 *
 * The badge markup carries BOTH `hidden` and `inline-flex`. They have equal specificity and
 * `.inline-flex` is emitted after `.hidden` in style.css, so toggling the class alone leaves an
 * empty amber pill sitting next to "Review" on every assistant with an empty queue. Pin
 * style.display too — the same fix assistant-signal-inbox.js already applies to its own badge.
 */
function _setDetailRqTabBadge(count) {
    const el = document.getElementById('detail-rq-pending-badge');
    if (!el) return;
    // ⚠️ Records queues get NO pill, because they are the only ones that also carry a parenthetical.
    // "Outreach (23) 12" put two different quantities on one button — 23 records across the tab's
    // four columns, 12 of them awaiting review — with nothing on screen saying which was which, so
    // the honest reading was that one of them was wrong. The parenthetical states what the tab
    // HOLDS (_detailRqRefreshRecordCounts) and the Review column's own amber badge states what
    // needs the user; between them the pill said nothing a second time, in the one place where it
    // could be mistaken for a correction of the number beside it.
    //
    // Posts queues keep it: nothing sets a parenthetical for them, so the pill is their only count.
    // The other callers of this function — window._setPendingReviewCount and _updateOpSignals —
    // are untouched; they feed the Autopilot card, not this button.
    const isRecordsQueue = (window._detailReviewQueue || {}).kind === 'records';
    const shown = isRecordsQueue ? 0 : count;
    el.textContent = shown || '';
    el.classList.toggle('hidden', !shown);
    el.style.display = shown ? '' : 'none';
}

// Every column maps to a `status` value get-social-drafts understands. Two of these are FAMILIES
// rather than single statuses (the server expands them, see its statusFilter switch):
//   scheduled → scheduled + paused_credits   (a post parked on X quota is still booked)
//   archived  → rejected + cancelled         (both mean "not going out", from different actors)
//
// 'attention' (failed) and the cancelled half of 'archived' are new. Before them, a post that
// failed to publish or was cancelled appeared in NO column — on this assistant, 3 failed and 16
// cancelled rows were reachable from nowhere in the product while still inflating the Created tile.
const _DETAIL_RQ_COLUMNS = {
    review:    { postStatus: 'pending_approval' },
    approved:  { postStatus: 'approved' },
    scheduled: { postStatus: 'scheduled' },
    posted:    { postStatus: 'published' },
    // 'failed' only, unlike the side-menu Review page: THIS page has a Scheduled column, which already
    // lists paused posts (BOOKED), and each state belongs to exactly one column here.
    attention: { postStatus: 'failed' },
    archived:  { postStatus: 'archived' },
};

let _detailRqCurrentStatus = 'review';
const _detailRqGroupOpen = { posts: true };

// Paging, mirroring the global Review Queue in workspace.html. Each card costs the server a media
// resolution (a presigned URL per asset), so the tab asks for one page at a time and "Show more"
// fetches the next rather than re-fetching everything. Offset counts GROUPS, not rows — the server
// pages by crosspost group too, so a cross-post's extra platform rows must not shift the boundary.
const _DETAIL_RQ_PAGE_SIZE = 10;
let _detailRqLoadedPosts = [];
let _detailRqHasMore = false;
let _detailRqTotal = null;
// Bumped by every list load; a load that finds it moved on was overtaken and must not paint. Two
// loads overlap when a column is clicked while the tab's own load is still out (or the Overview
// "N posts failed" link fired both): whichever answered LAST used to win, so Needs attention could
// sit highlighted above the Review list.
let _detailRqRenderSeq = 0;
// The tools switched on for the Note Taker shown in the Inbox, from the meetings GET: [{ actionType, label, tasks }].
// Null until a meetings column has loaded (Fix pipeline #73, src/utils/meeting-send-to.ts).
let _rqSendTargets = null;

/**
 * A column is loading. With a list already on screen, dim it rather than blank it: swapping it for
 * "Loading…" on every column click made the panel flash and jump. The dimmed nodes are replaced
 * by whatever the load paints next (list, empty state or error), so nothing has to undo this.
 */
function _detailRqShowLoading(container) {
    const kids = [...container.children];
    if (!kids.length || container.querySelector('[role="alert"]')) {
        container.innerHTML = '<p class="text-sm text-gray-500 py-10 text-center">Loading…</p>';
        return;
    }
    kids.forEach((k) => { k.style.opacity = '0.5'; k.inert = true; k.setAttribute('aria-busy', 'true'); });
}

/** The list couldn't be loaded: say so plainly and offer the same load again. A non-OK answer
 *  lands here too — rendering it as "No social media posts awaiting review" told the user there
 *  was nothing to approve when we simply didn't know. */
function _detailRqRenderError(container, statusKey) {
    container.innerHTML = `<div role="alert" class="py-10 text-center">
        <p class="text-sm font-semibold text-gray-900">We couldn’t load this list.</p>
        <p class="text-sm text-gray-500 mt-1">Check your connection and try again. Your posts and schedule are not affected.</p>
        <button type="button" onclick="detailRqOpenStatus('${statusKey}')" class="btn-secondary mt-4 px-4 py-2 text-sm font-bold rounded-lg border transition cursor-pointer">Try again</button>
    </div>`;
}

window.detailRqOpenStatus = function(statusKey, btn) {
    if (!_DETAIL_RQ_COLUMNS[statusKey]) return;
    _detailRqCurrentStatus = statusKey;
    // Brand pink: emerald-700/800 are remapped to neon / deep pink; emerald-600 is still real green.
    // Deep pink for the text — neon pink on white is 3.8:1, too faint for small text.
    const active = btn || document.querySelector(`.detail-rq-col[data-status="${statusKey}"]`);
    _rqMarkCol(active);
    _rqShowBlogSetup(false);
    const done = _detailRqRenderGroups(statusKey);
    Promise.resolve(done).then(_rqSyncFoldAll, _rqSyncFoldAll);
    return done;
};

// ── Review tab: Show all / Hide all, and Full screen (owner, 2026-11-06: the Briefs tab's patterns) ──
// A records card opens from its title (_rqToggleCard); this opens or closes every card in the column.
function _rqSyncFoldAll() {
    const btn = document.getElementById('detail-rq-foldall');
    if (!btn) return;
    const cards = document.querySelectorAll('#detail-rq-groups [data-rq-record] .rq-card-body');
    const on = cards.length > 1;
    btn.classList.toggle('hidden', !on);
    btn.style.display = on ? '' : 'none';
    btn.textContent = [...cards].some((b) => !b.classList.contains('hidden')) ? 'Hide all' : 'Show all';
}
window._rqFoldAll = function() {
    const cards = [...document.querySelectorAll('#detail-rq-groups [data-rq-record]')];
    const anyOpen = cards.some((c) => !c.querySelector('.rq-card-body')?.classList.contains('hidden'));
    cards.forEach((c) => {
        const body = c.querySelector('.rq-card-body');
        const isOpen = body && !body.classList.contains('hidden');
        if (body && isOpen === anyOpen) window._rqToggleCard(c.querySelector('[aria-expanded]'));
    });
    _rqSyncFoldAll();
};
// Full screen for any main tab (owner, 2026-11-07: every live assistant has one, at the right of the tab's header,
// with its New button beside it). The tab's panel goes over the page; a chat docked beside it stays beside it.
// Briefs, Videos and the Website tab have their own, because each also repaints what it holds.
const _TAB_FULL_CLASS = 'btn-secondary border min-h-[44px] sm:min-h-0 px-3 py-2 text-sm font-bold rounded-lg transition cursor-pointer whitespace-nowrap';
window._tabSetFull = function(name, on) {
    const panel = document.getElementById(`maintab-${name}`);
    if (!panel) return;
    panel.toggleAttribute('data-rq-full', !!on);
    if (window.ScrollLock) { if (on) window.ScrollLock.lock('rq-full', { scoped: true }); else window.ScrollLock.release('rq-full'); }
    document.querySelectorAll(`[data-tab-full-btn="${name}"]`).forEach((btn) => {
        btn.textContent = on ? 'Exit full screen' : 'Full screen';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.title = on ? 'Back to the page (Esc)' : 'Use the whole screen for this tab';
        btn.focus({ preventScroll: true });
    });
};
window._rqSetFull = (on) => window._tabSetFull('review-queue', on);
/** The button, for a tab that paints its own header. Reads the panel, so a repaint keeps saying the right thing. */
window._tabFullBtn = function(name) {
    const on = !!document.getElementById(`maintab-${name}`)?.hasAttribute('data-rq-full');
    return `<button type="button" data-tab-full-btn="${name}" onclick="window._tabSetFull('${name}', !document.getElementById('maintab-${name}').hasAttribute('data-rq-full'))" aria-pressed="${on}" title="${on ? 'Back to the page (Esc)' : 'Use the whole screen for this tab'}" class="${_TAB_FULL_CLASS}">${on ? 'Exit full screen' : 'Full screen'}</button>`;
};
// The standard tab header, its "+ New …" button and pill counts: src/components/tab-head.js (window._tabHead …).
// Esc leaves it, unless an OPEN dialog (a post, blog or email pop-up) is taking Esc. "Any dialog" is
// not enough: the settings drawer is always in the page as one, inert while shut.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const panel = document.querySelector('.main-tab-content[data-rq-full]');
    if (!panel) return;
    const dialogOpen = [...document.querySelectorAll('[role="dialog"]')].some((d) => !d.inert && !d.hidden && !d.classList.contains('hidden') && d.getClientRects().length && getComputedStyle(d).visibility !== 'hidden');
    if (!dialogOpen) window._tabSetFull(panel.id.replace('maintab-', ''), false);
});

// Blog setup: the last sub tab of the Blog Writer's Blogs (owner, 2026-11-07, as on the Website tab). It holds
// Search Console and the blog widget, which belong to the whole blog; Blog Studio lends them to this panel.
function _rqMarkCol(active) {
    document.querySelectorAll('.detail-rq-col').forEach(t => {
        t.classList.remove('border-b-2', 'border-emerald-800', 'text-emerald-800');
        t.classList.add('text-gray-500');
        t.setAttribute('aria-selected', t === active ? 'true' : 'false');
        t.tabIndex = t === active ? 0 : -1;
    });
    // border-emerald-800 too: border-b-2 alone draws the default grey, so only the text turned pink.
    if (active) { active.classList.add('border-b-2', 'border-emerald-800', 'text-emerald-800'); active.classList.remove('text-gray-500'); }
}
function _rqShowBlogSetup(on) {
    const panel = document.getElementById('detail-rq-blog-setup');
    const groups = document.getElementById('detail-rq-groups');
    if (panel) { panel.classList.toggle('hidden', !on); panel.style.display = on ? '' : 'none'; }
    if (groups) { groups.classList.toggle('hidden', !!on); groups.style.display = on ? 'none' : ''; }
    if (!on) window.unmountBlogSetup?.();
}
window._rqOpenBlogSetup = function(btn) {
    const pill = btn || document.getElementById('detail-rq-col-setup');
    const panel = document.getElementById('detail-rq-blog-setup');
    if (!pill || !panel) return;
    _rqMarkCol(pill);
    _rqShowBlogSetup(true);
    window.mountBlogSetup?.(panel, window._currentAssistantId);
};

// Re-render whichever column is currently open, e.g. after a new post is added elsewhere
// (the Create Post sheet) so the list reflects it without the user manually switching tabs.
//
// ⚠️ The Overview card's Created / Scheduled / Published tiles count the SAME posts these columns
// list, so they move together or they contradict each other. They used to be filled once, on page
// open, by _fetchAndRenderAssistantMetrics alone — so approving a draft moved the Scheduled tab's
// badge from 3 to 4 while the tile above it went on saying 3 until the user reloaded. Every mutation
// site in the product already calls this function (approve/reject/publish-now in the post modal,
// the Create Post sheet, the caption rewrites, the notification poll), so hanging the tiles off it
// is what makes them current everywhere rather than at eleven separate call sites.
// ── One blog-posts read per page load ───────────────────────────────────────
// The Blogs list, the Autopilot card, the tab badge and the Results outputs each read the same
// `blog-posts?assistantId=` list, so opening the page fetched it four times. A request made within
// BLOG_POSTS_SHARE_MS of another is the same request. Anything that changes a post clears it first
// (detailRqRefresh, Blog Studio's callback, the list card's own actions), so a refresh is never stale.
const BLOG_POSTS_SHARE_MS = 2500;
const _blogPostsReq = {};
function _fetchBlogPosts(assistantId) {
    const k = String(assistantId);
    const hit = _blogPostsReq[k];
    if (hit && Date.now() - hit.at < BLOG_POSTS_SHARE_MS) return hit.p;
    const p = fetch(`/.netlify/functions/blog-posts?assistantId=${assistantId}`).then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()).posts || [];
    });
    _blogPostsReq[k] = { p, at: Date.now() };
    p.catch(() => { if (_blogPostsReq[k]?.p === p) delete _blogPostsReq[k]; });
    return p;
}
function _forgetBlogPosts() { Object.keys(_blogPostsReq).forEach((k) => { delete _blogPostsReq[k]; }); }

window.detailRqRefresh = function() {
    _forgetBlogPosts();
    if (!document.getElementById('detail-rq-groups')) return;
    window._refreshAssistantMetrics?.();
    window._detailRqRefreshColumnCounts();
    if (window.AssistantLeadOutreach?.isStaged()) window.AssistantLeadThreads?.refresh(); // its `board` stages
    return _detailRqRenderGroups(_detailRqCurrentStatus);
};

// Blog Studio closes over the top of this page, so nothing it does reaches the list underneath.
// Archiving, approving or scheduling from inside the modal all move a post between lifecycle
// columns — and the Blogs list, its per-column counts and the Review tab badge are all written by
// the SAME render pass, so skipping it leaves every one of them showing the pre-action state until
// the user switches tabs or reloads. The list card's own Archive button always refreshed; the modal
// never did, which is exactly the mismatch a user notices.
window._onBlogStudioChanged = function(opts) {
    _forgetBlogPosts();
    // `focusStatus` names a column the modal wants opened as part of the refresh — Publish sends
    // 'posted', so the author lands on the tab their post just moved to instead of being left on
    // Review looking at a list it is no longer in. detailRqOpenStatus re-renders, and the blog
    // renderer repaints EVERY lifecycle count as it draws, so this is also the refresh.
    const focus = opts && opts.focusStatus;
    if (focus && _DETAIL_RQ_COLUMNS[focus] && document.getElementById('detail-rq-groups')) {
        window.detailRqOpenStatus?.(focus);
    } else {
        window.detailRqRefresh?.();
    }
    // The calendar caches its feed; drop the ready flag so it refetches on next view.
    const calHost = document.getElementById('assistant-calendar-host');
    if (calHost) calHost.dataset.ready = '';
    // The Autopilot card counts drafts awaiting approval, so it moves too. Go through the card's own
    // renderer rather than calling _loadBlogAutopilotStats directly: its second argument gates the
    // "Next post" line on the schedule being active, and hardcoding that true would advertise a next
    // post for an on-demand assistant that has no schedule at all.
    window._renderAutopilotCard?.();
    // The org-wide Review page is the OTHER place Blog Studio opens from, and it listens on nothing
    // but this hook. Without this, rejecting or approving a blog there closed the modal onto a list
    // still showing the post (and the old tab counts) until a manual reload. rqLoadItems and
    // refreshPendingBadge live in workspace.html; guarded so the assistant page is unaffected.
    const rqGroups = document.getElementById('rq-groups');
    if (rqGroups && rqGroups.offsetParent !== null && typeof window.rqLoadItems === 'function') {
        try { window.rqLoadItems(); } catch { /* the list refreshes on its next poll anyway */ }
        try { window.refreshPendingBadge?.(); } catch { /* non-blocking */ }
    }
};

// A draft saved from the chat modal's Blog Draft card (chat-session.js → blog:created) lands in
// exactly the same list, from a modal that also sits over the top of this page. Reuse the Blog
// Studio refresh rather than a second one: the Blogs list, its column counts, the Review badge and
// the Autopilot card's "awaiting approval" figure all move together or not at all, and "Saved to
// your Blogs tab" followed by a tab still reading "No blog drafts awaiting review" is the exact
// contradiction that makes a user think the assistant is lying to them.
document.addEventListener('blog:created', function (e) {
    const detail = (e && e.detail) || {};
    // Only the assistant it belongs to reacts — the event is on `document` because the modal is
    // mounted at body level, outside this page's subtree.
    if (Number(detail.assistantId) !== Number(window._currentAssistantId)) return;
    window._onBlogStudioChanged();
});

// ── Lifecycle column counts ──────────────────────────────────────────────────
// Every column carries its own count, not just Review. Previously only the Review badge was
// populated (inside _detailRqRenderGroups, gated on statusKey === 'review'), so a post that moved
// to Scheduled vanished from the only visible number and the Scheduled tab gave no indication that
// anything was in it. Counts are fetched per column in parallel and reflect GROUPED posts (a
// cross-post's per-platform rows count once), matching what the list actually renders.
async function _detailRqColumnCount(statusKey, assistantId) {
    const col = _DETAIL_RQ_COLUMNS[statusKey];
    if (!col) return 0;
    try {
        // Page with limit=1 purely to read the server's grouped `total`: it counts every group but
        // only resolves media for one, so a five-column count no longer presigns the whole queue
        // five times over. Fall back to grouping the returned page if an older server omits `total`.
        const res = await fetch(`/.netlify/functions/get-social-drafts?status=${col.postStatus}&assistantId=${assistantId}&limit=1&offset=0`);
        if (!res.ok) return 0;
        const body = await res.json();
        if (typeof body.total === 'number') return body.total;
        const drafts = body.drafts || [];
        return (typeof rqGroupSocialDrafts === 'function' ? rqGroupSocialDrafts(drafts) : drafts).length;
    } catch { return 0; }
}

// One count style on every pill (owner, 2026-11-07): a plain grey number, 0 included, so the pills never
// shift; amber on Review when something waits, red on Needs attention when something failed.
function _detailRqSetColumnBadge(statusKey, count) {
    const badge = document.getElementById('detail-rq-col-count-' + statusKey);
    if (!badge) return;
    const n = Number(count) || 0;
    badge.textContent = String(n);
    badge.className = n > 0 && statusKey === 'review' ? 'pill-wait' : n > 0 && statusKey === 'attention' ? 'pill-alert' : 'pill-n';
}

// A notification arriving usually MEANS the queue changed — the assistant finished drafting, a
// scheduled post went live. Re-read the open Review Queue so the user doesn't have to navigate
// away and back to see what they were just told about. Guarded on the panel being on screen, so
// this is a no-op on every other page and every other tab.
document.addEventListener('bms:notifications-arrived', () => {
    const panel = document.getElementById('maintab-review-queue');
    if (!panel) return;
    // The Overview card's post totals are on screen from a DIFFERENT tab, and the notification that
    // just arrived is usually the reason they moved (a post published, a draft landed). Recount them
    // whichever tab the user is standing on — this is debounced and folds into the call below when
    // the queue is the visible tab.
    window._refreshAssistantMetrics?.();
    if (!panel.classList.contains('hidden')) { window.detailRqRefresh?.(); return; }
    // The panel is off screen, so there is no list to re-render — but the tab BUTTON is still
    // visible from wherever the user is standing, and on a records queue it carries the count.
    // Leaving it stale is the thing the user actually notices: they are told a lead came in and
    // the number beside "Outreach" does not move until they open the tab. Two fetches, no paint.
    if ((window._detailReviewQueue || {}).kind === 'records') window._detailRqRefreshColumnCounts?.();
});

// A decision restored from the chat's campaign_decision_restore card (chat-session.js dispatches
// campaign:updated) moves a card from Archived to Review on the Decisions tab behind the modal.
document.addEventListener('campaign:updated', (e) => {
    if ((window._detailReviewQueue || {}).recordType !== 'campaign_decision') return;
    const id = e.detail && e.detail.assistantId;
    if (id && Number(id) !== Number(window._currentAssistantId)) return;
    const panel = document.getElementById('maintab-review-queue');
    if (panel && !panel.classList.contains('hidden')) window.detailRqRefresh?.();
    else window._detailRqRefreshColumnCounts?.();
});

/**
 * Every column's count on a RECORDS queue (Leads, Ledger, Tickets, Inbox), plus the tab's own
 * total.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 * `_detailRqRefreshColumnCounts` below returns early for records queues, so their badges were only
 * ever set by `_detailRqRenderRecords` — which knows about the column the user is LOOKING at and
 * nothing else. Every other column sat blank however much was in it, so a lead moving from Review
 * to Approved left the only number on screen and arrived somewhere that gave no sign of having
 * gained anything.
 *
 * One request, not one per column. `?approvalStatus=a,b,c` already accepts a list and the response
 * carries each record's own status, so the split happens here rather than in four round-trips.
 *
 * ⚠️ The Review column is counted with `deliverable=1`, matching what that column actually renders
 * (leads with an address AND a drafted body). Counting it any other way would put a number on the
 * button that the list underneath contradicts — which is the specific bug that made this queue
 * read as a duplicate of the All leads tab.
 */
/**
 * Is this lead approved but not yet sent — the user's to send (no inbox connected, or one-email-only)?
 * The staged Outreach tab's "Approved — send it yourself" pill. Decided by the shared phase function
 * (src/config/lead-outreach-phase.ts) with no thread: a lead whose email went has `outreachSentAt`,
 * and that alone moves it to Following up.
 */
function _rqIsSendYourself(r) {
    const P = window.LeadOutreachPhase;
    if (!P || typeof P.of !== 'function') return !(r.data || {}).outreachSentAt && (r.approvalStatus === 'approved' || r.approvalStatus === 'scheduled');
    return P.of({ approvalStatus: r.approvalStatus, data: r.data, threadState: null, enrolment: null }).group === 'send_yourself';
}

async function _detailRqRefreshRecordCounts() {
    const aid = window._currentAssistantId;
    const rq = window._detailReviewQueue || {};
    if (!aid || rq.kind !== 'records' || !rq.recordType) return;
    const type = encodeURIComponent(rq.recordType);
    const isLead = rq.recordType === 'lead';

    const url = (qs) => `/.netlify/functions/assistant-records?assistantId=${aid}&recordType=${type}&${qs}`;
    try {
        // Two calls, because they ask genuinely different questions of the same rows: the first is
        // the deliverable slice that stocks Review, the second is everything else. Merging them
        // would mean re-deriving deliverability in the browser, and that predicate has one home
        // (src/config/lead-recipient.ts → the server's ?deliverable=1).
        const [reviewRes, restRes] = await Promise.all([
            fetch(url(`approvalStatus=pending_approval${isLead ? '&deliverable=1' : ''}`)),
            fetch(url('approvalStatus=approved,scheduled,rejected')),
        ]);
        if (!reviewRes.ok || !restRes.ok) return;
        const reviewRecords = (await reviewRes.json()).records || [];
        const restRecords = (await restRes.json()).records || [];

        // Mirrors _RQ_RECORD_STATE, and the lead Approved column's two-state quirk with it: an
        // approved lead whose email actually sent rests at 'scheduled', because that state is the
        // CHASE REMINDER rather than a pending send. It therefore counts in BOTH columns, exactly
        // as it appears in both.
        const rejected = restRecords.filter(r => r.approvalStatus === 'rejected').length;
        const scheduled = restRecords.filter(r => r.approvalStatus === 'scheduled').length;
        const approved = isLead
            ? restRecords.filter(r => r.approvalStatus === 'approved' || r.approvalStatus === 'scheduled').length
            : restRecords.filter(r => r.approvalStatus === 'approved').length;

        _detailRqSetColumnBadge('review', reviewRecords.length);
        _detailRqSetColumnBadge('approved', approved);
        _detailRqSetColumnBadge('scheduled', scheduled);
        _detailRqSetColumnBadge('archived', rejected);

        // The staged Outreach strip (Lead Generator): To approve counts the review cards plus the
        // approved leads still waiting for the user to send — placed by the same function the
        // 'approved' pill filters on (_rqIsSendYourself).
        if (isLead && window.AssistantLeadOutreach?.isStaged()) {
            window.AssistantLeadOutreach.setRecordCounts({
                review: reviewRecords.length,
                sendYourself: restRecords.filter(_rqIsSendYourself).length,
                archived: rejected,
            });
        }

        // The tab's own parenthetical: what this tab HOLDS, across its columns. Deliberately not
        // the pending count — that is the amber pill's job, and having the two show the same
        // number would waste one of them. Deliberately not `approved + scheduled` either: that
        // double-counts a sent lead, which is right for two columns describing it two ways and
        // wrong for a single total.
        const total = reviewRecords.length + restRecords.length;
        window.AssistantDashboardRegistry?.setTabCount('review-queue-tab-label', rq.label || 'Review', total);
    } catch {
        // Counts are ambient. A failure here must never disturb the column the user is reading.
    }
}

window._detailRqRefreshColumnCounts = async function() {
    const aid = window._currentAssistantId;
    if (!aid) return;
    // Records queues have every column counted in one place — see _detailRqRefreshRecordCounts,
    // which also sets the tab's own total. Blog queues still count from their own renderer.
    const rq = window._detailReviewQueue || {};
    if (rq.kind === 'records') return _detailRqRefreshRecordCounts();
    // Blog queues count every column inside their renderer instead (_detailRqPaintBlogCounts): it
    // already holds the whole set from one request, so counting here would re-fetch it per column.
    // Every caller of this pairs it with a _detailRqRenderGroups pass, so the badges still move.
    if (rq.source === 'blog_posts') return;
    // Same as blog: the newsletter renderer sets its own review badge as it draws.
    if (rq.source === 'newsletter_issues') return;
    // The Email Assistant's list (one view, no columns) sets its badge as it draws, too.
    if (rq.source === 'mailbox') return;
    // Only count columns that are actually on screen (Approved is hidden for posts queues).
    const visible = Object.keys(_DETAIL_RQ_COLUMNS).filter(k => {
        const btn = document.querySelector(`.detail-rq-col[data-status="${k}"]`);
        return btn && !btn.classList.contains('hidden');
    });
    const counts = await Promise.all(visible.map(k => _detailRqColumnCount(k, aid)));
    visible.forEach((k, i) => _detailRqSetColumnBadge(k, counts[i]));
};

async function _detailRqRenderGroups(statusKey) {
    // Records-backed Review Queue (data-hub roles): assistant_records gated by approval_status,
    // rather than the social posts lifecycle below.
    if ((window._detailReviewQueue || {}).kind === 'records') return _detailRqRenderRecords(statusKey);
    // Blog Writer: long-form drafts live in blog_posts (not scheduled_posts). The queue lists them
    // and routes into Blog Studio (where blog review/editing lives) + schedules via schedule-blog.
    if ((window._detailReviewQueue || {}).source === 'blog_posts') return _detailRqRenderBlog(statusKey);
    if ((window._detailReviewQueue || {}).source === 'newsletter_issues') return _detailRqRenderNewsletter(statusKey);
    if ((window._detailReviewQueue || {}).source === 'mailbox') return _detailRqRenderMailbox();

    const col = _DETAIL_RQ_COLUMNS[statusKey] || _DETAIL_RQ_COLUMNS.review;
    const container = document.getElementById('detail-rq-groups');
    if (!container) return;
    _detailRqShowLoading(container);
    // Reset paging state on every column switch/refresh — a stale page 2 from Review must never be
    // appended under Scheduled.
    _detailRqLoadedPosts = [];
    _detailRqHasMore = false;
    _detailRqTotal = null;
    // A ticked post in another column, or one a refresh has just moved, must never be removed by
    // a press made while looking at this list.
    _detailRqSelected.clear();

    const aid = window._currentAssistantId;
    if (!aid) { container.innerHTML = '<p class="text-sm text-red-500 py-10 text-center">No assistant selected.</p>'; return; }

    // Only the newest load may paint (two can overlap; the slower used to win).
    const seq = ++_detailRqRenderSeq;
    let posts = [];
    try {
        const pRes = await fetch(`/.netlify/functions/get-social-drafts?status=${col.postStatus}&assistantId=${aid}&limit=${_DETAIL_RQ_PAGE_SIZE}&offset=0`);
        if (seq !== _detailRqRenderSeq) return;
        if (!pRes.ok) /* a failure, not an empty queue */ { _detailRqRenderError(container, statusKey); return; }
        const pj = await pRes.json();
        if (seq !== _detailRqRenderSeq) return;
        posts = pj.drafts || [];
        _detailRqLoadedPosts = posts;
        _detailRqHasMore = !!pj.hasMore;
        _detailRqTotal = typeof pj.total === 'number' ? pj.total : null;
    } catch {
        if (seq === _detailRqRenderSeq) _detailRqRenderError(container, statusKey);
        return;
    }

    // Collapse per-platform rows into one representative per logical post (grouped by assistant +
    // publish slot) so the reviewer sees one card per post, not one per platform. rqGroupSocialDrafts
    // is defined in workspace.html alongside rqRenderSocialCard.
    const postGroups = typeof rqGroupSocialDrafts === 'function' ? rqGroupSocialDrafts(posts) : posts;

    // Keep the Review column badge and the tab badge in sync. Use the server's grouped total when
    // paging, not the length of the first page — otherwise a queue of 24 would report "10".
    if (statusKey === 'review') {
        const groupedCount = _detailRqTotal ?? postGroups.length;
        _detailRqSetColumnBadge('review', groupedCount);
        _setDetailRqTabBadge(groupedCount);
        // Keep the Autopilot card + status pill in sync as the queue changes (e.g. after approving).
        window._setPendingReviewCount?.(groupedCount);
        window._updateOpSignals?.({ pendingReview: groupedCount });
    }

    // Reuse the global render helper from workspace.html (rqRenderSocialCard).
    const renderByGroup = { posts: _detailRqPostRenderer(statusKey) };
    const RQ_GROUPS = [
        { key: 'posts', label: 'Social media posts', empty: 'No social media posts here.', emptyReview: 'No social media posts awaiting review.', emptyReviewHtml: _detailRqEmptyReviewHtml },
    ];
    const itemsByGroup = { posts: postGroups };
    container.innerHTML = RQ_GROUPS.map(g => _detailRqGroupSection(g, itemsByGroup[g.key] || [], renderByGroup[g.key], statusKey, _detailRqTotal ?? postGroups.length)).join('')
        + _detailRqMoreButton(statusKey);
}

/** "Show more" under the list, or nothing when the last page is already on screen. */
function _detailRqMoreButton(statusKey) {
    if (!_detailRqHasMore) return '';
    const shown = (typeof rqGroupSocialDrafts === 'function' ? rqGroupSocialDrafts(_detailRqLoadedPosts) : _detailRqLoadedPosts).length;
    const total = _detailRqTotal ?? shown;
    return `<div class="py-4 text-center border-t border-gray-100">
      <button id="detail-rq-more-btn" onclick="_detailRqLoadMore('${statusKey}')"
        class="btn-secondary px-4 py-2 text-xs font-bold rounded-lg border transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed">
        Show more
      </button>
      <p class="text-[11px] text-gray-500 mt-1.5">Showing ${shown} of ${total}</p>
    </div>`;
}

/**
 * Fetch the next page and APPEND it. Offset is the number of GROUPS already on screen, not the rows
 * loaded — the server pages by group, so counting rows would skip past a cross-post's extra platform
 * rows and silently drop posts from the middle of the queue.
 */
window._detailRqLoadMore = async function(statusKey) {
    const col = _DETAIL_RQ_COLUMNS[statusKey] || _DETAIL_RQ_COLUMNS.review;
    const aid = window._currentAssistantId;
    if (!aid) return;
    const btn = document.getElementById('detail-rq-more-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
    const offset = (typeof rqGroupSocialDrafts === 'function' ? rqGroupSocialDrafts(_detailRqLoadedPosts) : _detailRqLoadedPosts).length;
    const seq = _detailRqRenderSeq; // a column switch meanwhile makes this page stale
    try {
        const res = await fetch(`/.netlify/functions/get-social-drafts?status=${col.postStatus}&assistantId=${aid}&limit=${_DETAIL_RQ_PAGE_SIZE}&offset=${offset}`);
        if (seq !== _detailRqRenderSeq) return;
        if (!res.ok) throw new Error('load failed');
        const pj = await res.json();
        if (seq !== _detailRqRenderSeq) return;
        // rqGroupSocialDrafts caches every row it sees, so appending rather than replacing keeps the
        // earlier pages in that cache — the editor opens from it and would otherwise find nothing for
        // a post the reviewer had already paged past.
        _detailRqLoadedPosts = [..._detailRqLoadedPosts, ...(pj.drafts || [])];
        _detailRqHasMore = !!pj.hasMore;
        if (typeof pj.total === 'number') _detailRqTotal = pj.total;
        _detailRqRepaintPostsGroup(statusKey);
    } catch {
        if (btn) { btn.disabled = false; btn.textContent = 'Show more'; }
        window.showToast?.('Could not load more posts. Please try again.', { icon: '⚠️' });
    }
};

/** Repaint only the Posts group body + the More button after a page is appended. */
function _detailRqRepaintPostsGroup(statusKey) {
    const body = document.querySelector('.detail-rq-group-body-posts');
    const groups = typeof rqGroupSocialDrafts === 'function' ? rqGroupSocialDrafts(_detailRqLoadedPosts) : _detailRqLoadedPosts;
    const render = _detailRqPostRenderer(statusKey);
    if (body && groups.length) {
        body.innerHTML = _detailRqBulkBar(statusKey, 'posts') + `<div class="divide-y divide-gray-100">${groups.map(render).join('')}</div>`;
        // The new page arrives unticked; the earlier pages keep what the user had ticked.
        body.querySelectorAll('.rq-select').forEach(cb => { cb.checked = _detailRqSelected.has(cb.dataset.rqIds); });
        _detailRqSyncBulkBar();
        const count = body.closest('section')?.querySelector('.rq-group-count');
        if (count) count.textContent = _detailRqCountLabel(groups.length, _detailRqTotal);
    }
    const more = document.getElementById('detail-rq-more-btn')?.closest('div');
    if (more) more.outerHTML = _detailRqMoreButton(statusKey);
}

// "10 of 59" while paged — see rqGroupCountLabel in workspace.html, which owns the rule.
function _detailRqCountLabel(shown, total) {
    if (typeof rqGroupCountLabel === 'function') return rqGroupCountLabel(shown, total);
    return (typeof total === 'number' && total > shown) ? `${shown} of ${total}` : String(shown);
}

// A role's own "New …" form, from the Overview button or a records queue's tab header (registry
// primaryAction / reviewQueue.newAction). Today: the Meeting Note Taker's "New meeting"
// (meeting-minutes-form.js). On save the Inbox opens on Review, so the new meeting is in view.
function _openRoleForm(kind, data) {
    if (kind !== 'meetingForm') return;
    if (!window.MeetingMinutesForm) { window.showToast?.('That form didn\u2019t load. Refresh the page and try again.'); return; }
    window.MeetingMinutesForm.open({
        assistantId: data.id,
        assistantName: data.name,
        onSaved: () => {
            window._activateMainTab?.('review-queue');
            window.detailRqOpenStatus?.('review');
            window._refreshAssistantMetrics?.();
            window._detailRqRefreshColumnCounts?.();
        },
    });
}

// An empty Review column is the first thing a new hire sees, and "No posts awaiting review" alone
// left them nowhere to go. Say when the next draft is due (the Autopilot card has already worked it
// out, or why nothing is coming) and offer the page's own Create button, so this is the same
// action, whatever the role's primary button is wired to.
function _detailRqEmptyReviewHtml(emptyMsg) {
    const next = document.getElementById('autopilot-next');
    const why = next && !next.classList.contains('hidden') && next.textContent.trim()
        ? next.textContent.trim()
        : (document.getElementById('autopilot-headline')?.textContent.trim() || '');
    const primary = document.getElementById('detail-rq-primary-btn');
    const label = document.getElementById('detail-rq-primary-label')?.textContent.trim() || 'New post';
    const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return `<div class="py-8 text-center">
        <p class="text-sm font-semibold text-gray-900">${emptyMsg}</p>
        ${why ? `<p class="text-sm text-gray-500 mt-1">${esc(why)}</p>` : ''}
        ${primary && !primary.classList.contains('hidden') ? `<button type="button" onclick="document.getElementById('detail-rq-primary-btn')?.click()" class="btn-primary mt-4 px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer">${esc(label)}</button>` : ''}
    </div>`;
}

// ── Select several posts in a column and act on them together ───────────────
// Every column of the Posts tab (Fix pipeline #113 — only Review had this, so a week of Scheduled
// posts had to be opened and dealt with one at a time). Each column offers exactly the bulk actions
// whose SINGLE-post rule applies to the statuses it lists — the same rules the chat follows
// (src/utils/chat-post-action.ts ACTIONABLE), through the same endpoints:
//   • Remove        — scheduled-posts DELETE ?ids= (the editor's "Remove it"): a soft-cancel, so the
//                     posts land in Archived, nothing is learned and no replacement is written. The
//                     server skips anything already out or mid-publish and reports it back.
//   • Publish again — retry-failed-post (the failure panel's "Publish again now"), per platform row.
//   • Bring back    — restore-post (the editor's "Bring back"), once per card: it restores the
//                     whole cross-post to Review.
// Posted has none: a published post can't be removed, and nothing else applies to it in bulk.
// Reject and redraft stays one at a time — its reason becomes a rule, a per-post judgement.
// Blog queues keep Review-only Remove: their other actions live in Blog Studio.
//
// Selection is keyed by the card's `data-rq-ids` (its rows, comma-joined) and cleared on every
// render pass, so a refresh can never leave a tick on a post the user can no longer see.
const _detailRqSelected = new Set();

const _DETAIL_RQ_BULK_ACTIONS = {
    review: ['remove'],
    approved: ['remove'],
    scheduled: ['remove'],
    posted: [],
    attention: ['retry', 'remove'],
    archived: ['restore'],
};

/** The bulk actions the column on screen offers ([] = no checkboxes, no bar). */
function _detailRqBulkActions(statusKey) {
    if (_detailRqBulkIsBlog()) return statusKey === 'review' ? ['remove'] : [];
    return _DETAIL_RQ_BULK_ACTIONS[statusKey] || [];
}

function _detailRqPostRenderer(statusKey) {
    if (typeof rqRenderSocialCard !== 'function') return () => '';
    return _detailRqBulkActions(statusKey).length ? (d) => rqRenderSocialCard(d, { selectable: true }) : rqRenderSocialCard;
}

/** Which kind of Review list is on screen — decides the endpoint and the words. */
function _detailRqBulkIsBlog() {
    return (window._detailReviewQueue || {}).source === 'blog_posts';
}

// Button word and look, per action. The count and noun are added by _detailRqSyncBulkBar.
const _DETAIL_RQ_BULK_BTN = {
    retry:   { verb: 'Publish again', cls: 'btn-primary' },
    restore: { verb: 'Bring back',    cls: 'btn-secondary border' },
    remove:  { verb: 'Remove',        cls: 'btn-destructive' },
};

function _detailRqBulkBar(statusKey, groupKey) {
    const acts = _detailRqBulkActions(statusKey);
    if (!acts.length || groupKey !== 'posts') return '';
    const buttons = acts.map((a, i) => `<button type="button" data-rq-bulk-act="${a}"${a === 'remove' ? ' id="detail-rq-remove-selected"' : ''} onclick="_detailRqRunBulk('${a}')"
        class="${_DETAIL_RQ_BULK_BTN[a].cls} hidden ${i === 0 ? 'ml-auto ' : ''}px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed">${_DETAIL_RQ_BULK_BTN[a].verb}</button>`).join('');
    return `<div id="detail-rq-bulkbar" class="flex flex-wrap items-center gap-3 py-2 border-b border-gray-100">
      <label class="flex items-center gap-2 text-xs font-semibold text-gray-700 cursor-pointer">
        <input type="checkbox" id="detail-rq-select-all" class="h-4 w-4 rounded border-gray-300 text-emerald-800 focus:ring-emerald-700 cursor-pointer">
        Select all
      </label>
      <span id="detail-rq-select-count" class="text-xs text-gray-500" aria-live="polite"></span>
      ${buttons}
    </div>`;
}

/** Make the bar say what is ticked: the count, the action buttons, and a mixed "Select all". */
function _detailRqSyncBulkBar() {
    const boxes = [...document.querySelectorAll('#detail-rq-groups .rq-select')];
    const n = boxes.filter(cb => cb.checked).length;
    const all = document.getElementById('detail-rq-select-all');
    if (all) {
        all.checked = n > 0 && n === boxes.length;
        all.indeterminate = n > 0 && n < boxes.length;
    }
    const count = document.getElementById('detail-rq-select-count');
    if (count) count.textContent = n ? `${n} selected` : '';
    const noun = _detailRqBulkIsBlog() ? 'draft' : 'post';
    document.querySelectorAll('#detail-rq-bulkbar [data-rq-bulk-act]').forEach(btn => {
        btn.classList.toggle('hidden', !n);
        const verb = (_DETAIL_RQ_BULK_BTN[btn.dataset.rqBulkAct] || {}).verb || '';
        btn.textContent = n > 1 ? `${verb} ${n} ${noun}s` : `${verb} ${noun}`;
    });
}

// Bound once on the document, never from a render path — the list is re-rendered constantly.
document.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !t.closest('#detail-rq-groups')) return;
    if (t.id === 'detail-rq-select-all') {
        document.querySelectorAll('#detail-rq-groups .rq-select').forEach(cb => {
            cb.checked = t.checked;
            if (t.checked) _detailRqSelected.add(cb.dataset.rqIds); else _detailRqSelected.delete(cb.dataset.rqIds);
        });
    } else if (t.classList.contains('rq-select')) {
        if (t.checked) _detailRqSelected.add(t.dataset.rqIds); else _detailRqSelected.delete(t.dataset.rqIds);
    } else {
        return;
    }
    _detailRqSyncBulkBar();
});

// The Review tab's original name, kept for anything still calling it.
window._detailRqRemoveSelected = function() { return window._detailRqRunBulk('remove'); };

window._detailRqRunBulk = async function(action) {
    const statusKey = _detailRqCurrentStatus;
    // Never act outside what this column offers, whatever called us.
    if (!_detailRqBulkActions(statusKey).includes(action)) return;
    const cards = [..._detailRqSelected];
    if (!cards.length) return;
    const ids = cards.flatMap(k => k.split(',').map(Number)).filter(n => Number.isInteger(n) && n > 0);
    const blog = _detailRqBulkIsBlog();
    const noun = blog ? 'blog draft' : 'post';
    const many = cards.length > 1;
    const what = many ? `these ${cards.length} ${noun}s` : `this ${noun}`;
    const them = many ? 'them' : 'it';
    const They = many ? 'They' : 'It';
    const keep = { cancelLabel: many ? 'Keep them' : 'Keep it' };

    let ok;
    if (action === 'remove') {
        const body = blog
            ? `${many ? 'They move' : 'It moves'} to Archived. Your assistant won’t learn anything from ${them} or write a replacement — to steer the next one, open it in Blog Studio and reject it instead. If Autopilot is on, it may draft new articles for the freed slots.`
            : statusKey === 'review'
                ? `${many ? 'They move' : 'It moves'} to Archived. Your assistant won’t learn anything from ${them} or write a replacement — if it got something wrong, open the post and use Reject and redraft instead. If Autopilot is on, it may draft new posts for the freed dates.`
                : `${They} won’t go out and ${many ? 'move' : 'moves'} to Archived, where you can bring ${them} back to Review. Your assistant won’t learn anything from ${them} or write a replacement. If Autopilot is on, it may draft new posts for the freed dates.`;
        ok = await window.confirmModal(body, { title: `Remove ${what}?`, confirmLabel: 'Yes, remove', ...keep });
    } else if (action === 'retry') {
        // As public and as final as the single "Publish again now", which confirms too.
        ok = await window.confirmModal(`${They} ${many ? 'go' : 'goes'} out on the next publishing run, within a few minutes, and can’t be unpublished from here. If a connection is broken, reconnect it first or ${many ? 'they' : 'it'} will fail again.`,
            { title: `Publish ${what} again now?`, confirmLabel: 'Yes, publish again', cancelLabel: 'Not yet' });
    } else if (action === 'restore') {
        ok = await window.confirmModal(`${They} ${many ? 'go' : 'goes'} back to Review for you to check and approve again. Nothing goes out until you approve ${them}.`,
            { title: `Bring back ${what}?`, confirmLabel: 'Yes, bring back', tone: 'primary', ...keep });
    } else {
        return;
    }
    if (!ok) return;

    const bar = document.getElementById('detail-rq-bulkbar');
    const btns = bar ? [...bar.querySelectorAll('[data-rq-bulk-act]')] : [];
    btns.forEach(b => { b.disabled = true; });
    const busy = bar?.querySelector(`[data-rq-bulk-act="${action}"]`);
    if (busy) busy.textContent = { remove: 'Removing…', retry: 'Re-queuing…', restore: 'Bringing back…' }[action];

    let done = 0;       // cards the action fully reached
    let partial = 0;    // Publish again: cards where only some platform rows re-queued
    let refused = 0;    // rows/cards the server answered and turned down (gone out, changed, 4xx)
    let reason = '';    // the first refusal's own words, e.g. restore-post's 409
    let mediaGone = 0;
    // A row the server ANSWERED and refused is an outcome to report ("0 of 3 …"), not an error:
    // only a request that never got a proper answer (network, 5xx) counts as "it didn't work".
    const refusedBy = async (res) => {
        if (!res || res.status >= 500) return;
        refused++;
        if (!reason) reason = String((await res.json().catch(() => ({}))).error || '').trim();
    };
    try {
        if (action === 'remove') {
            const res = await fetch(`/.netlify/functions/${blog ? 'blog-posts' : 'scheduled-posts'}?ids=${ids.join(',')}`, { method: 'DELETE' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'remove failed');
            if (blog) _forgetBlogPosts();
            const skipped = new Set(data.skippedIds || []);
            done = cards.filter(k => k.split(',').some(id => !skipped.has(Number(id)))).length;
            refused = cards.length - done;
        } else if (action === 'retry') {
            // One row at a time, like the failure panel: every platform row of a card here is a
            // failed row this column listed, and one that won't re-queue must not stop the rest.
            // A card counts as done only when EVERY platform row went back in the queue.
            for (const card of cards) {
                const rowIds = card.split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
                let okRows = 0;
                for (const id of rowIds) {
                    const res = await fetch('/.netlify/functions/retry-failed-post', {
                        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ postId: id }),
                    }).catch(() => null);
                    if (res && res.ok) okRows++; else await refusedBy(res);
                }
                if (okRows === rowIds.length) done++; else if (okRows) partial++;
            }
        } else if (action === 'restore') {
            // restore-post brings a whole cross-post back from any one of its rows.
            for (const card of cards) {
                const res = await fetch('/.netlify/functions/restore-post', {
                    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ postId: Number(card.split(',')[0]) }),
                }).catch(() => null);
                if (!res || !res.ok) { await refusedBy(res); continue; }
                done++;
                const d = await res.json().catch(() => ({}));
                if (d.mediaGone) mediaGone++;
            }
        }
        // Nothing reached and nothing answered: the requests themselves failed. Anything the
        // server answered (even "0 of 3") falls through to the toast below and the refresh.
        if (!done && !partial && !refused) throw new Error('requests failed');
    } catch {
        window.showToast?.({
            remove: 'Could not remove those posts — please try again.',
            retry: 'Could not put those posts back in the queue — please try again.',
            restore: 'Could not bring those posts back — please try again.',
        }[action], { icon: '⚠️' });
        btns.forEach(b => { b.disabled = false; });
        _detailRqSyncBulkBar();
        return;
    }

    const kept = cards.length - done;
    const nounN = (n) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    const why = reason ? ` (${reason.replace(/\.$/, '')})` : '';
    let msg;
    if (action === 'remove') {
        msg = kept
            ? `Removed ${done} of ${cards.length} — ${kept} had already gone out or changed.`
            : `Removed ${nounN(done)}. ${done === 1 ? 'It’s' : 'They’re'} under Archived.`;
    } else if (action === 'retry') {
        msg = kept
            ? `${done} of ${cards.length} back in the queue — ${kept} could not be re-queued${partial ? ` (${partial} only on some platforms)` : ''}${why}. Open ${kept === 1 ? 'it' : 'them'} to see why.`
            : `${nounN(done)} back in the queue — ${done === 1 ? 'it goes' : 'they go'} out on the next publishing run.`;
    } else {
        msg = kept
            ? `Brought back ${done} of ${cards.length} — ${kept} could not be brought back${why}.`
            : `Brought back ${nounN(done)} — ${done === 1 ? 'it’s' : 'they’re'} in Review.`;
        if (mediaGone) msg += ` ${mediaGone === 1 ? 'One had lost its picture' : `${mediaGone} had lost their pictures`}; add a new one before approving.`;
    }
    window.showToast?.(msg, { icon: kept ? '⚠️' : ({ remove: '🗑️', retry: '🔁', restore: '↩️' }[action]) });

    window.detailRqRefresh?.();
    window._detailRqRefreshColumnCounts?.();
    if (typeof window.rqLoadItems === 'function') window.rqLoadItems();
    if (blog) {
        // The assistant's calendar caches its articles; make it fetch again next time it opens.
        const calHost = document.getElementById('assistant-calendar-host');
        if (calHost) calHost.dataset.ready = '';
    } else {
        document.dispatchEvent(new CustomEvent('posts:changed', { detail: { assistantId: window._currentAssistantId } }));
    }
};

function _detailRqGroupSection(g, items, render, statusKey, total) {
    const open = _detailRqGroupOpen[g.key] !== false;
    const emptyMsg = statusKey === 'review' ? g.emptyReview : g.empty;
    const body = items.length
        ? _detailRqBulkBar(statusKey, g.key) + `<div class="divide-y divide-gray-100">${items.map(render).join('')}</div>`
        : (statusKey === 'review' && g.emptyReviewHtml) ? g.emptyReviewHtml(emptyMsg)
        : `<p class="text-sm text-gray-500 py-6 text-center">${emptyMsg}</p>`;
    return `<section class="border-b border-gray-100 last:border-0">
      <button onclick="_detailRqToggleGroup('${g.key}')" class="w-full flex items-center gap-2 py-3 text-left cursor-pointer group">
        <svg class="detail-rq-group-chevron-${g.key} w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-90' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
        <span class="text-sm font-bold text-gray-900">${g.label}</span>
        <span class="rq-group-count text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">${_detailRqCountLabel(items.length, total)}</span>
      </button>
      <div class="detail-rq-group-body-${g.key} ${open ? '' : 'hidden'} pb-1">${body}</div>
    </section>`;
}

// ── Records-backed Review Queue (data-hub roles) ─────────────────────────────
// The human-in-the-loop gate for Leads / Ledger / Tickets / … : assistant_records enter
// approval_status='pending_approval' and surface here for the user to Approve, Approve &
// Schedule, or Reject before anything acts on them. Lifecycle columns map to approval states.
const _RQ_RECORD_STATE = { review: 'pending_approval', approved: 'approved', scheduled: 'scheduled', posted: null, archived: 'rejected' };

// The DEFAULT label on each lifecycle column, matching what assistant-detail.html ships with.
// A role overrides any of them through reviewQueue.columnLabels (see _applyDashboardRegistry); this
// table is what every other role falls back to, and what a rename must be reset to when the user
// switches from an overriding role to one without overrides.
//
// ⚠️ Keyed by `data-status`, which is what detailRqOpenStatus and _RQ_RECORD_STATE key off too.
// The label is presentation only — renaming one must never touch these keys.
const _RQ_COLUMN_LABELS = {
    review: 'Review', approved: 'Approved', scheduled: 'Scheduled',
    posted: 'Posted', attention: 'Needs attention', archived: 'Archived', setup: 'Blog setup',
};

/**
 * What a lifecycle column is called ON THE CURRENT ROLE — the override if there is one, else the
 * shared default.
 *
 * Card copy points users at these columns by name ("it's in the … column"), and a hardcoded name
 * in that copy goes stale the moment a role renames one, sending the user to a column that is not
 * on their screen. Read it, never type it.
 */
function _rqColumnLabel(status) {
    const overrides = (window._detailReviewQueue || {}).columnLabels || {};
    return overrides[status] || _RQ_COLUMN_LABELS[status] || status;
}

/**
 * The Data Hub tab as THIS role names it — "Enrichment" on the Lead Generator, "Ledger" on the
 * Bookkeeper, "Data Hub" with no override at all. Read off the rendered button rather than the
 * registry because that is the word actually on screen, which is the only one a sentence pointing
 * at the tab may use.
 *
 * ⚠️ Strip the count. setTabCount writes "Enrichment (48)" into this same span, and a tab name is
 * not a tab name plus a badge — same trap the column relabel loop carries.
 */
function _rqHubTabLabel() {
    const el = document.getElementById('datahub-tab-label');
    const raw = el ? el.textContent.trim() : '';
    return raw.replace(/\s*\(\d+\)\s*$/, '') || 'Data Hub';
}

// Records currently on screen, by id — see the merge note in _detailRqRenderRecords.
const _rqRecordsById = new Map();

// ── Send readiness for the Lead Generator's Outreach tab ─────────────────────
//
// ⚠️ THE PROBLEM THIS SOLVES: the postal-address gate is a HARD block on every outreach send, and the
// field lives on a different page (Business Information) that nothing in this assistant's flow sends
// you to. So the first thing a new tenant met was an approval that emailed nobody — measured on
// production, zero organisations had an address, which made that outcome certain rather than likely.
// The mailbox is the same shape of problem one step down: legitimate to have none, wrong to discover
// it by pressing "Approve & send email".
//
// { postalAddress: bool, provider: 'google'|'microsoft'|'none', followUps: 'automatic'|'none' },
// or null before the first fetch resolves. Keyed by assistant id so switching assistants cannot show
// the previous one's setup.
let _rqReadiness = null;
let _rqReadinessFor = null;
let _rqReadinessInFlight = false;
// The last paint's options, so the readiness repaint reproduces the same empty state. See the note
// at the _rqEnsureOutreachReadiness call site.
let _rqLastPaintOpts = null;

/** True when the current queue is the Lead Generator's, which is the only one that sends email. */
function _rqIsLeadQueue() {
    return (window._detailReviewQueue || {}).recordType === 'lead';
}

/**
 * Fetch the readiness answer once per assistant, then repaint so the banner lands.
 *
 * Fire-and-forget by design: the list must never wait on this. Failures are silent — a banner that
 * could not load is not worth an error on a tab whose actual job is reviewing leads, and every gate
 * it describes is still enforced server-side at send time.
 */
function _rqEnsureOutreachReadiness(statusKey) {
    const assistantId = window._currentAssistantId;
    if (!_rqIsLeadQueue() || !assistantId) return;
    if (_rqReadinessFor === assistantId || _rqReadinessInFlight) return;

    _rqReadinessInFlight = true;
    fetch('/.netlify/functions/lead-generation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'outreach_readiness', assistantId }),
    })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
            if (!data) return;
            _rqReadiness = data;
            _rqReadinessFor = assistantId;
            // Only repaint if the tab is still showing the column that asked. A repaint of a column
            // the user has since left would fight whatever they are now reading.
            if (_rqRecordsPageKey === statusKey) _detailRqPaintRecords(statusKey, _rqLastPaintOpts);
        })
        .catch(() => {})
        .finally(() => { _rqReadinessInFlight = false; });
}

/**
 * The banner, or ''. Shown on the two columns where a send can be triggered — Review (Approve &
 * send) and Approved (Send email now) — and nowhere else: a warning about sending, over a column of
 * leads whose email has already gone, is noise that teaches users to ignore the banner.
 *
 * Amber for the postal address because it BLOCKS, grey-blue for the mailbox because it does not: the
 * draft is still produced and can be sent by hand, and colouring a supported workflow as a fault
 * would tell a user their setup is broken when they chose it.
 */
function _rqOutreachReadinessHtml(statusKey) {
    if (!_rqIsLeadQueue() || !_rqReadiness) return '';
    if (statusKey !== 'review' && statusKey !== 'approved') return '';

    const parts = [];
    // The assistant says it out loud too (assistant-bubbles.js) — once per page visit.
    if (!_rqReadiness.postalAddress) {
        window.AssistantBubbles?.say('outreach-no-postal', {
            assistantId: window._currentAssistantId, name: window._currentAssistantName,
            text: 'I can’t send any outreach yet — anti-spam law needs your business postal address in every email. Add it in Business Information and I’ll be ready.',
            view: 'assets',
            action: { label: 'Add it', run: () => window.loadView && window.loadView('assets') },
        });
        parts.push(`<div class="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 my-3">
            <span class="text-sm leading-none mt-0.5">📮</span>
            <p class="text-xs text-amber-900">
              <span class="font-bold">No outreach can be sent yet.</span>
              Anti-spam law in the US and Canada requires a physical postal address in every marketing email, so
              approving a lead will not send anything until yours is saved.
              <button type="button" onclick="window.loadView &amp;&amp; window.loadView('assets')"
                class="underline font-bold hover:no-underline cursor-pointer">Add it in Business Information</button> —
              use your registered business address, since prospects will see it.
            </p>
          </div>`);
    } else if (_rqReadiness.provider === 'none') {
        parts.push(`<div class="flex items-start gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 my-3">
            <span class="text-sm leading-none mt-0.5">✉️</span>
            <p class="text-xs text-gray-600">
              <span class="font-bold">No mailbox connected.</span>
              Approving a lead will draft its email and hand it to you to send yourself. Connect Gmail or Outlook on the
              Connections tab if you would rather your assistant sent them for you.
            </p>
          </div>`);
    }
    parts.push(_rqOutreachOfferHtml());
    return parts.join('');
}

// ── What the outreach offers (src/config/outreach-offer.ts) ───────────────────
// One strip under the readiness banner on Review and Approved: what this assistant's first emails
// offer, and a Change control (offer + which gift form). Saves through lead-generation.ts
// `set_outreach_offer` — the same action as the chat's outreach_offer card. Handlers are bound once on
// `document` below, never from this render path (the column repaints on every approve).
// Same wording as src/config/outreach-offer.ts OUTREACH_OFFER_LABELS.
const _RQ_OFFER_LABELS = {
    gift: 'A free gift (a sign-up form with a free download)',
    intro_offer: 'Your free trial or introductory offer',
    reply: 'No offer — just ask a question',
};
let _rqOfferEditing = false;
let _rqOfferError = '';
function _rqOfferDescribe(r) {
    if (!r) return '';
    if (r.kind === 'gift') return `a free "${r.giftLabel}" (from your "${r.formName}" sign-up form)`;
    if (r.kind === 'intro_offer') return String(r.summary || '').replace(/\.$/, '');
    return 'no offer — a question that invites a reply';
}
function _rqOutreachOfferHtml() {
    const o = _rqReadiness && _rqReadiness.offer;
    if (!o) return '';
    const esc = _escapeHtml;
    const r = o.resolved || { kind: 'reply' };
    const forms = Array.isArray(o.giftForms) ? o.giftForms : [];
    const choice = (o.choice && o.choice.kind) || 'reply';
    const giftNote = r.kind === 'gift' && !r.linkable
        ? `<p class="text-xs text-amber-800 mt-1">That form has no page of its own yet, so follow-ups can't link to it. Turn on "Its own page" for it in Audience ▸ Sign-up forms.</p>` : '';
    const unusable = r.unusable ? `<p class="text-xs text-amber-800 mt-1">${esc(r.unusable)} Until then, emails just ask a question.</p>` : '';
    const editor = !_rqOfferEditing ? '' : `
        <div class="mt-2 flex flex-col sm:flex-row sm:items-end gap-2">
          <label class="text-xs font-semibold text-gray-700 sm:w-64">Offer
            <select data-rq-offer-kind class="mt-1 w-full px-2 py-1.5 rounded-lg border border-gray-300 text-sm bg-white font-normal">
              ${Object.keys(_RQ_OFFER_LABELS).map((k) => `<option value="${k}" ${k === choice ? 'selected' : ''}>${esc(_RQ_OFFER_LABELS[k])}</option>`).join('')}
            </select></label>
          <label data-rq-offer-form-row class="text-xs font-semibold text-gray-700 sm:w-64 ${choice === 'gift' ? '' : 'hidden'}">Gift form
            <select data-rq-offer-form class="mt-1 w-full px-2 py-1.5 rounded-lg border border-gray-300 text-sm bg-white font-normal">
              ${forms.length ? forms.map((f) => `<option value="${f.id}" ${r.kind === 'gift' && r.formId === f.id ? 'selected' : ''}>${esc(f.name)} — ${esc(f.giftLabel)}</option>`).join('') : '<option value="">No form sends a free download yet</option>'}
            </select></label>
          <div class="flex gap-2">
            <button type="button" data-rq-offer-save class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg">Save</button>
            <button type="button" data-rq-offer-cancel class="btn-secondary px-3 py-1.5 text-xs font-bold rounded-lg border">Cancel</button>
          </div>
        </div>
        ${_rqOfferError ? `<p class="text-xs text-red-700 mt-1">${esc(_rqOfferError)}</p>` : ''}`;
    return `<div data-rq-offer class="rounded-xl border border-gray-200 bg-white px-3 py-2.5 my-3">
        <div class="flex items-start justify-between gap-2">
          <p class="text-xs text-gray-700 min-w-0"><span class="text-sm leading-none">🎁</span>
            <span class="font-bold">First emails offer:</span> ${esc(_rqOfferDescribe(r))}.
            <span class="text-gray-500">Under 75 words, no link, no call request — the link goes in the first follow-up${r.kind === 'gift' && r.linkable ? ', and a sign-up through it is credited to the lead' : ''}.</span></p>
          ${_rqOfferEditing ? '' : '<button type="button" data-rq-offer-edit class="text-xs font-bold underline hover:no-underline shrink-0">Change</button>'}
        </div>
        ${giftNote}${unusable}${editor}
      </div>`;
}
function _rqRepaintOffer() {
    if (_rqRecordsPageKey) _detailRqPaintRecords(_rqRecordsPageKey, _rqLastPaintOpts);
}
document.addEventListener('click', (e) => {
    if (e.target.closest('[data-rq-offer-edit]')) { _rqOfferEditing = true; _rqOfferError = ''; _rqRepaintOffer(); return; }
    if (e.target.closest('[data-rq-offer-cancel]')) { _rqOfferEditing = false; _rqOfferError = ''; _rqRepaintOffer(); return; }
    const save = e.target.closest('[data-rq-offer-save]');
    if (!save) return;
    const box = save.closest('[data-rq-offer]');
    const offer = box.querySelector('[data-rq-offer-kind]').value;
    const formId = offer === 'gift' ? Number(box.querySelector('[data-rq-offer-form]').value) || null : null;
    save.disabled = true;
    fetch('/.netlify/functions/lead-generation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_outreach_offer', assistantId: window._currentAssistantId, offer, formId }),
    }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That could not be saved. Please try again.');
        _rqReadiness.offer = { ..._rqReadiness.offer, choice: data.choice, resolved: data.resolved };
        _rqOfferEditing = false; _rqOfferError = '';
    }).catch((err) => { _rqOfferError = err.message; })
        .finally(() => _rqRepaintOffer());
});
document.addEventListener('change', (e) => {
    if (!e.target.matches('[data-rq-offer-kind]')) return;
    const row = e.target.closest('[data-rq-offer]').querySelector('[data-rq-offer-form-row]');
    if (row) row.classList.toggle('hidden', e.target.value !== 'gift');
});
// The chat's outreach_offer card saved (chat-session.js): show the new offer on next paint.
document.addEventListener('lead:outreachOfferSaved', (e) => {
    if (_rqReadiness && e.detail) { _rqReadiness.offer = { ..._rqReadiness.offer, ...e.detail }; _rqRepaintOffer(); }
});

// ── Paging + collapse state for the records queue ────────────────────────────
// Both exist for the same reason: a lead search files fifteen to sixty records at a time, and this
// column rendered every one of them as a fully-expanded card — recipient, warnings, the whole
// drafted email — so a reviewer scrolled several screens per lead looking for the next company name.
//
// The records are held here after the fetch so a page change repaints from memory. Re-fetching per
// page would be a GET of the whole column to render ten of it, and the column's other numbers (the
// tab badge, the Overview shortcut) are counted off this same array.
let _rqRecordsLoaded = [];
let _rqRecordsPage = 1;
// The column the page number belongs to. Switching columns is a different list, so the page resets;
// re-rendering the SAME column (which happens after every approve/reject) must keep it, or acting on
// a card on page four throws the reviewer back to page one every time.
let _rqRecordsPageKey = null;
// Which cards the user has opened. Kept out of the DOM because every action re-renders the whole
// column — including the two feedback strips, which are appended to the acted-on card and would be
// injected into a collapsed body nobody can see.
const _rqExpanded = new Set();
const _RQ_RECORDS_PAGE_SIZE = 10;

// Default chase reminder for an approved lead: 3 days out at 09:00 local, nudged off weekends.
function _rqChaseDate() {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    d.setHours(9, 0, 0, 0);
    if (d.getDay() === 6) d.setDate(d.getDate() + 2);      // Sat → Mon
    else if (d.getDay() === 0) d.setDate(d.getDate() + 1); // Sun → Mon
    return d;
}

function _rqEsc(v) {
    return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _rqRecordSnippet(r) {
    const d = r.data || {};
    return d.summary || d.rationale || d.reason || (d.outreachDraft && d.outreachDraft.body) || d.draftReply || d.meetingSummary || '';
}

// The draft message attached to a record, per type — what the reviewer is really signing off.
// `sends` records what Approve actually does with it, which differs by type and drives the copy:
//   lead    — auto-sent by lead-generation.ts `send_outreach` on approval. Unconditional.
//   meeting — sent to attendees ONLY if the email_meeting_followup recipe is switched on
//             (assistant-records.ts enqueueHandoffOnApproval → scenario-engine buildEmailPayload).
//             The client can't see whether that recipe exists, so the copy stays conditional.
//   ticket  — nothing is sent. enqueueHandoffOnApproval has no ticket trigger and returns early;
//             the reply is copied out of the Data Hub by hand. Never promise a send here.
const _RQ_DRAFT = {
    lead: {
        read: (d) => d.outreachDraft,
        write: (d, subject, body) => ({ ...d, outreachDraft: { ...(d.outreachDraft || {}), subject, body } }),
        heading: 'Drafted email — read before approving',
        sends: 'This email is sent to the contact above as soon as you approve.',
    },
    meeting: {
        read: (d) => d.followupEmail,
        write: (d, subject, body) => ({ ...d, followupEmail: { ...(d.followupEmail || {}), subject, body } }),
        heading: 'Drafted follow-up email — read before approving',
        // Which inbox: Gmail, then Outlook, and nothing else (sync-action.ts; owner, 2026-11-17).
        sends: 'Goes to the meeting’s attendees when you approve, if your follow-up action is switched on — from your own Gmail or Outlook. With neither connected, it isn’t sent.',
    },
    ticket: {
        // A plain string on the record, not a { subject, body } object — normalise both ways.
        read: (d) => (typeof d.draftReply === 'string' ? { body: d.draftReply } : null),
        write: (d, subject, body) => ({ ...d, draftReply: body }),
        heading: 'Drafted reply — read before approving',
        sends: 'Nothing is emailed automatically — approving files this reply for you to send.',
        noSubject: true,
    },
};

// The draft on this record plus its type config, or null when there's nothing to review.
function _rqDraft(r) {
    const cfg = _RQ_DRAFT[r.recordType];
    if (!cfg) return null;
    const d = cfg.read(r.data || {});
    if (!d || typeof d !== 'object' || typeof d.body !== 'string' || !d.body.trim()) return null;
    return { cfg, draft: d };
}

// ── "Did the email actually go?" ─────────────────────────────────────────────
// `approvalStatus` cannot answer it: BOTH outcomes of approving a lead are approvals. With an inbox
// connected the mail is sent; without one the draft is handed back for the user to send themselves.
// The two stamps that separate them (`outreachSentAt`, written by send_outreach on a confirmed
// send, and `outreachDraftedAt`, written when the user declines to connect an inbox) are read
// through window.LeadOutreach — generated from src/config/lead-outreach-state.ts, so this chip and
// the Leads tab's Approval column cannot name different states for the same lead.
function _rqOutreachState(r) {
    const OUT = window.LeadOutreach;
    return (OUT && typeof OUT.state === 'function') ? OUT.state((r && r.data) || {}) : null;
}

/** The Email Sent / Email Drafted chip for a lead, or '' when neither has happened yet. */
function _rqOutreachChip(r) {
    const OUT = window.LeadOutreach;
    const chip = (OUT && typeof OUT.chipFor === 'function') ? OUT.chipFor((r && r.data) || {}) : null;
    if (!chip) return '';
    const sentAt = (r.data || {}).outreachSentAt;
    const when = sentAt ? new Date(sentAt) : null;
    const title = when && !isNaN(when)
        ? `Emailed ${when.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
        : 'Ready for you to send from your own inbox';
    return `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${chip.cls}" title="${_rqEsc(title)}">${_rqEsc(chip.label)}</span>`;
}

// Full draft preview on the review card. The reviewer must be able to read the exact message
// they're signing off — a truncated snippet gave no clue what "Approve" actually did — and the
// `sends` line spells out whether approving dispatches it. Open by default in the Review column;
// collapsed elsewhere, where it's just history.
function _rqOutreachPreview(r, statusKey) {
    const found = _rqDraft(r);
    if (!found) return '';
    const { cfg, draft } = found;
    // Suppress the generic "goes to the attendees" line when this meeting resolves to no
    // recipients — the amber warning above the preview already states the real outcome, and
    // leaving both in place would have the card contradict itself.
    const noRecipients = r.recordType === 'meeting' && !_rqMeetingRecipients(r.data || {}).to.length;
    // Both the heading and the `sends` line are written for a message still awaiting a decision
    // ("read before approving", "sent as soon as you approve"). On a lead that has already been
    // emailed — visible in Approved and Scheduled now that those columns hold sent leads — they
    // describe a future that has happened, which reads as a second email about to go out.
    const outreach = _rqOutreachState(r);
    // ⚠️ 'sent' splits two ways, and the difference is whether WE sent it. A lead marked contacted
    // by hand ("Mark outreach sent", `outreachSentVia: 'manual'`) carries the same stamp as a real
    // send, so this panel called our unsent draft "the message that went to the contact above" —
    // asserting the recipient has text they may never have been shown. See the Approved column note.
    const sentManually = outreach === 'sent' && (r.data || {}).outreachSentVia === 'manual';
    // A meeting's follow-up, once sent: which inbox it went from (stamped by sync-action.ts).
    const meetingSentLine = r.recordType === 'meeting' ? _rqMeetingFollowupSent(r.data || {}) : '';
    const heading = meetingSentLine ? 'The follow-up email that was sent'
        : sentManually ? 'The drafted email'
        : outreach === 'sent' ? 'The email that was sent'
        : outreach === 'drafted' ? 'Your drafted email — ready for you to send'
        : cfg.heading;
    const sends = meetingSentLine ? meetingSentLine
        : sentManually
        ? 'You marked this lead as contacted yourself, so this draft was never emailed from here.'
        : outreach === 'sent'
            ? 'This is the message that went to the contact above. Nothing further is sent automatically.'
            : outreach === 'drafted'
                ? 'Nothing has been emailed. This is yours to send from your own inbox.'
                : cfg.sends;
    const sendsLine = noRecipients ? '' : `<p class="text-[11px] text-gray-600 mb-2">${_rqEsc(sends)}</p>`;
    const subject = draft.subject || '(no subject)';
    const input = 'w-full border border-gray-300 rounded-lg px-2 py-1.5 text-xs focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
    const subjectView = cfg.noSubject ? '' : `<p class="text-[11px] text-gray-500">Subject</p>
          <p class="text-xs font-bold text-gray-900 break-words">${_rqEsc(subject)}</p>
          <p class="text-[11px] text-gray-500 mt-2">Message</p>`;
    const subjectEdit = cfg.noSubject ? '' : `<label class="block text-[11px] text-gray-500">Subject
            <input type="text" class="rq-mail-subject ${input} mt-0.5" value="${_rqEsc(draft.subject || '')}">
          </label>`;
    return `${_rqMeetingFollowupNotSent(r)}<details class="mt-2 border border-gray-200 rounded-lg bg-gray-50"${statusKey === 'review' ? ' open' : ''}>
      <summary class="cursor-pointer px-3 py-2 text-xs font-bold text-gray-700 select-none">${_rqEsc(heading)}</summary>
      <div class="px-3 pb-3 pt-1 border-t border-gray-200">
        ${sendsLine}
        <div class="rq-mail-view">
          ${subjectView}
          <pre class="text-xs text-gray-700 whitespace-pre-wrap font-sans max-h-56 overflow-y-auto mt-0.5">${_rqEsc(draft.body)}</pre>
          ${_rqSignatureNote()}
        </div>
        <div class="rq-mail-edit hidden">
          ${subjectEdit}
          <label class="block text-[11px] text-gray-500 mt-2">Message
            <textarea rows="10" class="rq-mail-body ${input} mt-0.5 font-sans">${_rqEsc(draft.body)}</textarea>
          </label>
          ${_rqSignatureNote()}
          <div class="flex items-center gap-2 mt-2">
            <button type="button" onclick="_detailRqRecordAct(this,'saveEmail')" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer">Save changes</button>
            <button type="button" onclick="_detailRqRecordAct(this,'cancelEmail')" class="btn-secondary px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer">Cancel</button>
          </div>
        </div>
      </div>
    </details>`;
}

/** Where a meeting's follow-up went from, or '' when it has not been sent. */
function _rqMeetingFollowupSent(d) {
    const via = d && d.followupSentVia;
    if (via === 'gmail') return 'This went to the attendees from your Gmail.';
    if (via === 'outlook') return 'This went to the attendees from your Outlook.';
    return '';
}

/**
 * Where a meeting came from when the Note Taker picked it up by itself (data.pickedUpFrom, set by
 * src/utils/meeting-pickup.ts): "Picked up from Google Meet", with a link to the call when the platform gave one.
 * '' for pasted or chat meetings.
 */
function _rqMeetingPickedUp(r) {
    const p = r.recordType === 'meeting' && r.data ? r.data.pickedUpFrom : null;
    if (!p || typeof p.label !== 'string' || !p.label) return '';
    const link = typeof p.link === 'string' && /^https:\/\//i.test(p.link)
        ? ` · <a href="${_rqEsc(p.link)}" target="_blank" rel="noopener noreferrer" class="underline hover:text-gray-900">Open the call</a>`
        : '';
    // The Note Taker joined this one itself (pickedUpFrom.via 'bot'; docs/note-taker-bot-plan.md).
    if (p.via === 'bot') return `<p class="rq-picked-up mt-2 text-[11px] text-gray-600"><span class="inline-block rounded-full border border-gray-200 bg-white px-2 py-0.5 font-bold text-gray-700">Joined by Note Taker · ${_rqEsc(p.label)}</span> Written from the Note Taker's own transcript${link}</p>`;
    return `<p class="rq-picked-up mt-2 text-[11px] text-gray-600"><span class="inline-block rounded-full border border-gray-200 bg-white px-2 py-0.5 font-bold text-gray-700">Picked up from ${_rqEsc(p.label)}</span> Written from the platform's own transcript${link}</p>`;
}

/**
 * A follow-up that was NOT sent because no Gmail or Outlook was connected when the meeting was approved
 * (data.followupNotSent, stamped by sync-action.ts) — with the button that sends it once one is. '' otherwise.
 * Re-approving cannot resend it (only the first approval fires hand-offs), so this is the way back.
 */
function _rqMeetingFollowupNotSent(r) {
    const d = r.data || {};
    if (r.recordType !== 'meeting' || d.followupSentVia || !d.followupNotSent) return '';
    return `<div class="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
        <p class="text-xs font-bold text-amber-900">Follow-up not sent</p>
        <p class="text-[11px] text-amber-900 mt-0.5">No Gmail or Outlook was connected when this was approved, so the attendees haven’t had it. Follow-ups only go from your own inbox. Connect one on the Connections tab, then send it.</p>
        <button type="button" onclick="_detailRqRecordAct(this,'sendFollowup')" class="btn-primary mt-2 px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer">Send the follow-up now</button>
      </div>`;
}

/**
 * "Send to" on a meeting (Fix pipeline #73): which switched-on tools it has gone to, and a button for each one it
 * hasn't — Slack, Notion, Jira, Asana, the follow-up email. The click is the server's own `sendTo` (assistant-records.ts),
 * which queues that one hand-off through the same runner as approval, so nothing is sent twice. Before approval it
 * only says where approving will send it; with nothing switched on, it says where to switch one on.
 */
function _rqMeetingSendTo(r) {
    if (r.recordType !== 'meeting' || !Array.isArray(_rqSendTargets)) return '';
    const targets = _rqSendTargets;
    if (!targets.length) {
        return `<p class="rq-send-to mt-2 text-[11px] text-gray-600">Not sent to any other tool. Switch on Slack, Notion, Asana or Jira in <button type="button" onclick="window._openBriefDrawer?.('platforms')" class="font-bold text-emerald-700 underline cursor-pointer">Connections</button> to send meetings there.</p>`;
    }
    const live = r.approvalStatus === 'approved' || r.approvalStatus === 'scheduled';
    if (!live) {
        // With no address on the meeting the follow-up can't go, and the line above says so: don't promise it here.
        const going = targets.filter((t) => t.actionType !== 'email_meeting_followup' || _rqMeetingRecipients(r.data || {}).to.length);
        return r.approvalStatus === 'rejected' || !going.length ? ''
            : `<p class="rq-send-to mt-2 text-[11px] text-gray-600">Approving sends it to: ${going.map((t) => _rqEsc(t.label)).join(', ')}.</p>`;
    }
    const d = r.data || {};
    const st = r.sendState || {};
    const chip = 'text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200';
    const btnCls = 'btn-secondary border min-h-[44px] sm:min-h-0 px-2.5 py-1 text-[11px] font-bold rounded-lg transition cursor-pointer';
    const items = targets.map((t) => {
        const s = st[t.actionType] || {};
        const isEmail = t.actionType === 'email_meeting_followup';
        if (s.sent) return `<span class="${chip}">✓ ${isEmail ? 'Follow-up email sent' : `Sent to ${_rqEsc(t.label)}`}</span>`;
        // The approval's own job is sending it (just approved, or claimed by a run): no button that would queue it again.
        // Its action items were filed in the other task tool; each is filed once, so there is nothing to send here.
        if (s.filedElsewhere) return `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-600 border-gray-200">Action items already in ${_rqEsc(s.filedElsewhere)}</span>`;
        if (s.sending) return `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-600 border-gray-200">Sending to ${_rqEsc(t.label)}…</span>`;
        // The amber "Follow-up not sent" box above already carries its own button.
        if (isEmail && d.followupNotSent && !d.followupSentVia) return '';
        const words = isEmail ? 'Send the follow-up email' : `${s.partly ? 'Send the rest to' : 'Send to'} ${_rqEsc(t.label)}`;
        return `<button type="button" onclick="_detailRqRecordAct(this,'sendTo:${_rqEsc(t.actionType)}')" class="${btnCls}">${words}</button>`;
    }).filter(Boolean);
    if (!items.length) return '';
    return `<div class="rq-send-to mt-2 flex flex-wrap items-center gap-1.5"><span class="text-[11px] font-bold text-gray-500 mr-1">Send to</span>${items.join('')}</div>`;
}

/**
 * The Lead Generator's email signature, shown under a draft exactly as it will be added when it sends
 * (src/utils/outreach-signature.ts). Drafts written before the signature was set still end with a
 * sign-off of their own — seeing both, one under the other, is what tells the reviewer to trim it.
 */
function _rqSignatureNote() {
    const sig = _rqReadiness && _rqReadiness.signature;
    if (!sig) return '';
    // #121: with no signature typed, it is built from Business Information (name + website).
    const fromInfo = _rqReadiness.signatureSource === 'business_info';
    return `<div class="mt-2 rounded-lg border border-dashed border-gray-200 px-2.5 py-2">
        <p class="text-[10px] font-bold uppercase tracking-wide text-gray-500 mb-0.5">${fromInfo ? 'Added when it sends — your contact details from Business Information' : 'Added when it sends — your signature'}</p>
        <pre class="text-xs text-gray-500 whitespace-pre-wrap font-sans">${_rqEsc(sig)}</pre>
        <p class="text-[10px] text-gray-500 mt-1">${fromInfo ? 'To use your own wording, type a signature in this assistant’s Operational set-up.' : 'If the message above already signs off, remove that line so it is not signed twice.'}</p>
      </div>`;
}

// ── Review-time edit feedback (plan §2.6, the ⭐ option) ──────────────────────
// When a reviewer rewrites a drafted message they usually know WHAT would make it right, and that
// knowledge is thrown away today. §2.6 splits the two intentions a reviewer has:
//
//   "this wording is wrong for THIS prospect"  → one-off, reversible          → class A
//   "this wording is wrong for EVERYONE"       → governs every future message → class C
//
// The ⭐ option resolves them: the edit ships immediately for this prospect, and the REASON is
// banked as evidence. After enough similar edits the Strategy Agent proposes the template change
// through the normal proposal flow — with a sample size behind it, unlike a "save as default"
// click, which generalises from n = 1.
//
// So this strip appears AFTER the save, never as a gate in front of it. Answering is optional and
// skipping costs nothing: a reviewer under time pressure must never be blocked from fixing a
// message because they could not be bothered to categorise it.
//
// Leads only — the Strategy Agent tunes the OUTREACH playbook, and a meeting follow-up is not part
// of the revenue loop.
let _rqPendingEdit = null;

function _rqShowEditReasonStrip() {
    const pending = _rqPendingEdit;
    _rqPendingEdit = null;
    if (!pending || pending.recordType !== 'lead') return;
    const RC = window.RevenueConstants;
    if (!RC || !Array.isArray(RC.editReasons)) return;     // constants failed to load — stay silent
    const card = document.querySelector(`[data-rq-record="${pending.recordId}"]`);
    if (!card) return;

    const strip = document.createElement('div');
    strip.className = 'mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2';
    strip.setAttribute('data-rq-edit-reason', String(pending.recordId));
    const chip = 'px-2 py-1 text-[11px] font-bold rounded-lg bg-white border border-gray-200 text-gray-700 hover:border-emerald-300 hover:text-emerald-800 transition cursor-pointer';
    strip.innerHTML = `
      <p class="text-[11px] font-bold text-gray-700">Why did you change it?</p>
      <p class="text-[11px] text-gray-500 mb-2">Optional. Your edit is already saved — this teaches the drafter for next time.</p>
      <div class="flex flex-wrap gap-1.5">
        ${RC.editReasons.map((r) => `<button type="button" class="${chip}" data-edit-reason="${_rqEsc(r)}">${_rqEsc(RC.editReasonLabel(r))}</button>`).join('')}
        <button type="button" class="px-2 py-1 text-[11px] font-bold rounded-lg text-gray-500 hover:text-gray-600 transition cursor-pointer" data-edit-reason-skip>Skip</button>
      </div>
      <div class="hidden mt-2" data-edit-reason-other>
        <label class="block text-[11px] font-bold text-gray-700 mb-1" for="rq-edit-note-${_rqEsc(String(pending.recordId))}">What was the reason?</label>
        <textarea id="rq-edit-note-${_rqEsc(String(pending.recordId))}" rows="2" maxlength="${Number(RC.editNoteMax) || 500}" data-edit-reason-note
          class="w-full rounded-lg border border-gray-200 px-2 py-1.5 text-xs text-gray-800 focus:border-emerald-600 focus:ring-emerald-600"
          placeholder="For example: it mentioned an event they didn’t run"></textarea>
        <div class="flex gap-2 mt-1.5">
          <button type="button" class="btn-primary px-3 py-1 text-[11px] font-bold rounded-lg cursor-pointer" data-edit-reason-note-save>Save</button>
          <button type="button" class="px-2 py-1 text-[11px] font-bold rounded-lg text-gray-500 hover:text-gray-600 transition cursor-pointer" data-edit-reason-note-cancel>Back</button>
        </div>
      </div>
      <p class="hidden text-[11px] font-semibold mt-1.5" data-edit-reason-status></p>`;

    const status = strip.querySelector('[data-edit-reason-status]');
    strip.querySelector('[data-edit-reason-skip]').addEventListener('click', () => strip.remove());
    // "Something else" asks what (Fix pipeline #37, prod 2026-11-10): picking it used to save at once
    // with no way to say the reason. It now opens a box; Save sends the words with it, and an empty
    // box still saves plain "Something else".
    const otherBox = strip.querySelector('[data-edit-reason-other]');
    const noteEl = strip.querySelector('[data-edit-reason-note]');
    strip.querySelector('[data-edit-reason-note-cancel]').addEventListener('click', () => otherBox.classList.add('hidden'));
    strip.querySelector('[data-edit-reason-note-save]').addEventListener('click', () => save('other', noteEl.value.trim()));
    strip.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-edit-reason]');
        if (!btn) return;
        const reason = btn.getAttribute('data-edit-reason');
        if (reason === 'other') {
            otherBox.classList.remove('hidden');
            noteEl.focus();
            return;
        }
        save(reason, '');
    });
    async function save(reason, note) {
        strip.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        status.textContent = 'Saving…';
        status.className = 'text-[11px] font-semibold text-gray-500 mt-1.5';
        try {
            const res = await fetch('/.netlify/functions/lead-generation', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'record_edit_feedback',
                    assistantId: window._currentAssistantId,
                    recordId: pending.recordId,
                    editReason: reason,
                    ...(note ? { editNote: note } : {}),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not save that.');
            // The server returns 200 with recorded:false when the write itself failed — the edit
            // succeeded either way, so say what actually happened rather than claiming a save.
            // "Something else" is never grouped into a suggested change (template-feedback.ts), so it
            // must not promise one.
            strip.innerHTML = data.recorded
                ? (reason === 'other'
                    ? '<p class="text-[11px] font-semibold text-gray-600">Noted — thanks.</p>'
                    : '<p class="text-[11px] font-semibold text-gray-600">Noted — thanks. Repeated edits like this become a suggested template change.</p>')
                : '<p class="text-[11px] font-semibold text-gray-500">Your edit is saved. The note couldn’t be recorded.</p>';
        } catch (err) {
            strip.querySelectorAll('button').forEach((b) => { b.disabled = false; });
            status.textContent = err.message || 'Could not save that.';
            status.className = 'text-[11px] font-semibold text-red-600 mt-1.5';
        }
    }

    // Under the draft preview, where the reviewer's attention already is.
    const preview = card.querySelector('details');
    if (preview && preview.parentNode) preview.parentNode.insertBefore(strip, preview.nextSibling);
    else card.appendChild(strip);
}

// ── Why was this lead rejected? ──────────────────────────────────────────────
// The mirror of the edit-reason strip above, and it follows the same rule: it appears AFTER the
// rejection commits, never as a gate in front of it. A reviewer working through twenty leads must
// never be blocked from clearing one because they could not be bothered to categorise it.
//
// ⚠️ THE COPY MUST NOT PROMISE LEARNING. Nothing reads these rows to change targeting yet — the
// rejection-cluster proposer is not built. The one thing that acts on a rejection today is the
// domain exclusion offered below, and that is the only outcome this strip claims. Telling a user
// their click "teaches the assistant" when no code reads it is the same failure as a chat reply
// claiming it saved a draft it never wrote.
let _rqPendingReject = null;

/** The decision id a campaign_decision mirror row points at, or null if the link is broken. */
function _rqDecisionId(record) {
    const raw = record?.data?.decisionId ?? record?.data?.decision_id;
    const id = Number(raw);
    return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Approving a campaign decision — which BRIEFS OTHER ASSISTANTS and commits part of the month's
 * task allowance, so it routes to campaigns.ts rather than the generic records PATCH.
 *
 * Confirmed first, because this is the one click on the Review Queue whose effect lands somewhere
 * the user is not looking: the orders go into other assistants' queues. The confirmation states
 * that plainly rather than asking a bare "are you sure".
 */
async function _rqApproveCampaignDecision(card, record) {
    const decisionId = _rqDecisionId(record);
    if (!decisionId) {
        window.showToast?.('This card has lost its link to the decision — refresh and try again.', 'error');
        return;
    }
    const ok = await window.confirmModal(
        'Your other assistants will be briefed straight away and this campaign\'s task budget is '
        + 'committed to the work. Everything they produce still comes back to you for approval '
        + 'before anything is published or sent.',
        { title: 'Approve this decision?', confirmLabel: 'Approve', tone: 'golive' },
    );
    if (!ok) return;

    const buttons = card.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try {
        const res = await fetch('/.netlify/functions/campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ action: 'decide', decisionId, verdict: 'approve' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not approve that.');

        // Built from the SERVER's answer, never from the click. placeOrder can refuse an individual
        // order (the campaign's budget, the plan cap, a missing assistant) and still return 200 for
        // the decision, so "approved" and "briefed" are not the same fact and must not be reported
        // as one. chat-claims-drafts-it-never-saved is the receipt for reporting intent as outcome.
        const placed = Array.isArray(data.orders) ? data.orders : [];
        // A failed order still has a row (placeOrder writes it first), so count by status, not id.
        const issued = placed.filter((p) => p && p.orderId && p.status !== 'failed').length;
        const refused = placed.length - issued;
        // A halt's search change is said in the executor's own words — rewritten, paused, or not
        // changed and why — because "briefs issued" is no answer to "what happened to my search?".
        const search = placed.find((p) => p && p.action === 'narrow_targeting');
        const searchSaid = search ? ` ${search.summary || search.message || ''}`.trimEnd() : '';
        window.showToast?.(
            (!placed.length ? 'Approved. No briefs were issued.'
                : refused ? `Approved — ${issued} of ${placed.length} briefs issued. See the Briefs tab for the rest.`
                    : `Approved — ${issued} ${issued === 1 ? 'brief' : 'briefs'} issued. Track them in the Briefs tab.`)
            + (searchSaid ? `${searchSaid.endsWith('.') ? searchSaid : `${searchSaid}.`}` : ''),
            { icon: search && search.status === 'failed' ? '⚠️' : '✅' },
        );
        await _detailRqRenderGroups(_detailRqCurrentStatus);
    } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        window.showToast?.(e.message || 'Could not approve that.', 'error');
    }
}

/**
 * Restoring an archived campaign decision — one that expired (a halt lasts two days) or was turned
 * down. campaigns.ts `restore_decision` puts the same decision back to pending with a fresh expiry,
 * and counts a halt's figures again; the toast is the server's own sentence, so it says which.
 * No confirm: restoring commits nothing — approving it is still the Approve button in Review.
 */
async function _rqRestoreCampaignDecision(card, record) {
    const decisionId = _rqDecisionId(record);
    const errEl = card.querySelector('.rq-rec-err');
    const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); } };
    if (!decisionId) { showErr('This card has lost its link to the decision — refresh and try again.'); return; }
    const buttons = card.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try {
        const res = await fetch('/.netlify/functions/campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ action: 'restore_decision', decisionId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not restore that.');
        window.showToast?.(data.message || `Back in ${_rqColumnLabel('review')}.`);
        await _detailRqRenderGroups(_detailRqCurrentStatus);
        window._detailRqRefreshColumnCounts?.();
    } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        showErr(e.message || 'Could not restore that.');
    }
}

/**
 * Rejecting a campaign decision. The reason is REQUIRED, and unlike the lead strip below there is
 * no Skip.
 *
 * The difference is that this one has a consumer and the lead one does not. campaigns.ts writes the
 * reason into the campaign's constraint set, renderCampaignConstraints() turns that set into prose,
 * and campaign-directive.ts puts the prose in the prompt that generates the next proposal — so the
 * answer genuinely does change what the assistant proposes next. That is the whole bargain of
 * lead-rejection-teaches-nothing: capture a reason only where something reads it, and where
 * something does read it, do not let the user skip past.
 *
 * Shown BEFORE the rejection commits, not after. The lead strip appears post-hoc because the lead
 * is already rejected either way; here the reason is part of the write, so cancelling must leave
 * the decision pending rather than rejected-without-a-reason.
 */
function _rqRejectCampaignDecision(card, record) {
    const C = window.CampaignConstants;
    if (!C || !Array.isArray(C.rejectReasons)) {
        // The server would refuse a reasonless reject with a 400 anyway. Failing loudly here beats
        // sending the user into an error they cannot act on.
        window.showToast?.('Could not load the rejection reasons — refresh and try again.', 'error');
        return;
    }
    if (card.querySelector('[data-cd-reject]')) return;   // already open

    const strip = document.createElement('div');
    strip.className = 'mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2';
    strip.setAttribute('data-cd-reject', String(record.id));
    const chip = 'px-2 py-1 text-[11px] font-bold rounded-lg bg-white border border-gray-200 text-gray-700 hover:border-emerald-300 hover:text-emerald-800 transition cursor-pointer';
    strip.innerHTML = `
      <p class="text-[11px] font-bold text-gray-700">Why are you turning this down?</p>
      <p class="text-[11px] text-gray-500 mb-2">This is what stops it proposing the same thing again, so it is not optional.</p>
      <div class="flex flex-wrap gap-1.5">
        ${C.rejectReasons.map((r) => `<button type="button" class="${chip}" data-cd-reason="${_rqEsc(r)}">${_rqEsc(C.rejectReasonLabel(r))}</button>`).join('')}
        <button type="button" class="px-2 py-1 text-[11px] font-bold rounded-lg text-gray-500 hover:text-gray-600 transition cursor-pointer" data-cd-cancel>Cancel</button>
      </div>
      <p class="hidden text-[11px] font-semibold mt-1.5" data-cd-status></p>`;

    const status = strip.querySelector('[data-cd-status]');
    strip.querySelector('[data-cd-cancel]').addEventListener('click', () => strip.remove());
    strip.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-cd-reason]');
        if (!btn) return;
        strip.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        status.classList.remove('hidden');
        status.textContent = 'Saving…';
        status.className = 'text-[11px] font-semibold text-gray-500 mt-1.5';
        try {
            // decisionId, not the record id: the mirror row and the decision are different tables.
            // The mirror stashes the decision id in its data payload at write time.
            const decisionId = _rqDecisionId(record);
            if (!decisionId) throw new Error('This card has lost its link to the decision.');
            const res = await fetch('/.netlify/functions/campaigns', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({
                    action: 'decide',
                    decisionId: Number(decisionId),
                    verdict: 'reject',
                    reason: btn.getAttribute('data-cd-reason'),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not record that.');
            window.showToast?.('Turned down — it will take this into account next time.');
            // The server settled the mirror row too, so the card on screen is stale. Re-render the
            // whole column rather than patching this one: a card still reading "pending" beside a
            // rejected decision is the same lie in the other direction.
            //
            // Awaited for the same reason the generic handler awaits it — _detailRqRenderGroups
            // rebuilds every card, and anything touched before it settles is attached to a node
            // that is about to be replaced.
            await _detailRqRenderGroups(_detailRqCurrentStatus);
        } catch (err) {
            strip.querySelectorAll('button').forEach((b) => { b.disabled = false; });
            status.textContent = err.message || 'Could not record that.';
            status.className = 'text-[11px] font-semibold text-red-600 mt-1.5';
        }
    });

    card.appendChild(strip);
}

function _rqShowRejectReasonStrip() {
    const pending = _rqPendingReject;
    _rqPendingReject = null;
    if (!pending || pending.recordType !== 'lead') return;
    const RC = window.RevenueConstants;
    if (!RC || !Array.isArray(RC.leadRejectReasons)) return;   // constants failed to load — stay silent

    // The card for a rejected lead has moved to the Archived column, so it is usually gone from the
    // current view. Anchor to the column header instead of giving up: the reviewer is still looking
    // at the same list, and the question is about the lead they just cleared either way.
    const card = document.querySelector(`[data-rq-record="${pending.recordId}"]`);
    const host = card || document.getElementById('detail-rq-groups');
    if (!host) return;

    const strip = document.createElement('div');
    strip.className = 'mt-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2';
    strip.setAttribute('data-rq-reject-reason', String(pending.recordId));
    const chip = 'px-2 py-1 text-[11px] font-bold rounded-lg bg-white border border-gray-200 text-gray-700 hover:border-emerald-300 hover:text-emerald-800 transition cursor-pointer';
    strip.innerHTML = `
      <p class="text-[11px] font-bold text-gray-700">Why wasn’t ${_rqEsc(pending.title || 'this lead')} a fit?</p>
      <p class="text-[11px] text-gray-500 mb-2">Optional. It’s already rejected — this records what the search got wrong.</p>
      <div class="flex flex-wrap gap-1.5">
        ${RC.leadRejectReasons.map((r) => `<button type="button" class="${chip}" data-reject-reason="${_rqEsc(r)}">${_rqEsc(RC.leadRejectReasonLabel(r))}</button>`).join('')}
        <button type="button" class="px-2 py-1 text-[11px] font-bold rounded-lg text-gray-500 hover:text-gray-600 transition cursor-pointer" data-reject-reason-skip>Skip</button>
      </div>
      <p class="hidden text-[11px] font-semibold mt-1.5" data-reject-reason-status></p>`;

    const status = strip.querySelector('[data-reject-reason-status]');
    strip.querySelector('[data-reject-reason-skip]').addEventListener('click', () => strip.remove());
    strip.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-reject-reason]');
        if (!btn) return;
        strip.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        status.textContent = 'Saving…';
        status.className = 'text-[11px] font-semibold text-gray-500 mt-1.5';
        try {
            const res = await fetch('/.netlify/functions/lead-generation', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'record_reject_feedback',
                    assistantId: window._currentAssistantId,
                    recordId: pending.recordId,
                    reason: btn.getAttribute('data-reject-reason'),
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not save that.');
            // canExcludeDomain is the SERVER's verdict: it needs both the reason vocabulary and the
            // discovery provenance, and the browser has neither. A manually added lead has no
            // domain to block, which is why this is not simply "was the reason 'competitor'".
            if (data.canExcludeDomain) _rqOfferDomainExclusion(strip, data.domain, data.campaignId);
            else strip.innerHTML = data.recorded
                ? '<p class="text-[11px] font-semibold text-gray-600">Noted — thanks.</p>'
                : '<p class="text-[11px] font-semibold text-gray-500">The lead is rejected. The note couldn’t be recorded.</p>';
        } catch (err) {
            strip.querySelectorAll('button').forEach((b) => { b.disabled = false; });
            status.textContent = err.message || 'Could not save that.';
            status.className = 'text-[11px] font-semibold text-red-600 mt-1.5';
        }
    });

    if (card) card.appendChild(strip);
    else host.insertBefore(strip, host.firstChild);
}

/**
 * The one action that changes what the next run finds: block this company's domain.
 *
 * A DOMAIN rather than a keyword on purpose. Negative keywords are a substring match over the
 * title and snippet, so a well-meant "agency" would also delete every prospect whose page happens
 * to mention one. A domain match is exact and blocks precisely the company in front of the user.
 */
function _rqOfferDomainExclusion(strip, domain, campaignId) {
    strip.innerHTML = `
      <p class="text-[11px] font-bold text-gray-700">Noted. Stop this search finding <span class="font-mono">${_rqEsc(domain)}</span>?</p>
      <p class="text-[11px] text-gray-500 mb-2">Adds the domain to this search’s exclusions. You can remove it later by editing the search.</p>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" class="btn-primary px-2 py-1 text-[11px] font-bold rounded-lg transition cursor-pointer" data-exclude-domain>Yes, exclude it</button>
        <button type="button" class="px-2 py-1 text-[11px] font-bold rounded-lg text-gray-500 hover:text-gray-600 transition cursor-pointer" data-exclude-skip>No thanks</button>
      </div>
      <p class="hidden text-[11px] font-semibold mt-1.5" data-exclude-status></p>`;

    const status = strip.querySelector('[data-exclude-status]');
    strip.querySelector('[data-exclude-skip]').addEventListener('click', () => strip.remove());
    strip.querySelector('[data-exclude-domain]').addEventListener('click', async () => {
        strip.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        status.classList.remove('hidden');
        status.textContent = 'Excluding…';
        status.className = 'text-[11px] font-semibold text-gray-500 mt-1.5';
        try {
            const res = await fetch('/.netlify/functions/discovery-campaigns', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'exclude_domain', campaignId, domain }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not exclude that domain.');
            strip.innerHTML = `<p class="text-[11px] font-semibold text-gray-600">${_rqEsc(domain)} won’t come back in this search.</p>`;
        } catch (err) {
            strip.querySelectorAll('button').forEach((b) => { b.disabled = false; });
            status.textContent = err.message || 'Could not exclude that domain.';
            status.className = 'text-[11px] font-semibold text-red-600 mt-1.5';
        }
    });
}

function _rqRecordActions(r, statusKey) {
    // min-h-[44px] below sm: "Approve & send email" emails a stranger, and a ~28px target invites a
    // mis-tap on a phone (review, 2026-10-22). Same rule as the blog and email cards.
    const tap = 'min-h-[44px] sm:min-h-0';
    const secondary = `btn-secondary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer`;
    const primary = `btn-golive ${tap} px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer`;
    const btn = (label, act, cls) => `<button type="button" onclick="_detailRqRecordAct(this,'${act}')" class="${cls}">${label}</button>`;
    const reject = `<button type="button" onclick="_detailRqRecordAct(this,'reject')" class="btn-destructive ${tap} px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer ml-auto">Reject</button>`;
    // Leads follow a simpler lifecycle than posts: Approve just accepts the lead (no "Approve &
    // Schedule"). The chase reminder (a scheduled_for that surfaces on the Calendar) is set later,
    // once the first outreach has gone out — via "Mark outreach sent" in the Approved column.
    const isLead = r.recordType === 'lead';
    // Name the consequence on the button: for a lead carrying a draft, Approve sends that email.
    // ONLY the lead may say so — a meeting's send depends on the follow-up recipe being switched
    // on and a ticket never sends, so promising a send there would be a lie. See _RQ_DRAFT.
    const hasDraft = !!_rqDraft(r);
    const leadApprove = hasDraft ? 'Approve &amp; send email' : 'Approve lead';
    // Editing is offered while the draft can still change the outcome — i.e. before approval.
    const editDraft = hasDraft ? btn('Edit draft', 'editEmail', secondary) : '';
    // The "I'll handle the sending myself" route, for a user who would rather send from their own
    // inbox than let Approve do it. It lives HERE, on the only card that shows the email itself,
    // having moved off the Leads tab — that tab is for the lead record, and copying a message you
    // cannot see is a blind action. Leads only: a ticket has no outreach email, and a meeting's
    // mail is built at send time rather than stored as a draft to copy.
    // ⚠️ "Draft in Gmail" stood beside Copy draft until 2026-08-26 and is deliberately gone. It
    // built the draft through the Gmail API, which needs gmail.compose — a RESTRICTED scope that
    // requires a CASA security assessment. The app now requests gmail.send only, so there is no
    // API route to a draft and Copy draft is the whole of the self-send path. Re-adding a button
    // here means re-opening restricted-scope verification.
    const selfSend = (isLead && hasDraft)
        ? btn('Copy draft', 'copyEmail', secondary)
        : '';
    // Notes — every lead, in every column, with no gate at all. The thing a user wants to write
    // down ("they called back", "wrong contact, ask for Dave") arrives at whatever stage the lead
    // happens to be at, and a note you can only take from one column is a note that does not get
    // taken. Placed before `reject`, which carries `ml-auto` and must stay the rightmost control.
    const notesBtn = isLead ? btn(r.data && r.data.notes ? 'Notes' : 'Add a note', 'notes', secondary) : '';
    // Owner, 2026-10-27: fix the lead itself (name, contact, email address) without leaving the
    // Outreach tab, and ask the assistant to rewrite the email rather than editing it by hand. Both
    // only before the email has gone — after that there is nothing left for either to change.
    const editLead = (isLead && window.AssistantDataHub?.editLead) ? btn('Edit lead', 'editLead', secondary) : '';
    const who = _rqEsc(window._currentAssistantName || 'your assistant');
    const improve = (isLead && hasDraft) ? btn(`Ask ${who} to improve it`, 'improveEmail', secondary) : '';
    let buttons = '';
    // A line above the buttons, for the cards where the state is the point and there is little left
    // to do — a lead whose email has gone out, or one waiting on an inbox connection.
    let note = '';
    // ⚠️ A campaign decision is approved or rejected — both routed to campaigns.ts `decide` — and,
    // once archived, restored through campaigns.ts `restore_decision`. Nothing else. "Approve &
    // Schedule", "Schedule" and "Send back" are generic PATCHes of the MIRROR: the card would read
    // approved while no order was ever placed. assistant-records.ts refuses them too (409).
    if (r.recordType === 'campaign_decision') {
        return `<div class="flex flex-wrap items-center gap-2 mt-3">
        ${statusKey === 'review' ? btn('Approve', 'approve', primary) + reject : ''}
        ${statusKey === 'archived' ? btn(`Restore to ${_rqEsc(_rqColumnLabel('review'))}`, 'restoreDecision', secondary) : ''}
        <p class="rq-rec-err hidden w-full text-xs font-semibold text-red-600 mt-1"></p>
    </div>`;
    }
    if (statusKey === 'review') {
        buttons = isLead
            ? btn(leadApprove, 'approve', primary) + improve + editDraft + editLead + selfSend + notesBtn + reject
            : btn('Approve', 'approve', primary) + btn('Approve &amp; Schedule', 'showSchedule', secondary) + editDraft + reject;
    } else if (statusKey === 'approved') {
        if (isLead) {
            // ⚠️ Keyed on the RECORD, not the column. The lead Approved column deliberately holds
            // both approval states (see the fetch in _detailRqRenderRecords): a lead whose outreach
            // sent is left 'scheduled' — that state is its chase reminder — and dropping it from
            // Approved the instant the email went out made the user's own action look like a
            // deletion. So the same column shows sent and unsent leads, and only the record knows
            // which it is.
            const out = _rqOutreachState(r);
            if (out === 'sent') {
                const when = r.scheduledFor ? new Date(r.scheduledFor) : null;
                // ⚠️ Only claim the inbox when WE sent it. `outreachSentAt` has two writers — a
                // confirmed Gmail/Outlook send (lead-generation.ts stamps `outreachSentVia` with
                // the provider) and "Mark outreach sent" below, where the user is telling us they
                // made contact some other way ('manual'). Both landed on this line, so a lead the
                // user emailed by hand — or phoned — was reported back to them as having been sent
                // from a connected inbox, which is our system taking credit for an act it never
                // performed and naming a connection that may not exist.
                //
                // Records stamped before `outreachSentVia` existed carry neither value. They get
                // the neutral sentence: the outreach has gone, and we do not know by which route.
                const via = (r.data || {}).outreachSentVia;
                const howItWent = via === 'manual' ? 'You marked this one as contacted yourself — nothing was emailed from here. '
                    : via ? 'Sent from your connected inbox. '
                        : 'The outreach email has gone. ';
                note = `<p class="w-full text-[11px] text-gray-500">${howItWent}`
                    + (when && !isNaN(when)
                        ? `A chase reminder is set for ${_rqEsc(when.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }))} — it’s in the ${_rqEsc(_rqColumnLabel('scheduled'))} column and on the Calendar.`
                        : 'Nothing further is scheduled for it.')
                    + `</p>`;
                // Nothing to decide here any more, so the row offers the one thing still useful:
                // the text that went out. No "Mark outreach sent" — it already is — and no "Send
                // back to review", which would offer to re-approve an email the recipient has.
                //
                // On the manual path the draft is NOT "the email that was sent" — we never sent it
                // and the user may have written something else entirely — so it is offered as what
                // it actually is.
                buttons = (hasDraft ? btn(via === 'manual' ? 'Copy the drafted email' : 'Copy the email that was sent', 'copyEmail', secondary) : '') + notesBtn;
            } else {
                // Approved, nothing emailed. Either no inbox is connected, or the user chose to
                // send it themselves. Both need the same two routes out, and "Send email now" is
                // what makes connecting an inbox afterwards actually finish the job.
                if (out === 'drafted') {
                    note = `<p class="w-full text-[11px] text-gray-500">Approved — nothing has been emailed. Copy the draft and send it from your own inbox, or connect one and send it from here.</p>`;
                }
                // ⚠️ TWO ways back, and they used to be one button that did neither reliably.
                // "Send back to review" wrote `pending_approval` and stopped there — which is the
                // status the Review column asks for, but the column ALSO filters on a readable
                // email, so a lead with no draft left the Approved column and appeared in no
                // Outreach column at all. It read as the button having sent the lead back to
                // Enrichment. It now stamps the stage as well, so it lands where its label says.
                //
                // And "back to Enrichment" is a real, different intention — this one needs more
                // work before anyone reads its email — which had no button, because for a lead
                // carrying a draft it is not expressible as a status at all. That is what the
                // 'triage' stage is for. Two destinations, two buttons, each naming its own.
                //
                // ⚠️ "MOVE to", not "Send back FOR enrichment" — that is a different, existing
                // control on the Deleted section (lead-generation.ts `send_back_for_enrichment`),
                // and it SPENDS: it runs a real scrape and paid lookup on the spot. This one only
                // moves the lead between two surfaces. Two buttons a word apart, one of which
                // costs money, is not a distinction anyone should have to make from memory — so
                // this one mirrors "Move to Outreach" on the panel it sends the lead back to.
                buttons = (hasDraft ? btn('Send email now', 'sendNow', primary) : '')
                    + btn('Mark outreach sent', 'outreachSent', hasDraft ? secondary : primary)
                    + (hasDraft ? btn('Copy draft', 'copyEmail', secondary) : '')
                    + btn(`Send back to ${_rqEsc(_rqColumnLabel('review'))}`, 'review', secondary)
                    + btn(`Move to ${_rqEsc(_rqHubTabLabel())}`, 'backToEnrichment', secondary)
                    + notesBtn;
            }
        } else {
            buttons = btn('Schedule', 'showSchedule', primary) + btn(`Send back to ${_rqEsc(_rqColumnLabel('review'))}`, 'review', secondary);
        }
    } else if (statusKey === 'scheduled') {
        if (isLead) {
            // ⚠️ This column is NOT a queue of pending sends, and for a lead it never was — the
            // outreach has already gone. The column is now labelled "Awaiting reply" on this role
            // (reviewQueue.columnLabels) rather than the "Scheduled" it carries everywhere else,
            // where the word does mean "waiting to go out". The line stays: the label says what the
            // state IS, this says what the user should do about it, and that nothing auto-chases.
            note = `<p class="w-full text-[11px] text-gray-500">The outreach email has gone. This is your reminder to chase — nothing is sent automatically.</p>`;
        }
        buttons = btn(isLead ? 'Clear chase reminder' : 'Unschedule', 'unschedule', secondary) + notesBtn;
    } else if (statusKey === 'archived') {
        buttons = btn(`Restore to ${_rqEsc(_rqColumnLabel('review'))}`, 'review', secondary) + notesBtn;
    }
    return `<div class="flex flex-wrap items-center gap-2 mt-3">
        ${note}
        ${buttons}
        <div class="rq-sched-row hidden w-full flex items-center gap-2 mt-2">
          <input type="datetime-local" class="rq-sched-input border border-gray-300 rounded-lg px-2 py-1.5 text-xs focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500">
          <button type="button" onclick="_detailRqRecordAct(this,'schedule')" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Confirm schedule</button>
        </div>
        <p class="rq-rec-err hidden w-full text-xs font-semibold text-red-600 mt-1"></p>
    </div>`;
}

// Meeting Note Taker Phase 3 (step 5) — surface the per-task PM-sync ledger on the Inbox card.
// The action_items sync state (attached to meeting records by assistant-records GET) becomes a
// "N of M synced" summary chip + one ✓/⚠ pill per action item, so a partial Jira/Asana sync is
// visible at a glance. Returns { summary, pills } as HTML strings (both '' when no ledger yet).
function _rqMeetingSync(r) {
    const s = r && r.actionItemSync;
    if (!s || !s.total) return { summary: '', pills: '' };
    const summaryCls = s.failed
        ? 'bg-red-50 text-red-700 border-red-200'
        : s.synced === s.total
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : 'bg-gray-100 text-gray-600 border-gray-200';
    const summary = `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${summaryCls}">${s.synced} of ${s.total} synced${s.failed ? ` · ${s.failed} failed` : ''}</span>`;
    const pills = s.items.map((it) => {
        const st = it.syncStatus;
        const icon = st === 'synced' ? '✓' : st === 'failed' ? '⚠' : st === 'skipped' ? '–' : '⋯';
        const cls = st === 'synced' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : st === 'failed' ? 'bg-red-50 text-red-700 border-red-200'
            : 'bg-gray-50 text-gray-500 border-gray-200';
        const desc = String(it.description || '');
        const label = _rqEsc(desc.length > 44 ? desc.slice(0, 44) + '…' : desc);
        // Tooltip: the failure reason, otherwise the provider it (would) land in.
        const tip = st === 'failed' && it.errorMessage ? `Failed: ${it.errorMessage}`
            : st === 'skipped' ? 'No task tool connected yet'
            : st === 'pending' ? 'Queued to sync'
            : it.provider ? `Synced to ${it.provider}` : '';
        const inner = `<span class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${cls}"${tip ? ` title="${_rqEsc(tip)}"` : ''}>${icon} ${label}</span>`;
        return it.externalUrl ? `<a href="${_rqEsc(it.externalUrl)}" target="_blank" rel="noopener">${inner}</a>` : inner;
    }).join('');
    return { summary, pills: `<div class="flex flex-wrap gap-1 mt-2">${pills}</div>` };
}

// Recipient line for a lead awaiting approval. Approving a lead AUTO-SENDS outreach
// (lead-generation.ts `send_outreach`), and discovery leads get their address scraped
// from the company's own site (process-discovery-jobs.ts `enriching`) — so the reviewer
// has to see who it goes to BEFORE clicking Approve, not after. 'personal' means a named
// individual's inbox rather than a generic info@/enquiries@ one: weaker footing for cold
// B2B outreach, so it gets an explicit warning rather than the same neutral treatment.
// Who a meeting follow-up would actually reach. Mirrors scenario-engine.ts buildEmailPayload
// EXACTLY — same address regex, same "valid attendee emails, else the single contactEmail"
// fallback — plus the contactEmail ?? email ?? attendeeEmail mapping enqueueHandoffOnApproval
// feeds it. Duplicated client-side rather than fetched: if buildEmailPayload's resolution ever
// changes, this must change with it or the card will promise the wrong recipients.
const _RQ_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function _rqMeetingRecipients(d) {
    const attendees = Array.isArray(d.attendees) ? d.attendees : [];
    const valid = (a) => a && typeof a === 'object' && typeof a.email === 'string' && _RQ_EMAIL_RE.test(a.email.trim());
    const to = attendees.filter(valid).map((a) => a.email.trim());
    const contact = d.contactEmail ?? d.email ?? d.attendeeEmail;
    if (!to.length && typeof contact === 'string' && contact.includes('@')) to.push(contact.trim());
    return { to, missing: attendees.length - attendees.filter(valid).length };
}

// Recipient line for a meeting: the resolved list, or a warning when the follow-up would reach
// nobody. Attendees the assistant captured without an address are called out separately —
// they're silently dropped by buildEmailPayload's filter, so the count would otherwise be a
// surprise. No screen currently lets you type a missing address in, so the copy doesn't
// pretend there is one.
// `statusKey` gates the "Add … below" pointer: the editor only renders in the Review column, so
// outside it the warning must state the problem without promising a fix that isn't on screen.
function _rqMeetingRecipientLine(r, statusKey) {
    const d = r.data || {};
    const { to, missing } = _rqMeetingRecipients(d);
    const warn = 'text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-1 inline-block';
    const fixable = statusKey === 'review';
    if (!to.length) {
        return `<div class="mt-2"><p class="${warn}">No usable email address on this meeting — approving will not email anyone.${fixable ? ' Add one below.' : ''}</p></div>`;
    }
    return `<div class="mt-2">
      <p class="text-[11px] text-gray-500">Follow-up would go to <span class="font-bold text-gray-700 break-all">${_rqEsc(to.join(', '))}</span></p>
      ${missing > 0 ? `<p class="${warn}">${missing} more attendee${missing === 1 ? '' : 's'} ${missing === 1 ? 'has' : 'have'} no email address and will be left out.${fixable ? ` Add ${missing === 1 ? 'it' : 'them'} below.` : ''}</p>` : ''}
    </div>`;
}

// Fill in the addresses the follow-up needs. Until now nothing in the app could set these:
// the chat card renders a read-only "email needed" placeholder, and enqueueHandoffOnApproval's
// claim that they're "filled in on the inbox card" described UI that didn't exist — so a meeting
// could sit there permanently unable to reach anyone. Two shapes:
//   • attendees captured without an address → one input each, written back to attendees[i].email
//   • no attendees at all                   → one input written to contactEmail, which is exactly
//                                             the fallback buildEmailPayload already reads
// Review column only: after approval the send has already happened (or not).
function _rqAttendeeFix(r, statusKey) {
    if (r.recordType !== 'meeting' || statusKey !== 'review' || !_rqDraft(r)) return '';
    const d = r.data || {};
    const attendees = Array.isArray(d.attendees) ? d.attendees : [];
    const needs = attendees
        .map((a, i) => ({ a, i }))
        .filter(({ a }) => !(a && typeof a === 'object' && typeof a.email === 'string' && _RQ_EMAIL_RE.test(a.email.trim())));
    if (attendees.length && !needs.length) return '';

    const input = 'w-full border border-gray-300 rounded-lg px-2 py-1.5 text-xs focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500';
    const rows = attendees.length
        ? needs.map(({ a, i }) => `<label class="block text-[11px] text-gray-500 mt-1.5">${_rqEsc((a && a.name) || 'Attendee')}
            <input type="email" class="rq-attendee ${input} mt-0.5" data-rq-attendee="${i}" placeholder="name@company.com" value="">
          </label>`).join('')
        : `<label class="block text-[11px] text-gray-500 mt-1.5">Send the follow-up to
            <input type="email" class="rq-attendee ${input} mt-0.5" data-rq-attendee="contact" placeholder="name@company.com" value="${_rqEsc(typeof d.contactEmail === 'string' ? d.contactEmail : '')}">
          </label>`;
    // With no attendees but a usable contactEmail there's nothing "missing" — the field is there
    // to change the recipient, so the label shouldn't claim otherwise.
    const label = !attendees.length && typeof d.contactEmail === 'string' && _RQ_EMAIL_RE.test(d.contactEmail.trim())
        ? 'Change who this goes to'
        : 'Add missing email addresses';
    return `<details class="mt-2 border border-gray-200 rounded-lg bg-gray-50">
      <summary class="cursor-pointer px-3 py-2 text-xs font-bold text-gray-700 select-none">${label}</summary>
      <div class="px-3 pb-3 pt-1 border-t border-gray-200">
        ${rows}
        <button type="button" onclick="_detailRqRecordAct(this,'saveAttendees')" class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer mt-2">Save addresses</button>
      </div>
    </details>`;
}

function _rqRecipient(r, statusKey) {
    if (r.recordType === 'meeting') return _rqDraft(r) ? _rqMeetingRecipientLine(r, statusKey) : '';
    if (r.recordType !== 'lead') return '';
    const d = r.data || {};
    // Precedence lives in src/config/lead-recipient.ts and is mirrored here by the generator, NOT
    // retyped: this line has to name the same address send_outreach will actually use, and the
    // server's ?deliverable=1 filter has to agree with both about which leads are reachable.
    const LR = window.LeadRecipient;
    if (!LR || typeof LR.resolve !== 'function') {
        // Constants failed to load. Saying nothing here would read as "no recipient, harmless"
        // beside a button that still sends, so state the uncertainty instead.
        return `<p class="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-2 inline-block">Couldn’t read the recipient — refresh before approving.</p>`;
    }
    const to = LR.resolve(d) || '';
    if (!to) return '';
    // Provenance and the gate both come from window.LeadEmailKind, generated from
    // src/config/lead-email-kind.ts. ⚠️ This line used to read `emailSource === 'scrape'`, so a
    // BOUGHT address rendered with no origin at all — the one fact a reviewer most needs, since
    // paying a broker for a named individual's details is the weakest GDPR/PECR footing here and
    // the strongest reason to pause. The confirmation warning is keyed on the same predicate the
    // server enforces, so the two cannot disagree about what needs a second look.
    const EK = window.LeadEmailKind;
    const origin = EK && typeof EK.sourceLabel === 'function' ? EK.sourceLabel(d.emailSource) : '';
    const needsConfirm = EK && typeof EK.needsConfirmation === 'function'
        ? EK.needsConfirmation(d.emailKind, d.emailSource, to)
        : d.emailKind === 'personal';
    const bought = d.emailSource === 'provider';
    return `<div class="mt-2">
      <p class="text-[11px] text-gray-500">Outreach to <span class="font-bold text-gray-700 break-all">${_rqEsc(to)}</span>${origin ? ` · ${_rqEsc(origin)}` : ''}</p>
      ${needsConfirm ? `<p class="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-1 inline-block">${bought ? 'A named person, from bought data — check before approving' : 'Personal inbox — check before approving'}</p>` : ''}
    </div>`;
}

/**
 * The one line a collapsed card gets to say what is waiting inside it.
 *
 * A lead's row in the Leads tab is scanned by its chips, so the collapsed card carries the same
 * facts: the rating, and whether there is an address to send to. Both come from the SAME sources
 * the expanded card uses — window.LeadRating for the band, window.LeadRecipient for the address —
 * so a card that says "no address" cannot open onto a recipient line naming one.
 *
 * Deliberately not a copy of the Leads tab's five-state Contact column: this queue is already
 * filtered to leads that have an address AND a draft, so the only distinction worth a chip here is
 * the one that changes what Approve does — a named individual's inbox, which needs a second look.
 */
function _rqCardChips(r) {
    const chips = [];
    // Minutes waiting for a yes say so. Their own status ("no actions") is about tasks in the call, and read as
    // "nothing for you to do" on the one card that needs the user (Mark, 2027-01-02).
    const waiting = r.recordType === 'meeting' && r.approvalStatus === 'pending_approval';
    if (waiting) {
        chips.push('<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200">Waiting for your approval</span>');
    } else if (r.recordType === 'meeting' && r.status === 'no actions') {
        chips.push('<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">No tasks</span>');
    } else if (r.status) {
        const help = (window.LeadRating && typeof window.LeadRating.help === 'function')
            ? window.LeadRating.help(r.status) : '';
        chips.push(`<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200${help ? ' cursor-help' : ''}"${help ? ` title="${_rqEsc(help)}"` : ''}>${_rqEsc(r.status)}</span>`);
    }
    if (r.recordType === 'lead') {
        const d = r.data || {};
        // What has already HAPPENED to the outreach outranks whether it could be sent. Once an
        // email has gone out, "Email ready" is not merely redundant — it reads as still-to-do, on
        // the one card where the user most needs to know the mail has left. Same for a lead whose
        // draft was handed back for manual sending. See src/config/lead-outreach-state.ts.
        const outreach = _rqOutreachChip(r);
        const LR = window.LeadRecipient;
        const to = (LR && typeof LR.resolve === 'function') ? (LR.resolve(d) || '') : '';
        const EK = window.LeadEmailKind;
        const needsConfirm = to && EK && typeof EK.needsConfirmation === 'function'
            ? EK.needsConfirmation(d.emailKind, d.emailSource, to)
            : (!!to && d.emailKind === 'personal');
        if (outreach) {
            chips.push(outreach);
        } else if (to && needsConfirm) {
            chips.push(`<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200" title="${_rqEsc(to)}">Check before sending</span>`);
        } else if (to) {
            chips.push(`<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200" title="${_rqEsc(to)}">Email ready</span>`);
        } else {
            chips.push(`<span class="text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 border border-gray-200">No address</span>`);
        }
    }
    return chips.join('');
}

/**
 * One record, collapsed to its company name.
 *
 * The change (2026-08-15): the outreach detail — recipient, warnings, the drafted email, the action
 * buttons — now lives behind a click, exactly as a lead does in the Leads tab. Every card was fully
 * expanded before, and with the draft preview open by default in the Review column a page of ten
 * leads ran to several screens; finding the next company meant scrolling past an entire email.
 *
 * ⚠️ The collapse is a plain button + a hidden div, NOT a <details>. `_rqShowEditReasonStrip`
 * anchors its feedback strip on the card's FIRST <details>, which is the drafted-email preview — a
 * wrapping <details> would capture that query and post the question into the wrong element.
 *
 * Expansion is restored from `_rqExpanded` rather than defaulted, because every action re-renders
 * the whole column: a card the reviewer had open (and just acted on) must come back open, or the
 * edit/reject reason strips appear inside a body that is hidden.
 */
/**
 * The per-lead countdown chip: how many days before the sweep moves this one to Deleted.
 *
 * The column banner states the RULE; this states what the rule means for the lead in front of you.
 * Both are needed — a banner alone cannot tell you that this particular lead has two days left,
 * and a chip alone never explains what it is counting down to.
 *
 * ⚠️ Same two columns as the banner, and for the same reason: Review and Archived are the only
 * states the sweep collects. Rendered from the generated mirror (window.LeadRetention) so the
 * number here, the number in the All leads table's "Deletes in" column and the night the sweep
 * actually runs are one calculation rather than three.
 */
function _rqRetentionChip(r, statusKey) {
    const R = window.LeadRetention;
    if (!R || r.recordType !== 'lead') return '';
    if (statusKey !== 'review' && statusKey !== 'archived') return '';
    const days = R.daysRemaining(r.updatedAt);
    const text = R.countdownLabel(days);
    if (!text) return '';
    const urgency = R.urgency(days);
    const cls = urgency === 'urgent'
        ? 'bg-red-50 text-red-700 border-red-200'
        : urgency === 'soon'
            ? 'bg-amber-50 text-amber-800 border-amber-200'
            : 'bg-gray-100 text-gray-600 border-gray-200';
    return `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}"
        title="${_rqEsc(R.NOTICE)}">${_rqEsc(text)}</span>`;
}

/**
 * The user's own notes about a lead, on the Outreach card.
 *
 * Rendered on every column, and always present in the markup even when empty — the Notes button
 * below fills THIS node after a save rather than re-rendering the card, which would collapse the
 * card the user has open (the same reason the Enrichment panel patches its banner in place).
 *
 * Leads only: `data.notes` is a lead field, and the Decisions and Inbox queues that share this card
 * have no equivalent.
 */
function _rqLeadNotes(r) {
    if (r.recordType !== 'lead') return '';
    const notes = typeof (r.data || {}).notes === 'string' ? r.data.notes.trim() : '';
    return `<div class="rq-lead-notes mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2${notes ? '' : ' hidden'}"${notes ? '' : ' style="display:none"'}>
        <p class="text-[11px] font-bold text-amber-700 uppercase tracking-wide mb-0.5">Your notes</p>
        <p class="text-[11px] text-amber-900 whitespace-pre-line rq-lead-notes-text">${_rqEsc(notes)}</p>
      </div>`;
}

/**
 * What a campaign decision would actually do — the briefs themselves, not just their count.
 *
 * ⚠️ Before 2026-10-13 a Decisions card opened onto nothing but its buttons: the mirror's `data`
 * carries `evidence` and `costOfInaction`, and this card read neither, so "Add 6 briefs to this
 * campaign" was approved blind. The briefs live on campaign_decisions.proposed (not the mirror), so
 * they come from campaigns.ts `list_decisions`, fetched with the column; settled decisions, which
 * that action does not return, still show the evidence lines from the mirror.
 */
const _rqCampaignDecisions = new Map();
const _RQ_BRIEF_LABELS = [
    ['idea', 'Brief'], ['angle', 'Angle'], ['audience', 'Audience'], ['facts', 'Points to make'],
    ['hypothesis', 'Testing'], ['angleA', 'Angle A'], ['angleB', 'Angle B'],
    ['show', 'Picture shows'], ['headline', 'Words on it'], ['mustAvoid', 'Avoid'],
    // commission_video (Video Producer, Phase 7) — what the video says, how it ends, how long.
    ['videoMessage', 'Video says'], ['cta', 'Ends with'], ['videoLength', 'Length (seconds)'],
    ['assignee', 'Who'], ['task', 'Task'], ['dueDate', 'Due'], ['name', 'Name'],
];
/**
 * A halt's narrow_targeting shows the search's wording BEFORE and AFTER, or that it will be paused —
 * the user is approving a rewrite of their own search and must read it first. Before 2026-11-03 the
 * order carried neither, the card listed a bare "Narrow the targeting", and approving changed nothing.
 */
const _RQ_NARROW_LABELS = [['previousIdea', 'Search now'], ['idea', 'Changes to']];
const _RQ_NARROW_PAUSE = 'Pauses this search. No narrower description could be worked out from its cold leads, so it stops running until you edit who it looks for in Find more leads ▸ Searches and resume it.';
const _RQ_EMAIL_TRIGGER_LABELS = {
    form: 'A follow-up for people who sign up through a form — saved switched off',
    custom: 'Emails you send to a group yourself — saved as drafts',
};

function _rqDecisionDetail(r, statusKey) {
    if (r.recordType !== 'campaign_decision') return '';
    const d = r.data || {};
    const evidence = Array.isArray(d.evidence) ? d.evidence : [];
    const decision = _rqCampaignDecisions.get(_rqDecisionId(r));
    const allOrders = Array.isArray(decision?.proposed?.orders) ? decision.proposed.orders : [];
    // ⚠️ Evidence and briefs line up by POSITION only on a strategy plan (campaign-plan.ts writes one
    // evidence line per brief). A halt's evidence is three counts and its orders are two steering
    // briefs, so pairing them numbered the counts and hung the messaging angle off "Rated cold" —
    // seen 2026-11-03 on a restored halt. Every other kind lists its briefs on their own, below.
    const paired = d.decisionKind === 'strategy';
    const orders = paired ? allOrders : [];
    const line = (label, value) => `<p class="text-xs text-gray-700"><span class="font-semibold text-gray-900">${_rqEsc(label)}:</span> ${_rqEsc(value)}</p>`;
    const actionLabel = (a) => ((window.CampaignConstants?.orderActions || []).find((o) => o.key === a) || {}).label || a;
    const approving = paired ? '' : allOrders.map((o) => {
        const brief = (o && o.brief) || {};
        const narrow = o && o.action === 'narrow_targeting';
        const fields = (narrow ? _RQ_NARROW_LABELS : _RQ_BRIEF_LABELS)
            .filter(([k]) => typeof brief[k] === 'string' && brief[k].trim())
            .map(([k, label]) => line(label, brief[k]));
        if (narrow && !fields.length) {
            fields.push(line('What happens', brief.pauseSearch === true ? _RQ_NARROW_PAUSE
                : 'Nothing — this was raised before proposals carried a new description, so there is nothing to apply. Edit who the search looks for in Find more leads ▸ Searches instead.'));
        }
        return `<li class="rounded-lg border border-gray-200 bg-white px-3 py-2">
            <p class="text-sm font-bold text-gray-900">${_rqEsc(actionLabel(o && o.action))}</p>
            ${fields.length ? `<div class="mt-1.5 space-y-1">${fields.join('')}</div>` : ''}
          </li>`;
    }).join('');

    const items = evidence.map((e, i) => {
        if (!e || typeof e !== 'object') return '';
        const brief = (orders[i] && orders[i].brief) || {};
        const fields = _RQ_BRIEF_LABELS
            .filter(([k]) => typeof brief[k] === 'string' && brief[k].trim())
            .map(([k, label]) => line(label, brief[k]));
        if (_RQ_EMAIL_TRIGGER_LABELS[brief.emailTrigger]) fields.unshift(line('Kind', _RQ_EMAIL_TRIGGER_LABELS[brief.emailTrigger]));
        const isOrder = i < orders.length || !!e.detail;
        return `<li class="rounded-lg border border-gray-200 bg-white px-3 py-2">
            <p class="text-sm font-bold text-gray-900">${isOrder ? `${i + 1}. ` : ''}${_rqEsc(e.value || '')}</p>
            <p class="text-[11px] text-gray-500">${_rqEsc(e.label || '')}${e.detail ? ` · ${_rqEsc(e.detail)}` : ''}</p>
            ${fields.length ? `<div class="mt-1.5 space-y-1">${fields.join('')}</div>` : ''}
          </li>`;
    }).join('');

    const expires = d.expiresAt ? new Date(d.expiresAt) : null;
    const days = expires && !isNaN(expires) ? Math.ceil((expires - Date.now()) / 86400000) : null;
    return `<div class="mt-1 space-y-2">
        ${d.campaign ? `<p class="text-xs text-gray-500"><span class="font-semibold text-gray-700">Campaign:</span> ${_rqEsc(d.campaign)}</p>` : ''}
        ${items ? `<ol class="space-y-2">${items}</ol>` : ''}
        ${approving ? `<p class="text-xs font-semibold text-gray-900">If you approve:</p><ul class="space-y-2">${approving}</ul>` : ''}
        ${Number(d.workItems) > 0 ? `<p class="text-xs text-gray-700"><span class="font-semibold text-gray-900">Uses:</span> ${Number(d.workItems)} of this campaign’s tasks</p>` : ''}
        ${d.costOfInaction ? `<p class="text-xs text-gray-700"><span class="font-semibold text-gray-900">If you do nothing:</span> ${_rqEsc(d.costOfInaction)}</p>` : ''}
        ${days !== null && days > 0 ? `<p class="text-[11px] text-gray-500">Expires in ${days} day${days === 1 ? '' : 's'}.</p>` : ''}
        ${statusKey === 'review' && d.decisionKind === 'strategy' && window.AssistantCampaigns?.editPlan ? `<button type="button" onclick="_rqEditCampaignPlan(${Number(d.decisionId)})" class="btn-secondary px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer">Edit this plan</button>` : ''}
      </div>`;
}

/**
 * A plan is edited where it is drawn in full, on the Campaigns tab (assistant-campaigns.js). Saving
 * there replaces this decision with the edited one, so this card is gone when the user comes back.
 */
window._rqEditCampaignPlan = async function (decisionId) {
    window._activateMainTab?.('campaigns');
    const ok = await window.AssistantCampaigns.editPlan(decisionId);
    if (!ok) window.showToast?.('That plan is no longer waiting — it was approved, turned down or replaced.', 'error');
};

function _detailRqRecordCard(r, statusKey) {
    const found = _rqDraft(r);
    let snippet = _rqRecordSnippet(r);
    // Don't print the body twice when it's also the fallback snippet — the preview owns it.
    if (found && snippet === found.draft.body) snippet = '';
    const schedVerb = r.recordType === 'lead' ? 'chase by' : 'scheduled';
    const sched = r.scheduledFor ? ` · ${schedVerb} ${new Date(r.scheduledFor).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
    const sync = r.recordType === 'meeting' ? _rqMeetingSync(r) : { summary: '', pills: '' };
    const open = _rqExpanded.has(r.id);
    // Lead Review only: a tick box for the "Approve & send" bar (_rqLeadBulkBar).
    const pick = _rqLeadBulkOn(statusKey)
        ? `<input type="checkbox" class="rq-lead-select mt-3 h-4 w-4 shrink-0 rounded border-gray-300 text-emerald-800 focus:ring-emerald-700 cursor-pointer" data-rq-lead-id="${r.id}" aria-label="Select ${_rqEsc(r.title)}" ${_rqLeadSelected.has(r.id) ? 'checked' : ''}>`
        : '';
    return `<div class="py-2" data-rq-record="${r.id}">
      <div class="flex items-start gap-2">${pick}
      <button type="button" onclick="_rqToggleCard(this)" aria-expanded="${open ? 'true' : 'false'}"
        class="w-full min-w-0 flex items-start gap-3 text-left py-2 cursor-pointer group">
        <svg class="rq-card-chevron w-4 h-4 mt-0.5 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-bold text-gray-900 truncate">${_rqEsc(r.title)}</span>
          <span class="flex flex-wrap items-center gap-2 mt-1">
            ${_rqCardChips(r)}
            ${_rqRetentionChip(r, statusKey)}
            ${sync.summary}
            ${sched ? `<span class="text-[11px] font-semibold text-yellow-700">${_rqEsc(sched)}</span>` : ''}
          </span>
        </span>
        ${r.recordType === 'meeting' && statusKey === 'review' ? `<span class="rq-card-review btn-secondary border shrink-0 px-3 py-1.5 text-xs font-bold rounded-lg" style="${open ? 'display:none' : ''}">Review</span>` : ''}
      </button>
      </div>
      <div class="rq-card-body ${open ? '' : 'hidden'} pl-7 pb-2">
        ${snippet ? `<p class="text-xs text-gray-500 line-clamp-2">${_rqEsc(snippet)}</p>` : ''}
        ${_rqRecipient(r, statusKey)}
        ${_rqAttendeeFix(r, statusKey)}
        ${_rqMeetingPickedUp(r)}${_rqOutreachPreview(r, statusKey)}
        ${sync.pills}
        ${_rqMeetingSendTo(r)}
        ${_rqLeadNotes(r)}
        ${_rqDecisionDetail(r, statusKey)}
        ${_rqRecordActions(r, statusKey)}
      </div>
    </div>`;
}

/** Open/close one card, remembering it so the next re-render keeps it that way. */
window._rqToggleCard = function (btn) {
    const card = btn.closest('[data-rq-record]');
    if (!card) return;
    const body = card.querySelector('.rq-card-body');
    if (!body) return;
    const open = body.classList.contains('hidden');
    // `hidden` loses to any class that sets display, and this body holds flex rows — pin the inline
    // style too. See the same fix on the tab badges.
    body.classList.toggle('hidden', !open);
    body.style.display = open ? '' : 'none';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    card.querySelector('.rq-card-chevron')?.classList.toggle('rotate-180', open);
    const review = card.querySelector('.rq-card-review');
    if (review) review.style.display = open ? 'none' : '';
    const id = Number(card.getAttribute('data-rq-record'));
    if (open) _rqExpanded.add(id); else _rqExpanded.delete(id);
    _rqSyncFoldAll();
};

async function _detailRqRenderRecords(statusKey) {
    const container = document.getElementById('detail-rq-groups');
    if (!container) return;
    const rq = window._detailReviewQueue || {};
    const recordType = rq.recordType;
    const approval = _RQ_RECORD_STATE[statusKey];
    const aid = window._currentAssistantId;

    _detailRqShowLoading(container);
    if (!aid || !recordType) { container.innerHTML = '<p class="text-sm text-red-500 py-10 text-center">No assistant selected.</p>'; return; }
    // Names the columns as THIS role labels them — a role may have renamed either of them
    // (reviewQueue.columnLabels), and copy pointing at a column the user cannot see is the same
    // dead end as naming a tab that does not exist.
    if (approval === null) { container.innerHTML = `<p class="text-sm text-gray-500 py-10 text-center">These records don’t have a published state — see the ${_rqEsc(_rqColumnLabel('approved'))} and ${_rqEsc(_rqColumnLabel('scheduled'))} columns.</p>`; return; }
    // ⚠️ A column this queue has no approval state for — 'attention', which is a failed PUBLISH and
    // belongs to posts. Its button is hidden for records queues, so this is only reachable by a
    // deep link, and it must not fall through: `approvalStatus=undefined` is not a valid filter, so
    // the server would answer with every record of this type in no particular state.
    if (approval === undefined) { container.innerHTML = '<p class="text-sm text-gray-500 py-10 text-center">Nothing to show here — these records are approved or rejected, never published, so they have no failures to fix.</p>'; return; }

    // Leads awaiting review are filtered to the ones that actually have an email to sign off —
    // a resolvable recipient AND a drafted body. Everything else stays in the Leads tab for
    // triage. Without this, a search finding 15 leads put all 15 here, because every promoted
    // lead is inserted `pending_approval` and this column IS that slice — while typically only
    // one or two are contactable at all. The predicate is src/config/lead-recipient.ts, shared
    // with the server so this list and its badge cannot disagree.
    //
    // ⚠️ Review only. The Approved / Scheduled / Archived columns must keep showing every lead
    // in that state: a lead approved before it had an address is still approved, and hiding it
    // would lose it entirely.
    const deliverableOnly = recordType === 'lead' && statusKey === 'review';

    // ⚠️ The lead Approved column asks for TWO states. Approving a lead whose email actually sends
    // leaves the record 'scheduled' (lead-generation.ts `send_outreach`), because that state is the
    // CHASE REMINDER — not a pending send. Filtering Approved to 'approved' alone therefore emptied
    // it the moment an approval succeeded: the user pressed "Approve & send email" and the lead
    // disappeared from the only column they were watching, which reads as having lost it.
    //
    // The lead is now in both columns, and each says a different true thing about it: Approved
    // holds the decision (with an Email Sent / Email Drafted chip), Scheduled holds the reminder to
    // chase. Every other queue and every other column is unchanged.
    const approvalQuery = (recordType === 'lead' && statusKey === 'approved') ? 'approved,scheduled' : approval;

    let records = [];
    const seq = ++_detailRqRenderSeq; // only the newest load may paint (see _detailRqRenderGroups)
    try {
        const res = await fetch(`/.netlify/functions/assistant-records?assistantId=${aid}&recordType=${encodeURIComponent(recordType)}&approvalStatus=${approvalQuery}${deliverableOnly ? '&deliverable=1' : ''}`);
        if (!res.ok) throw new Error();
        const payload = await res.json();
        records = payload.records || [];
        if (seq !== _detailRqRenderSeq) return;
        if (recordType === 'meeting') _rqSendTargets = Array.isArray(payload.sendTargets) ? payload.sendTargets : null;
    } catch { if (seq === _detailRqRenderSeq) _detailRqRenderError(container, statusKey); return; }

    // Staged Outreach (Lead Generator): 'approved' is the "Approved — send it yourself" pill under
    // To approve. A lead whose email has gone is in Following up now, not here — so the two-state
    // query above is narrowed to the unsent ones.
    if (recordType === 'lead' && statusKey === 'approved' && window.AssistantLeadOutreach?.isStaged()) {
        records = records.filter(_rqIsSendYourself);
    }

    // The briefs behind each pending decision (see _rqDecisionDetail). Best effort: without them
    // the card still shows its evidence lines, so a failure here must not fail the column.
    if (recordType === 'campaign_decision') {
        _rqCampaignDecisions.clear();
        try {
            const res = await fetch('/.netlify/functions/campaigns', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'list_decisions', assistantId: aid }),
            });
            if (res.ok) for (const dec of (await res.json()).decisions || []) _rqCampaignDecisions.set(Number(dec.id), dec);
        } catch { /* evidence-only cards */ }
    }

    // Keep the Review column badge + tab badge + Overview shortcut in sync.
    //
    // ⚠️ Counted off the WHOLE column, never off the page rendered below. The paging added here is
    // client-side precisely so these numbers keep describing the column: "10 awaiting review" on a
    // queue of sixty is worse than no badge at all.
    if (statusKey === 'review') {
        _detailRqSetColumnBadge('review', records.length);
        _setDetailRqTabBadge(records.length);
        window._setPendingReviewCount?.(records.length);
        window._updateOpSignals?.({ pendingReview: records.length });
    } else {
        // The other columns' badges were never populated for records queues at all
        // (_detailRqRefreshColumnCounts returns early for them), so Approved / Scheduled / Archived
        // sat blank however much was in them. The open column can at least state its own count.
        _detailRqSetColumnBadge(statusKey, records.length);
    }

    // Keep the rendered records addressable by id: PATCH replaces `data` wholesale, so editing
    // the outreach draft has to send the record's OTHER data fields (score, rationale, emailKind,
    // …) back untouched or they're dropped.
    //
    // Every record of the column goes in, not just the page on screen — a card the user paged past
    // and came back to must still resolve, and the map is the only copy the client keeps.
    _rqRecordsById.clear();
    for (const r of records) _rqRecordsById.set(r.id, r);

    // A different column is a different list: its page number, and which of its cards were open,
    // mean nothing here. Re-rendering the SAME column (which is what happens after every approve or
    // reject) deliberately keeps both.
    if (_rqRecordsPageKey !== statusKey) {
        _rqRecordsPageKey = statusKey;
        _rqRecordsPage = 1;
        _rqExpanded.clear();
    }
    _rqRecordsLoaded = records;
    _detailRqPaintRecords(statusKey, { deliverableOnly });
}

// ── Approve & send several leads at once (owner, 2026-10-27) ─────────────────
// The Review column's tick boxes and the bar above them. The run itself is
// src/components/lead-bulk-send.js — shared with the chat's "approve all" card — which sends each
// lead through the single-lead path and SKIPS any lead that needs its own decision (a named
// person's inbox, a do-not-contact flag), leaving it in Review.
const _rqLeadSelected = new Set();

function _rqLeadBulkOn(statusKey) {
    return statusKey === 'review' && (window._detailReviewQueue || {}).recordType === 'lead' && !!window.LeadBulkSend;
}

function _rqLeadBulkBar(statusKey) {
    if (!_rqLeadBulkOn(statusKey) || !_rqRecordsLoaded.length) return '';
    return `<div id="rq-lead-bulkbar" class="flex flex-wrap items-center gap-3 py-2 border-b border-gray-100">
      <label class="flex items-center gap-2 text-xs font-semibold text-gray-700 cursor-pointer">
        <input type="checkbox" id="rq-lead-select-all" class="h-4 w-4 rounded border-gray-300 text-emerald-800 focus:ring-emerald-700 cursor-pointer">
        Select all ${_rqRecordsLoaded.length}
      </label>
      <span id="rq-lead-select-count" class="text-xs text-gray-500" aria-live="polite"></span>
      <button type="button" id="rq-lead-send-selected" onclick="_rqBulkSendLeads()"
        class="btn-golive hidden ml-auto px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed">Approve &amp; send</button>
    </div>`;
}

function _rqLeadSyncBulkBar() {
    const n = _rqLeadSelected.size;
    const total = _rqRecordsLoaded.length;
    const all = document.getElementById('rq-lead-select-all');
    if (all) { all.checked = n > 0 && n === total; all.indeterminate = n > 0 && n < total; }
    const count = document.getElementById('rq-lead-select-count');
    if (count) count.textContent = n ? `${n} selected` : '';
    const btn = document.getElementById('rq-lead-send-selected');
    if (btn && !btn.disabled) {
        btn.classList.toggle('hidden', !n);
        btn.textContent = n > 1 ? `Approve & send ${n} emails` : 'Approve & send email';
    }
}

// Bound once on the document, never from a render path — the column is re-rendered constantly.
document.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !t.closest('#detail-rq-groups')) return;
    if (t.id === 'rq-lead-select-all') {
        // The whole column, not just the page on screen — the label says how many.
        for (const r of _rqRecordsLoaded) { if (t.checked) _rqLeadSelected.add(r.id); else _rqLeadSelected.delete(r.id); }
        document.querySelectorAll('#detail-rq-groups .rq-lead-select').forEach((cb) => { cb.checked = t.checked; });
    } else if (t.classList.contains('rq-lead-select')) {
        const id = Number(t.dataset.rqLeadId);
        if (t.checked) _rqLeadSelected.add(id); else _rqLeadSelected.delete(id);
    } else {
        return;
    }
    _rqLeadSyncBulkBar();
});

window._rqBulkSendLeads = async function () {
    const ids = _rqRecordsLoaded.map((r) => r.id).filter((id) => _rqLeadSelected.has(id));
    if (!ids.length || !window.LeadBulkSend) return;
    const n = ids.length;
    const ok = await window.confirmModal(
        `${n === 1 ? 'This lead’s drafted email is' : `The drafted emails for these ${n} leads are`} sent now from your connected inbox, exactly as shown on ${n === 1 ? 'its card' : 'their cards'}, and each lead moves to ${_rqEsc(_rqColumnLabel('scheduled'))}. `
        + 'If this assistant chases leads who don’t reply, follow-ups start for each one.<br><br>'
        + 'Any lead whose address looks like a named person’s own inbox, or that is flagged do-not-contact, is skipped and stays here for you to decide on its own.',
        { title: `Approve and send ${n === 1 ? '1 email' : `${n} emails`}?`, confirmLabel: n === 1 ? 'Send it' : `Send ${n} emails`, cancelLabel: 'Not yet' },
    );
    if (!ok) return;
    const btn = document.getElementById('rq-lead-send-selected');
    if (btn) { btn.disabled = true; btn.textContent = `Sending 0 of ${n}…`; }
    document.querySelectorAll('#detail-rq-groups .rq-lead-select, #rq-lead-select-all').forEach((cb) => { cb.disabled = true; });
    const result = await window.LeadBulkSend.run({
        assistantId: window._currentAssistantId,
        items: ids.map((id) => ({ recordId: id, title: (_rqRecordsById.get(id) || {}).title, approveFirst: true })),
        onProgress(done) { if (btn) btn.textContent = `Sending ${Math.min(done + 1, n)} of ${n}…`; },
    });
    _rqLeadSelected.clear();
    window.showToast?.(window.LeadBulkSend.summarise(result), { icon: result.stopped || result.skipped.length ? '⚠️' : '✉️' });
    await _detailRqRenderGroups(_detailRqCurrentStatus);
    window._detailRqRefreshColumnCounts?.();
    // Real sends mint conversation threads and chase reminders — the same refreshes one Approve does.
    if (result.sent.length) window.AssistantLeadThreads?.refresh?.();
    const calHost = document.getElementById('assistant-calendar-host');
    if (calHost) calHost.dataset.ready = '';
};

/**
 * Draw one page of the already-fetched column.
 *
 * Split out of the render above so a page change repaints from `_rqRecordsLoaded` instead of
 * re-reading the whole column from the server to show ten of it.
 */
function _detailRqPaintRecords(statusKey, opts) {
    const container = document.getElementById('detail-rq-groups');
    if (!container) return;
    const records = _rqRecordsLoaded;

    // An empty lead Review column is the NORMAL state, not a broken one: outreach is email-only,
    // enrichment attempts hot/warm leads only and finds an address roughly one time in three, so
    // most leads never become an email to approve. Saying only "nothing awaiting your review"
    // beside a search that just filed fifteen leads reads as a bug — name where they went.
    const emptyMsg = statusKey !== 'review'
        ? 'Nothing here yet.'
        : (opts && opts.deliverableOnly)
            ? 'No emails waiting for you. Leads without a contact address can’t be emailed yet — they’re in the All leads tab.'
            : 'Nothing awaiting your review.';

    // ── Send readiness (the pre-flight) ──────────────────────────────────────────
    // Kicked off here rather than on page load: this is the only tab where it is shown, and a user
    // who never opens it should not pay for the query. Fire-and-forget with a repaint on arrival —
    // the banner appearing a moment after the list is far better than the list waiting for it.
    //
    // ⚠️ `opts` is remembered for that repaint. It carries `deliverableOnly`, which is the difference
    // between "No emails waiting for you — leads without an address are in Enrichment" and a bare
    // "Nothing awaiting your review"; repainting without it would quietly downgrade the empty state
    // of the one column where the distinction matters.
    _rqLastPaintOpts = opts || null;
    _rqEnsureOutreachReadiness(statusKey);

    // The 30-day retention notice, above the two columns the sweep actually collects.
    //
    // ⚠️ Review and Archived ONLY. Approved and Awaiting-reply leads are never swept — on this role
    // "Awaiting reply" means the email has already GONE — and a notice about automatic deletion
    // over a column that is not on a clock would be a threat the system does not carry out.
    //
    // Shown even when the column is empty, and above the empty state rather than below it: a user
    // whose Review column is empty TODAY is exactly the user who needs to know why it might be
    // empty next month. The wording is the generated one (window.LeadRetention.NOTICE) so this
    // banner, the table column's tooltip and the Deleted section cannot describe three different
    // rules.
    const _R = window.LeadRetention;
    const _onClock = (statusKey === 'review' || statusKey === 'archived')
        && (window._detailReviewQueue || {}).recordType === 'lead' && _R;
    const noticeHtml = _onClock
        ? `<div class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 my-3">
             <span class="text-sm leading-none mt-0.5">⏳</span>
             <p class="text-xs text-amber-900">${_rqEsc(_R.NOTICE)}</p>
           </div>`
        : '';

    // ── Why the column counts add up to more than the tab total ──────────────────
    //
    // A lead whose outreach actually sent sits in BOTH of these columns on purpose: Approved holds
    // the decision, Awaiting reply holds the chase reminder, and each states a different true thing
    // about it (see the approvalQuery comment in _detailRqRenderRecords). The consequence is that
    // the four column badges sum to MORE than the tab's own total — 26 against 23 on a tab holding
    // three sent leads — and nothing on screen accounted for the gap, so the only available reading
    // was that one of the two numbers was broken.
    //
    // Stated on the two columns that overlap, rather than beside the total: this is the fact that
    // explains the arithmetic, and it is only true of these leads. Suppressed when the column holds
    // none of them, where it would explain a discrepancy that is not there.
    const _overlap = (window._detailReviewQueue || {}).recordType === 'lead'
        && !window.AssistantLeadOutreach?.isStaged()
        && (statusKey === 'approved' || statusKey === 'scheduled')
        && records.some((r) => (r.data || {}).outreachSentAt);
    const overlapHtml = _overlap
        ? `<p class="text-[11px] text-gray-500 mt-3 mb-1">Leads whose email has gone appear in both
             ${_rqEsc(_rqColumnLabel('approved'))} and ${_rqEsc(_rqColumnLabel('scheduled'))} — one holds the decision,
             the other the chase reminder — so these columns add up to more than the tab’s own total.</p>`
        : '';

    // The send-readiness banner, above the columns where a send is actually triggered.
    // (The "Awaiting reply → Open Conversations" banner that sat here is gone: on the staged
    // Outreach tab those leads are their own stage, Following up.)
    const readyHtml = _rqOutreachReadinessHtml(statusKey);

    if (!records.length) {
        container.innerHTML = readyHtml + noticeHtml + `<p class="text-sm text-gray-500 py-10 text-center">${emptyMsg}</p>`;
        return;
    }

    const pg = window.ListPager
        ? window.ListPager.page(records, _rqRecordsPage, _RQ_RECORDS_PAGE_SIZE)
        : { items: records, pages: 1 };
    // Clamped by the pager, so a column that shrank under the reviewer (they approved the last lead
    // on page 4) lands on the last real page rather than rendering nothing.
    _rqRecordsPage = pg.page || 1;
    const noun = (window._detailReviewQueue || {}).recordType === 'lead' ? 'leads' : 'records';
    // A tick survives paging and re-renders, but never outlives the lead leaving this column.
    const inColumn = new Set(records.map((r) => r.id));
    for (const id of [..._rqLeadSelected]) if (!inColumn.has(id)) _rqLeadSelected.delete(id);
    container.innerHTML = readyHtml + noticeHtml + overlapHtml
        + _rqLeadBulkBar(statusKey)
        + `<div class="divide-y divide-gray-100">${pg.items.map((r) => _detailRqRecordCard(r, statusKey)).join('')}</div>`
        + (window.ListPager ? window.ListPager.controlsHtml(pg, { attr: 'data-rq-page', noun }) : '');
    // The container outlives every repaint, so one delegated listener covers every page of every
    // column. `opts` is re-derived rather than captured: a page change must not resurrect the
    // deliverable flag of a column the user has since left.
    _rqLeadSyncBulkBar();
    window.ListPager?.bind(container, 'data-rq-page', (n) => {
        _rqRecordsPage = n;
        _detailRqPaintRecords(_detailRqCurrentStatus, { deliverableOnly: (window._detailReviewQueue || {}).recordType === 'lead' && _detailRqCurrentStatus === 'review' });
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
}

// ── Sending a lead's outreach, and the three ways it can fail to send ────────
// Approving a lead is one decision with two legitimate endings: with an inbox connected the email
// goes; without one the draft is handed back for the user to send themselves. Everything below
// exists to make the second ending an outcome the user can act on rather than a silent nothing.

/** Store which inbox this assistant sends outreach from. Merges one onboarding answer, server-side. */
async function _rqSetOutreachProvider(provider) {
    try {
        const res = await fetch('/.netlify/functions/lead-generation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'set_outreach_provider', assistantId: window._currentAssistantId, provider }),
        });
        return res.ok;
    } catch { return false; }
}

/**
 * Mark a lead's email as handed back to the user to send.
 *
 * The counterpart stamp to `outreachSentAt`, and the thing that makes "Email Drafted" a real state
 * rather than an absence. Written from the browser because the record's other `data` fields have to
 * survive — the PATCH replaces `data` wholesale, exactly as saving an edited draft does.
 */
async function _rqStampOutreachDrafted(recordId) {
    const rec = _rqRecordsById.get(recordId);
    if (!rec) return false;
    const data = { ...(rec.data || {}), outreachDraftedAt: new Date().toISOString() };
    try {
        const res = await fetch('/.netlify/functions/assistant-records', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: recordId, data }),
        });
        if (!res.ok) return false;
        rec.data = data;
        return true;
    } catch { return false; }
}

/**
 * "Nothing was emailed — here is the email, take it." Offered whenever a lead is approved and no
 * send happened, because the alternative is a toast saying nothing went out and no route to the
 * text that didn't.
 */
async function _rqOfferCopyDraft(recordId) {
    const rec = _rqRecordsById.get(recordId);
    const found = rec && _rqDraft(rec);
    if (!found) return;
    const { draft } = found;
    const to = draft.to || (window.LeadRecipient?.resolve?.(rec.data) || '');
    const copy = await window.confirmModal(
        'Nothing has been emailed, so this one is yours to send.<br><br>'
        + `<strong>To:</strong> ${_rqEsc(to || '—')}<br>`
        + `<strong>Subject:</strong> ${_rqEsc(draft.subject || '(no subject)')}<br><br>`
        + 'Copy it now and paste it into your email client?',
        {
            title: 'Copy the drafted email?',
            confirmLabel: 'Copy the email',
            cancelLabel: 'Not now',
            confirmColor: '#047857',
        },
    );
    if (!copy) return;
    try {
        await navigator.clipboard.writeText(`To: ${to}\nSubject: ${draft.subject || ''}\n\n${draft.body}`);
        window.showToast?.('Copied — paste it into your email client.', { icon: '✅' });
    } catch {
        // The clipboard needs a recent user gesture and some browsers refuse it after a dialog.
        // The draft is still on the card, so name where to get it by hand.
        window.showToast?.('Your browser blocked the copy — open the lead and select the email text instead.', { icon: '⚠️' });
    }
}

/**
 * The lead was approved but there is no inbox to send from. Ask whether to connect one.
 *
 * Three real answers, which is why this is a `choiceModal` and not a confirm — squeezing "Gmail",
 * "Outlook" and "neither" into two buttons makes one of the genuine choices the CANCEL button, and
 * Escape would then pick it.
 *
 * Returns:
 *   { retry: true }      — an account was already connected and the user switched auto-send on;
 *                          the caller should send now.
 *   { connecting: true } — this tab is navigating to the provider's consent screen. Nothing is
 *                          stamped: the email is not "drafted for you to send", it is waiting on a
 *                          connection, and the callback returns to the Approved column.
 *   { declined: true }   — they would rather send it themselves.
 */
async function _rqOfferOutreachConnect() {
    const PROVIDERS = {
        google: { key: 'gmail', brand: 'Google', label: 'Gmail / Google Workspace' },
        microsoft: { key: 'outlook', brand: 'Microsoft', label: 'Outlook / Microsoft 365' },
    };

    // Asked FIRST, because "connect your email" is the wrong question for someone who already has
    // Gmail connected and merely answered "I'll send outreach myself" at setup. For them the gate
    // is the onboarding answer, not the connection, and offering to reconnect an account they
    // already have would send them round a loop that changes nothing.
    let live = {};
    try {
        const res = await fetch('/api/oauth/status');
        if (res.ok) live = ((await res.json()) || {}).providers || {};
    } catch { /* treated as nothing connected — the connect route is safe either way */ }
    const ready = Object.keys(PROVIDERS).find((a) => live[PROVIDERS[a].key] && live[PROVIDERS[a].key].connected);

    if (ready) {
        const p = PROVIDERS[ready];
        const yes = await window.confirmModal(
            `Your ${window.escapeHtml(p.label)} account is connected, but this assistant is set to hand you the draft rather than send it.<br><br>`
            + 'Send this one now, and do the same for the leads you approve from here on?',
            {
                title: 'Send from your connected inbox?',
                confirmLabel: 'Yes, send it',
                cancelLabel: 'No, I’ll send it myself',
                confirmColor: '#047857',
            },
        );
        if (!yes) return { declined: true };
        if (await _rqSetOutreachProvider(ready)) return { retry: true };
        // The answer didn't save, so a retry would come straight back here. Treat it as "not sent"
        // rather than looping, and let the copy route do its job.
        return { declined: true };
    }

    const choice = await window.choiceModal(
        'Nothing has been emailed — this assistant has no inbox to send from.<br><br>'
        + 'Connect one and it sends the outreach for every lead you approve. Or skip it and send the drafts yourself.',
        [
            { value: 'google', label: 'Connect Gmail / Google Workspace', description: 'Outreach sends from your Google account.' },
            { value: 'microsoft', label: 'Connect Outlook / Microsoft 365', description: 'Work and school accounts may need your IT administrator to approve it.' },
        ],
        { title: 'Connect your email?', cancelLabel: 'No thanks — I’ll send it myself' },
    );
    if (!choice) return { declined: true };

    const p = PROVIDERS[choice];
    // Store the answer BEFORE sending them off to authorise. Connecting the account is only half of
    // it: send_outreach gates on this onboarding answer, so an account connected while the answer
    // still reads "I'll send outreach myself" would never auto-send anything, and nothing on this
    // screen would explain why.
    await _rqSetOutreachProvider(choice);
    // Picking the provider IS the instruction to connect it, so go straight into the grant.
    //
    // This used to open a second modal containing a "Connect Google →" link that had to be clicked,
    // in a new tab, whose callback landed on the Connections tab — three surfaces between choosing
    // Gmail and having Gmail. Same-tab navigation replaces all of it: `window.open` was avoided here
    // because a popup fired several awaits after the original click is blocked silently, but that
    // has never applied to navigating the current tab, which needs no user gesture at all.
    //
    // returnTo:'outreach' is what brings them back to the Approved column rather than to
    // Connections — see _outreachConnectUrl and oauth-integrations.ts.
    window.location.assign(_outreachConnectUrl(p.key, 'outreach'));
    // The navigation is async; report "connecting" so the caller does not stamp the lead
    // "drafted for you to send" in the moments before the page goes.
    return { connecting: true };
}

/**
 * Send a cleared lead's outreach email, and return the sentence describing what happened.
 *
 * Two ways in — approving in the Review column, and "Send email now" on an approved lead whose
 * inbox was connected afterwards — and ONE copy of the flow, so the gates the server raises
 * (do-not-contact, suppression, personal inbox) are answered the same way whichever route was
 * taken. `approving` only changes the wording.
 *
 * Never throws. By the time this runs the lead is already approved, and a failure to send must not
 * read as a failed approval.
 */
async function _rqSendLeadOutreach(recordId, opts) {
    const approving = !(opts && opts.approving === false);
    const allowConnect = !(opts && opts.allowConnect === false);
    // "Lead approved — nothing sent…" on the approve path; a bare "Nothing sent…" when the lead was
    // approved minutes ago and the user has just pressed Send.
    const say = (rest) => (approving ? `Lead approved — ${rest}` : rest.charAt(0).toUpperCase() + rest.slice(1));
    const plain = approving ? 'Lead approved.' : 'Nothing was sent.';

    const postSend = (extra) => fetch('/.netlify/functions/lead-generation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            action: 'send_outreach', assistantId: window._currentAssistantId, recordId, ...(extra || {}),
        }),
    });

    try {
        let sres = await postSend();
        let sdata = await sres.json().catch(() => ({}));

        // Qualification says this lead must never be emailed. Usually correct, but it can
        // mis-score a real prospect, so allow a deliberate override — two steps, not one:
        // confirm the block is wrong, then type a reason. The reason is the audit trail
        // (the server rejects anything under 10 characters), and the override is stored on
        // the record so the sequence worker honours it too. Cancelling either step sends
        // nothing. Deliberately more friction than the personal-inbox prompt below: that
        // one asks "are you sure who", this one asks you to overrule a compliance verdict.
        if (sres.ok && sdata.reason === 'do_not_contact') {
            const proceed = await window.confirmModal(
                `This lead is flagged do-not-contact:<br><br>${_rqEsc(sdata.detail || 'Flagged during qualification.')}<br><br>`
                + 'That usually means an internal account, a competitor or an existing customer — and nothing has been sent.<br><br>'
                + 'Override it and email this lead anyway?',
                { title: 'Overrule the do-not-contact flag?', confirmLabel: 'Override and send', cancelLabel: 'Leave it alone' },
            );
            const why = proceed
                ? await window.promptModal(
                    'This is recorded against the lead, and it needs at least 10 characters.',
                    { title: 'Why is this verdict wrong?', confirmLabel: 'Save and send', required: true, multiline: true },
                )
                : null;
            if (why && why.trim().length >= 10) {
                const ores = await fetch('/.netlify/functions/lead-generation', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        action: 'override_do_not_contact',
                        assistantId: window._currentAssistantId,
                        recordId,
                        reason: why.trim(),
                    }),
                });
                if (ores.ok) {
                    sres = await postSend();
                    sdata = await sres.json().catch(() => ({}));
                } else {
                    const oerr = await ores.json().catch(() => ({}));
                    sdata = { sent: false, reason: 'do_not_contact', detail: oerr.error || 'The override could not be saved.' };
                }
            } else if (proceed) {
                // Confirmed the override but gave no usable reason — treat as cancelled
                // rather than silently sending, since the reason IS the authorisation.
                sdata = { sent: false, reason: 'do_not_contact', detail: 'No reason given, so nothing was sent.' };
            }
        }

        // The address was scraped from a named individual's inbox rather than a
        // general one. Name it and make the user opt in before anything is sent —
        // the server refuses to send until this comes back confirmed.
        if (sres.ok && sdata.reason === 'personal_inbox_unconfirmed') {
            const ok = await window.confirmModal(
                `This lead’s only contact address looks like a personal inbox:<br><br><strong>${_rqEsc(sdata.to)}</strong><br><br>`
                + 'It was found on the company’s website, not supplied by them, and it appears to belong to a named individual rather than a general enquiries address.<br><br>'
                + 'Send the outreach email to this address?',
                { title: 'Email a named individual?', confirmLabel: 'Yes, send it', cancelLabel: 'No, don’t send' },
            );
            if (ok) {
                sres = await postSend({ confirmPersonal: true });
                sdata = await sres.json().catch(() => ({}));
            } else {
                sdata = { sent: false, reason: 'personal_inbox_declined' };
            }
        }

        if (!sres.ok) return plain;

        if (sdata.sent) {
            const d = sdata.chaseDate ? new Date(sdata.chaseDate) : null;
            // ⚠️ States whether a SEQUENCE started, not just that a reminder was set. The server
            // returns `followUps: 'started' | 'none'` from the enrolment it actually made
            // (lead-generation.ts), so this cannot claim a cadence that was skipped — or hide one
            // that was not. Approving one email can start up to four; the toast is the last moment
            // that fact can reach the person who pressed the button.
            // The plan's own length, when the Follow-up plan panel has loaded it (it is editable).
            const planSteps = window.LeadFollowUpPlan?.plan()?.steps?.length;
            const chasers = sdata.followUps === 'started'
                ? ` Automatic chasers are on for this assistant, so ${planSteps ? `up to ${planSteps} more email${planSteps === 1 ? '' : 's'}` : 'more emails'} will follow unless they reply — see Follow-up plan.`
                : '';
            // Names the column as THIS role labels it — the Lead Generator calls it "Awaiting
            // reply", and a toast sending the user to a "Scheduled" tab they do not have is the
            // same dead end as naming a tool that does not exist.
            return `Outreach emailed to ${sdata.to} — chase reminder set${d ? ` for ${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : ''}. It’s in the ${_rqColumnLabel('scheduled')} column and on the Calendar.${chasers}`;
        }

        // ── No inbox to send from ────────────────────────────────────────────
        // 'no_provider' — the setup answer says the user sends outreach themselves.
        // 'not_connected' — they chose a provider and never authorised the account (or the token
        // has since died). Both mean the same thing to the person looking at the screen: nothing
        // was emailed and nobody told them how to change that. So both get the same offer.
        if (allowConnect && (sdata.reason === 'no_provider' || sdata.reason === 'not_connected')) {
            const outcome = await _rqOfferOutreachConnect();
            // ⚠️ allowConnect:false on the retry. If the answer failed to save server-side the send
            // would come back 'no_provider' again and re-open the same dialog, forever.
            if (outcome.retry) return await _rqSendLeadOutreach(recordId, { approving, allowConnect: false });
            if (outcome.connecting) {
                return say('nothing sent yet. Finish connecting your inbox, then press “Send email now” on this lead.');
            }
            // Declined: this is now the user's email to send. Stamp it so the card, the Leads tab
            // and the Approval column all read "Email Drafted" instead of a bare "Approved", then
            // put the text in their hands.
            await _rqStampOutreachDrafted(recordId);
            await _rqOfferCopyDraft(recordId);
            return say('nothing sent. The email is drafted and ready for you to send yourself.');
        }

        if (sdata.reason === 'personal_inbox_declined') {
            return say('nothing sent. Use “Mark outreach sent” if you contact them another way.');
        }
        if (sdata.reason === 'no_recipient') {
            return say('no email address on this lead, so nothing was sent.');
        }
        if (sdata.reason === 'do_not_contact') {
            return say(`nothing sent. This lead is flagged do-not-contact: ${sdata.detail || 'flagged during qualification.'}`);
        }
        if (sdata.reason === 'generator_declined') {
            // The drafter refused rather than writing something dishonest — usually because
            // this lead's own scoring says "do not contact". Surface its reason; the
            // alternative is a plain "Lead approved." that hides why no email went out.
            return say(`no email sent. ${sdata.detail || 'The drafter declined to write to this lead.'}`);
        }
        if (sdata.reason === 'suppressed') {
            return say('nothing sent. This company is on your suppression list.');
        }
        // ⚠️ checkSuppression fails CLOSED, so a lookup error is a non-send with its own reason —
        // and this branch was missing, which meant the ONE outcome caused by our own infrastructure
        // fell through to a bare "Lead approved." beside an email that never left. Named here, and
        // it says the send can be retried, because unlike every other reason on this list nothing
        // about the lead is wrong.
        if (sdata.reason === 'suppression_check_failed') {
            return say('nothing sent — your suppression list could not be checked just now, and we never email without checking. Press “Send email now” on this lead to try again.');
        }
        if (sdata.reason === 'no_postal_address') {
            // The only non-send reason the user can clear themselves in one step, so it names the
            // page rather than just the problem. Everything else here is about the LEAD; this is
            // about their own setup, and a bare "nothing sent" would read as a bug.
            return say(`nothing sent. ${sdata.detail || 'Add your business postal address in Business Information.'}`);
        }
        if (sdata.reason === 'task_limit') {
            // Single task allowance: an outreach email is a task, and the month's are used up.
            return say(`nothing sent. ${sdata.detail || 'Your monthly task allowance is used up. It resets on the 1st of the month.'}`);
        }
        // ⚠️ A non-send we have no sentence for. Reached only if send_outreach gains a reason and
        // this list is not updated — which is exactly how suppression_check_failed stayed invisible.
        // Report the reason verbatim rather than the bare "Lead approved.": an unfamiliar word the
        // user can quote at support beats silence about an email that did not go.
        if (sdata.reason) {
            console.warn('[lead-outreach] unhandled non-send reason from send_outreach:', sdata.reason);
            return say(`nothing sent (${String(sdata.reason).replace(/_/g, ' ')}).`);
        }
        return plain;
    } catch {
        // A network failure on the send only. The lead is already approved, and saying so is more
        // useful than an error about a step the user did not ask for by name.
        return plain;
    }
}

// Approve / reject / schedule a record from the Review Queue (PATCH assistant-records).
window._detailRqRecordAct = async function (btn, action) {
    const card = btn.closest('[data-rq-record]');
    if (!card) return;
    const errEl = card.querySelector('.rq-rec-err');
    const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); } };
    if (errEl) errEl.classList.add('hidden');

    if (action === 'showSchedule') { card.querySelector('.rq-sched-row')?.classList.remove('hidden'); return; }

    // An archived campaign decision comes back through campaigns.ts, never the generic PATCH (which
    // 409s on a mirror): the real row is campaign_decisions and it needs a fresh expiry too.
    if (action === 'restoreDecision') {
        const rec = _rqRecordsById.get(Number(card.getAttribute('data-rq-record')));
        if (rec) await _rqRestoreCampaignDecision(card, rec);
        return;
    }

    // Notes. Handled before the PATCH machinery below because it is not an approval act at all —
    // it writes through lead-generation.ts `add_note`, which MERGES the note into the record's
    // data server-side. Deliberately not this function's PATCH, which replaces `data` wholesale:
    // this card does not hold a complete copy of a lead's data to send back, so a note taken here
    // would have cost the lead its score, rationale, intel and outreach draft.
    if (action === 'notes') {
        const rec = _rqRecordsById.get(Number(card.getAttribute('data-rq-record')));
        if (!rec) return;
        window.LeadNotesModal?.open({
            assistantId: window._currentAssistantId,
            recordId: rec.id,
            title: rec.title,
            existing: (rec.data || {}).notes || '',
            onSaved(notes) {
                // Patch the card in place. Re-rendering the column would collapse the card the user
                // is reading — the same reason _rqExpanded exists.
                rec.data = { ...(rec.data || {}), notes };
                const box = card.querySelector('.rq-lead-notes');
                const text = card.querySelector('.rq-lead-notes-text');
                if (text) text.textContent = notes;
                if (box) { box.classList.remove('hidden'); box.style.display = ''; }
                btn.textContent = 'Notes';
            },
        });
        return;
    }

    // Edit the lead record itself — the All leads tab's own form, opened here.
    if (action === 'editLead') {
        const rec = _rqRecordsById.get(Number(card.getAttribute('data-rq-record')));
        if (!rec || !window.AssistantDataHub?.editLead) return;
        window.AssistantDataHub.editLead(rec, {
            async onSaved() {
                await _detailRqRenderGroups(_detailRqCurrentStatus);
                window.AssistantDataHub?.refresh?.();
            },
        });
        return;
    }

    // Ask the assistant to rewrite the drafted email (lead-generation.ts `improve_draft`). Saves the
    // new version in place; nothing is sent and the lead stays in this column to be read again.
    if (action === 'improveEmail') {
        const id = Number(card.getAttribute('data-rq-record'));
        const name = window._currentAssistantName || 'your assistant';
        const nameHtml = _rqEsc(name);   // the dialog renders title and message as HTML
        const instruction = await window.promptModal(
            `${nameHtml} will rewrite this email and save the new version here for you to read. Nothing is sent. Say what you’d like changed, or leave it blank to let ${nameHtml} improve it generally.`,
            { title: `Ask ${nameHtml} to improve this email`, confirmLabel: 'Improve it', multiline: true, enterSubmits: true,
              placeholder: 'e.g. shorter, mention our free trial, less formal' },
        );
        if (instruction === null) return;
        const original = btn.textContent;
        card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        btn.textContent = 'Improving…';
        try {
            const res = await fetch('/.netlify/functions/lead-generation', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'improve_draft', assistantId: window._currentAssistantId, recordId: id, instruction: instruction.trim() || undefined }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Couldn’t improve this email just now.');
            const rec = _rqRecordsById.get(id);
            if (rec) rec.data = { ...(rec.data || {}), outreachDraft: data.outreachDraft };
            _rqExpanded.add(id);
            await _detailRqRenderGroups(_detailRqCurrentStatus);
            window.showToast?.(`${name} has rewritten the email — read it before you approve.`, { icon: '✍️' });
        } catch (e) {
            card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
            btn.textContent = original;
            showErr(e.message || 'Something went wrong.');
        }
        return;
    }

    // Swap the email preview between read and edit mode. `hidden` loses to some display rules
    // here, so toggle the inline style too — see [[hidden-class-loses-to-inline-flex]].
    if (action === 'editEmail' || action === 'cancelEmail') {
        const editing = action === 'editEmail';
        const view = card.querySelector('.rq-mail-view');
        const edit = card.querySelector('.rq-mail-edit');
        if (view) { view.classList.toggle('hidden', editing); view.style.display = editing ? 'none' : ''; }
        if (edit) { edit.classList.toggle('hidden', !editing); edit.style.display = editing ? '' : 'none'; }
        if (editing) card.querySelector('.rq-mail-body')?.focus();
        return;
    }

    // ── The "I'll send it myself" path ───────────────────────────────────────
    // Moved here from the Leads tab, which is for the lead RECORD: copying an email from a screen
    // that never shows the email is a blind action. It reads the STORED draft — the same one
    // Approve & send would send — so a copy taken after an edit is the edited text.
    if (action === 'copyEmail') {
        const rec = _rqRecordsById.get(Number(card.getAttribute('data-rq-record')));
        const found = rec && _rqDraft(rec);
        if (!found) { showErr('Couldn’t load this draft — refresh and try again.'); return; }
        const { draft } = found;
        const original = btn.textContent;
        try {
            await navigator.clipboard.writeText(`Subject: ${draft.subject || ''}\n\n${draft.body}`);
            btn.textContent = 'Copied ✓';
            setTimeout(() => { btn.textContent = original; }, 2500);
        } catch { showErr('Your browser blocked the copy — select the text above instead.'); }
        return;
    }

    // Send the email for a lead that is ALREADY approved — the route back for someone who declined
    // the connect offer, went and connected an inbox, and came back. No lifecycle change of its
    // own: a successful send moves the record to its chase reminder server-side, exactly as
    // approving with an inbox connected would have done.
    // "Send the follow-up now" on a meeting whose follow-up was not sent (no mailbox at approval). The
    // server refuses until Gmail or Outlook is connected and queues the follow-up alone.
    // "Send to" one tool on an approved meeting (Fix pipeline #73): the server queues that one hand-off.
    if (typeof action === 'string' && action.startsWith('sendTo:')) {
        const target = action.slice('sendTo:'.length);
        const label = (_rqSendTargets || []).find((t) => t.actionType === target)?.label || 'that tool';
        const id = Number(card.getAttribute('data-rq-record'));
        const btns = card.querySelectorAll('button');
        btns.forEach((b) => { b.disabled = true; });
        try {
            const res = await fetch('/.netlify/functions/assistant-records', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, sendTo: target }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `It couldn’t be sent to ${label}. Please try again.`);
            window.showToast?.(target === 'email_meeting_followup'
                ? 'Sending — the follow-up goes from your inbox within a few minutes.'
                : `Sending to ${label} — it goes within a few minutes, and this card says when it has.`);
        } catch (err) {
            showErr(err.message);
            btns.forEach((b) => { b.disabled = false; });
            return;
        }
        await _detailRqRenderGroups(_detailRqCurrentStatus);
        return;
    }

    if (action === 'sendFollowup') {
        const id = Number(card.getAttribute('data-rq-record'));
        const btns = card.querySelectorAll('button');
        btns.forEach((b) => { b.disabled = true; });
        try {
            const res = await fetch('/.netlify/functions/assistant-records', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, sendFollowup: true }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'The follow-up couldn’t be sent. Please try again.');
            window.showToast?.('Sending — the follow-up goes from your inbox within a few minutes. This card will say which inbox it went from.');
        } catch (err) {
            showErr(err.message);
            btns.forEach((b) => { b.disabled = false; });
            return;
        }
        await _detailRqRenderGroups(_detailRqCurrentStatus);
        return;
    }

    if (action === 'sendNow') {
        const id = Number(card.getAttribute('data-rq-record'));
        const btns = card.querySelectorAll('button');
        btns.forEach((b) => { b.disabled = true; });
        window.showToast?.(await _rqSendLeadOutreach(id, { approving: false }));
        await _detailRqRenderGroups(_detailRqCurrentStatus);
        // The chase reminder it may have just booked belongs to the Calendar and the Leads tab too.
        const calHost = document.getElementById('assistant-calendar-host');
        if (calHost) calHost.dataset.ready = '';
        return;
    }

    const patch = { id: Number(card.getAttribute('data-rq-record')) };

    // Save an edited draft. Merged onto the record's existing data via the type's `write` so
    // nothing else is lost and each type's own shape is respected (a ticket's draftReply is a
    // bare string, not { subject, body }). The senders read the STORED draft — send_outreach for
    // leads, buildEmailPayload for meetings — so what's saved here is what actually goes out.
    if (action === 'saveEmail') {
        const rec = _rqRecordsById.get(patch.id);
        const found = rec && _rqDraft(rec);
        if (!found) { showErr('Couldn’t load this draft — refresh and try again.'); return; }
        const subject = card.querySelector('.rq-mail-subject')?.value ?? '';
        const bodyText = card.querySelector('.rq-mail-body')?.value ?? '';
        if (!bodyText.trim()) { showErr('The message can’t be empty.'); return; }
        patch.data = found.cfg.write(rec.data || {}, subject.trim(), bodyText);

        // Keep the AGENT's draft verbatim the first time a human changes it (plan §2.6). Without
        // this the original is overwritten in place and nothing can tell an edited message from an
        // unedited one — which is the whole input to the template-feedback loop, and what
        // lead_messages.generated_body is supposed to carry at send time.
        //
        // Stashed ONCE, on the first edit only: a second edit must not replace the agent's text
        // with the human's first attempt. Written under a generic key rather than per type, since
        // _rqDraft already normalises all three draft shapes.
        if (!(rec.data || {}).draftOriginal) {
            patch.data = {
                ...patch.data,
                draftOriginal: {
                    subject: found.draft.subject ?? null,
                    body: found.draft.body,
                    at: new Date().toISOString(),
                },
            };
        }
        _rqPendingEdit = { recordId: patch.id, recordType: rec.recordType };
    }

    // Save filled-in attendee addresses. Written back in place so each attendee keeps its name
    // (and anything else on it); blank inputs are skipped rather than clearing an existing value.
    if (action === 'saveAttendees') {
        const rec = _rqRecordsById.get(patch.id);
        if (!rec) { showErr('Couldn’t load this meeting — refresh and try again.'); return; }
        const inputs = [...card.querySelectorAll('[data-rq-attendee]')];
        const filled = inputs.map((el) => ({ key: el.getAttribute('data-rq-attendee'), value: (el.value || '').trim() }))
            .filter((f) => f.value);
        if (!filled.length) { showErr('Enter at least one email address.'); return; }
        const bad = filled.find((f) => !_RQ_EMAIL_RE.test(f.value));
        if (bad) { showErr(`“${bad.value}” doesn’t look like an email address.`); return; }
        const data = rec.data || {};
        const attendees = Array.isArray(data.attendees) ? data.attendees.map((a) => ({ ...a })) : [];
        let contactEmail = data.contactEmail;
        for (const f of filled) {
            if (f.key === 'contact') contactEmail = f.value;
            else if (attendees[Number(f.key)]) attendees[Number(f.key)].email = f.value;
        }
        patch.data = { ...data, attendees, ...(contactEmail !== undefined ? { contactEmail } : {}) };
    }

    let chaseWhen = null;
    if (action === 'saveEmail' || action === 'saveAttendees') { /* patch.data set above — no lifecycle change */ }
    else if (action === 'approve') {
        // Same split as reject below, and the consequence of getting it wrong is larger. The
        // generic PATCH only flips the mirror row's approval_status; it is campaigns.ts `decide`
        // that actually PLACES THE ORDERS. Approving through the generic path would show the user
        // a card marked approved while no assistant was ever briefed and no work was ever done —
        // the failure mode chat-claims-drafts-it-never-saved is named after, on a bigger surface.
        const decisionRec = _rqRecordsById.get(patch.id);
        if (decisionRec?.recordType === 'campaign_decision') {
            _rqApproveCampaignDecision(card, decisionRec);
            return;
        }
        patch.approvalStatus = 'approved';
    }
    else if (action === 'outreachSent') {
        // First outreach has gone out → move the approved lead to a chase reminder (default 3
        // days out, 09:00) that lands on the Calendar.
        chaseWhen = _rqChaseDate();
        patch.approvalStatus = 'scheduled';
        patch.scheduledFor = chaseWhen.toISOString();
        // …and stamp it as contacted. Without this the card kept reading "Email Drafted" — or
        // nothing at all — beside a lead the user had just told us they emailed by hand, and the
        // sales-cycle clock (firstOutreachAt, which falls back to this stamp) never started.
        // `outreachDraftedAt` is dropped for the same reason send_outreach drops it: an email that
        // has gone is no longer one waiting to be sent.
        // ⚠️ `outreachSentVia: 'manual'` rides with the stamp. It is the same stamp a real send
        // writes, so without it the Approved column claimed this lead went "from your connected
        // inbox" — a send WE never performed. See _rqRecordActions.
        const sentRec = _rqRecordsById.get(patch.id);
        if (sentRec) {
            const { outreachDraftedAt: _dropped, ...restData } = sentRec.data || {};
            patch.data = { ...restData, outreachSentAt: new Date().toISOString(), outreachSentVia: 'manual' };
        }
    }
    else if (action === 'reject') {
        // Campaign decisions do NOT go through the generic records PATCH. Their authoritative row
        // is campaign_decisions; assistant_records only mirrors it so the Review Queue can draw a
        // card. PATCHing the mirror would flip the card to rejected while the real decision stayed
        // 'pending' — it would still be approvable by anything reading the source of truth, and the
        // reason (which is what makes rejection a feedback loop rather than a status flip) would
        // never be captured at all.
        //
        // campaigns.ts `decide` REQUIRES a reason and updates the mirror itself via
        // settleDecisionMirror, so this branch takes over completely and returns.
        const decisionRec = _rqRecordsById.get(patch.id);
        if (decisionRec?.recordType === 'campaign_decision') {
            _rqRejectCampaignDecision(card, decisionRec);
            return;
        }
        patch.approvalStatus = 'rejected';
        // Tickets, meeting summaries and invoice chases: ask what was wrong BEFORE rejecting, and
        // send it as `feedback`. The server saves it as a rule this assistant's chat reads from then
        // on (src/utils/assistant-rules-prompt.ts), which is the only way these roles can learn.
        // Optional: a blank answer just rejects. Cancel aborts the reject altogether.
        const fbRec = _rqRecordsById.get(patch.id);
        if (fbRec && _RQ_FEEDBACK_NOUNS[fbRec.recordType] && typeof window.promptModal === 'function') {
            const answer = await window.promptModal(
                'What should your assistant do differently? It will follow this from now on. Leave it blank to just reject.',
                { title: `Reject this ${_RQ_FEEDBACK_NOUNS[fbRec.recordType]}?`, confirmLabel: 'Reject', multiline: true,
                  placeholder: _RQ_FEEDBACK_PLACEHOLDERS[fbRec.recordType] || '' },
            );
            if (answer === null) return;
            if (answer.trim()) patch.feedback = answer.trim();
        }
        // Queued, not shown: the strip goes up only once the rejection has actually committed, and
        // the card is rebuilt in between. Cleared in the catch below for the same reason the edit
        // strip is — a failed reject has nothing to explain.
        const rec = _rqRecordsById.get(patch.id);
        _rqPendingReject = { recordId: patch.id, recordType: rec?.recordType, title: rec?.title };
    }
    else if (action === 'review' || action === 'backToEnrichment') {
        patch.approvalStatus = 'pending_approval';
        // Back in the queue means the email is unresolved again, so the "yours to send" stamp has
        // to go — otherwise the card would sit in Review chipped "Email Drafted" above an Approve
        // button, claiming a hand-off that is being taken back. `outreachSentAt` is deliberately
        // NOT cleared: an email that went out went out, and that is the sales cycle's start date.
        const backRec = _rqRecordsById.get(patch.id);
        const backData = (backRec && backRec.data) || {};
        const { outreachDraftedAt: _cleared, ...restData } = backData;
        // ⚠️ The status alone does not decide which surface a lead lands on, which is why one of
        // these two buttons used to be a lie. Enrichment and the Outreach tab's review column
        // SHARE `pending_approval`; the column additionally filters on a readable email, so
        // "Send back to review" dropped every draft-less lead out of the Outreach tab entirely and
        // "send it back for more research" could not be expressed at all. `outreachStage` is the
        // human's answer and it overrides that filter in both directions — see
        // src/config/lead-recipient.ts, whose predicate the server's filter mirrors.
        //
        // ⚠️ LEADS ONLY. Both buttons are drawn for posts and meetings too (the non-lead Approved
        // column, and "Restore to review" on Archived), and those queues have no such column
        // filter and no stage — stamping one would put a key on a record nothing reads.
        if (backRec && backRec.recordType === 'lead') {
            patch.data = { ...restData, outreachStage: action === 'review' ? 'review' : 'triage' };
        } else if (backData.outreachDraftedAt) {
            patch.data = restData;
        }
    }
    else if (action === 'unschedule') patch.approvalStatus = 'approved';
    else if (action === 'schedule') {
        const val = card.querySelector('.rq-sched-input')?.value;
        if (!val) { showErr('Pick a date and time first.'); return; }
        patch.approvalStatus = 'scheduled';
        patch.scheduledFor = new Date(val).toISOString();
    } else { return; }

    const buttons = card.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try {
        const res = await fetch('/.netlify/functions/assistant-records', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Update failed.');
        const patchResult = patch.feedback ? await res.json().catch(() => ({})) : {};

        // Auto-send: when a LEAD is approved and the assistant has an email provider connected,
        // send its outreach email. The whole flow — the compliance gates, the connect offer, the
        // copy-the-draft fallback — lives in _rqSendLeadOutreach, because "Send email now" on an
        // approved lead takes exactly the same path and the two must not be able to differ about
        // what is allowed to go out.
        if (action === 'approve' && (window._detailReviewQueue || {}).recordType === 'lead') {
            window.showToast?.(await _rqSendLeadOutreach(patch.id));
        } else {
            const toast = action === 'outreachSent'
                ? `First outreach logged — chase reminder set for ${chaseWhen.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}. See the Calendar.`
                : action === 'schedule' ? 'Scheduled — it’s on the Calendar now.'
                : action === 'saveEmail' ? 'Draft updated — this is the version your approval acts on.'
                : action === 'saveAttendees' ? 'Addresses saved — the follow-up can reach them now.'
                // Both routes back name the destination they were pressed for. They write the
                // same approval status and differ only in the stage, so a shared "Updated." left
                // the user with no way to tell which of the two had happened. Phrased to be true
                // of a restore from Archived as well as a step back from Approved — the same
                // action serves both columns.
                : action === 'review' ? `It's in the ${_rqColumnLabel('review')} column now.${_rqIsLeadQueue() ? ' Nothing has been sent — approve it there to send it.' : ''}`
                : action === 'backToEnrichment' ? `Moved to ${_rqHubTabLabel()}. It has left the Outreach columns — move it back when it's ready to be emailed. Nothing was looked up: "Send back for enrichment" is the button that researches a lead.`
                : action === 'reject' && patch.feedback
                    ? (patchResult.feedbackSaved === false
                        ? 'Rejected, but your note couldn’t be saved. Add it under Do’s and don’ts in Assistant Settings instead.'
                        : 'Rejected. Your assistant will follow that from now on — it’s listed under Learned Directives in Do’s and don’ts, in Assistant Settings.')
                : action === 'reject' ? 'Rejected.' : 'Updated.';
            window.showToast?.(toast);
        }
        // AWAITED, unlike every other call to it: _detailRqRenderGroups is async and rebuilds every
        // card, so a strip injected before it settles is attached to a node that is about to be
        // replaced — it renders and vanishes with no error anywhere.
        await _detailRqRenderGroups(_detailRqCurrentStatus);
        _rqShowEditReasonStrip();
        _rqShowRejectReasonStrip();
        // ⚠️ Re-count EVERY column, not just the one on screen. _detailRqRenderRecords above sets
        // the badge for the column it rendered and nothing else, so the whole point of an approval
        // — the lead leaving Review and arriving in Approved / Awaiting reply — was invisible until
        // the user clicked the column it moved to. The tab's own "Outreach (23)" parenthetical is
        // set in the same place, so it was stale from the first action onwards too.
        window._detailRqRefreshColumnCounts?.();
        // Approving a LEAD sends its email, and a real send mints the conversation thread
        // (openLeadThread runs just before it) — so the Conversations tab's count is wrong the
        // instant this returns. It loads once at init and `activate()` deliberately repaints from
        // state rather than refetching, so nothing else would ever correct it in this session.
        // Only on approve: no other action here can create a thread.
        if (action === 'approve' && (window._detailReviewQueue || {}).recordType === 'lead') {
            window.AssistantLeadThreads?.refresh?.();
        }
        // A newly scheduled/approved record changes the Calendar + Data Hub — force them to reload
        // next time they're opened (both are cached once per detail mount).
        const calHost = document.getElementById('assistant-calendar-host');
        if (calHost) calHost.dataset.ready = '';
    } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        // The edit never landed, so there is nothing to explain. Left set, this would surface the
        // reason strip on whatever the user did NEXT — asking why they changed a draft they didn't.
        _rqPendingEdit = null;
        _rqPendingReject = null;
        showErr(e.message || 'Something went wrong.');
    }
};

// ── Blog Writer Review Queue (kind 'posts', source 'blog_posts') ─────────────
// Long-form drafts (blog_posts). Review/editing happens in Blog Studio, so the queue lists
// drafts per lifecycle column and routes into the studio; scheduling uses schedule-blog.ts.
// Autonomous + manual drafts default to 'draft'.
//
// ⚠️ `archived` was an EMPTY list, under a comment claiming "there's no rejected/archived blog
// state". There is: set-draft-horizon.ts sets status='archived' on every draft beyond the window
// whenever a user SHRINKS their draft horizon, and blog-posts.ts's DELETE now archives too. Those
// rows were in the database and listed by no tab in the product — invisible, not gone.
//
// ⚠️ Same failure, three more statuses (fixed 2026-10-13). publish-blog-posts.ts sets 'failed' when
// a due article cannot be published, and 'publishing' while it is mid-publish; blog_posts also
// allows 'paused' and 'approved'. None of them was in any list here, and the Approved column is
// hidden for blogs — so an article that failed to go live vanished from the Blogs tab, with nothing
// to tell the author. They now sit in Needs attention (with a way to reschedule them), and a post
// caught mid-publish stays under Scheduled.
const _RQ_BLOG_STATUS = {
    review: ['draft', 'pending_approval', 'in_review'],
    scheduled: ['scheduled', 'publishing'],
    posted: ['published'],
    // 'rejected' too: reject-blog-post.ts sets it, and without it here a rejected draft would be in
    // the database and in no tab — the workspace Review page already lists it under Archive.
    archived: ['archived', 'rejected'],
    attention: ['failed', 'paused', 'approved'],
};

function _rqBlogActions(p, statusKey) {
    // min-h-[44px] below sm: a ~30px button is too small a target for a thumb.
    const tap = 'min-h-[44px] sm:min-h-0';
    const primary = `btn-primary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer`;
    const secondary = `btn-secondary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer`;
    const danger = `btn-destructive ${tap} px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer`;
    const btn = (action, label, cls) => `<button type="button" onclick="_detailRqBlogAct(this,'${action}')" class="${cls}">${label}</button>`;
    const actions = [];
    if (statusKey === 'review') {
        // Review means READING it. "Approve & Schedule" and "Pick a time…" used to sit here and
        // scheduled an unread article for publication in one click; approving, scheduling and
        // rejecting now happen in Blog Studio, next to the text being judged.
        actions.push(btn('open', 'Review in Blog Studio', primary));
    } else if (statusKey === 'approved') {
        actions.push(btn('open', 'Open in Blog Studio', primary));
        actions.push(btn('showSchedule', 'Schedule', secondary));
    } else if (statusKey === 'scheduled') {
        actions.push(btn('open', 'Open in Blog Studio', primary));
        // Mid-publish: unscheduling now would race the publisher for the same row.
        if (p.status !== 'publishing') actions.push(btn('unschedule', 'Unschedule', secondary));
    } else if (statusKey === 'attention') {
        // Failed to publish, paused, or approved but never booked. schedule-blog.ts accepts any
        // non-published status, so picking a new time is the way back into the queue.
        actions.push(btn('open', 'Open in Blog Studio', primary));
        actions.push(btn('showSchedule', 'Pick a new time', secondary));
    } else if (statusKey === 'posted') {
        // Live on the site — it can be taken back off (native copy only; see unpublish-blog.ts).
        actions.push(btn('open', 'Open in Blog Studio', primary));
        // Syndication only ever ran from publishBlogPost, at the instant of publishing. Connect a
        // destination AFTER a post went live and there was no way to send it there — the endpoint
        // for it (publish-blog-destinations.ts) existed, its own header named this exact scenario,
        // and NOTHING in the product called it. The only route was unpublish-and-republish.
        actions.push(btn('repush', 'Send to connected platforms', secondary));
        actions.push(btn('unpublish', 'Unpublish', secondary));
    } else {
        actions.push(btn('open', 'Open in Blog Studio', secondary));
    }
    // "Remove" — the verb the post editor uses for "no, and nothing to learn" (2026-10-23); it was a
    // third word, "Archive". Any draft that isn't already live (published posts are blocked
    // server-side). Still recoverable from the Archived column; it is not a delete and must not say so.
    if (statusKey !== 'posted' && statusKey !== 'archived') actions.push(btn('delete', 'Remove', danger));
    return `<div class="flex flex-wrap items-center gap-2 mt-3">
        ${actions.join('')}
        <div class="rq-sched-row hidden w-full flex items-center gap-2 mt-2">
          <input type="datetime-local" aria-label="Publish date and time" class="rq-sched-input border border-gray-300 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">
          <button type="button" onclick="_detailRqBlogAct(this,'schedule')" class="btn-primary min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Confirm schedule</button>
        </div>
        <p class="rq-rec-err hidden w-full text-xs font-semibold text-red-600 mt-1"></p>
    </div>`;
}

// What each Needs-attention status means, in the author's words.
const _RQ_BLOG_ATTENTION_NOTE = {
    failed: 'This article was due to publish and didn’t go live. Open it to check it, then pick a new time.',
    paused: 'Publishing is paused for this article. Pick a new time to put it back in the queue.',
    approved: 'Approved, but not booked to publish. Pick a time to schedule it.',
};

// blog_posts.status in the owner's words — the raw values ("pending_approval") were printed as-is.
const _RQ_BLOG_STATUS_LABEL = {
    draft: 'Draft',
    pending_approval: 'Waiting for you',
    in_review: 'Waiting for you',
    approved: 'Approved',
    scheduled: 'Scheduled',
    publishing: 'Publishing now',
    published: 'Live',
    failed: 'Didn’t publish',
    paused: 'Paused',
    archived: 'Archived',
    rejected: 'Turned down',
};

// A one-line taste of the article from blog-posts' excerptSource (the SEO description, or the start
// of the Markdown body) — enough to triage a draft from the list without opening Blog Studio.
function _rqBlogExcerpt(src) {
    const text = String(src || '')
        .replace(/^#{1,6}\s.*$/gm, ' ')            // headings (the H1 repeats the title)
        // Blog Studio's container directives — ::::columns{cols=2}, :::column, the closing ::: and
        // :::: — are layout, not words; the card used to print them (SWAN-2).
        .replace(/:{3,}[\w-]*(\{[^}\n]*\})?/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')       // images
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')     // links → their words
        .replace(/[*_`>~|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return text.length > 160 ? `${text.slice(0, 160).replace(/\s+\S*$/, '')}…` : text;
}

/**
 * "Created by [writer]" and, when another assistant asked for the work, "Requested by [assistant]" —
 * the same two pills as a social card (rqRenderSocialCard / rqRequestedPill in workspace.html),
 * for the blog and email cards on this tab. '' when there is neither.
 */
function _rqOriginPills(createdBy, requestedBy) {
    const cls = 'text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-700';
    const created = createdBy ? `<span class="${cls}">${_rqEsc(`Created by ${createdBy}`)}</span>` : '';
    const requested = typeof window.rqRequestedPill === 'function' ? window.rqRequestedPill(requestedBy) : '';
    return created || requested ? `<div class="flex flex-wrap items-center gap-1.5 mt-2">${created}${requested}</div>` : '';
}

function _detailRqBlogCard(p, statusKey) {
    const note = statusKey === 'attention' ? _RQ_BLOG_ATTENTION_NOTE[p.status] : null;
    const excerpt = _rqBlogExcerpt(p.excerptSource);
    const words = Number(p.wordCount) || 0;
    // Who wrote it is a pill now (with "Requested by" beside it when another assistant asked), as on
    // a social card; the byline keeps "Written by you" and the length.
    const byline = [
        p.writtenByAssistant === false ? 'Written by you' : '',
        words ? `${words.toLocaleString('en-GB')} words` : '',
    ].filter(Boolean).join(' · ');
    const pills = _rqOriginPills(p.writtenByAssistant ? (window._currentAssistantName || 'your assistant') : null, p.requestedBy);
    const when = p.publishDate
        ? `${p.status === 'failed' ? 'was due' : 'scheduled'} ${new Date(p.publishDate).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
        : (p.updatedAt ? `updated ${new Date(p.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : '');
    // Review: a checkbox for the bulk Remove bar (_detailRqBulkBar). The card is a <div>, so the
    // input can sit inside it.
    const select = statusKey === 'review'
        ? `<input type="checkbox" class="rq-select mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-emerald-800 focus:ring-emerald-700 cursor-pointer" data-rq-ids="${p.id}" aria-label="Select this draft">`
        : '';
    return `<div class="py-4 ${select ? 'flex items-start gap-3' : ''}" data-rq-blog="${p.id}">
      ${select}
      <div class="min-w-0 ${select ? 'flex-1' : ''}">
        <p class="text-sm font-bold text-gray-900 truncate">${_rqEsc(p.title || '(untitled draft)')}</p>
        ${excerpt ? `<p class="text-xs text-gray-600 mt-1 line-clamp-2">${_rqEsc(excerpt)}</p>` : ''}
        ${byline ? `<p class="text-[11px] text-gray-500 mt-1">${_rqEsc(byline)}</p>` : ''}
        <div class="flex items-center gap-2 mt-2">
          <span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${p.status === 'failed' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-gray-100 text-gray-600 border-gray-200'}">${_rqEsc(_RQ_BLOG_STATUS_LABEL[p.status] || p.status)}</span>
          ${when ? `<span class="text-[11px] font-semibold text-gray-500">${_rqEsc(when)}</span>` : ''}
        </div>
        ${pills}
        ${p.status === 'failed' && p.failureReason ? `<p class="text-xs text-amber-800 mt-2 break-words"><span class="font-bold">Why:</span> ${_rqEsc(p.failureReason)}</p>` : ''}
        ${note ? `<p class="text-xs text-gray-600 mt-2">${_rqEsc(note)}</p>` : ''}
        ${select ? _rqBlogActions(p, statusKey) : ''}
      </div>
      ${select ? '' : _rqBlogActions(p, statusKey)}
    </div>`;
}

// ── Newsletter issues in the Review Queue ───────────────────────────────────
//
// ⚠️ WHY THIS EXISTS. The dispatch below tests `kind === 'records'`, then `source === 'blog_posts'`,
// and falls through to the SOCIAL posts renderer. An Email Marketing Assistant registered with a kind the
// dispatch does not know would therefore have called get-social-drafts and shown an empty queue
// under a "Review" tab that looked like it worked — the same silent-fallback failure the dashboard
// registry warns about, one layer down.
const _RQ_NEWSLETTER_STATUS = {
    review: ['draft', 'pending_approval', 'in_review'],
    approved: ['approved'],
    scheduled: ['scheduled'],
    // 'sending' sits with the sent column rather than scheduled: from the reader's point of view it
    // has left, and it can no longer be edited or stopped from here.
    posted: ['sending', 'sent'],
    // A failed send is something to act on, not history: it belongs in Needs attention (the column
    // was on screen for emails with nothing mapped to it, while failures hid under Archived).
    attention: ['failed'],
    archived: ['archived', 'rejected'],
};

// newsletter_issues.status in the owner's words — the raw values ("pending_approval") were printed as-is.
const _RQ_NEWSLETTER_STATUS_LABEL = {
    draft: 'Draft',
    pending_approval: 'Waiting for you',
    in_review: 'Waiting for you',
    approved: 'Approved',
    scheduled: 'Scheduled',
    sending: 'Sending now',
    sent: 'Sent',
    failed: 'Didn’t send',
    archived: 'Archived',
    rejected: 'Turned down',
};

// The chat's email confirm card (chat-session.js onEmailAction) could approve, book and send back
// while these cards could only open the Studio (review, 2026-10-22). Same endpoint and actions
// (newsletter-issues approve / reject), so the owner/admin rule and the empty-email check apply.
// ⚠️ Review stays read-first, as on the Blog Writer's queue: approving an email to a whole list
// happens in the Studio, next to the words being approved. Sending immediately stays there too.
// The Review column holds drafts as well as emails waiting for approval, but only the second kind is
// waiting on the owner. Counting both made the badge include emails they were still writing
// themselves (review, 2026-10-22): badges and "waiting" counts use THIS list.
const _RQ_NEWSLETTER_WAITING = ['pending_approval', 'in_review'];

function _rqNewsletterActions(issue, statusKey) {
    // min-h-[44px] below sm: a ~30px button is too small a target for a thumb.
    const tap = 'min-h-[44px] sm:min-h-0';
    const primary = `btn-primary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer`;
    const secondary = `btn-secondary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer`;
    const btn = (action, label, cls) => `<button type="button" onclick="_detailRqNewsletterAct(this,'${action}')" class="${cls}">${label}</button>`;
    const actions = [];
    if (statusKey === 'review') {
        actions.push(btn('open', 'Review in Email Studio', primary));
    } else if (statusKey === 'approved') {
        actions.push(btn('showSchedule', 'Schedule', primary));
        actions.push(btn('open', 'Open in Email Studio', secondary));
        actions.push(btn('reject', 'Send back to draft', secondary));
    } else if (statusKey === 'scheduled') {
        actions.push(btn('open', 'Open in Email Studio', primary));
        actions.push(btn('showSchedule', 'Change time', secondary));
        actions.push(btn('reject', 'Send back to draft', secondary));
    } else if (statusKey === 'posted') {
        // A sent issue is a record of what people received — it opens read-only and offers nothing else.
        actions.push(btn('open', 'View', secondary));
    } else {
        actions.push(btn('open', 'Open in Email Studio', primary));
    }
    const schedulable = statusKey === 'approved' || statusKey === 'scheduled';
    return `<div class="flex flex-wrap items-center gap-2 mt-3">
        ${actions.join('')}
        ${schedulable ? `<div class="rq-sched-row hidden w-full flex items-center gap-2 mt-2 flex-wrap">
          <input type="datetime-local" aria-label="Send date and time" class="rq-sched-input border border-gray-300 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700">
          <button type="button" onclick="_detailRqNewsletterAct(this,'schedule')" class="btn-primary ${tap} px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Book this time</button>
        </div>` : ''}
        <p class="rq-rec-err hidden w-full text-xs font-semibold text-red-600 mt-1" role="alert"></p>
    </div>`;
}

window._detailRqNewsletterAct = async function (btn, action) {
    const card = btn.closest('[data-rq-newsletter]');
    if (!card) return;
    const id = Number(card.getAttribute('data-rq-newsletter'));
    const errEl = card.querySelector('.rq-rec-err');
    const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); } };
    if (errEl) errEl.classList.add('hidden');

    if (action === 'open') { window._detailRqNewsletterOpen(id); return; }
    if (action === 'showSchedule') {
        const row = card.querySelector('.rq-sched-row');
        row?.classList.remove('hidden');
        row?.querySelector('input')?.focus();
        return;
    }

    let payload;
    let done;
    if (action === 'schedule') {
        const value = card.querySelector('.rq-sched-input')?.value || '';
        // A wall-clock time in the email's own send timezone — newsletter-issues converts it, the
        // same as the Studio's picker. The browser's clock is only a sanity check for "in the past".
        if (!value) { showErr('Pick a date and time first.'); return; }
        if (new Date(value).getTime() <= Date.now()) { showErr('Pick a time in the future.'); return; }
        payload = { action: 'approve', id, scheduledFor: value };
        done = (r) => `Booked — it sends ${new Date(r.issue?.scheduledFor || value).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`;
    } else if (action === 'reject') {
        if (!(await window.confirmModal('It goes back to Review as a draft and won’t be sent. You can approve it again from the Email Studio.', {
            title: 'Send this email back to draft?', confirmLabel: 'Yes, send it back', cancelLabel: 'Keep it',
        }))) return;
        payload = { action: 'reject', id };
        done = () => 'Back to a draft in Review — it won’t be sent.';
    } else {
        return;
    }

    const buttons = card.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    card.setAttribute('aria-busy', 'true');
    try {
        const res = await fetch('/.netlify/functions/newsletter-issues', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Something went wrong.');
        window.showToast?.(done(body));
        _detailRqRenderGroups(_detailRqCurrentStatus);
        const calHost = document.getElementById('assistant-calendar-host');
        if (calHost) calHost.dataset.ready = '';
        if (_isEmailAutopilot()) _loadEmailAutopilotStats(window._currentAssistantId);
    } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        showErr(e.message || 'Something went wrong.');
    } finally {
        card.removeAttribute('aria-busy');
    }
};

function _detailRqNewsletterCard(issue, statusKey) {
    const when = issue.sentAt
        ? `sent ${new Date(issue.sentAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · ${Number(issue.recipientCount || 0).toLocaleString()} recipients`
        : issue.scheduledFor
            ? `scheduled ${new Date(issue.scheduledFor).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
            : (issue.updatedAt ? `updated ${new Date(issue.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : '');
    return `<div class="py-4" data-rq-newsletter="${issue.id}">
      <div class="min-w-0">
        <p class="text-sm font-bold text-gray-900 truncate">${_rqEsc(issue.subject || '(untitled email)')}</p>
        <div class="flex items-center gap-2 mt-2">
          <span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${issue.status === 'failed' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-gray-100 text-gray-600 border-gray-200'}">${_rqEsc(_RQ_NEWSLETTER_STATUS_LABEL[issue.status] || issue.status)}</span>
          ${when ? `<span class="text-[11px] font-semibold text-gray-500">${_rqEsc(when)}</span>` : ''}
        </div>
        ${_rqOriginPills((issue.generationReason || issue.isAutonomous) ? (issue.assistantName || window._currentAssistantName || 'your assistant') : null, issue.requestedBy)}
        ${issue.status === 'sent' ? _rqNewsletterResults(issue) : ''}
      </div>
      ${_rqNewsletterActions(issue, statusKey)}
    </div>`;
}

// A sent email's results on its card: delivered, unique open and click rates, bounces. Rates over
// delivered (or recipients until delivery events arrive). Opens are indicative — see the KPI card.
function _rqNewsletterResults(i) {
    const recipients = Number(i.recipientCount || 0);
    if (!recipients) return '';
    const delivered = Number(i.deliveredCount || 0);
    const base = delivered || recipients;
    const r = (n) => `${Math.round((Number(n || 0) / base) * 1000) / 10}%`;
    const item = (label, value) => `<span class="text-[11px] text-gray-500">${label} <strong class="text-gray-800">${value}</strong></span>`;
    return `<div class="flex items-center gap-3 flex-wrap mt-2">
        ${item('Delivered', delivered ? `${delivered.toLocaleString()} of ${recipients.toLocaleString()}` : '—')}
        ${item('Opened', r(i.openedCount))}
        ${item('Clicked', r(i.clickedCount))}
        ${Number(i.bouncedCount || 0) ? item('Bounced', Number(i.bouncedCount).toLocaleString()) : ''}
      </div>`;
}

// The Studio is a view, not a modal, so this routes rather than opening a dialog.
window._detailRqNewsletterOpen = function (issueId) {
    window._newsletterInitialIssueId = issueId;
    // Same reason as the "Write Newsletter" button: the Studio names the assistant on every button
    // that asks it to do something, and it can only do that if it is told who it is.
    window._newsletterAssistantId = window._currentAssistantId || null;
    window.loadView?.('newsletter');
};

/**
 * The Email Assistant's Review tab (registry reviewQueue source 'mailbox'): drafted replies and clean-up
 * batches waiting for the mailbox OWNER, drawn by assistant-mailbox.js. One list, no lifecycle columns
 * (the column strip is hidden for this role) — each item opens the Emails tab, where it is sent or applied.
 */
async function _detailRqRenderMailbox() {
    const container = document.getElementById('detail-rq-groups');
    if (!container || !window.AssistantMailbox?.renderReview) return;
    const seq = ++_detailRqRenderSeq; // only the newest load may paint (see _detailRqRenderGroups)
    const n = await window.AssistantMailbox.renderReview(container, { isCurrent: () => seq === _detailRqRenderSeq });
    if (n == null) return;
    _setDetailRqTabBadge(n);
    window._setPendingReviewCount?.(n);
    window._updateOpSignals?.({ pendingReview: n });
}

async function _detailRqRenderNewsletter(statusKey) {
    const container = document.getElementById('detail-rq-groups');
    if (!container) return;
    const aid = window._currentAssistantId;
    const wanted = _RQ_NEWSLETTER_STATUS[statusKey] || [];

    _detailRqShowLoading(container);
    if (!aid) { container.innerHTML = '<p class="text-sm text-red-500 py-10 text-center">No assistant selected.</p>'; return; }
    if (!wanted.length) { container.innerHTML = '<p class="text-sm text-gray-500 py-10 text-center">Emails don’t have this state.</p>'; return; }

    // The WHOLE list, once: every column's count comes from it (like the Blog Writer's queue), so
    // an email visibly moves Review → Approved → Scheduled → Sent instead of only Review ever
    // carrying a number (2026-10-06).
    let all = [];
    const seq = ++_detailRqRenderSeq; // only the newest load may paint (see _detailRqRenderGroups)
    try {
        const res = await fetch(`/.netlify/functions/newsletter-issues?assistantId=${aid}`);
        if (!res.ok) throw new Error();
        all = (await res.json()).issues || [];
        if (seq !== _detailRqRenderSeq) return;
    } catch { if (seq === _detailRqRenderSeq) _detailRqRenderError(container, statusKey); return; }
    _detailRqPaintNewsletterCounts(all);
    const issues = all.filter((i) => wanted.includes(i.status));

    // Campaigns written but switched off are work waiting on the owner too — say so where they
    // look for that, and point at the Campaigns tab where they live.
    const waiting = statusKey === 'review' ? (window.AssistantEmailCampaigns?.waiting() || []) : [];
    const waitingNote = waiting.length
        ? `<div class="my-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-center justify-between gap-3 flex-wrap">
             <span>${waiting.length === 1 ? `The email flow <strong>${_rqEsc(waiting[0].name)}</strong> is written but switched off.` : `${waiting.length} email flows are written but switched off.`}</span>
             <button type="button" onclick="window._activateMainTab('email-campaigns')" class="link text-sm font-semibold">Review email flows →</button>
           </div>`
        : '';

    // Review: what is waiting for approval first, then the drafts still being written, each under
    // its own heading, so the column's count and its first section say the same thing.
    const list = (rows) => `<div class="divide-y divide-gray-100">${rows.map((i) => _detailRqNewsletterCard(i, statusKey)).join('')}</div>`;
    let body;
    if (statusKey === 'review') {
        const waitingRows = issues.filter((i) => _RQ_NEWSLETTER_WAITING.includes(i.status));
        const drafts = issues.filter((i) => !_RQ_NEWSLETTER_WAITING.includes(i.status));
        const head = (t) => `<p class="text-xs font-bold text-gray-500 uppercase tracking-wide mt-4 mb-1">${t}</p>`;
        body = (waitingRows.length ? head('Waiting for your approval') + list(waitingRows) : '<p class="text-sm text-gray-500 py-6 text-center">No emails waiting for your approval.</p>')
            + (drafts.length ? head('Drafts you’re still writing') + list(drafts) : '');
    } else {
        body = issues.length ? list(issues) : '<p class="text-sm text-gray-500 py-10 text-center">Nothing here yet.</p>';
    }
    container.innerHTML = waitingNote + body;
}

/** Every visible column's count from one list of the assistant's emails — see _detailRqPaintBlogCounts. */
function _detailRqPaintNewsletterCounts(all) {
    let review = 0;
    for (const key of Object.keys(_DETAIL_RQ_COLUMNS)) {
        const btn = document.querySelector(`.detail-rq-col[data-status="${key}"]`);
        if (!btn || btn.classList.contains('hidden')) continue;
        const wanted = key === 'review' ? _RQ_NEWSLETTER_WAITING : (_RQ_NEWSLETTER_STATUS[key] || []);
        const n = wanted.length ? all.filter((i) => wanted.includes(i.status)).length : 0;
        _detailRqSetColumnBadge(key, n);
        if (key === 'review') review = n;
    }
    _setDetailRqTabBadge(review);
    window._setPendingReviewCount?.(review);
    window._updateOpSignals?.({ pendingReview: review });
}

/**
 * Paint EVERY visible lifecycle column's count from one already-fetched list of the assistant's
 * blog posts.
 *
 * Blog queues are the only ones that fetch the whole set in a single request (blog-posts returns
 * them all and the renderer filters client-side), so counting every column costs nothing extra —
 * and the alternative was what shipped: only `review` was ever written, and only while the Review
 * column happened to be the one on screen. Scheduling a post therefore left Scheduled blank and
 * publishing left Published blank, on a screen whose whole job is telling the author where their
 * post went. _detailRqRefreshColumnCounts deliberately delegates here rather than counting again.
 */
function _detailRqPaintBlogCounts(all) {
    let review = 0;
    for (const key of Object.keys(_DETAIL_RQ_COLUMNS)) {
        const btn = document.querySelector(`.detail-rq-col[data-status="${key}"]`);
        if (!btn || btn.classList.contains('hidden')) continue;
        // A column with no blog statuses (Approved — hidden for blogs) counts zero, which clears any
        // badge a previous role left behind.
        const wanted = _RQ_BLOG_STATUS[key] || [];
        const n = wanted.length ? all.filter((p) => wanted.includes(p.status)).length : 0;
        _detailRqSetColumnBadge(key, n);
        if (key === 'review') review = n;
    }
    // The amber tab pill and the Autopilot card track Review, and they must move whichever column
    // the user is standing on — approving from the Scheduled tab still empties the review queue.
    _setDetailRqTabBadge(review);
    window._setPendingReviewCount?.(review);
    window._updateOpSignals?.({ pendingReview: review });
}

async function _detailRqRenderBlog(statusKey) {
    const container = document.getElementById('detail-rq-groups');
    if (!container) return;
    const aid = window._currentAssistantId;
    const wanted = _RQ_BLOG_STATUS[statusKey] || [];

    _detailRqShowLoading(container);
    _detailRqSelected.clear(); // see _detailRqRenderGroups
    if (!aid) { container.innerHTML = '<p class="text-sm text-red-500 py-10 text-center">No assistant selected.</p>'; return; }

    // Fetched BEFORE the "no such state" bail-out: the counts on the other columns are still true
    // and still need repainting even when the open column can never hold a blog post.
    let all = [];
    const seq = ++_detailRqRenderSeq; // only the newest load may paint (see _detailRqRenderGroups)
    try {
        all = await _fetchBlogPosts(aid);
        if (seq !== _detailRqRenderSeq) return;
    } catch { if (seq === _detailRqRenderSeq) _detailRqRenderError(container, statusKey); return; }

    _detailRqPaintBlogCounts(all);

    if (!wanted.length) { container.innerHTML = '<p class="text-sm text-gray-500 py-10 text-center">Blog posts don’t have this state.</p>'; return; }
    const posts = all.filter((p) => wanted.includes(p.status));

    container.innerHTML = posts.length
        ? _detailRqBulkBar(statusKey, 'posts') + `<div class="divide-y divide-gray-100">${posts.map((p) => _detailRqBlogCard(p, statusKey)).join('')}</div>`
        : (statusKey === 'review'
            ? `<div class="py-10 text-center">
                 <p class="text-sm text-gray-500">No blog drafts waiting for you. Nothing publishes until you approve it.</p>
                 <button type="button" onclick="window.openBlogStudio && window.openBlogStudio({ assistantId: window._currentAssistantId })" class="btn-primary min-h-[44px] sm:min-h-0 mt-3 px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer">New blog post</button>
               </div>`
            : '<p class="text-sm text-gray-500 py-10 text-center">Nothing here yet.</p>');
}

// Open in Blog Studio / schedule / unschedule a blog draft from the Review Queue.
window._detailRqBlogAct = async function (btn, action) {
    const card = btn.closest('[data-rq-blog]');
    if (!card) return;
    const id = Number(card.getAttribute('data-rq-blog'));
    const errEl = card.querySelector('.rq-rec-err');
    const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); } };
    if (errEl) errEl.classList.add('hidden');

    // intent:'review' — Blog Studio puts its decision bar up if the post is still undecided.
    if (action === 'open') { window.openBlogStudio?.({ assistantId: window._currentAssistantId, postId: id, intent: 'review' }); return; }
    if (action === 'showSchedule') { card.querySelector('.rq-sched-row')?.classList.remove('hidden'); return; }
    // Every other action changes the post: the next read must be a fresh one.
    _forgetBlogPosts();

    // Archive — blog-posts.ts DELETE sets status='archived' (org-scoped; published posts blocked).
    // The action key stays 'delete' because the endpoint verb does; the WORDING must not, or it
    // tells the user their draft is unrecoverable when it is one tab away.
    if (action === 'delete') {
        if (!(await window.confirmModal('Nothing is learned from it and no replacement is written — to steer the next one, reject it in Blog Studio instead. You can find it again under Archived.', {
            title: 'Remove this blog draft?', confirmLabel: 'Yes, remove it', cancelLabel: 'Keep it',
        }))) return;
        const buttons = card.querySelectorAll('button');
        buttons.forEach((b) => { b.disabled = true; });
        try {
            const res = await fetch(`/.netlify/functions/blog-posts?id=${id}`, { method: 'DELETE' });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Delete failed.');
            window.showToast?.('Blog draft removed. It’s under Archived.');
            _detailRqRenderGroups(_detailRqCurrentStatus);
            const calHost = document.getElementById('assistant-calendar-host');
            if (calHost) calHost.dataset.ready = '';
        } catch (e) {
            buttons.forEach((b) => { b.disabled = false; });
            showErr(e.message || 'Something went wrong.');
        }
        return;
    }

    // Re-push to the connected blogs. Idempotent server-side: each destination is updated through
    // its stored externalId rather than posted again, so pressing this twice cannot duplicate a
    // syndicated copy. Reports what happened per destination rather than a bare "done" — the whole
    // reason this button exists is that silence about syndication was indistinguishable from success.
    if (action === 'repush') {
        const buttons = card.querySelectorAll('button');
        buttons.forEach((b) => { b.disabled = true; });
        try {
            const res = await fetch('/.netlify/functions/publish-blog-destinations', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ postId: id }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || 'Could not send this post.');
            const sent = body.syndication || [];
            const failed = sent.filter((d) => d.status === 'error' || d.status === 'not_connected');
            if (failed.length) {
                showErr(failed.map((d) => `${d.label}: ${d.error || 'not connected'}`).join('; '));
            } else if (!sent.length) {
                // The case that started all this: nothing connected, so nothing happened, and the
                // old code path said nothing at all.
                showErr('No other platforms are connected — add one in Assistant Settings ▸ Connections first.');
            } else {
                window.showToast?.(`Sent to ${sent.map((d) => d.label).join(', ')}.`);
            }
        } catch (e) {
            showErr(e.message || 'Something went wrong.');
        }
        buttons.forEach((b) => { b.disabled = false; });
        return;
    }

    // Unpublish — takes the post off the org's own site and back to draft. Syndicated copies can't
    // be retracted (no adapter unpublish), so say so up front and name the ones that stay live.
    if (action === 'unpublish') {
        if (!(await window.confirmModal(
            'It goes back to a draft — the URL and its content are kept, so you can publish it again later.'
            + '<br><br>Copies on other platforms stay live.',
            { title: 'Take this post off your site?', confirmLabel: 'Yes, unpublish', cancelLabel: 'Leave it live' },
        ))) return;
        const buttons = card.querySelectorAll('button');
        buttons.forEach((b) => { b.disabled = true; });
        try {
            const res = await fetch('/.netlify/functions/unpublish-blog', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || 'Unpublish failed.');
            const live = (body.stillLive || []).map((d) => d.target);
            window.showToast?.(live.length
                ? `Off your site — back to draft. Still live on ${live.join(', ')} — remove there separately.`
                : 'Off your site — back to draft.');
            _detailRqRenderGroups(_detailRqCurrentStatus);
            const calHost = document.getElementById('assistant-calendar-host');
            if (calHost) calHost.dataset.ready = '';
        } catch (e) {
            buttons.forEach((b) => { b.disabled = false; });
            showErr(e.message || 'Something went wrong.');
        }
        return;
    }

    let payload;
    if (action === 'unschedule') payload = { id, action: 'unschedule' };
    else if (action === 'approveSchedule') payload = { id, action: 'approve' };  // auto-picks the next cadence slot
    else if (action === 'schedule') {
        const val = card.querySelector('.rq-sched-input')?.value;
        if (!val) { showErr('Pick a date and time first.'); return; }
        payload = { id, publishDate: new Date(val).toISOString() };
    } else { return; }

    const buttons = card.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try {
        const res = await fetch('/.netlify/functions/schedule-blog', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Update failed.');
        window.showToast?.(action === 'unschedule' ? 'Unscheduled.'
            : action === 'approveSchedule' ? 'Approved & scheduled — it’s on the Calendar now.'
            : 'Scheduled — it’s on the Calendar now.');
        _detailRqRenderGroups(_detailRqCurrentStatus);
        const calHost = document.getElementById('assistant-calendar-host');
        if (calHost) calHost.dataset.ready = '';
    } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        showErr(e.message || 'Something went wrong.');
    }
};

window._detailRqToggleGroup = function(key) {
    const wasOpen = _detailRqGroupOpen[key] !== false;
    _detailRqGroupOpen[key] = !wasOpen;
    const body = document.querySelector('.detail-rq-group-body-' + key);
    const chev = document.querySelector('.detail-rq-group-chevron-' + key);
    if (body) body.classList.toggle('hidden', wasOpen);
    if (chev) chev.classList.toggle('rotate-90', !wasOpen);
};

// ── Right-hand persona / config slide-over (Epic 1) ───────────────────────────
// The drawer has a "home" panel (#tab-profile-home: onboarding answers + Operating
// File card index) and one panel per section (#tab-problem, #tab-operation, …).
// _openProfileDrawer lands on home; clicking a card calls _openBriefDrawer(section),
// which swaps panels in place and reveals a back arrow. It is reached from the header
// "Assistant Settings" button — there is no longer a setup tab in the main nav.

// Show exactly one drawer panel by element id (CSS hides all .detail-tab-content
// unless they carry .active-drawer-tab while the drawer is open).
function _briefShowPanel(panelId) {
    document.querySelectorAll('.detail-tab-content').forEach(c => c.classList.remove('active-drawer-tab'));
    const panel = document.getElementById(panelId);
    if (panel) panel.classList.add('active-drawer-tab');
    _syncRightMenuActive(panelId);
}

// ── Right-hand profile menu (compactHeader roles) ─────────────────────────────
// The Assistant Settings' sections as a side menu that mirrors the left one: icons when closed (the
// default), labels when open, remembered per browser. Built from the drawer's own Operating File
// cards so a role's renamed sections ("How I write", "When and how I work") read the same here.
const _RM_ICONS = {
    'profile-home': 'M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z',
    problem: 'M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z',
    operation: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
    strategy: 'M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z',
    brand: 'M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01',
    platforms: 'M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1',
    rules: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
    guardrails: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z',
    notifications: 'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',    mentorsees: 'M15 12a3 3 0 11-6 0 3 3 0 016 0zM2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z',
};
// The settings sections dock beside the right-hand menu when that menu is on screen (compact header, md+).
function _settingsDocked() {
    const menu = document.getElementById('detail-right-menu');
    return !!(menu && document.querySelector('.detail-v2') && getComputedStyle(menu).display !== 'none');
}
function _syncRightMenuActive(panelId) {
    document.querySelectorAll('#rm-items .rm-item').forEach((b) => {
        b.classList.toggle('is-active', !!panelId && `tab-${b.dataset.rmTab}` === panelId);
    });
}
function _applyRightMenuOpen(open) {
    const menu = document.getElementById('detail-right-menu');
    const btn = document.getElementById('rm-toggle');
    if (!menu) return;
    menu.classList.toggle('is-open', open);
    if (btn) {
        const label = open ? 'Collapse settings menu' : 'Expand settings menu';
        btn.setAttribute('aria-expanded', String(open));
        btn.setAttribute('aria-label', label);
        btn.dataset.tip = label;
        document.getElementById('rm-toggle-chevron')?.setAttribute('d', open ? 'M7 10l2 2-2 2' : 'M9 10l-2 2 2 2');
    }
    menu.querySelectorAll('.rm-item').forEach((b) => {
        if (open) delete b.dataset.tip; else b.dataset.tip = b.querySelector('.nav-label')?.textContent.trim() || '';
    });
}
function _renderRightMenu() {
    const menu = document.getElementById('detail-right-menu');
    const list = document.getElementById('rm-items');
    if (!menu || !list) return;
    const icon = (k) => `<svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${_RM_ICONS[k] || _RM_ICONS['profile-home']}"/></svg>`;
    const items = [{ tab: 'profile-home', label: 'Overview' }];
    document.querySelectorAll('#tab-profile-home .detail-tab-btn[data-tab]').forEach((card) => {
        if (card.classList.contains('hidden') || card.style.display === 'none') return;
        const label = card.querySelector('p')?.textContent.trim();
        if (label) items.push({ tab: card.dataset.tab, label });
    });
    list.innerHTML = items.map((it) => `
        <button type="button" class="rm-item" data-rm-tab="${it.tab}">${icon(it.tab)}<span class="nav-label">${_escapeHtml(it.label)}</span></button>`).join('');
    list.onclick = (e) => {
        const b = e.target.closest('.rm-item');
        if (!b) return;
        if (b.dataset.rmTab === 'profile-home') window._openProfileDrawer();
        else window._openBriefDrawer(b.dataset.rmTab);
    };
    // Warm a section's data while the pointer is on its item (or a key lands on it), so it is in the
    // shared cache by the click: these are the sections that read on open. Same URLs as their loaders.
    const aid = window._currentAssistantId;
    const warm = (e) => {
        const tab = e.target.closest?.('.rm-item')?.dataset.rmTab;
        const url = tab === 'notifications' ? `/.netlify/functions/notification-preferences?assistantId=${aid}`
            : tab === 'rules' ? `/.netlify/functions/content-rules?assistantId=${aid}`
            : tab === 'platforms' ? `/api/integrations/scenarios?assistantId=${encodeURIComponent(aid)}`
            : null;
        if (url && aid) _cachedGet(url).catch(() => {});
    };
    list.onpointerover = warm;
    list.onfocusin = warm;
    // Chat: the same as the header's Chat button, which this menu replaces (md and up).
    const chat = document.getElementById('rm-chat');
    // On a tab with a chat panel it brings that up (its Chat with … button is gone); elsewhere the pop-up.
    if (chat) chat.onclick = () => document.getElementById('btn-detail-chat')?.click();
    const btn = document.getElementById('rm-toggle');
    if (btn) btn.onclick = () => {
        const open = !menu.classList.contains('is-open');
        _applyRightMenuOpen(open);
        try { localStorage.setItem('bms.rightMenuOpen', open ? '1' : '0'); } catch (e) {}
        // Pages that measure their width re-measure on resize (same as the left menu's toggle).
        setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
    };
    let open = false;
    try { open = localStorage.getItem('bms.rightMenuOpen') === '1'; } catch (e) {}
    _applyRightMenuOpen(open);
}

// compactHeader (registry): hero at just under half width with the "Needs you" strip beside it, the
// header's Chat / Assistant Settings buttons gone (CSS), and the profile as the right-hand menu.
// ON for every role since 2026-11-06 (owner, after the Brand Designer pilot); a role can still opt
// out with `compactHeader: false`.
// The view is re-injected on every load, so nothing here needs undoing for the next assistant.
function _applyCompactHeader(cfg) {
    const root = document.getElementById('assistant-detail-content');
    if (!root) return;
    const on = !!cfg && cfg.compactHeader !== false;
    root.classList.toggle('detail-v2', on);
    if (!on) return;
    const row = document.getElementById('detail-top-row');
    const strip = document.getElementById('detail-needs-you');
    if (row && strip && strip.parentNode !== row) row.appendChild(strip);
    // The button goes under the list (heading, what happens next, the briefs, then the one action).
    const go = document.getElementById('needs-you-go');
    if (strip && go && go.parentNode !== strip) strip.appendChild(go);
}

// Run the open animation/backdrop/scroll-lock. Idempotent: safe to call when the
// drawer is already open (so cards can swap panels without re-triggering anything odd).
function _briefOpenChrome() {
    const drawer = document.getElementById('brief-drawer');
    const backdrop = document.getElementById('brief-drawer-backdrop');
    if (!drawer) return;
    // Remember what opened it — only on the closed→open edge, so moving between panels inside the
    // drawer doesn't overwrite the header button with a card inside the drawer.
    if (!document.body.classList.contains('brief-drawer-open')) {
        const opener = document.activeElement;
        window._briefDrawerOpener = opener && !drawer.contains(opener) ? opener : null;
    }
    drawer.inert = false;
    // Compact header (md and up): the section docks beside the right-hand menu as part of it — no
    // backdrop, the page stays usable and moves over (CSS in assistant-detail.html), and the menu
    // drops to icons while a section is open so the two fit. Below md it is the old pop-over.
    const docked = _settingsDocked();
    drawer.setAttribute('aria-modal', docked ? 'false' : 'true');
    if (docked && !document.body.classList.contains('brief-drawer-open')) {
        const menu = document.getElementById('detail-right-menu');
        window._rmWasOpen = !!menu?.classList.contains('is-open');
        if (window._rmWasOpen) _applyRightMenuOpen(false);
    }
    document.body.classList.add('brief-drawer-open');
    if (backdrop && !docked) { backdrop.style.display = 'block'; setTimeout(() => backdrop.style.opacity = '1', 10); }
    drawer.style.transform = 'translateX(0)';
    // Scoped: the drawer markup lives in assistant-detail.html, i.e. *inside* the swappable
    // view, so navigating away destroys it without running _closeBriefDrawer. The scoped flag
    // lets loadView drop this lock on teardown instead of stranding it. Docked, the page scrolls.
    if (!docked) window.ScrollLock.lock('brief-drawer', { scoped: true });
    else setTimeout(() => window.dispatchEvent(new Event('resize')), 260);
    const body = document.getElementById('brief-drawer-body');
    if (body) body.scrollTop = 0;
    _resizeBriefAutoGrow();
    // Focus into the dialog, at its title. A caller that wants a specific field (the Autopilot
    // card's "Change how often") focuses it afterwards, which wins.
    document.getElementById('brief-drawer-title')?.focus({ preventScroll: true });
}

// Entry point from the header — opens the drawer to the profile "home" card index.
window._openProfileDrawer = function() {
    _briefShowPanel('tab-profile-home');
    const titleEl = document.getElementById('brief-drawer-title');
    if (titleEl) titleEl.textContent = window._assistantProfileTitle || 'Assistant Settings';
    const backBtn = document.getElementById('brief-drawer-back');
    if (backBtn) backBtn.hidden = true;
    _briefOpenChrome();
};

// Open (or swap to) a specific section panel, with a back arrow to the home index.
window._openBriefDrawer = function(tabKey) {
    _briefShowPanel('tab-' + tabKey);
    const titles = { mentorsees: 'What I can see', problem: 'What I do', operation: 'When and how I post', strategy: 'What I post about', brand: 'Your brand', platforms: 'Connections', rules: 'Do’s and don’ts', guardrails: 'Safety and legal', notifications: 'Notifications' };
    // The 'strategy' card is the one the role registry RENAMES: roles with hasCreativeBrief:false
    // (every non-social role) lose the marketing cards, so _applyRoleDashboard rewrites the nav
    // card's title to "How I write" (or _syncStrategyCard hides it). Reading that element back keeps
    // the drawer header saying whatever the card the user just clicked says — a static map here
    // shipped a "Creative Brief" header above a panel opened from a differently named card.
    // 'operation' is renamed the same way ("When and how I work" for a role that doesn't post).
    const cardTitle = document.getElementById(`opcard-${tabKey}-title`);
    if ((tabKey === 'strategy' || tabKey === 'operation') && cardTitle && cardTitle.textContent.trim()) titles[tabKey] = cardTitle.textContent.trim();
    const titleEl = document.getElementById('brief-drawer-title');
    if (titleEl) titleEl.textContent = titles[tabKey] || tabKey;
    const backBtn = document.getElementById('brief-drawer-back');
    if (backBtn) backBtn.hidden = false;
    if (tabKey === 'notifications') _initAssistantNotifPrefs();
    // Re-read the assistant's synced-action recipes each time the Connections tab opens, so a
    // just-connected provider or a recipe enabled in the hub reflects here without a reload.
    if (tabKey === 'platforms') window.AssistantIntegrations?.refresh();
    // Learned Directives lives alongside Assistant Rules on this panel (issue #113, moved into
    // its own Rules section in issue #125) — refresh it whenever the panel is opened, same as
    // the rules editor.
    if (tabKey === 'rules') {
        window._renderRunbookDirectives?.();
        // Lead rejections are filed in their own table, so they need their own read — the
        // content_rules fetch above will never surface them. Self-hides for non-lead roles.
        window._renderLeadRejectionEvidence?.();
    }
    _briefOpenChrome();
};

// ── Assistant Settings › Notifications panel ───────────────────────────────────
// Renders the scope:'assistant' categories of the unified notification preference
// matrix (Approvals, Assistant Tasks, Content & Publishing, Connections) for THIS
// assistant. Values come from /notification-preferences?assistantId=N — the
// workspace-wide setting overlaid with this assistant's per-user overrides.
// Toggling writes an override for this assistant only; "Reset" restores the
// workspace default. Also hosts the review-alert cadence (set-review-notif-prefs).
let _assistantNotifPrefsLoadedFor = null;
async function _initAssistantNotifPrefs() {
    const assistantId = Number(window._currentAssistantId);
    if (_assistantNotifPrefsLoadedFor === assistantId) return;
    const loadingEl = document.getElementById('assistant-notif-prefs-loading');
    const listEl = document.getElementById('assistant-notif-prefs-list');
    if (!listEl || !assistantId) return;

    const paintToggle = (btn, on) => {
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.classList.toggle('bg-emerald-500', on);
        btn.classList.toggle('bg-gray-300', !on);
        const dot = btn.querySelector('span');
        if (dot) { dot.classList.toggle('translate-x-5', on); dot.classList.toggle('translate-x-0', !on); }
    };

    const flashSaved = () => {
        const saved = document.getElementById('assistant-notif-prefs-saved');
        if (saved) { saved.classList.remove('hidden'); setTimeout(() => saved.classList.add('hidden'), 2500); }
    };

    // A category row is "custom" when either channel carries an override for this assistant.
    const paintRowState = (row, custom) => {
        const badge = row.querySelector('[data-custom-badge]');
        const reset = row.querySelector('[data-reset-cat]');
        if (badge) badge.classList.toggle('hidden', !custom);
        if (reset) reset.classList.toggle('hidden', !custom);
    };

    try {
        const res = await _cachedGet(`/.netlify/functions/notification-preferences?assistantId=${assistantId}`);
        if (!res.ok) throw new Error('Load failed');
        const { categories } = await res.json();
        // Role-aware: post/publishing alerts only apply to roles that actually publish
        // content. Non-social roles (Lead Generator, AR Clerk, Support, …) never draft or
        // publish posts, so the registry hides "Content & Publishing" for them — mirroring
        // how the Review-alert cadence card is gated in _applyDashboardRegistry.
        const registry = window.AssistantDashboardRegistry;
        const roleMods = (registry && typeof registry.get === 'function'
            ? registry.get(window._detailCurrentData && window._detailCurrentData.roleKey)
            : null)?.modules || {};
        const hiddenForRole = { content_calendar: roleMods.hasContentPublishing === false };
        const rows = (categories || [])
            .filter(c => c.scope === 'assistant' && !hiddenForRole[c.key]);

        const toggleHtml = (cat, channel, on) => `
            <label class="flex items-center gap-2">
              <span class="text-xs font-semibold text-gray-500">${({ inApp: 'In app', email: 'Email', push: 'Push' })[channel] || channel}</span>
              <button type="button" data-notif-cat="${cat.key}" data-notif-channel="${channel}"
                class="${on ? 'bg-emerald-500' : 'bg-gray-300'} relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none"
                role="switch" aria-checked="${on ? 'true' : 'false'}">
                <span aria-hidden="true" class="${on ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out"></span>
              </button>
            </label>`;

        listEl.innerHTML = rows.map(cat => {
            const custom = !!(cat.overridden && (cat.overridden.inApp || cat.overridden.email || cat.overridden.push));
            return `
            <div class="py-4 first:pt-0 last:pb-0" data-notif-row="${cat.key}">
              <div class="flex items-center gap-2 flex-wrap">
                <p class="text-sm font-semibold text-gray-900">${cat.label}</p>
                <span data-custom-badge class="${custom ? '' : 'hidden '}text-[10px] font-bold bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full border border-amber-200">Custom for this assistant</span>
              </div>
              <p class="text-xs text-gray-500 mt-0.5 leading-snug">${cat.description}</p>
              <div class="flex items-center gap-6 mt-2">
                ${toggleHtml(cat, 'inApp', !!cat.inApp.value)}
                ${toggleHtml(cat, 'email', !!cat.email.value)}
                ${toggleHtml(cat, 'push', !!(cat.push && cat.push.value))}
                <button type="button" data-reset-cat="${cat.key}"
                  class="${custom ? '' : 'hidden '}link text-xs font-semibold">Reset to workspace default</button>
              </div>
            </div>`;
        }).join('');

        if (loadingEl) loadingEl.classList.add('hidden');
        listEl.classList.remove('hidden');
        _assistantNotifPrefsLoadedFor = assistantId;

        if (!listEl.dataset.wired) {
            listEl.dataset.wired = '1';
            listEl.addEventListener('click', async (e) => {
                // Reset a category → clear both channel overrides, reload effective values.
                const resetBtn = e.target.closest('button[data-reset-cat]');
                if (resetBtn) {
                    const key = resetBtn.getAttribute('data-reset-cat');
                    try {
                        await Promise.all(['inApp', 'email', 'push'].map(channel =>
                            fetch('/.netlify/functions/notification-preferences', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ assistantId: Number(window._currentAssistantId), key, channel, value: null }),
                            })));
                        _assistantNotifPrefsLoadedFor = null;
                        await _initAssistantNotifPrefs();
                        flashSaved();
                    } catch { /* leave panel as-is */ }
                    return;
                }

                const btn = e.target.closest('button[data-notif-channel]');
                if (!btn) return;
                const current = btn.getAttribute('aria-checked') === 'true';
                const next = !current;
                paintToggle(btn, next); // optimistic
                try {
                    const r = await fetch('/.netlify/functions/notification-preferences', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ assistantId: Number(window._currentAssistantId), key: btn.dataset.notifCat, channel: btn.dataset.notifChannel, value: next }),
                    });
                    if (!r.ok) { paintToggle(btn, current); return; }
                    paintRowState(btn.closest('[data-notif-row]'), true);
                    flashSaved();
                } catch { paintToggle(btn, current); }
            });
        }
    } catch {
        if (loadingEl) loadingEl.textContent = 'Could not load preferences. Please refresh.';
    }

    _initReviewCadence();
    _initTrendAngles();
}

// Timely angles from search trends (docs/google-trends-plan.md Phase 3): never / occasionally / often,
// stored in ai_assistants.configuration.trendAngleFrequency, saved via PATCH set-trend-angles — the same
// endpoint as the chat's settings card. Social Media and Email Marketing only.
function _initTrendAngles() {
    const card = document.getElementById('module-trend-angles');
    const wrap = document.getElementById('trend-angle-options');
    if (!card || !wrap) return;
    const roles = ['social_media_manager', 'newsletter_editor'];
    card.classList.toggle('hidden', !roles.includes(window._assistantRoleType || ''));
    const current = window._trendAngleFrequency || 'occasionally';
    wrap.querySelectorAll('input[name="trend-angle"]').forEach(radio => {
        radio.checked = radio.value === current;
        if (radio.dataset.wired) return;
        radio.dataset.wired = '1';
        radio.addEventListener('change', async () => {
            if (!radio.checked) return;
            const previous = window._trendAngleFrequency || 'occasionally';
            const statusEl = document.getElementById('trend-angle-status');
            const show = (text, ok) => {
                if (!statusEl) return;
                statusEl.textContent = text;
                statusEl.classList.remove('hidden', ok ? 'text-red-600' : 'text-emerald-600');
                statusEl.classList.add(ok ? 'text-emerald-600' : 'text-red-600');
                if (ok) setTimeout(() => statusEl.classList.add('hidden'), 2500);
            };
            try {
                const r = await fetch('/.netlify/functions/set-trend-angles', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ assistantId: Number(window._currentAssistantId), frequency: radio.value }),
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(d.error || 'save failed');
                window._trendAngleFrequency = radio.value;
                show('✓ Saved', true);
            } catch (err) {
                wrap.querySelectorAll('input[name="trend-angle"]').forEach(rb => { rb.checked = rb.value === previous; });
                show(err && err.message && err.message !== 'save failed' ? err.message : 'Could not save — please try again.', false);
            }
        });
    });
}

// Review-alert cadence for this assistant (aiAssistants.reviewNotifPreference):
// how urgently to alert when drafted posts are waiting for approval. Read from
// get-assistant-context (stashed on window by initAssistantDetail), saved via
// PATCH set-review-notif-prefs.
function _initReviewCadence() {
    const wrap = document.getElementById('review-cadence-options');
    if (!wrap) return;
    const current = window._reviewNotifPreference || 'immediate';

    wrap.querySelectorAll('input[name="review-cadence"]').forEach(radio => {
        radio.checked = radio.value === current;
        if (radio.dataset.wired) return;
        radio.dataset.wired = '1';
        radio.addEventListener('change', async () => {
            if (!radio.checked) return;
            const previous = window._reviewNotifPreference || 'immediate';
            const statusEl = document.getElementById('review-cadence-status');
            try {
                const r = await fetch('/.netlify/functions/set-review-notif-prefs', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ assistantId: Number(window._currentAssistantId), reviewNotifPreference: radio.value }),
                });
                if (!r.ok) throw new Error('save failed');
                window._reviewNotifPreference = radio.value;
                if (statusEl) {
                    statusEl.textContent = '✓ Cadence saved';
                    statusEl.classList.remove('hidden', 'text-red-600');
                    statusEl.classList.add('text-emerald-600');
                    setTimeout(() => statusEl.classList.add('hidden'), 2500);
                }
            } catch {
                // Snap back to the last saved value
                wrap.querySelectorAll('input[name="review-cadence"]').forEach(rb => { rb.checked = rb.value === previous; });
                if (statusEl) {
                    statusEl.textContent = 'Could not save — please try again.';
                    statusEl.classList.remove('hidden', 'text-emerald-600');
                    statusEl.classList.add('text-red-600');
                }
            }
        });
    });
}

window._closeBriefDrawer = function() {
    window._flushAssistantDetailSave?.();
    const drawer = document.getElementById('brief-drawer');
    const backdrop = document.getElementById('brief-drawer-backdrop');
    if (drawer) drawer.style.transform = 'translateX(100%)';
    _syncRightMenuActive(null);
    if (_settingsDocked()) {
        if (window._rmWasOpen) _applyRightMenuOpen(true);
        window._rmWasOpen = false;
        setTimeout(() => window.dispatchEvent(new Event('resize')), 260);
    }
    if (backdrop) { backdrop.style.opacity = '0'; setTimeout(() => { backdrop.style.display = 'none'; }, 250); }
    document.body.classList.remove('brief-drawer-open');
    window.ScrollLock.release('brief-drawer');
    if (drawer) drawer.inert = true;
    // Back to whatever opened it, or the header's profile button when that has gone.
    const opener = window._briefDrawerOpener;
    window._briefDrawerOpener = null;
    const target = opener && document.contains(opener) ? opener : document.getElementById('btn-assistant-profile');
    target?.focus({ preventScroll: true });
};

// ── Operational status pill (Epic 1 AC1.1.2) ──────────────────────────────────
// The header pill keeps the lifecycle vocabulary for every non-active state
// (Setup in Progress / Paused / Archived …). For an actively *working* assistant it
// refines into an operational sub-state from live signals: a mid-flight job →
// "Executing Task"; else drafts awaiting the user → "Needs you"; else
// "Idle". Signals are cached so the pill re-renders as activity/review data lands.
// Badge resolution itself lives in window._resolveAssistantBadge, shared with the
// "My Assistants" list card so the two views can't disagree on an assistant's status.
window._detailOpSignals = { activeJobCount: 0, pendingReview: 0 };

window._renderStatusPill = function(data) {
    data = data || window._detailCurrentData;
    const statusEl = document.getElementById('detail-status');
    if (!statusEl || !data) return;
    const toggleBtn = document.getElementById('btn-toggle-status');

    // The Brand Designer's waiting work is its briefs, which reach this page through
    // _setNeedsYouCount rather than the review-queue signal — so the pill read "Idle" directly above
    // "Needs you: 2 waiting in Briefs" (SWAN-8). One count for the pill and the strip.
    const sig = window._detailOpSignals || {};
    const waiting = Math.max(Number(sig.pendingReview) || 0, Number(window._detailNeedsYouOverride) || 0);
    const p = window._resolveAssistantBadge(data, { ...sig, pendingReview: waiting });

    statusEl.className = `inline-flex items-center gap-1.5 py-1 px-2.5 rounded-md text-xs font-bold border ${p.cls}`;
    statusEl.innerHTML = `<span class="w-2 h-2 rounded-full ${p.dot}"></span> ${p.label}`;
    if (toggleBtn) toggleBtn.textContent = p.toggle;
};

// Update one or more operational signals and re-render the pill in place.
window._updateOpSignals = function(patch) {
    window._detailOpSignals = { ...window._detailOpSignals, ...patch };
    window._renderStatusPill();
    window._renderNeedsYou?.();
};

// ── "Needs you" strip (#detail-needs-you) ─────────────────────────────────────
// One rule for every assistant: the landing tab starts with what is waiting on the owner and what
// happens next. The COUNT is the one the tab badge shows — the pending-review signal every queue
// loader already feeds (_updateOpSignals), or, for the Brand Designer, its Briefs badge
// (_setNeedsYouCount). The NEXT line is set by whichever module knows it (_setNextUp): the
// Autopilot card, the Searches tab, the Campaigns tab, the Briefs tab. Reset per assistant load in
// _applyDashboardRegistry.
window._setNeedsYouCount = function(n) {
    window._detailNeedsYouOverride = Number(n) || 0;
    window._renderStatusPill?.();
    window._renderNeedsYou();
};
// What is waiting, by name, for the compact header's Needs-you card: [{ id, label, sub, open? }]. `open`, when
// given, is what clicking the item does; with none, the card shows the count and the button alone.
window._setNeedsYouItems = function(items) {
    window._detailNeedsYouItems = Array.isArray(items) ? items : [];
    window._renderNeedsYou();
};
window._setNextUp = function(text) {
    window._detailNextUp = text ? String(text) : null;
    window._renderNeedsYou();
};
// ── What pops up when an assistant's page opens (owner, 2026-10-27) ───────────
// assistant-bubbles.js + assistant-nudges.ts. Waits a moment so the queue loaders have fed the
// pending-review count, then says only what is true right now: work waiting for you, or being
// paused. The server adds the Business Mentor's suggestions about this assistant and copies every
// nudge to Team Chat (once a day). Nothing is said for an archived assistant.
function _scheduleAssistantNudges(data) {
    if (!window.AssistantBubbles || !data || data.lifecycleStatus === 'archived') return;
    const id = Number(data.id);
    setTimeout(async () => {
        if (Number(window._currentAssistantId) !== id) return;     // the user has moved on
        // Wait for this assistant's own waiting count — the pop-up used to quote a stale total.
        const ready = window._detailRqBadgeReady;
        if (ready && ready.assistantId === id) {
            await Promise.race([ready.done, new Promise((r) => setTimeout(r, 8000))]).catch(() => {});
            if (Number(window._currentAssistantId) !== id) return;
        }
        const items = [];
        // Leads board on: its own "waiting on you" count, and it opens Leads.
        // Only what waits for an APPROVAL or an answer: the message says "nothing goes out until you approve it".
        const boardN = window.AssistantLeadBoard?.isOn?.() ? window.AssistantLeadBoard.waitingCount() : null;
        const onBoard = boardN !== null && boardN !== undefined;
        const n = onBoard ? boardN : (window._detailOpSignals?.pendingReview || 0);
        const where = onBoard ? 'Leads' : ((window._detailReviewQueue || {}).label || 'Review');
        if (n > 0) {
            items.push({ key: 'review-waiting', tab: onBoard ? 'leadboard' : 'review-queue', label: `Open ${where}`,
                text: `${n} ${n === 1 ? 'thing is' : 'things are'} waiting for you in ${where}. Nothing goes out until you approve it.` });
        }
        if (data.lifecycleStatus === 'paused') {
            items.push({ key: 'paused', text: 'I’m paused, so I’m not doing anything until you start me again.' });
        }
        window.AssistantBubbles.pageNudges({ assistantId: id, name: data.name || 'Your assistant', items });
    }, 2500);
}

window._renderNeedsYou = function() {
    const strip = document.getElementById('detail-needs-you');
    if (!strip) return;
    const source = window._detailNeedsYouSource;   // 'review' | 'briefs' | null
    const landing = window._detailDefaultMainTab || 'datahub';
    const onLanding = document.querySelector('.main-tab-btn.active-tab')?.dataset.maintab === landing;
    // In the compact header the strip sits beside the hero, above every tab, so it stays on all tabs.
    const inHeader = strip.parentNode?.id === 'detail-top-row';
    if (!source || (!onLanding && !inHeader)) { strip.classList.add('hidden'); return; }

    const reviewN = window._detailOpSignals?.pendingReview || 0;
    const reviewLabel = (window._detailReviewQueue || {}).label || 'Review';
    // 'videos': storyboards waiting for "Make the video" (assistant-videos.js) + finished videos to approve.
    const boards = source === 'videos' ? (window._detailNeedsYouOverride || 0) : 0;
    const own = source === 'module' ? window._detailNeedsYouModule : null;
    const n = source === 'briefs' || own ? (window._detailNeedsYouOverride || 0) : source === 'videos' ? boards + reviewN : reviewN;
    // A module role names what is actually waiting (Website: "Bookings", "Enquiries and Orders"), not
    // a fixed tab — a booking waiting used to read "waiting in Enquiries" (2026-11-11).
    const ownItems = own ? (window._detailNeedsYouItems || []).filter((x) => x && x.label && x.count) : [];
    const ownWhere = ownItems.length ? ownItems.map((x) => x.label).reduce((acc, l, i, all) => acc + (i === 0 ? l : i === all.length - 1 ? ` and ${l}` : `, ${l}`), '') : null;
    const where = own ? (ownWhere || own.where) : source === 'briefs' ? 'Briefs'
        : source === 'videos' ? (boards && reviewN ? `Videos and ${reviewLabel}` : boards ? 'Videos' : reviewLabel)
        : reviewLabel;
    const targetTab = own ? (ownItems.length === 1 && ownItems[0].tab ? ownItems[0].tab : own.tab) : source === 'briefs' ? 'briefs' : (source === 'videos' && boards) ? 'videos' : 'review-queue';
    const text = document.getElementById('needs-you-text');
    const go = document.getElementById('needs-you-go');
    const next = document.getElementById('next-up-text');

    strip.className = `mb-4 rounded-xl border px-4 py-3 ${n ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white'}`;
    if (text) {
        text.className = `text-sm font-bold mr-auto ${n ? 'text-amber-900' : 'text-gray-700'}`;
        // A module can say it in its own words (the Leads board: "2 emails to approve and 1 lead that
        // needs fixing"); otherwise the generic count + where.
        const summary = own && window._detailNeedsYouSummary;
        text.textContent = n ? (summary ? `Needs you: ${summary}` : `Needs you: ${n} waiting in ${where}`) : 'Nothing needs you right now.';
    }
    // A button only when the waiting things are on ANOTHER tab — on the landing tab they are below.
    // In the compact header the button is always there while something waits (a primary one), since
    // the card is the page's call to action; on the landing tab strip, only when the work is elsewhere.
    const showGo = n > 0 && (inHeader || targetTab !== landing);
    const openTarget = (id, tab) => {
        // An item can open itself (the Mystery Shopper: its card in To review, on its page).
        const item = id != null ? (window._detailNeedsYouItems || []).find((x) => x && String(x.id) === String(id)) : null;
        if (item && typeof item.open === 'function') { item.open(); return; }
        // An item of a 'module' role can say which tab it is on (Website: Enquiries, Orders, Bookings).
        if (own) { window._activateMainTab(tab || targetTab); return; }
        if (source === 'briefs' && window.AssistantBriefs?.openReview) { window.AssistantBriefs.openReview(id); return; }
        // A post named in the compact header opens straight into its review, as its card does.
        const rqKind = (window._detailReviewQueue || {});
        if (id && targetTab === 'review-queue' && rqKind.kind === 'posts' && !rqKind.source && typeof window.openPostReview === 'function') {
            window.openPostReview(Number(id)); return;
        }
        const alreadyOpen = document.querySelector('.main-tab-btn.active-tab')?.dataset.maintab === targetTab;
        window._activateMainTab(targetTab);
        if (targetTab === 'review-queue') window.detailRqOpenStatus?.('review');
        // Nothing named, and the work is on the tab already open (the Blog Writer lands on Blogs): switching
        // to it changed nothing on screen, so "Open Blogs →" went nowhere (#47). Bring the list into view.
        if (!id && alreadyOpen) document.getElementById(`maintab-${targetTab}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        // Anything else named: scroll to its card once the column has painted, and mark it briefly.
        if (id && (targetTab === 'review-queue' || targetTab === 'videos')) {
            const attrs = targetTab === 'videos' ? ['data-video'] : ['data-rq-record', 'data-rq-blog', 'data-rq-newsletter', 'data-post-id'];
            const sel = attrs.map((a) => `[${a}="${CSS.escape(String(id))}"]`).join(',');
            const scope = targetTab === 'videos' ? '#videos-host' : '#detail-rq-groups';
            let tries = 0;
            const find = () => {
                let el = document.querySelector(`${scope} :is(${sel})`);
                if (el) {
                    // A video starts closed: open the one named, on its repainted card.
                    const shut = el.querySelector('[data-vid-act="fold"][aria-expanded="false"]');
                    if (shut) { shut.click(); el = document.querySelector(`${scope} :is(${sel})`) || el; }
                    window.Fold?.reveal(el);
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    el.classList.add('ny-flash');
                    setTimeout(() => el.classList.remove('ny-flash'), 1800);
                } else if (++tries < 20) setTimeout(find, 150);
            };
            setTimeout(find, 150);
        }
    };
    if (go) {
        go.classList.toggle('hidden', !showGo);
        go.style.display = showGo ? '' : 'none';
        go.className = `${showGo ? '' : 'hidden '}${inHeader ? 'btn-primary px-4 py-2 text-sm' : 'btn-secondary px-3 py-1.5 border text-xs'} min-h-[44px] sm:min-h-0 font-bold rounded-lg transition`;
        // One post waiting: open THAT post (#100). "Open Posts →" only went to the Posts list, which is
        // already on screen beside this card, so the click looked dead and never reached the post.
        const rq = window._detailReviewQueue || {};
        const named = window._detailNeedsYouItems || [];
        const onePost = n === 1 && named.length === 1 && named[0].id != null && source === 'review'
            && targetTab === 'review-queue' && rq.kind === 'posts' && !rq.source ? named[0] : null;
        go.textContent = onePost ? `Open the post${inHeader ? ' →' : ''}`
            : inHeader && source === 'briefs' ? `Review ${n} brief${n === 1 ? '' : 's'} →`
            // A module that wrote its own sentence opens its own tab by name ("Open Leads →").
            : own && window._detailNeedsYouSummary ? `Open ${own.where}${inHeader ? ' →' : ''}`
            : `Open ${where}${inHeader ? ' →' : ''}`;
        go.onclick = () => openTarget(onePost ? onePost.id : null);
    }
    const list = document.getElementById('needs-you-list');
    if (list) {
        const items = inHeader && n > 0 ? (window._detailNeedsYouItems || []) : [];
        const shownCount = items.reduce((sum, it) => sum + (Number(it.count) || 1), 0);
        list.classList.toggle('hidden', !items.length);
        list.innerHTML = items.map((it) => `
            <li><button type="button" class="ny-item" data-ny-id="${_escapeHtml(String(it.id))}"${it.tab ? ` data-ny-tab="${_escapeHtml(it.tab)}"` : ''}>
              <span class="ny-title">${_escapeHtml(it.label)}</span><span class="ny-sub">${_escapeHtml(it.sub || '')}</span>
            </button></li>`).join('')
            // An item can stand for several ("Enquiries, 2 new").
            + (n > shownCount && items.length ? `<li class="ny-more">and ${n - shownCount} more</li>` : '');
        list.onclick = (e) => {
            const b = e.target.closest('.ny-item');
            if (b) openTarget(b.dataset.nyId, b.dataset.nyTab);
        };
    }
    if (next) {
        const line = window._detailNextUp;
        next.classList.toggle('hidden', !line);
        next.textContent = line ? `What happens next: ${line}` : '';
    }
};

// Fan the pending-review count out to the surfaces that display it. Called on load and after
// every approval/rejection, from each of the queue loaders (posts / records / grouped), so those
// callers never repeat the plumbing or pay for a second fetch.
//
// Was _setReviewPendingBadge: it drove the amber pill on the action bar's "Review Pending Items"
// button, and kept the Autopilot card in step as a side errand. That button is gone — it only ever
// activated the Review tab that sits directly above it — and the side errand was the real work all
// along, so the name now says so.
window._setPendingReviewCount = function(count) {
    // The Overview Autopilot card's "waiting for your review" number.
    _syncAutopilotPending(count);
};

// ── Autopilot status card (Overview) ──────────────────────────────────────────
// Makes the always-on scheduled-drafting engine visible: draft-horizon-fill (daily cron) computes
// the posting slots inside the draft horizon and enqueues a generation job per uncovered one;
// process-content-jobs turns each into a dated draft in the Review Queue. This card reads the same
// onboarding_context the engine reads (posting_frequency/days/times/timezone) plus draftHorizonDays,
// so what the user sees here is exactly what the cron will act on.
const _AUTOPILOT_DAY_LABEL = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
// Display wording only — never a source of truth about whether autopilot runs. Anything not in
// here is described by its RATE ("4× a week"), not by echoing what the user typed: echoing it is
// how a cadence the engine cannot parse came to look like a working schedule.
const _AUTOPILOT_FREQ_PHRASE = {
    'daily': 'every day',
    '5 times a week': '5 times a week',
    '3 times a week': '3 times a week',
    '2 times a week': '2 times a week',
    'weekly': 'once a week',
    'monthly': 'once a month',
};

// Derive a plain-language schedule summary from onboarding_context, mirroring resolvePostingSchedule's
// defaults (3×/week, weekdays, 09:00, London) so the card matches what the engine would do.
//
// ⚠️ `active` and `kind` come from window.PostingCadence — the generated copy of the SCHEDULER'S OWN
// parser (src/config/posting-cadence.ts). This card used to decide "on" with a private regex that
// looked for the words "on demand"/"manual"; a tenant whose posting_frequency was the sentence
// "Every Monday, Tuesday, Wednesday, and Thursday at 8 am." therefore rendered as Active while
// draft-horizon-fill read the same string as 0 posts/week and never drafted anything, for weeks.
// If you are tempted to test the frequency text here, don't — ask the shared parser.
function _autopilotSummary(ctx) {
    const rawFreq = String(ctx.posting_frequency || _POSTING_DEFAULT_FREQ).trim();
    const low = rawFreq.toLowerCase();
    // Fail SAFE if the constants bundle is missing: claim nothing rather than claim "Active".
    const reading = window.PostingCadence?.read?.(rawFreq) || { postsPerWeek: 0, kind: 'unrecognised' };
    const kind = reading.kind;
    const active = kind === 'scheduled';
    // A sub-weekly rate (fortnightly, monthly) reads as nonsense as a multiplier — "0.5× a week" —
    // and the engine publishes it as a week stride anyway (computeScheduleSlots), so say it that way.
    const phrase = _AUTOPILOT_FREQ_PHRASE[low]
        || (reading.postsPerWeek >= 1 ? `${reading.postsPerWeek}× a week`
            : reading.postsPerWeek > 0 ? `every ${Math.round(1 / reading.postsPerWeek)} weeks`
            : rawFreq);

    const eligibleDays = (Array.isArray(ctx.posting_days) && ctx.posting_days.length
        ? ctx.posting_days.map(d => String(d).toLowerCase().slice(0, 3)).filter(d => _AUTOPILOT_DAY_LABEL[d])
        : ['mon', 'tue', 'wed', 'thu', 'fri']);
    const times = (Array.isArray(ctx.posting_times) && ctx.posting_times.length ? ctx.posting_times : ['09:00'])
        .map(t => String(t).trim()).filter(Boolean);

    // ⚠️ Ticked days are ELIGIBLE days, not guaranteed ones. The cadence sets the RATE and
    // selectWeeklySlots decides which of the eligible days carry it — so "Weekly" across Mon-Fri
    // publishes once, on Wednesday. This card used to print the ticked days verbatim ("once a week
    // · weekdays"), which reads as five posts a week and is the single most misleading thing on the
    // page: a user picks five days, sees five days confirmed back, and gets one post.
    // Ask the scheduler's own function what it will do, exactly as `active` above asks its parser.
    const pattern = window.PostingCadence?.weeklyPattern?.(eligibleDays, times, rawFreq) || [];
    // Fail safe: with no constants bundle, fall back to the eligible days rather than claiming a
    // precision we don't have.
    const usedDays = pattern.length
        ? ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter(d => pattern.some(p => p.day === d))
        : eligibleDays;
    const usedTimes = pattern.length
        ? Array.from(new Set(pattern.map(p => p.time))).sort()
        : times;

    const daySet = new Set(usedDays);
    let daysLabel;
    if (daySet.size === 7) daysLabel = 'every day';
    else if (['mon', 'tue', 'wed', 'thu', 'fri'].every(d => daySet.has(d)) && !daySet.has('sat') && !daySet.has('sun')) daysLabel = 'weekdays';
    else daysLabel = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter(d => daySet.has(d)).map(d => _AUTOPILOT_DAY_LABEL[d]).join(', ') || 'weekdays';

    const timesLabel = usedTimes.join(', ');

    const tzLabel = String(ctx.posting_timezone || 'Europe/London').split('/').pop().replace(/_/g, ' ');

    // True when the user ticked more days than the cadence can use. Not an error — it is how the
    // controls are meant to work — but it must be SAID, because the gap between "I chose five days"
    // and "I get one post" is otherwise invisible until the calendar stays empty.
    const narrowed = pattern.length > 0 && usedDays.length < new Set(eligibleDays).size;

    return { active, kind, phrase, rawFreq, daysLabel, timesLabel, tzLabel, narrowed, usedDays, eligibleDays };
}

function _syncAutopilotPending(count) {
    const el = document.getElementById('autopilot-pending');
    if (el) el.textContent = String(count || 0);
}

// The Overview status row holds the Autopilot and Connections cards side by side, but each
// hides on its own signal (posting schedule / connector platforms). Go two-up only when both
// are showing, so a lone card spans the row instead of leaving half of it empty, and drop the
// row entirely when neither applies to this role.
window._syncStatusRow = function() {
    const row = document.getElementById('overview-status-row');
    if (!row) return;
    // Connections moved into the hero card — the status row now holds only the Autopilot card, so it's
    // always single-column. Hide the row inline (compiled `.hidden` doesn't beat `.grid`) when Autopilot
    // is hidden too.
    const autopilotShown = !document.getElementById('autopilot-status-card')?.classList.contains('hidden');
    row.style.display = autopilotShown ? '' : 'none';
    row.classList.remove('lg:grid-cols-2');
};

// The Posting Schedule controls drive both autopilot engines off the same context keys, so the
// Blog Writer reuses the module wholesale — but "Posting Frequency / posts per week" reads wrong
// for long-form. Retitle in place rather than forking the markup, and always restore the social
// wording so switching between two assistants in one session can't leave blog copy behind.
const _SCHEDULE_COPY = {
    blog_writer: {
        'posting-schedule-heading': 'Publishing Schedule',
        'posting-schedule-intro': 'Set how often, on which days and at what times this assistant writes — and how far ahead it should keep your Blogs tab stocked with drafts.',
        'posting-frequency-label': 'Publishing Frequency',
        'posting-frequency-hint': 'How many posts per week this assistant writes automatically. Each one is researched and drafted for you to review.',
    },
    _default: {
        'posting-schedule-heading': 'Posting Schedule',
        'posting-schedule-intro': 'Set how often, on which days and at what times this assistant publishes — and how far ahead it should keep your Review stocked with drafts.',
        'posting-frequency-label': 'Posting Frequency',
        'posting-frequency-hint': 'How many posts per week this assistant drafts automatically.',
    },
};

function _applyScheduleModuleCopy(roleKey) {
    const copy = _SCHEDULE_COPY[roleKey] || _SCHEDULE_COPY._default;
    for (const [id, text] of Object.entries(copy)) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }
}

// Blog Autopilot (blog-horizon-fill → process-blog-jobs) is the long-form twin of the social
// engine: same schedule fields, same horizon, but it drafts blog_posts rather than scheduled_posts.
// The card is shared; only the nouns and the data source differ.
function _isBlogAutopilot(data) {
    return (data || window._detailCurrentData || {}).roleKey === 'blog_writer';
}

// Email Marketing autopilot (draft-newsletter-issues) is a different engine wearing the same card:
// it reads the setup's "Drafting cadence" (posting_frequency) and "Day you usually send"
// (newsletterSendDay), writes ONE email at a time and waits until that one is dealt with. It has no
// preferred days or times, no horizon, and nothing in get-social-drafts — so the shared card told
// email owners about "posts", "7 days kept ahead" and Mon–Fri 09:00, and its button scrolled to a
// schedule card this role hides (review, 2026-10-22).
function _isEmailAutopilot(data) {
    return (data || window._detailCurrentData || {}).roleKey === 'newsletter_editor';
}

// The tiles under the card are shared; their labels are rewritten per role and reset for the rest,
// because the page is reused across assistants without a reload.
function _setAutopilotTileLabels(isEmail) {
    const labels = isEmail ? ['Written', 'Scheduled', 'Sent'] : ['Created', 'Scheduled', 'Published'];
    ['created', 'scheduled', 'published'].forEach((k, i) => {
        const el = document.getElementById(`metrics-label-${k}`);
        if (el) el.textContent = labels[i];
    });
}

function _renderEmailAutopilotCard(data) {
    const ctx = data.context || {};
    const el = id => document.getElementById(id);
    const pill = el('autopilot-pill');
    const headline = el('autopilot-headline');
    const detail = el('autopilot-detail');
    const adjustBtn = el('autopilot-adjust-btn');
    // ⚠️ Not _autopilotSummary: that falls back to the SOCIAL default (3× a week) when nothing is
    // saved, and the email cron reads a missing cadence as "on demand" — the card has to say off.
    const rawFreq = String(ctx.posting_frequency || '').trim();
    const reading = rawFreq ? (window.PostingCadence?.read?.(rawFreq) || { kind: 'unrecognised' }) : { kind: 'on_demand' };
    const phrase = _AUTOPILOT_FREQ_PHRASE[rawFreq.toLowerCase()] || rawFreq;
    const sendDay = typeof ctx.newsletterSendDay === 'string' && ctx.newsletterSendDay ? ctx.newsletterSendDay : '';
    const active = reading.kind === 'scheduled';

    el('autopilot-horizon-stat')?.classList.add('hidden');
    el('autopilot-next')?.classList.add('hidden');
    _setAutopilotTileLabels(true);

    if (active) {
        if (pill) { pill.textContent = '● Active'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700'; }
        if (headline) headline.textContent = `Writing an email ${phrase}, automatically`;
        // The cron only honours the send day at weekly-or-slower cadences (draft-newsletter-issues).
        const timing = sendDay && (reading.postsPerWeek || 0) <= 1
            ? `Each one is ready a day or two before ${sendDay}`
            : 'Each one is written as soon as the last is dealt with';
        if (detail) detail.textContent = `${timing}, and waits in your Emails tab for you to approve. It won’t write the next one while one is still waiting, and nothing is sent without you.`;
        if (adjustBtn) adjustBtn.textContent = 'Change how often';
    } else if (reading.kind === 'unrecognised') {
        if (pill) { pill.textContent = '● Not running'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800'; }
        if (headline) headline.textContent = 'Autopilot isn’t running — we couldn’t read how often to write';
        if (detail) detail.textContent = `Your drafting cadence is saved as “${rawFreq}”, which we can’t read — so no emails are being written automatically. Pick one from the list and it will start.`;
        if (adjustBtn) adjustBtn.textContent = 'Fix how often';
    } else {
        if (pill) { pill.textContent = '● Off'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500'; }
        if (headline) headline.textContent = 'Autopilot is off — you start each email yourself';
        if (detail) detail.textContent = 'Pick how often to write and your assistant will draft emails on that rhythm for you to review. Nothing is sent without your approval.';
        if (adjustBtn) adjustBtn.textContent = 'Turn on autopilot';
    }

    // The Blogs tab's chip is blog-only; make sure a previous assistant's chip isn't left showing.
    const chip = el('detail-rq-autopilot-chip');
    if (chip) { chip.classList.add('hidden'); chip.style.display = 'none'; }

    // "What happens next" on the Needs-you strip: the cadence now, the exact send once stats load.
    window._setNextUp?.(active ? `${headline?.textContent || ''}.` : 'Nothing is scheduled — you start each email yourself.');
    _loadEmailAutopilotStats(window._currentAssistantId);
}

// One newsletter-issues read fills the tiles, the waiting count and "Next email sends …".
// Statuses follow the Emails tab's columns (_RQ_NEWSLETTER_STATUS) so the numbers agree with it.
async function _loadEmailAutopilotStats(assistantId) {
    if (!assistantId) return;
    const el = id => document.getElementById(id);
    try {
        const res = await fetch(`/.netlify/functions/newsletter-issues?assistantId=${assistantId}`);
        if (!res.ok) return;
        const issues = (await res.json()).issues || [];
        if (Number(window._currentAssistantId) !== Number(assistantId)) return;

        const counts = { written: 0, scheduled: 0, sent: 0, waiting: 0 };
        const now = Date.now();
        let next = null;
        for (const i of issues) {
            if (_RQ_NEWSLETTER_STATUS.archived.includes(i.status)) continue;
            counts.written++;
            if (_RQ_NEWSLETTER_STATUS.scheduled.includes(i.status)) {
                counts.scheduled++;
                const t = i.scheduledFor ? new Date(i.scheduledFor).getTime() : NaN;
                if (!Number.isNaN(t) && t > now && (next === null || t < next)) next = t;
            }
            if (_RQ_NEWSLETTER_STATUS.posted.includes(i.status)) counts.sent++;
            if (_RQ_NEWSLETTER_WAITING.includes(i.status)) counts.waiting++;
        }
        const tile = (id, n, title) => { const t = el(id); if (t) { t.textContent = n.toLocaleString(); t.title = title; } };
        tile('metrics-total-created', counts.written, 'Every email this assistant has written that you can still open — drafts, approved, scheduled and sent. Excludes archived ones.');
        tile('metrics-total-scheduled', counts.scheduled, 'Approved and booked to send — the Scheduled column.');
        tile('metrics-total-published', counts.sent, 'Emails that have gone out, or are going out now — the Sent column.');
        _syncAutopilotPending(counts.waiting);

        const nextEl = el('autopilot-next');
        if (nextEl && next !== null) {
            nextEl.textContent = `Next email sends ${new Date(next).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
            nextEl.classList.remove('hidden');
            window._setNextUp?.(`${nextEl.textContent}.`);
        }
    } catch { /* the tiles keep their placeholders */ }
}

window._renderAutopilotCard = function(data) {
    const card = document.getElementById('autopilot-status-card');
    if (!card) return;
    data = data || window._detailCurrentData || {};
    if (_isEmailAutopilot(data)) { _renderEmailAutopilotCard(data); return; }
    _setAutopilotTileLabels(false);
    const ctx = data.context || {};
    const s = _autopilotSummary(ctx);
    const horizon = data.draftHorizonDays || 7;
    const isBlog = _isBlogAutopilot(data);

    const pill = document.getElementById('autopilot-pill');
    const headline = document.getElementById('autopilot-headline');
    const detail = document.getElementById('autopilot-detail');
    const adjustBtn = document.getElementById('autopilot-adjust-btn');
    const horizonStat = document.getElementById('autopilot-horizon-stat');
    const horizonEl = document.getElementById('autopilot-horizon');

    if (s.active) {
        if (pill) { pill.textContent = '● Active'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700'; }
        if (headline) headline.textContent = isBlog
            ? `Writing ${s.phrase}, automatically`
            : `Drafting ${s.phrase}, automatically`;
        if (detail) {
            const where = isBlog ? 'your Blogs tab' : 'your Review';
            let text = `${s.daysLabel} at ${s.timesLabel} · ${s.tzLabel} — new drafts land in ${where} for approval.`;
            // s.daysLabel already names only the days that will actually be used, but a user who
            // ticked five and reads "Wednesdays" needs to know that isn't a display truncation.
            if (s.narrowed) {
                const ticked = new Set(s.eligibleDays).size;
                text += ` You’ve picked ${ticked} possible days; publishing ${s.phrase} uses ${s.usedDays.length} of them.`;
            }
            detail.textContent = text;
        }
        if (adjustBtn) adjustBtn.textContent = 'Adjust schedule';
        if (horizonStat) horizonStat.classList.remove('hidden');
        if (horizonEl) horizonEl.textContent = String(horizon);
        // Fill in "Next post: …" from the assistant's nearest upcoming draft (async; hidden until found).
        if (!isBlog) _loadAutopilotNext(window._currentAssistantId);
    } else if (s.kind === 'unrecognised') {
        // The user DID ask for a schedule — we just can't read what they gave us, so nothing is being
        // drafted. This is our bug, not their choice, and it must never render as the "off" state:
        // that is precisely how it stayed invisible while a tenant waited weeks for posts.
        if (pill) { pill.textContent = '● Not running'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800'; }
        if (headline) headline.textContent = isBlog
            ? 'Autopilot isn’t running — we couldn’t read your schedule'
            : 'Autopilot isn’t running — we couldn’t read your schedule';
        if (detail) detail.textContent = `Your schedule is saved as “${s.rawFreq}”, which we can’t turn into a posting rate — so nothing is being drafted automatically. Pick a frequency below and it will start.`;
        if (adjustBtn) adjustBtn.textContent = 'Fix schedule';
        if (horizonStat) horizonStat.classList.add('hidden');
        document.getElementById('autopilot-next')?.classList.add('hidden');
    } else {
        // "Off", not "Paused": the heading says "Autopilot is off", and "paused" reads as broken.
        if (pill) { pill.textContent = '● Off'; pill.className = 'inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500'; }
        if (headline) headline.textContent = isBlog
            ? 'Autopilot is off — you’re writing posts manually'
            : 'Autopilot is off — you’re creating posts manually';
        if (detail) detail.textContent = isBlog
            ? 'Turn it on and your assistant will research and write full posts on a schedule for you to review — no need to start each one from a blank page.'
            : 'Turn it on and your assistant will draft posts on a schedule for you to review — no need to start each one yourself.';
        if (adjustBtn) adjustBtn.textContent = 'Turn on autopilot';
        if (horizonStat) horizonStat.classList.add('hidden');
        document.getElementById('autopilot-next')?.classList.add('hidden');
    }

    // The Blogs tab's own one-line autopilot state. The Autopilot card lives in Assistant Settings (Fix pipeline
    // #112), so someone working through drafts never saw whether more were coming; the chip opens it to change it.
    const chip = document.getElementById('detail-rq-autopilot-chip');
    if (chip) {
        chip.classList.toggle('hidden', !isBlog);
        chip.style.display = isBlog ? '' : 'none';   // `hidden` loses to inline-flex in style.css
        chip.textContent = s.active ? `Autopilot on · writing ${s.phrase}`
            : s.kind === 'unrecognised' ? 'Autopilot isn’t running — fix the schedule'
            : 'Autopilot off · you write each post';
    }

    // "What happens next" on the Needs-you strip: the schedule in words; "Next post …" replaces it
    // once _loadAutopilotNext / _loadBlogAutopilotStats find a dated draft.
    if (!card.classList.contains('hidden')) window._setNextUp?.(s.active ? `${headline?.textContent || ''}.`
        : s.kind === 'unrecognised' ? 'Autopilot isn’t running — its schedule needs fixing.'
        : `Nothing is scheduled — you create each ${isBlog ? 'article' : 'post'} yourself.`);

    if (isBlog) {
        // Long-form counts come from blog_posts, which get-assistant-metrics doesn't read — it is
        // scheduledPosts-only, and _fetchAndRenderAssistantMetrics early-returns for this role
        // anyway (the Impact card is role-hidden). One fetch fills the totals, the pending count
        // and "Next post", so the card is never left showing the "—" placeholders.
        _loadBlogAutopilotStats(window._currentAssistantId, s.active);
    } else {
        // Reflect whatever the pending-review signal last computed (kept in sync via _setPendingReviewCount).
        _syncAutopilotPending(window._detailOpSignals?.pendingReview || 0);
    }
};

// Blog Autopilot's numbers, in a single pass over the assistant's posts. blog-posts returns up to
// 200 summary rows (id/title/status/publishDate), which is plenty for counts and for finding the
// nearest future publish date.
async function _loadBlogAutopilotStats(assistantId, scheduleActive) {
    if (!assistantId) return;
    const el = id => document.getElementById(id);
    const nextEl = el('autopilot-next');
    try {
        const posts = await _fetchBlogPosts(assistantId);
        // Race guard: the user may have opened another assistant while this was in flight.
        if (Number(window._currentAssistantId) !== Number(assistantId)) return;

        // 'archived' is excluded from Created so a horizon shrink doesn't inflate the total with
        // drafts the user never saw.
        const counts = { created: 0, scheduled: 0, published: 0, pending: 0 };
        const now = Date.now();
        let next = null;
        for (const p of posts) {
            if (p.status === 'archived') continue;
            counts.created++;
            if (p.status === 'scheduled') counts.scheduled++;
            if (p.status === 'published') counts.published++;
            if (p.status === 'pending_approval' || p.status === 'in_review') counts.pending++;

            if (p.status !== 'published') {
                const t = p.publishDate ? new Date(p.publishDate).getTime() : NaN;
                if (!Number.isNaN(t) && t > now && (next === null || t < next)) next = t;
            }
        }

        el('metrics-total-created').textContent = counts.created.toLocaleString();
        el('metrics-total-scheduled').textContent = counts.scheduled.toLocaleString();
        el('metrics-total-published').textContent = counts.published.toLocaleString();
        _syncAutopilotPending(counts.pending);

        if (nextEl && scheduleActive && next !== null) {
            const when = new Date(next).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
            nextEl.textContent = `Next post: ${when}`;
            nextEl.classList.remove('hidden');
            if (!document.getElementById('autopilot-status-card')?.classList.contains('hidden')) window._setNextUp?.(`Next article publishes ${when}.`);
        } else {
            nextEl?.classList.add('hidden');
        }
    } catch {
        nextEl?.classList.add('hidden');
    }
}

// The post editor's "post formats" / "tone of voice" links (workspace.html ?settings=) → the Creative
// Brief panel, scrolled to the Content mix or Voice builder card. Both cards hide for roles that have
// no such setting, so a hidden card leaves the panel at its top rather than scrolling to nothing.
window._openContentSettingsCard = function(which) {
    if (typeof window._openBriefDrawer === 'function') window._openBriefDrawer('strategy');
    setTimeout(() => {
        const card = document.getElementById(which === 'voice' ? 'module-voice-builder' : 'module-content-mix');
        if (card && !card.classList.contains('hidden')) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
};

// "Adjust schedule" / "Turn on autopilot" → open the Operational Setup panel and scroll to the
// Posting Schedule controls, which already write posting_frequency/days/times/timezone + horizon.
//
// Roles whose schedule card is hidden (hasScheduleCard: false — the Email Marketing Assistant) keep
// their cadence in the setup questions instead (_renderOperationSection → #edit_op_posting_frequency).
// Scrolling to the hidden card left the panel at its top with nothing to show for the click.
window._openAutopilotSettings = function() {
    if (typeof window._openBriefDrawer === 'function') window._openBriefDrawer('operation');
    setTimeout(() => {
        const card = document.getElementById('module-posting-schedule');
        if (card && !card.classList.contains('hidden')) { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
        const field = document.getElementById('edit_op_posting_frequency');
        if (field) { field.scrollIntoView({ behavior: 'smooth', block: 'center' }); field.focus({ preventScroll: true }); }
    }, 120);
};

// Fill "Next post: …" from the assistant's nearest upcoming draft — the earliest future publish date
// across the posts the autopilot has queued (still in Review, approved, or scheduled). Runs async and
// never blocks the card (which already rendered synchronously); stays hidden when nothing is dated ahead.
async function _loadAutopilotNext(assistantId) {
    const el = document.getElementById('autopilot-next');
    if (!el || !assistantId) return;
    // A role without the Autopilot card (registry hasPostingSchedule:false, e.g. the Brand Designer)
    // still has a schedule-shaped context, so this used to run three post reads for a line nobody sees.
    // _applyDashboardRegistry has hidden the card by the time this runs.
    if (document.getElementById('autopilot-status-card')?.classList.contains('hidden')) return;
    try {
        const statuses = ['pending_approval', 'approved', 'scheduled'];
        const results = await Promise.all(statuses.map(s =>
            fetch(`/.netlify/functions/get-social-drafts?status=${s}&assistantId=${assistantId}`)
                .then(r => (r.ok ? r.json() : { drafts: [] }))
                .catch(() => ({ drafts: [] }))
        ));
        // Race guard: the user may have opened another assistant while these were in flight.
        if (Number(window._currentAssistantId) !== Number(assistantId)) return;

        const now = Date.now();
        let next = null;
        for (const { drafts } of results) {
            for (const d of (drafts || [])) {
                const t = d.publishDate ? new Date(d.publishDate).getTime() : NaN;
                if (!Number.isNaN(t) && t > now && (next === null || t < next)) next = t;
            }
        }
        if (next === null) { el.classList.add('hidden'); return; }
        const when = new Date(next).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        el.textContent = `Next post: ${when}`;
        el.classList.remove('hidden');
        if (!document.getElementById('autopilot-status-card')?.classList.contains('hidden')) window._setNextUp?.(`Next post goes out ${when}.`);
    } catch {
        el.classList.add('hidden');
    }
}

// ══ Epic 3 — Continuous Improvement Loop (Tuning Sessions + Runbook) ═══════════

// ── Runbook: Learned Directives changelog (Feature 3.2) ───────────────────────
// Renders content_rules for the current assistant as a chronological, toggleable
// audit trail. Shares the content-rules CRUD with the Guardrails panel; provenance
// (manual / feedback / tuning) is foregrounded here.
// A workspace-wide rule (FR#10) — the label it carries on every list that shows rules.
const _SHARED_RULE_CHIP = '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-sky-50 text-sky-800">Every assistant</span>';
const _RUNBOOK_ORIGIN = {
    manual:             ['Manual',        'bg-gray-100 text-gray-600'],
    rejection_feedback: ['From feedback', 'bg-amber-100 text-amber-700'],
    tuning:             ['From tuning',   'bg-indigo-100 text-indigo-700'],
};

// Record types whose assistants learn from a rejection note (tickets, meetings, invoices). Mirrors
// FEEDBACK_RECORD_TYPES in src/utils/assistant-rules-prompt.ts; the noun is what the reject prompt
// calls the thing being rejected.
const _RQ_FEEDBACK_NOUNS = { ticket: 'ticket', meeting: 'meeting summary', invoice: 'invoice chase' };
const _RQ_FEEDBACK_PLACEHOLDERS = {
    ticket: 'e.g. Never promise a refund — say a teammate will review it',
    meeting: 'e.g. Put a name and a due date on every action item',
    invoice: 'e.g. Don’t chase anything less than 14 days overdue',
};

/** True where a content_rules row can actually reach a model — see _renderRunbookDirectives(). */
function _rulesSteerThisAssistant() {
    const rq = window._detailReviewQueue || {};
    if (window._detailRulesScope) return true;
    // A role whose review is its own tab (hideReviewQueue) defaults to kind 'posts' without having
    // any — it must declare a rulesScope or be told its rules reach nothing.
    return ((rq.kind || 'posts') === 'posts' && !rq.__defaulted) || _rulesReachChat();
}

/** True for the roles whose records come from chat, whose chat prompt now carries their rules. */
function _rulesReachChat() {
    const rq = window._detailReviewQueue || {};
    return rq.kind === 'records' && !!_RQ_FEEDBACK_NOUNS[rq.recordType];
}

// ── Assistant Rules: say what the rules actually reach on THIS role (issue #131) ──
// The panel shipped with a green "Changes apply to everything this assistant does from now on".
// For a records-kind assistant that is simply untrue — the rules are stored, and no pipeline that
// assistant runs ever reads them (see _renderRunbookDirectives for the trace). The card stays
// visible and editable, because onboarding writes guardrails here for every role and hiding it
// would strand rows the user can see nowhere else; only the promise is corrected.
function _applyAssistantRulesScope() {
    const note = document.getElementById('assistant-rules-scope-note');
    const text = document.getElementById('assistant-rules-scope-text');
    const subtitle = document.getElementById('assistant-rules-subtitle');
    if (!note || !text) return;

    const EMERALD = ['text-emerald-700', 'bg-emerald-50/70', 'border-emerald-100'];
    // ⚠️ Every class here must ALREADY be compiled into style.css — Tailwind does not reliably scan
    // classList strings, and rebuilding style.css churns unrelated classes. bg-amber-50 (not
    // bg-amber-50/70, which is not compiled) is the one that exists. Check before changing these.
    const AMBER = ['text-amber-800', 'bg-amber-50', 'border-amber-200'];

    if (window._detailRulesScope === 'outreach') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your assistant follows these rules in every outreach email it drafts, and when you ask it for something in chat. They never change how leads are scored — to change who its searches find, edit the excluded domains and negative keywords on the search itself.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant — for example what a first email must never say.';
        return;
    }
    if (window._detailRulesScope === 'chat') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your assistant follows these rules whenever you ask it for something, and in everything it proposes for you to approve. Changes apply from your next message.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant. It follows them in every reply and proposal it makes.';
        return;
    }
    if (window._detailRulesScope === 'site') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your Website Assistant follows these rules in every draft of your site it writes, and whenever you ask it for something in chat. Changes apply from the next draft.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant — for example a claim your site must never make, or words you never use.';
        return;
    }
    if (window._detailRulesScope === 'audit') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your Mystery Shopper follows these rules in the replacement wording it suggests on every check, and whenever you ask it for something in chat. Changes apply from the next check.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant — for example a claim your site must never make, or words you never use.';
        return;
    }
    if (window._detailRulesScope === 'video') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your Video Producer follows these rules in every storyboard it plans, and whenever you ask it for something in chat. Changes apply from the next storyboard.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant — for example a claim your videos must never make, or footage you never want.';
        return;
    }
    if (window._detailRulesScope === 'designer') {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = 'Your Brand Designer follows these rules whenever it art-directs a brief and whenever you ask it for something in chat. Changes apply from the next round of options.';
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant — for example a colour to avoid, or a kind of picture you never want.';
        return;
    }
    if (_rulesReachChat()) {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = "Your assistant follows these rules whenever you ask it for something, along with anything you tell it when you reject its work. Changes apply from your next message.";
        if (subtitle) subtitle.textContent = 'Custom rules for this assistant. It follows them in every reply, ticket, summary and table it produces for you.';
        return;
    }
    if (_rulesSteerThisAssistant()) {
        note.classList.remove(...AMBER);
        note.classList.add(...EMERALD);
        text.textContent = "These rules are added to this assistant's brief. Changes apply to everything this assistant does from now on.";
        if (subtitle) subtitle.textContent = "Custom rules for this assistant. Anything you add here is written directly into this assistant's brief and shapes everything it produces.";
        return;
    }

    note.classList.remove(...EMERALD);
    note.classList.add(...AMBER);
    // Role-neutral first sentence: this holds for every records-kind role (leads, invoices,
    // tickets, enrichment…). Only the pointer to the lever that DOES work is lead-specific.
    const isLeadRole = (window._detailReviewQueue || {}).recordType === 'lead';
    text.textContent = "Rules here are written into the brief that steers post and blog drafting. This assistant doesn't draft content, so they won't change what it does today."
        + (isLeadRole ? ' To change who its searches look for, edit the excluded domains and negative keywords on the search itself.' : '');
    if (subtitle) subtitle.textContent = 'Custom rules for this assistant, stored against its brief.';
}

window._renderRunbookDirectives = async function(assistantId) {
    const stale = _detailTicket();
    // ⚠️ Gated to roles whose work reads these rows (issue #131). content_rules reach a model ONLY
    // through compiled blueprint §4, and src/utils/blueprint-prompt.ts has exactly two callers:
    // process-content-jobs.ts (the social/blog drafting worker) and the admin smoke test. Nothing in
    // the lead, invoice, ticket or enrichment pipelines reads it — they call getBlueprintVersion()
    // to STAMP provenance and never open the sections. So on a records-kind assistant this panel
    // could not be written to either (the tuning picker lists social drafts, so it is permanently
    // empty there) nor read from: it listed "learned" rules that steer nothing, next to a toggle
    // offering to pause a rule no code consults. Ungate this only when a records-kind pipeline
    // genuinely reads §4 — not merely when one starts compiling a blueprint.
    const card = document.getElementById('card-learned-directives');
    const steers = _rulesSteerThisAssistant();
    if (card) {
        card.classList.toggle('hidden', !steers);
        card.style.display = steers ? '' : 'none';
    }
    if (!steers) return;
    // Tuning Sessions work from social drafts, so the button has nothing to offer the chat roles:
    // their way in is the note they give when rejecting a ticket, meeting summary or invoice chase.
    const viaChat = _rulesReachChat();
    const tuneBtn = document.getElementById('btn-start-tuning');
    if (tuneBtn) { tuneBtn.classList.toggle('hidden', viaChat); tuneBtn.style.display = viaChat ? 'none' : ''; }

    const host = document.getElementById('runbook-directives');
    if (!host) return;
    const aid = assistantId || window._currentAssistantId;
    if (!aid) return;
    let rules = [];
    try {
        const res = await _cachedGet(`/.netlify/functions/content-rules?assistantId=${aid}`);
        if (res.ok) rules = (await res.json()).rules || [];
    } catch { /* non-critical */ }
    if (stale()) return;
    rules.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    if (!rules.length) {
        host.innerHTML = viaChat
            ? `<p class="text-sm text-gray-500 text-center py-6">No directives yet. When you reject a ${_RQ_FEEDBACK_NOUNS[(window._detailReviewQueue || {}).recordType]} and say what was wrong, it's saved here and your assistant follows it from then on.</p>`
            : '<p class="text-sm text-gray-500 text-center py-6">No directives yet. Start a Tuning Session to teach your assistant its first rule.</p>';
        return;
    }
    host.innerHTML = rules.map(r => {
        const active = r.isActive !== false;
        const o = _RUNBOOK_ORIGIN[r.origin] || _RUNBOOK_ORIGIN.manual;
        const when = r.createdAt ? new Date(r.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
        const cap = r.originPost && r.originPost.caption ? String(r.originPost.caption) : '';
        const originPost = cap ? `<p class="text-xs text-gray-500 mt-1 italic">from post: “${_escapeHtml(cap.slice(0, 80))}${cap.length > 80 ? '…' : ''}”</p>` : '';
        return `<div class="flex items-start gap-3 px-3 py-3 rounded-xl border border-gray-100 ${active ? '' : 'bg-gray-50'}" data-rule-id="${r.id}">
            <div class="flex-1 min-w-0">
                <p class="text-sm ${active ? 'text-gray-800' : 'text-gray-500 line-through'}">${_escapeHtml(r.ruleText || '')}</p>
                <div class="flex items-center gap-2 mt-1">
                    <span class="px-2 py-0.5 rounded-full text-xs font-bold ${o[1]}">${o[0]}</span>
                    ${r.scope === 'workspace' ? _SHARED_RULE_CHIP : ''}
                    <span class="text-xs text-gray-500">${when}</span>
                </div>
                ${originPost}
                ${r.scope === 'workspace' ? '<p class="text-xs text-gray-500 mt-1">Every assistant follows this one. Change it under Assistant Rules.</p>' : ''}
            </div>
            ${r.scope === 'workspace' ? '' : `<button type="button" aria-checked="${active}" onclick="window._toggleDirective(${r.id}, this)" class="relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors mt-0.5 ${active ? 'bg-emerald-500' : 'bg-gray-300'}">
                <span class="${active ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition"></span>
            </button>
            <button type="button" onclick="window._deleteDirective(${r.id})" class="text-gray-500 hover:text-red-500 transition mt-1" aria-label="Delete directive">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
            </button>`}
        </div>`;
    }).join('');
};

// ── Profile ▸ Rules ▸ what the reviewer recorded when rejecting leads ─────────
//
// Learned Directives above is content_rules, and content_rules only ever reach social and blog
// GENERATION (assembleBlueprint §4). A Lead Generator's rejection reasons live in their own table
// with no consumer on this page, so a reviewer who had categorised dozens of rejections opened this
// panel, saw "No directives yet", and reasonably concluded nothing had been saved.
//
// ⚠️ This block reports EVIDENCE, not rules. It must not describe the rejections as having taught,
// trained or improved the assistant: the only consumer is the Strategy Agent's cluster proposer,
// which is gated on the `strategy_agent` plan feature (default OFF) and proposes a targeting change
// for a human to approve rather than applying one. `appliedCount` is what distinguishes a rejection
// that actually reached targeting from one still sitting as evidence, so it is rendered per reason
// rather than summed away. Pinned by tests/lead-reject-reasons.test.ts.
window._renderLeadRejectionEvidence = async function(assistantId) {
    const stale = _detailTicket();
    const host = document.getElementById('runbook-lead-rejections');
    // The whole CARD is shown/hidden, not just this host — since issue #131 the panel is a top-level
    // card rather than a block inside Learned Directives, which is now hidden for this very role.
    const card = document.getElementById('card-lead-rejections');
    const hide = () => {
        if (card) { card.classList.add('hidden'); card.style.display = 'none'; }
        if (host) host.innerHTML = '';
    };
    const show = () => {
        if (card) { card.classList.remove('hidden'); card.style.display = ''; }
    };
    if (!host) return;
    const aid = assistantId || window._currentAssistantId;
    const RC = window.RevenueConstants;
    // Leads only, and only when the vocabulary reached the browser — without the labels this can
    // render nothing but raw enum keys, which is worse than staying quiet.
    const isLeadRole = (window._detailReviewQueue || {}).recordType === 'lead';
    if (!aid || !isLeadRole || !RC || typeof RC.leadRejectReasonLabel !== 'function') {
        hide();
        return;
    }

    let payload = null;
    try {
        const res = await fetch('/.netlify/functions/lead-generation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'list_reject_feedback', assistantId: aid }),
        });
        if (res.ok) payload = await res.json();
    } catch { /* non-critical — the directives list below still renders */ }
    if (stale()) return;

    // A failed lookup is not "no rejections". Say nothing rather than assert an empty history.
    if (!payload || !Array.isArray(payload.reasons)) {
        hide();
        return;
    }

    show();
    if (!payload.reasons.length) {
        host.innerHTML = `
          <p class="text-sm text-gray-500">Nothing recorded yet. When you reject a lead in the Outreach tab or the All leads tab, the reason you pick is filed here.</p>`;
        return;
    }

    const rows = payload.reasons.map(r => {
        const when = r.lastAt ? new Date(r.lastAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
        const applied = Number(r.appliedCount) > 0
            ? '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">Used to retarget a search</span>'
            : '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-gray-100 text-gray-500">Recorded</span>';
        return `<div class="flex items-start gap-3 px-3 py-2.5 rounded-xl border border-gray-100">
            <span class="text-sm font-bold text-gray-900 w-10 shrink-0 tabular-nums">${Number(r.count)}×</span>
            <div class="flex-1 min-w-0">
                <p class="text-sm text-gray-800">${_escapeHtml(RC.leadRejectReasonLabel(r.reason) || r.reason)}</p>
                <div class="flex items-center gap-2 mt-1 flex-wrap">${applied}<span class="text-xs text-gray-500">last ${_escapeHtml(when)}</span></div>
            </div>
        </div>`;
    }).join('');

    const total = Number(payload.total) || 0;
    const appliedTotal = Number(payload.appliedTotal) || 0;
    host.innerHTML = `
      <p class="text-sm text-gray-500 mb-3">${total} rejection${total === 1 ? '' : 's'} recorded, grouped by what you said was wrong with the targeting. These aren't rules you can switch on and off — they're the evidence behind a proposed change to who your searches look for, which you approve on the Strategy tab.</p>
      <div class="space-y-1.5">${rows}</div>
      ${appliedTotal === 0 ? `<p class="text-xs text-gray-500 mt-3">None of these has changed a search yet. A reason has to come up repeatedly, across more than one search or more than one day, before a change is put to you. To act on one now, edit the search's excluded domains or negative keywords.</p>` : ''}`;
};

window._toggleDirective = async function(id, btn) {
    const nowActive = btn.getAttribute('aria-checked') !== 'true';
    try {
        await fetch('/.netlify/functions/content-rules', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, isActive: nowActive }) });
    } catch { /* non-critical */ }
    window._renderRunbookDirectives();
};

window._deleteDirective = async function(id) {
    if (!(await window.confirmModal('Your assistant will no longer follow it.', {
        title: 'Delete this directive?', confirmLabel: 'Yes, delete', cancelLabel: 'Keep it',
    }))) return;
    try { await fetch(`/.netlify/functions/content-rules?id=${id}`, { method: 'DELETE' }); } catch { /* non-critical */ }
    window._renderRunbookDirectives();
};

// ── Tuning Session (Feature 3.1) — correct an output → learned directive ──────
let _tuningCtx = null;

// "Try again" on a post that could not be written (Activity tab) → retry-generation.ts re-queues the
// same job. The row says what happened; the feed refreshes when the new attempt shows up.
window._retryGeneration = async function (jobId, btn) {
    const row = btn && btn.closest('[data-gen-job]');
    const status = row && row.querySelector('[data-retry-status]');
    const say = (text, ok) => { if (!status) return; status.textContent = text; status.className = `text-xs font-semibold mt-1 ${ok ? 'text-emerald-700' : 'text-red-600'}`; };
    if (btn) btn.disabled = true;
    try {
        const res = await fetch('/.netlify/functions/retry-generation', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ jobId }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || `That didn't work (HTTP ${res.status}).`);
        say(d.started ? 'Trying again now — it will appear in your Review queue when it is ready.' : 'Queued — it will be written in the next few minutes.', true);
        if (btn) btn.remove();
    } catch (err) {
        say(err.message, false);
        if (btn) btn.disabled = false;
    }
};

window._openTuningSession = async function(ctx) {
    ctx = ctx || {};
    // ⚠️ postId and blogPostId are DELIBERATELY separate and never merged into one field.
    // content_rules.origin_post_id is read back by content-rules.ts with a join against
    // scheduledPosts, so a blog post's id stored there would either resolve to nothing or — far
    // worse — to an unrelated social post that happens to share the number, and be shown to the
    // user as "the post this rule came from". A blog tuning therefore files origin_post_id NULL;
    // the correction and the excerpt still ground the directive. Giving blog rules their own
    // backlink means a new column, and content-rules.ts reads content_rules with a bare
    // db.select() that names every column — so that migration would break the panel on any
    // database it had not reached yet. Not worth a provenance link.
    _tuningCtx = { postId: ctx.postId || null, blogPostId: ctx.blogPostId || null, output: ctx.output || '', meta: ctx.meta || '', platform: ctx.platform || null };
    const modal = document.getElementById('modal-tuning');
    if (!modal) return;
    const outEl = document.getElementById('tuning-output');
    const metaEl = document.getElementById('tuning-output-meta');
    const corr = document.getElementById('tuning-correction');
    // Reset to the "collect correction" state.
    document.getElementById('tuning-result').classList.add('hidden');
    document.getElementById('tuning-error').classList.add('hidden');
    document.getElementById('tuning-submit-btn').classList.remove('hidden');
    document.getElementById('tuning-cancel-btn').classList.remove('hidden');
    document.getElementById('tuning-revise-btn').classList.add('hidden');
    document.getElementById('tuning-done-btn').classList.add('hidden');
    if (corr) { corr.value = ''; corr.disabled = false; }
    if (outEl) outEl.textContent = _tuningCtx.output || 'Loading…';
    if (metaEl) metaEl.textContent = _tuningCtx.meta || '';
    modal.classList.remove('hidden');
    // Seed the output caption when only a postId was supplied (e.g. from an activity row).
    if (!_tuningCtx.output && _tuningCtx.postId) {
        try {
            const res = await fetch(`/.netlify/functions/scheduled-posts?id=${_tuningCtx.postId}`);
            if (res.ok) {
                const { post } = await res.json();
                if (post) {
                    _tuningCtx.output = post.caption || '(No caption)';
                    _tuningCtx.platform = _tuningCtx.platform || post.platform || null;
                    if (outEl) outEl.textContent = _tuningCtx.output;
                    if (metaEl) metaEl.textContent = [post.platform, post.publishDate ? new Date(post.publishDate).toLocaleDateString('en-GB') : ''].filter(Boolean).join(' · ');
                }
            } else if (outEl) outEl.textContent = '(Could not load the post.)';
        } catch { if (outEl) outEl.textContent = '(Could not load the post.)'; }
    }
    // Same seeding step for a blog draft, which lives in blog_posts and carries a title + body
    // rather than a caption. Only the opening of the article is sent: the directive is about HOW
    // the assistant writes and the opening is where voice lives, and tune-assistant caps `output`
    // at 2000 characters anyway — a 1,200-word post would be truncated mid-sentence for nothing.
    if (!_tuningCtx.output && _tuningCtx.blogPostId) {
        try {
            const res = await fetch(`/.netlify/functions/blog-posts?id=${_tuningCtx.blogPostId}`);
            if (res.ok) {
                const { post } = await res.json();
                if (post) {
                    _tuningCtx.output = [post.title, String(post.bodyMarkdown || '').trim().slice(0, 1200)].filter(Boolean).join('\n\n')
                        || '(No content)';
                    if (outEl) outEl.textContent = _tuningCtx.output;
                    if (metaEl) metaEl.textContent = ['Blog post', post.publishDate ? new Date(post.publishDate).toLocaleDateString('en-GB') : ''].filter(Boolean).join(' · ');
                }
            } else if (outEl) outEl.textContent = '(Could not load the blog post.)';
        } catch { if (outEl) outEl.textContent = '(Could not load the blog post.)'; }
    }
    corr?.focus();
};

window._closeTuningSession = function() {
    document.getElementById('modal-tuning')?.classList.add('hidden');
    _tuningCtx = null;
};

window._submitTuning = async function() {
    if (!_tuningCtx) return;
    const corr = document.getElementById('tuning-correction');
    const errEl = document.getElementById('tuning-error');
    const text = (corr?.value || '').trim();
    errEl.classList.add('hidden');
    if (!text) { errEl.textContent = 'Tell your assistant what should be different.'; errEl.classList.remove('hidden'); return; }
    const submitBtn = document.getElementById('tuning-submit-btn');
    submitBtn.disabled = true; submitBtn.textContent = 'Working…';
    try {
        const res = await fetch('/.netlify/functions/tune-assistant', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            // contentKind names the artefact for the prompt only — it is not persisted. postId
            // stays null for a blog tuning (see _openTuningSession for why).
            body: JSON.stringify({ assistantId: window._currentAssistantId, postId: _tuningCtx.postId, output: _tuningCtx.output, correction: text, platform: _tuningCtx.platform, contentKind: _tuningCtx.blogPostId ? 'blog post' : 'post' }),
        });
        if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Failed to save the directive.'); }
        const { directive } = await res.json();
        document.getElementById('tuning-directive').textContent = directive;
        document.getElementById('tuning-result').classList.remove('hidden');
        if (corr) corr.disabled = true;
        submitBtn.classList.add('hidden');
        document.getElementById('tuning-cancel-btn').classList.add('hidden');
        document.getElementById('tuning-revise-btn').classList.toggle('hidden', !_tuningCtx.postId);
        document.getElementById('tuning-done-btn').classList.remove('hidden');
        window._renderRunbookDirectives();
        window.showToast?.('Directive added to Learned Directives.');
    } catch (e) {
        errEl.textContent = e.message || 'Something went wrong.'; errEl.classList.remove('hidden');
    } finally {
        submitBtn.disabled = false; submitBtn.textContent = 'Submit correction';
    }
};

window._tuningRevisePost = async function() {
    if (!_tuningCtx?.postId) { window._closeTuningSession(); return; }
    const correction = (document.getElementById('tuning-correction')?.value || '').trim();
    const btn = document.getElementById('tuning-revise-btn');
    btn.disabled = true; btn.textContent = 'Revising…';
    try {
        await fetch('/.netlify/functions/reject-post', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ postId: _tuningCtx.postId, feedbackText: correction, applyAsRule: false }),
        });
        window.showToast?.('Revised draft on the way — check your Review.');
    } catch { /* non-critical */ }
    window._closeTuningSession();
};

// ── Active Workflows dependency map (Epic 4.2) — REMOVED 2026-08-15 ───────────
// The card only ever un-hid itself to show "Coming soon": orchestrations.ts has no runtime
// consumer, so there were never any orchestration_links to render. Its tab went with it
// (assistant-detail.html). Bring both back in the commit that ships orchestration between
// assistants — a card that cannot fill in is worse than an absent one.

// Action-bar / Runbook entry: pick a recent output to tune (each row seeds a session by id).
//
// ⚠️ WHICH TABLE holds this assistant's drafts is decided by the review queue's `source`, never by
// its `kind`. A Blog Writer is `kind:'posts'` — which is why _rulesSteerThisAssistant() correctly
// ungates the Learned Directives card, since blueprint §4 does reach blog drafting — but its
// `source` is 'blog_posts', and get-social-drafts only ever selects from scheduledPosts. Keyed on
// kind alone this picker reported "No recent posts to tune" on a Blog Writer sitting on a full
// approval queue, which broke the correction→directive loop at its last link while every other
// leg of it worked.
window._openTuningPicker = async function() {
    const modal = document.getElementById('modal-tuning-picker');
    const list = document.getElementById('tuning-picker-list');
    if (!modal || !list) return;
    const isBlog = ((window._detailReviewQueue || {}).source === 'blog_posts');
    const noun = isBlog ? 'blog posts' : 'posts';
    list.innerHTML = `<div class="h-10 bg-gray-50 rounded-lg border border-dashed border-gray-200 flex items-center justify-center text-sm text-gray-500">Loading recent ${noun}…</div>`;
    modal.classList.remove('hidden');
    // Normalised to one row shape so the render below is not written twice: `label` is the small
    // grey line (platform / publish date), `body` the output itself.
    let rows = [];
    try {
        if (isBlog) {
            // blog-posts has no status filter — it returns the assistant's 200 most recently
            // updated rows, which is why the awaiting-review bucket is selected here rather than
            // by a query param. Same bucket as the social side: the drafts you are reviewing are
            // the outputs you have an opinion about.
            const posts = await _fetchBlogPosts(window._currentAssistantId).catch(() => null);
            if (posts) {
                rows = posts
                    .filter(p => p.status === 'pending_approval')
                    .map(p => ({
                        id: Number(p.id),
                        arg: 'blogPostId',
                        label: p.publishDate ? new Date(p.publishDate).toLocaleDateString('en-GB') : '',
                        body: p.title || '(Untitled draft)',
                    }));
            }
        } else {
            const res = await fetch(`/.netlify/functions/get-social-drafts?status=pending_approval&assistantId=${window._currentAssistantId}`);
            if (res.ok) {
                rows = ((await res.json()).drafts || []).map(d => ({
                    id: Number(d.id),
                    arg: 'postId',
                    label: d.platform || '',
                    body: String(d.caption || '(No caption)'),
                }));
            }
        }
    } catch { /* non-critical */ }
    if (!rows.length) {
        list.innerHTML = `<p class="text-sm text-gray-500 text-center py-6">No recent ${noun} to tune. They appear here once your assistant has drafted something and it is waiting for your review.</p>`;
        return;
    }
    list.innerHTML = rows.slice(0, 15).map(r => `
        <button type="button" onclick="document.getElementById('modal-tuning-picker').classList.add('hidden'); window._openTuningSession({ ${r.arg}:${r.id} })"
            class="btn-secondary w-full text-left px-4 py-3 rounded-xl border transition cursor-pointer">
            <p class="text-xs text-gray-500 mb-0.5">${_escapeHtml(r.label)}</p>
            <p class="text-sm text-gray-800">${_escapeHtml(r.body.slice(0, 120))}</p>
        </button>`).join('');
};

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('brief-drawer-open')) {
        window._closeBriefDrawer();
    }
});

if (!window._detailTabsDelegated) {
    window._detailTabsDelegated = true;
    document.addEventListener('click', (e) => {
        // Main-level tabs
        const mainBtn = e.target.closest('.main-tab-btn');
        if (mainBtn) { window._activateMainTab(mainBtn.dataset.maintab); return; }

        // Child-level (Operating File) cards — swap to that section inside the open drawer.
        const btn = e.target.closest('.detail-tab-btn');
        if (!btn) return;
        window._openBriefDrawer(btn.dataset.tab);
    });

    // Tab strips wider than the screen fade at whichever edge has more tabs past it (CSS in
    // assistant-detail.html). Scroll doesn't bubble, so listen in the capture phase.
    document.addEventListener('scroll', (e) => {
        if (e.target?.classList?.contains('tab-scroller')) _syncTabScrollerFade(e.target);
    }, true);
    window.addEventListener('resize', () => _syncTabScrollerFade());

    // Arrow keys / Home / End move between tabs in a tab strip, as a screen-reader user expects of
    // role="tablist". Covers both strips: the main tabs (which open on focus, like a click) and the
    // Posts lifecycle columns, and the Website tab's sub-tabs. Hidden tabs (roles that don't show
    // them) are skipped.
    document.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        const tab = e.target.closest?.('.main-tab-btn, .detail-rq-col, .site-subtab');
        if (!tab) return;
        const sel = ['main-tab-btn', 'detail-rq-col', 'site-subtab'].map((c) => `.${c}`).find((c) => tab.matches(c));
        // Computed display too: the Leads board tucks finder tabs away with a stylesheet rule
        // (.lb-finders-tucked), which neither the class nor the inline style shows.
        const tabs = [...document.querySelectorAll(sel)].filter(t => !t.classList.contains('hidden') && t.style.display !== 'none' && getComputedStyle(t).display !== 'none');
        const i = tabs.indexOf(tab);
        if (i < 0) return;
        const next = e.key === 'Home' ? tabs[0]
            : e.key === 'End' ? tabs[tabs.length - 1]
            : tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
        e.preventDefault();
        next.focus();
        next.click();
        // The Website sub-tabs are redrawn by the click; put focus on the new copy of the tab.
        if (sel === '.site-subtab') setTimeout(() => document.getElementById(next.id)?.focus(), 0);
    });
}


// Read-only "Your Onboarding Answers" summary — the single place every answer the user gave
// during onboarding is visible on the detail page, regardless of which editable fields are
// wired below (e.g. Trigger/Content Source are captured as label strings the radios can't bind).
// Sourced from the structured onboardingContext (data.context) + configuration.inputs.
//
// Schema-driven roles: ALL of the role's onboarding fields are folded in here as a read-only
// reminder. Editing them happens in the relevant profile sub-section (Operational Setup —
// see _renderOperationSection) rather than in a second copy on this home tab (see issue #169).
function _renderOnboardingSummary(data) {
    const host = document.getElementById('onboarding-summary');
    if (!host) return;
    const ctx = (data && data.context && typeof data.context === 'object') ? data.context : {};
    const inputs = (data && data.configuration && data.configuration.inputs) || {};
    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const MISSING = '⚠️ [MISSING - PLEASE UPDATE]';
    const clean = (v) => (v === null || v === undefined) ? '' : String(v).trim();

    // Roles onboarded via the schema wizard capture Trigger/Content Source under their own
    // schema fields (surfaced by schemaRows below), so drop the legacy inputs-based rows for
    // them to avoid showing each answer twice.
    const schemaFields = _roleSchemaFields(data && data.roleKey);
    const hasSchemaOperational = schemaFields.length > 0;

    const objectiveLabels = { brand_awareness: 'Brand Awareness', lead_generation: 'Lead Generation', direct_sales: 'Direct Sales', community_engagement: 'Community & Engagement' };
    const objective = clean(ctx.primary_objective || inputs.primary_objective);
    const platforms = (Array.isArray(ctx.primary_platforms) && ctx.primary_platforms.length)
        ? ctx.primary_platforms
        : (Array.isArray(inputs.platforms) ? inputs.platforms : []);

    const rows = [
        ['Your Bottleneck', clean(ctx.problem_statement || inputs.problem)],
        ['Primary Objective', objective ? (objectiveLabels[objective] || objective) : ''],
        ['Core Message', clean(ctx.core_message || inputs.core_message)],
        ['Primary CTA', clean(ctx.cta || inputs.cta)],
        ['Incentive', clean(ctx.incentive || inputs.incentive)],
        ['Target Audience', clean(ctx.target_audience)],
        ['Content Pillars', Array.isArray(ctx.content_pillars) ? ctx.content_pillars.join(', ') : clean(ctx.content_pillars)],
        ['Tone of Voice', clean(ctx.tone_of_voice)],
        ['Posting Frequency', clean(ctx.posting_frequency)],
        ['Platforms', platforms.map(clean).filter(Boolean).join(', ')],
        ...(hasSchemaOperational ? [] : [
            ['Trigger', clean(inputs.triggerText)],
            ['Content Source', clean(inputs.sourceText)],
        ]),
    ].filter(([, v]) => v && v !== MISSING);

    // Answers captured by the schema wizard (assistant-setup.html) live in onboardingContext
    // under the schema's own keys — surface them via the role's AssistantOnboardingSchemas
    // entry so non-social roles aren't shown as "no answers". They're editable in the
    // Operational Setup profile sub-section (_renderOperationSection), not here.
    const schemaRows = schemaFields
        .map(f => [f.label || f.key, _formatSchemaAnswer(f, ctx[f.key])])
        .filter(([, v]) => v !== '');
    rows.unshift(...schemaRows);

    // Knowledge base + guardrail rules (strictRules) — strip the leading "- " bullet prefix.
    const rules = (Array.isArray(inputs.strictRules) ? inputs.strictRules : [])
        .map(r => _strictRuleText(clean(r))).filter(Boolean);

    if (!rows.length && !rules.length) {
        // Still surface the supported tools (Connections) even when no free-text answers
        // were captured — the block is filled by _renderOnboardingConnections post-load.
        host.innerHTML = '<div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-6"><p class="text-sm text-gray-500">No onboarding answers were captured for this assistant.</p><div id="onboarding-connections-block"></div></div>';
        return;
    }

    const fieldCount = rows.length + (rules.length ? 1 : 0);
    host.innerHTML = `
      <details class="group bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <summary class="flex items-center justify-between gap-4 p-6 sm:px-8 cursor-pointer select-none list-none">
          <div>
            <h4 class="text-base font-bold text-gray-900">Your Onboarding Answers</h4>
            <p class="text-sm text-gray-500 mt-1">A read-only summary of everything you told us when setting up this assistant. Expand to review — you can edit any of it in the tabs below.</p>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <span id="onboarding-summary-count" data-base-count="${fieldCount}" class="text-xs font-semibold text-gray-500">${fieldCount} item${fieldCount === 1 ? '' : 's'}</span>
            <svg class="w-5 h-5 text-gray-400 transition-transform duration-200 group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
          </div>
        </summary>
        <div class="px-6 sm:px-8 pb-6 sm:pb-8 pt-2 border-t border-gray-100">
          <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 mt-4">
            ${rows.map(([label, value]) => `
              <div>
                <dt class="text-xs font-bold text-gray-500 uppercase tracking-wide">${esc(label)}</dt>
                <dd class="text-sm text-gray-900 mt-1 whitespace-pre-line">${esc(value)}</dd>
              </div>`).join('')}
          </dl>
          ${rules.length ? `
            <div class="mt-6 pt-5 border-t border-gray-100">
              <p class="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">Knowledge &amp; Guardrails</p>
              <ul class="list-disc pl-5 space-y-1 text-sm text-gray-900">
                ${rules.map(r => `<li class="whitespace-pre-line">${esc(r)}</li>`).join('')}
              </ul>
            </div>` : ''}
          <!-- Supported external tools — filled by _renderOnboardingConnections once the
               Connections tab has loaded the server's supportedTools list. -->
          <div id="onboarding-connections-block"></div>
        </div>
      </details>`;
}

// Fold the assistant's supported external tools (Connections) into the read-only
// "Your Onboarding Answers" summary. Runs AFTER initAssistantConnections has loaded the
// server-owned supportedTools list (connection-map.ts), so it reads that via the getters
// integrations.js exposes rather than duplicating the role→category policy on the client.
function _renderOnboardingConnections() {
    const block = document.getElementById('onboarding-connections-block');
    if (!block) return;
    const tools = (typeof window._intGetSupportedTools === 'function') ? (window._intGetSupportedTools() || []) : [];
    if (!tools.length) { block.innerHTML = ''; return; }

    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const connected = (typeof window._intGetConnectedServices === 'function') ? (window._intGetConnectedServices() || []) : [];
    const connectedLabels = connected.map(s => ({ x: 'X (Twitter)', twitter: 'X (Twitter)', instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn' }[String(s).toLowerCase()] || s));

    const pill = (label, cls) => `<span class="inline-flex items-center text-[11px] font-bold ${cls} px-2 py-0.5 rounded-full">${label}</span>`;
    const items = tools.map(t => `
        <li class="flex items-center justify-between gap-3 py-1.5">
          <span class="text-sm text-gray-900">${esc(t.label)}</span>
          ${t.available ? pill('Available', 'text-emerald-700 bg-emerald-50 border border-emerald-200')
                        : pill('Coming soon', 'text-gray-500 bg-gray-100 border border-gray-200')}
        </li>`).join('');

    block.innerHTML = `
        <div class="mt-6 pt-5 border-t border-gray-100">
          <p class="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">Connections</p>
          <p class="text-xs text-gray-500 mb-2">External tools this assistant can use. Manage them in the Connections tab below.</p>
          <ul class="divide-y divide-gray-100">${items}</ul>
          ${connectedLabels.length ? `<p class="text-xs text-gray-500 mt-3">Currently connected: <span class="font-semibold text-gray-700">${connectedLabels.map(esc).join(', ')}</span></p>` : ''}
        </div>`;

    // Keep the collapsed item count honest — add "Connections" as one more item.
    const countEl = document.getElementById('onboarding-summary-count');
    if (countEl) {
        const base = parseInt(countEl.dataset.baseCount || '0', 10) || 0;
        const total = base + 1;
        countEl.textContent = `${total} item${total === 1 ? '' : 's'}`;
    }
}

// The two mailbox providers the outreach send path supports. The onboarding answer is
// 'google' | 'microsoft'; the OAuth provider keys are 'gmail' | 'outlook'. Mapped here (and in
// lead-generation.ts send_outreach) rather than renaming the stored answer, which would strand
// every assistant already onboarded.
const _OUTREACH_MAILBOXES = {
    google:    { key: 'gmail',   brand: 'Google',    account: 'Gmail / Google Workspace', cta: 'Connect Gmail' },
    microsoft: { key: 'outlook', brand: 'Microsoft', account: 'Outlook / Microsoft 365',  cta: 'Connect Outlook' },
};
const _OUTREACH_OTHER = { google: 'microsoft', microsoft: 'google' };

/**
 * Which provider hosts an address, judged from its domain — 'google' | 'microsoft' | null.
 *
 * null is the common and correct answer: a custom domain is as likely to be Workspace as it is
 * 365 or neither, so only the consumer domains are decided here. Used to CONTRADICT the stored
 * setup answer, never to silently overwrite it — that answer is what send_outreach gates on, so
 * changing it is the user's call and has to go through set_outreach_provider.
 */
function _inferMailboxProvider(email) {
    const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    if (!domain) return null;
    if (domain === 'gmail.com' || domain === 'googlemail.com') return 'google';
    // hotmail/live/outlook/msn run dozens of country domains (hotmail.co.uk, live.de, outlook.fr),
    // so match the family rather than trying to enumerate them.
    if (/^(hotmail|live|outlook|msn)\.[a-z.]+$/.test(domain)) return 'microsoft';
    return null;
}

// ?assistantId is what brings the user back HERE afterwards: oauth-integrations.ts carries it
// through the signed state and returns to /workspace.html?oauth_success=…&assistantId=…, which
// reopens this assistant on its Connections tab. Without it the callback falls back to the
// workspace-wide integrations page and the user loses their place.
// `returnTo` names WHERE inside the assistant the grant should land. Omitted (the Overview card's
// own links) it keeps the historic behaviour — back on the Connections tab. 'outreach' is used by
// the connect-your-inbox flow that starts from approving a lead: the user did not come here to
// manage connections, they came here to send one email, so the callback puts them back on the
// Outreach tab's Approved column where that lead is now waiting. The value is an opaque token, not
// a tab name — `state` is client-visible, so oauth-integrations.ts resolves it against its own
// allow-list rather than echoing whatever it is handed.
function _outreachConnectUrl(providerKey, returnTo) {
    const params = new URLSearchParams();
    if (window._currentAssistantId) params.set('assistantId', String(window._currentAssistantId));
    if (returnTo) params.set('returnTo', returnTo);
    const qs = params.toString();
    return `/api/oauth/${providerKey}/connect${qs ? `?${qs}` : ''}`;
}

// The address this workspace actually runs on. Business Information's billing email first (it is
// the address the user maintains and the one they expect this card to know), the signed-in user's
// own address as the fallback. Best-effort: a failure here just means no second opinion.
async function _workspaceEmailAddress() {
    try {
        const res = await fetch('/.netlify/functions/billing-information');
        if (res.ok) {
            const info = ((await res.json()) || {}).billingInfo;
            const email = info && typeof info.email === 'string' ? info.email.trim() : '';
            if (email) return email;
        }
    } catch { /* fall through to the session's own address */ }
    return String(window._currentUserEmail || '').trim();
}

/**
 * Lead Generator email-connect CTA. When the user chose to send outreach from their own inbox
 * (onboardingContext.outreachEmailProvider) but the account isn't connected, surface a prominent
 * Connect card above the onboarding summary.
 *
 * The provider named here is the SETUP ANSWER, not a detected fact, and the two can disagree: a
 * user whose only address is a gmail.com one was told "Connect your Microsoft account to send
 * outreach" with no clue where that came from or how to change it, because the answer is only
 * editable in a different sub-section (Operational Setup) that the card never mentions. So the
 * card now checks the answer against the workspace's actual address and against what is already
 * connected, and when they disagree it says so and offers the switch inline.
 *
 * Switching is TWO writes, never one: the OAuth grant AND the onboarding answer. send_outreach
 * gates on the answer, so a Gmail account connected while the answer still reads 'microsoft'
 * produces an assistant that looks connected and still never sends.
 */
async function _renderOutreachEmailConnect(data) {
    const anchor = document.getElementById('onboarding-summary');
    if (!anchor || !anchor.parentNode) return;
    const ID = 'outreach-email-connect-card';
    const existing = document.getElementById(ID);
    const provider = (data && data.context && typeof data.context === 'object')
        ? String(data.context.outreachEmailProvider || '') : '';

    // Only relevant when the user opted into sending outreach from their own inbox.
    if (provider !== 'google' && provider !== 'microsoft') { if (existing) existing.remove(); return; }

    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const card = existing || document.createElement('div');
    card.id = ID;
    card.className = 'mb-4';
    if (!existing) anchor.parentNode.insertBefore(card, anchor);

    const M = _OUTREACH_MAILBOXES[provider];
    const altKey = _OUTREACH_OTHER[provider];
    const ALT = _OUTREACH_MAILBOXES[altKey];

    card.innerHTML = `<div class="bg-white border border-gray-200 rounded-2xl p-5 text-sm text-gray-500">Checking your ${esc(M.brand)} connection…</div>`;

    // One status call covers BOTH providers — the endpoint returns every provider — so the card
    // can tell "nothing connected" from "the other one is connected and the answer is stale".
    let connected = false, accountName = null, altConnected = false, altAccountName = null;
    try {
        const res = await fetch('/api/oauth/status');
        if (res.ok) {
            const providers = ((await res.json()) || {}).providers || {};
            const g = providers[M.key];
            connected = !!(g && g.connected);
            accountName = g && g.accountName;
            const a = providers[ALT.key];
            altConnected = !!(a && a.connected);
            altAccountName = a && a.accountName;
        }
    } catch { /* treat as not connected → show the Connect CTA */ }

    // Guard against a stale re-render having replaced the node while we awaited.
    if (document.getElementById(ID) !== card) return;

    const switchBtn = (wanted, mode, label, cls) =>
        `<button type="button" data-outreach-switch="${esc(wanted)}" data-outreach-mode="${esc(mode)}" class="${cls}">${esc(label)}</button>`;
    const primaryCls = 'btn-primary shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition whitespace-nowrap cursor-pointer';
    const linkCls = 'text-xs font-bold text-emerald-700 hover:text-emerald-800 underline cursor-pointer';

    if (connected) {
        card.innerHTML = `<div class="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 flex items-start gap-3">
             <span class="text-xl shrink-0">✅</span>
             <div>
               <p class="font-bold text-gray-900 text-sm">${esc(M.brand)} connected — outreach sends automatically</p>
               <p class="text-sm text-gray-600 mt-0.5">Approving a lead emails your outreach from ${accountName ? `<span class="font-semibold text-gray-800">${esc(accountName)}</span>` : `your connected ${esc(M.brand)} account`} and sets a chase reminder on the Calendar.</p>
             </div>
           </div>`;
        _wireOutreachSwitches(card, data);
        return;
    }

    // Only worth asking who the workspace is once we know the answer's provider is NOT connected —
    // a working connection settles the question on its own.
    const knownEmail = await _workspaceEmailAddress();
    const inferred = _inferMailboxProvider(knownEmail);
    if (document.getElementById(ID) !== card) return;

    // The stale-answer case: the OTHER mailbox is already connected. Nothing needs authorising —
    // (and connecting this one too is refused: one sending mailbox at a time, Fix pipeline #72) —
    // the only thing standing between this assistant and a working send is the setup answer, so
    // offer to change just that rather than sending them through an OAuth round trip.
    if (altConnected) {
        card.innerHTML = `<div class="bg-amber-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
             <div class="flex items-start gap-3">
               <span class="text-xl shrink-0">📧</span>
               <div>
                 <p class="font-bold text-gray-900 text-sm">This assistant is set to send from ${esc(M.brand)}, but ${esc(ALT.brand)} is what's connected</p>
                 <p class="text-sm text-gray-600 mt-0.5">Your setup answer says outreach goes out through ${esc(M.account)}, and that account isn't connected — so approved leads are being handed back as drafts. ${altAccountName ? `<span class="font-semibold text-gray-800">${esc(altAccountName)}</span> is connected` : `Your ${esc(ALT.brand)} account is connected`} and can send instead.</p>
                 <p class="text-xs text-gray-500 mt-1.5">Switching changes this assistant's setup answer. You can also change it under When and how I post → “${esc('Send outreach emails from your own inbox?')}”.</p>
               </div>
             </div>
             <div class="shrink-0 flex flex-col items-stretch gap-2">
               ${switchBtn(altKey, 'answer-only', `Send from ${ALT.brand} instead`, primaryCls)}
               <p class="text-xs text-gray-500 text-center">To use ${esc(M.brand)}, disconnect ${esc(ALT.brand)} first on Connections — one mailbox at a time.</p>
             </div>
           </div>`;
        _wireOutreachSwitches(card, data);
        return;
    }

    // The contradicted-answer case: nothing is connected, and the workspace's own address is
    // plainly hosted by the other provider. Lead with the one the evidence points at.
    if (inferred && inferred !== provider) {
        card.innerHTML = `<div class="bg-amber-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
             <div class="flex items-start gap-3">
               <span class="text-xl shrink-0">📧</span>
               <div>
                 <p class="font-bold text-gray-900 text-sm">Connect the inbox your outreach should come from</p>
                 <p class="text-sm text-gray-600 mt-0.5">At setup this assistant was told to send through ${esc(M.account)}, but <span class="font-semibold text-gray-800">${esc(knownEmail)}</span> is ${esc(ALT.brand === 'Google' ? 'a Google address' : 'a Microsoft address')}. Connect ${esc(ALT.account)} and approved leads are emailed automatically, with a chase reminder set for you.</p>
                 <p class="text-xs text-gray-500 mt-1.5">Connecting ${esc(ALT.brand)} also switches this assistant's setup answer, so the two can't disagree. Sign in with the account the outreach should come from.</p>
               </div>
             </div>
             <div class="shrink-0 flex flex-col items-stretch gap-2">
               ${switchBtn(altKey, 'connect', ALT.cta, primaryCls)}
               <a href="${_outreachConnectUrl(M.key)}" class="text-xs font-bold text-gray-600 hover:text-gray-800 underline text-center">No — ${esc(M.cta)}</a>
             </div>
           </div>`;
        _wireOutreachSwitches(card, data);
        return;
    }

    // Nothing contradicts the setup answer — but still say where the answer came from and offer
    // the other provider, because being unable to find the switch is what made this card wrong.
    card.innerHTML = `<div class="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
             <div class="flex items-start gap-3">
               <span class="text-xl shrink-0">📧</span>
               <div>
                 <p class="font-bold text-gray-900 text-sm">Connect your ${esc(M.brand)} account to send outreach</p>
                 <p class="text-sm text-gray-600 mt-0.5">At setup you chose to send outreach from ${esc(M.account)}. Connect it and approved leads are emailed automatically, with a chase reminder set for you.</p>
                 <p class="text-xs text-gray-500 mt-1.5">Sign in with the ${esc(M.brand)} account the outreach should come from${provider === 'microsoft'
                    ? ' — if it is a work or school account, your IT administrator may need to approve the connection first.'
                    : '. Google’s screen names Be More Swan as the app asking for access; it is not a Be More Swan login.'}</p>
               </div>
             </div>
             <div class="shrink-0 flex flex-col items-stretch gap-2">
               <a href="${_outreachConnectUrl(M.key)}" class="${primaryCls}">${esc(M.cta)}</a>
               ${switchBtn(altKey, 'connect', `Use ${ALT.brand} instead`, linkCls + ' text-center')}
             </div>
           </div>`;
    _wireOutreachSwitches(card, data);
}

/**
 * Wire every [data-outreach-switch] control in the card.
 *
 * mode 'answer-only' changes the setup answer and repaints; mode 'connect' changes it and then
 * sends the user to that provider's OAuth. The answer is written FIRST in both cases — if the
 * grant succeeds and the answer write had failed, the assistant would come back looking connected
 * and still refuse to send, which is the exact confusion this card exists to end.
 */
function _wireOutreachSwitches(card, data) {
    card.querySelectorAll('[data-outreach-switch]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const wanted = btn.getAttribute('data-outreach-switch');
            const mode = btn.getAttribute('data-outreach-mode');
            const target = _OUTREACH_MAILBOXES[wanted];
            if (!target) return;
            btn.disabled = true;
            btn.style.opacity = '0.6';
            const saved = await _rqSetOutreachProvider(wanted);
            if (!saved) {
                btn.disabled = false;
                btn.style.opacity = '';
                window.showToast?.('Could not save that choice. Try again.', { icon: '⚠️' });
                return;
            }
            // Keep the in-memory assistant in step so a repaint (here or from any other renderer
            // reading data.context) does not show the answer we just replaced.
            if (data && data.context && typeof data.context === 'object') data.context.outreachEmailProvider = wanted;
            if (window.cachedContext && typeof window.cachedContext === 'object') window.cachedContext.outreachEmailProvider = wanted;
            if (mode === 'connect') { window.location.href = _outreachConnectUrl(target.key); return; }
            window.showToast?.(`Outreach will now send from ${target.brand}.`, { icon: '✅' });
            _renderOutreachEmailConnect(data);
        });
    });
}

// Role-specific "Quick Start Suggestions" for the Mandate tab — clickable bottleneck
// prompts (parity with Social Media Manager onboarding). Sourced from
// src/config/mandate-suggestions.js, keyed by roleKey with a social fallback. Clicking a
// chip writes the text into #edit_problem and dispatches 'input' so the existing autogrow +
// autosave handlers pick it up (persisting to onboardingContext.problem_statement, which the
// "Your Onboarding Answers" summary surfaces as "Your Bottleneck").
function _renderMandateSuggestions(data) {
    const wrap = document.getElementById('mandate-suggestions');
    const list = document.getElementById('mandate-suggestions-list');
    if (!wrap || !list) return;

    const registry = window.MandateSuggestions;
    const suggestions = (registry && typeof registry.get === 'function')
        ? registry.get(data && data.roleKey)
        : null;
    if (!Array.isArray(suggestions) || !suggestions.length) {
        wrap.classList.add('hidden');
        return;
    }

    const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    list.innerHTML = suggestions.map(s => `
      <button type="button" title="${esc(s.text)}"
        class="btn-secondary mandate-suggestion text-left text-sm border rounded-lg p-3 transition shadow-sm cursor-pointer">
        <span class="font-bold block mb-1">${esc(s.title)}</span>
        <span class="line-clamp-2 text-emerald-700">${esc(s.text)}</span>
      </button>`).join('');

    list.querySelectorAll('.mandate-suggestion').forEach((btn, i) => {
        btn.addEventListener('click', () => {
            const el = document.getElementById('edit_problem');
            if (!el) return;
            el.value = suggestions[i].text;
            _autoGrowField(el);
            // Route through the standard input event so triggerAutoSave (attachAutoSave) persists it.
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.focus();
        });
    });
    wrap.classList.remove('hidden');
}

// ── Role-aware dashboard (AssistantDashboardRegistry) ────────────
// Injects the role's KPI card copy and toggles the social-only UI modules
// declared in src/components/assistant-dashboard-registry.js. Unknown or
// missing roleKeys fall back to the registry's social_media_manager default
// (legacy assistants are all social), so the page always has a complete
// generic display; if the registry script isn't loaded we change nothing.
function _applyDashboardRegistry(data) {
    const registry = window.AssistantDashboardRegistry;
    const cfg = (registry && typeof registry.get === 'function') ? registry.get(data.roleKey) : null;
    if (!cfg) return;

    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text || ''; };
    (cfg.kpis || []).slice(0, 4).forEach((kpi, i) => {
        setText(`kpi-${i + 1}-label`, kpi.label || kpi.title);
        setText(`kpi-${i + 1}-title`, kpi.title);
        setText(`kpi-${i + 1}-desc`, kpi.desc);
    });
    // A role that declares fewer than four KPIs (the Video Producer has three, 2026-11-10) hides the
    // cards it doesn't fill, rather than leaving one with no label, and the row closes up.
    // The card's title: "Performance Metrics" unless the role names what its figures are (the Mystery Shopper's
    // are fixes and competitor changes, not performance — 2026-12-04).
    setText('metrics-title', cfg.metricsTitle || 'Performance Metrics');
    const kpiCount = Math.min(4, (cfg.kpis || []).length) || 4;
    ['engagement', 'reach', 'ctr', 'value'].forEach((k, i) => {
        document.getElementById(`kpi-card-${k}`)?.classList.toggle('hidden', i >= kpiCount);
    });
    const kpiGrid = document.getElementById('metrics-kpi-grid');
    if (kpiGrid) {
        kpiGrid.classList.toggle('lg:grid-cols-4', kpiCount === 4);
        kpiGrid.classList.toggle('lg:grid-cols-3', kpiCount === 3);
    }

    const mods = cfg.modules || {};
    const toggle = (id, show) => { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', !show); };
    // Action-bar buttons use `inline-flex`, which the compiled style.css orders AFTER
    // `.hidden` — so the `hidden` class alone does NOT hide them. Force it with an inline
    // display override (cleared when shown so the class layout wins again).
    const toggleBtn = (id, show) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('hidden', !show);
        el.style.display = show ? '' : 'none';
    };
    // Review Queue is a CORE tab on every assistant — the human-in-the-loop approval gate — so
    // it (and the Overview shortcut that opens it) is always shown. Its data model comes from
    // cfg.reviewQueue { kind: 'posts' | 'records', recordType? } and is read by _detailRq* and
    // _activateMainTab. Default to posts for any legacy/unknown role.
    // `__defaulted` marks the fallback for a role that HIDES its queue (the Brand Designer): it has
    // no post queue, so "posts" must not be read as "its rules reach post drafting".
    window._detailReviewQueue = cfg.reviewQueue || { kind: 'posts', __defaulted: !!cfg.hideReviewQueue };
    // Where this role's Rules actually reach, when the review-queue kind cannot say (registry
    // `rulesScope`): 'brief' = its drafting reads blueprint §4 (Email Marketing), 'designer' = the
    // Brand Designer's art direction and chat. Read by _applyAssistantRulesScope.
    window._detailRulesScope = cfg.rulesScope || null;
    // Role-chosen landing tab (SMM opens on its "Posts" pipeline); null → HTML default (Data Hub).
    window._detailDefaultMainTab = cfg.defaultMainTab || null;
    // The "Needs you" strip's source for this role: the review queue's count, the Brand Designer's
    // Briefs badge, the Video Producer's storyboards PLUS its review queue (it lands on Videos, so a
    // review-only count said "Nothing needs you" over two waiting storyboards — staging, 2026-10-31),
    // or nothing for a role with none. Its figures are reset per assistant.
    // cfg.needsYou: a role with no review queue whose own tab says what is waiting, so every role has the card
    // (owner, 2026-11-06: the Business Mentor's hero sat alone at full width with nothing beside it).
    window._detailNeedsYouSource = cfg.videosTab ? 'videos' : !cfg.hideReviewQueue ? 'review' : cfg.briefsTab ? 'briefs' : cfg.needsYou ? 'module' : null;
    window._detailNeedsYouModule = cfg.needsYou || null;
    _applyCompactHeader(cfg);
    _setupTabChat(cfg, data);
    window._detailNeedsYouOverride = 0;
    window._detailNeedsYouItems = [];
    window._detailNeedsYouSummary = null;   // the Leads board sets its own sentence (assistant-lead-board.js)
    window._detailNextUp = null;
    // Everything starts closed on each assistant's page (fold.js).
    window.Fold?.reset();
    // A role whose count arrives later still takes its place beside the hero from the start.
    if (window._detailNeedsYouSource === 'module') setTimeout(() => window._renderNeedsYou?.(), 0);
    // Results sits right after the landing tab: "your work, then how it is going". It was near the
    // end of a 6–8 tab row, past the fade on a phone (review, 2026-10-22). Moved in the DOM, so
    // keyboard order and the scroller follow; the view is re-injected per load, so it never stacks.
    {
        const landing = document.getElementById(`maintab-btn-${cfg.defaultMainTab || 'datahub'}`);
        const results = document.getElementById('maintab-btn-goals');
        if (landing && results && landing.parentNode === results.parentNode && landing.nextElementSibling !== results) {
            landing.after(results);
        }
    }
    // …except where a role's review IS another tab (cfg.hideReviewQueue): the Brand Designer's
    // approval gate is the option grid on its Briefs tab, and the default here would be an empty
    // SOCIAL post queue for an assistant that makes no posts.
    toggle('maintab-btn-review-queue', !cfg.hideReviewQueue);
    // A role with nothing dated to show (the Business Mentor) has no Calendar tab or card shortcut.
    toggle('maintab-btn-calendar', !cfg.hideCalendar);
    // A role whose campaigns carry their own targets (the Campaign Assistant) has no separate goals:
    // two places to set "what success is" was the confusion. The Goal Progress card goes with it.
    // "How is it going" in one place (owner, 2026-10-21 — trialled on Social Media, then every role):
    // the Goal Progress, Performance Metrics and Autopilot cards move off the top of the page into
    // the Goals tab, renamed "Results", above the goals themselves. Off the top, the page opens on
    // the work instead of screens of dashboard on a phone. The cards keep their ids, so everything
    // that fills them still does. A role may override with its own goalsTab.
    const goalsTab = cfg.goalsTab || { label: 'Results', bringsResults: true };
    window._detailResultsInGoalsTab = !!goalsTab.bringsResults;
    // A role without goals (cfg.hideGoals) keeps a Results tab when its results move there — just
    // without the goals section — so its figures still have a home.
    toggle('maintab-btn-goals', !cfg.hideGoals || window._detailResultsInGoalsTab);
    toggle('goal-progress-card', !cfg.hideGoals);
    toggle('tab-goals', !cfg.hideGoals);
    setText('maintab-btn-goals', goalsTab.label || 'Goals');
    // Where the Results tab sits. Its home in the markup is just before Activity; a role may pull it
    // forward with cfg.resultsTabAfter (the Lead Generator: straight after Outreach — owner,
    // 2026-10-27 — so the funnel reads find → leads → outreach → results). Re-placed
    // on EVERY apply, not only when the key is set: workspace.html reuses this view across
    // assistant switches, so a move made for one role would otherwise stick for the next.
    const goalsBtn = document.getElementById('maintab-btn-goals');
    const goalsAnchor = cfg.resultsTabAfter && document.getElementById(`maintab-btn-${cfg.resultsTabAfter}`);
    if (goalsBtn && goalsAnchor) goalsAnchor.after(goalsBtn);
    else if (goalsBtn) document.getElementById('maintab-btn-activity')?.before(goalsBtn);
    // …and the divider that marks Calendar and Activity as supporting views, on the same roles.
    const supportDivider = document.getElementById('maintab-support-divider');
    // Owner, 2026-11-07: no dividers in the tab row on any assistant — kept hidden (the markup stays for old links).
    if (supportDivider) { supportDivider.classList.add('hidden'); supportDivider.style.display = 'none'; }
    // Undo a "Goals & Metrics" layout left by the last assistant first: the moves below need #tab-goals in the panel.
    _layoutGoalsAndMetrics(false);
    if (window._detailResultsInGoalsTab) {
        const panel = document.getElementById('maintab-goals');
        const goalsList = document.getElementById('tab-goals');
        // #autopilot-status-card ("Your content") carries the Created / Scheduled / Published totals, Content by
        // platform and Audience (owner, 2026-10-21). Its Autopilot half is NOT moved here: it lives only in
        // Assistant Settings ▸ When and how I post (#autopilot-engine-card, Fix pipeline #112).
        ['goal-progress-card', 'performance-metrics-card', 'autopilot-status-card'].forEach((id) => {
            const card = document.getElementById(id);
            if (!card || !panel || !goalsList) return;
            card.style.order = ''; // the flex ordering belonged to the overview stack it has left
            panel.insertBefore(card, goalsList);
        });
        // In the tab it stands alone, so it needs the gap the status row's grid used to give it.
        document.getElementById('autopilot-status-card')?.classList.add('mb-8');
        // Connections is left alone in the status row: one column, so it isn't a half-width card.
        document.getElementById('overview-status-row')?.classList.remove('lg:grid-cols-2');
        if (cfg.goalsAndMetrics && !cfg.hideGoals) _layoutGoalsAndMetrics(true);
    }
    // Social/blog retire the Data Hub tab (cfg.hideDataHub) — and the action bar with the primary
    // action ("Create a Post") lives INSIDE that tab's panel. Hiding the tab button alone left the
    // panel itself visible whenever _activateMainTab hadn't run yet, so it leaked in under the tab
    // strip duplicating the Posts tab and its own header button. Gate every part of it on the flag.
    const showDataHub = !cfg.hideDataHub;
    toggle('maintab-datahub', showDataHub);
    // Review Queue tab header/columns adapt to the queue kind. Records queues (data-hub roles)
    // approve/schedule records — there's no "Posted" state and no post-generation button here.
    const rqIsRecords = window._detailReviewQueue.kind === 'records';
    // Per-role tab label override (Lead Generator → "Outreach", meeting note-taker → "Inbox");
    // defaults to "Review". The label has its own span, so this no longer has to pick the button's
    // leading text node out from under the count badge beside it.
    //
    // The plain label lands here; _detailRqRefreshRecordCounts re-writes it with the count once
    // the numbers arrive, the same way the Data Hub and Searches tabs do.
    const rqLabel = window._detailReviewQueue.label || 'Review';
    setText('detail-rq-heading', rqLabel);
    // The Be More Swan "i" explainer on the heading (explainers.js), when the role names one
    // (registry reviewQueue.explain). setText just replaced the text — and with it any old icon —
    // so clear the scanner's "done" mark; otherwise a heading reused from a role that had an icon
    // would never get this role's. The MutationObserver rescan adds the icon.
    const rqHeading = document.getElementById('detail-rq-heading');
    if (rqHeading) {
        rqHeading.removeAttribute('data-explain-ready');
        if (window._detailReviewQueue.explain) rqHeading.setAttribute('data-explain', window._detailReviewQueue.explain);
        else rqHeading.removeAttribute('data-explain');
    }
    setText('review-queue-tab-label', rqLabel);
    // ⚠️ Count NOW, not on first activation. _detailRqRefreshRecordCounts was only ever reached
    // through _activateMainTab('review-queue'), so "Outreach (23)" — and all four column badges —
    // were blank until the user clicked the tab, and only that tab. Every other tab in the lead
    // strip (Searches, Enrichment, Conversations) already loads its own count at init, so Outreach
    // was the one button in the row that said nothing about itself, and the user had to open it to
    // find out whether it was worth opening.
    //
    // Records queues only. A posts queue counts one column per request (_detailRqColumnCount), so
    // priming it eagerly would be five or six fetches on every assistant page load for a number
    // nothing renders until the tab opens — the records path is two, and it is the one that feeds
    // a tab label. Fire-and-forget: counts are ambient, and this must never delay the page.
    if (window._detailReviewQueue.kind === 'records') window._detailRqRefreshColumnCounts?.();
    // Lifecycle column labels. A role may rename any of them via reviewQueue.columnLabels, keyed by
    // the column's `data-status` — the Lead Generator renames "Scheduled" to "Awaiting reply",
    // because on that role the state means the email has ALREADY gone and what is scheduled is the
    // chase reminder.
    //
    // ⚠️ Always assigned, never only-when-overridden: this page persists across assistant switches
    // (workspace.html loadView reuses the view), so a label left over from the previously-viewed
    // role would stick. `_RQ_COLUMN_LABELS` is the default every role falls back to.
    //
    // Only the leading TEXT NODE is rewritten — each button also holds a count badge span, and
    // setting textContent would delete it. Same trap, and same fix, as the tab button above.
    const rqColumnLabels = window._detailReviewQueue.columnLabels || {};
    for (const [status, fallback] of Object.entries(_RQ_COLUMN_LABELS)) {
        const colBtn = document.querySelector(`.detail-rq-col[data-status="${status}"]`);
        if (!colBtn) continue;
        const textNode = [...colBtn.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
        if (textNode) textNode.nodeValue = `${rqColumnLabels[status] || fallback}\n          `;
    }
    const rqIsBlog = window._detailReviewQueue.source === 'blog_posts';
    const rqIsNewsletter = window._detailReviewQueue.source === 'newsletter_issues';
    const rqIsMailbox = window._detailReviewQueue.source === 'mailbox';
    // A role can override the subtitle from the registry (reviewQueue.subtitle) when the generic
    // copy would misdescribe what its Approve button actually does.
    setText('detail-rq-subtitle', window._detailReviewQueue.subtitle
        ? window._detailReviewQueue.subtitle
        : rqIsRecords
        ? 'Records this assistant produced, awaiting your approval — approve, schedule or reject before anything acts on them.'
        : rqIsBlog
            ? 'Long-form drafts awaiting your review — open one in Blog Studio to edit and approve it. Nothing publishes until you approve it.'
            // Says "sent to your subscribers", not "scheduled": approving an issue is the decision
            // to email real people, and the copy over the Approve button should say so.
            : rqIsNewsletter
                ? 'Emails awaiting your review — open in the Email Studio to edit and approve before anything is sent to your subscribers.'
                : 'Items awaiting your review — approve, edit or reject before anything is scheduled.');
    // One header row (owner, 2026-11-06, as on the Briefs tab): the description moves into the
    // heading's ⓘ, joined to the role's own explainer when it names one. Without the explainer
    // script the line stays visible under the heading instead.
    {
        const sub = document.getElementById('detail-rq-subtitle');
        const about = sub?.textContent.trim() || '';
        const G = window.BMSExplainers?.GLOSSARY;
        const base = window._detailReviewQueue.explain && G?.[window._detailReviewQueue.explain];
        const into = !!(rqHeading && G && about);
        if (into) {
            G['detail-rq-about'] = { term: base?.term || rqLabel, emoji: base?.emoji || '✅', plain: base ? `${base.plain} ${about}` : about, ...(base?.example ? { example: base.example } : {}) };
            rqHeading.removeAttribute('data-explain-ready');
            rqHeading.setAttribute('data-explain', 'detail-rq-about');
        }
        if (sub) { sub.classList.toggle('hidden', into); sub.style.display = into ? 'none' : ''; }
    }
    // Records queues have no post-generation button; blog re-points it at Blog Studio. A records
    // queue may name its own (registry reviewQueue.newAction): the Meeting Note Taker's "New meeting".
    const rqNew = rqIsRecords ? window._detailReviewQueue.newAction : null;
    // The Email Assistant's Review has nothing to create: a reply starts from an email on the Emails tab.
    toggleBtn('detail-rq-primary-btn', !rqIsMailbox && (!rqIsRecords || !!rqNew));
    // ⚠️ A property handler beats the HTML's onclick="openGeneratePostSheet()", and a slow earlier
    // load can wire this page's button before this render runs: open the Meeting Note Taker, move on
    // to Felix before its context arrives, and Felix's "New post" opened "New meeting" (staging,
    // 2026-11-19). Put the default back on every render; the branches below (newAction, blog,
    // newsletter) set their own again. Not `onclick = null`: that also drops the attribute's own
    // handler (same slot), and the button then did nothing. No args: the event must not reach
    // openGeneratePostSheet(explicitAssistantId).
    const rqPrimaryBtn = document.getElementById('detail-rq-primary-btn');
    if (rqPrimaryBtn) rqPrimaryBtn.onclick = () => window.openGeneratePostSheet?.();
    if (rqNew) {
        setText('detail-rq-primary-label', rqNew.label);
        if (rqPrimaryBtn) rqPrimaryBtn.onclick = () => _openRoleForm(rqNew.kind, data);
    }
    // The Note Taker joins a call itself (docs/note-taker-bot-plan.md step 3): "Send to a call" + the Live & upcoming
    // strip. The component shows nothing unless the meeting_bot flag is on; every other role clears it.
    if (data.roleKey === 'meeting_note_taker') window.MeetingBots?.mount({ assistantId: data.id, assistantName: data.name });
    else window.MeetingBots?.unmount();
    toggle('detail-rq-col-posted', !rqIsRecords);
    // 'Needs attention' is a POST state (a publish that failed). Records have no publish attempt,
    // and _RQ_RECORD_STATE has no key for it — so on a records queue the column sent
    // approvalStatus=undefined, which assistant-records.ts rejects as a filter and answers with
    // EVERY record of that type. On the Lead Generator that meant the whole lead table rendered
    // under "Needs attention", in no particular state, with no buttons on any card.
    toggle('detail-rq-col-attention', !rqIsRecords);
    // 'approved' is only a real resting state for records queues. For posts, approve-post.ts moves
    // the post straight to 'scheduled' (approval IS the scheduling act), so the column would always
    // be empty — hide it rather than show a permanently blank tab.
    // ⚠️ 'approved' IS a real resting state for a newsletter, unlike a post. approve-post.ts moves a
    // post straight to 'scheduled' (approval IS the scheduling act), but an approved ISSUE waits
    // for someone to press Send now or for its scheduled time — hiding the column would hide every
    // issue sitting in exactly that state.
    toggle('detail-rq-col-approved', rqIsRecords || rqIsNewsletter);
    // "Sent" for emails and "Published" for blogs (set below); every other role keeps "Posted".
    setText('detail-rq-col-label-posted', 'Posted');
    const setupBtn = document.getElementById('detail-rq-col-setup');
    if (setupBtn) { setupBtn.classList.toggle('hidden', !rqIsBlog); setupBtn.style.display = rqIsBlog ? '' : 'none'; }
    const setupDivider = document.getElementById('detail-rq-setup-divider');
    if (setupDivider) setupDivider.style.display = rqIsBlog ? '' : 'none';
    // Named after the role's own tab ("Emails", "Outreach"…) — every non-blog role was announced
    // as "Posts by stage" (review, 2026-10-22).
    document.querySelector('#maintab-review-queue [role="tablist"]')?.setAttribute('aria-label',
        `${(window._detailReviewQueue || {}).label || (rqIsBlog ? 'Blogs' : 'Posts')} by stage`);
    if (rqIsBlog) {
        setText('detail-rq-primary-label', 'New blog post');
        setText('detail-rq-col-label-posted', 'Published');
        const rqBtn = document.getElementById('detail-rq-primary-btn');
        if (rqBtn) rqBtn.onclick = () => { window.openBlogStudio?.({ assistantId: data.id }); };
    } else if (rqIsNewsletter) {
        setText('detail-rq-primary-label', 'New email');
        setText('detail-rq-col-label-posted', 'Sent');
        const rqBtn = document.getElementById('detail-rq-primary-btn');
        if (rqBtn) rqBtn.onclick = () => { window._newsletterAssistantId = window._currentAssistantId || null; window.loadView?.('newsletter'); };
    } else if (!rqIsRecords) {
        // Posts queues: keep the in-queue CTA in step with the header ("Create a Post" for SMM).
        setText('detail-rq-primary-label', cfg.primaryAction?.label || 'New post');
    }

    // The Lead Generator's "Review Lead Ideas" is no longer wired here: like "Find New Leads"
    // before it, the button moved out of this (Leads tab) action bar into the Searches toolbar,
    // and assistant-signal-inbox.js init()s the component itself on click. registry.ideasReview
    // still carries the config; the inbox reads it from the registry directly.
    // Lead Generator "Find New Leads" — outbound discovery campaigns. No longer wired here: the
    // button moved out of this (Leads tab) action bar into the Signal Inbox toolbar, and
    // assistant-signal-inbox.js init()s the component itself on click. registry.discoveryCampaigns
    // still carries the config; the inbox reads it from the registry directly.
    // hasScheduleCard lets a role keep its calendar presence (hasPostingSchedule) without the social
    // schedule controls its engine does not read (the Email Marketing Assistant).
    toggle('module-posting-schedule', mods.hasPostingSchedule !== false && mods.hasScheduleCard !== false);
    _applyScheduleModuleCopy(data.roleKey);
    // Autopilot status card (Overview) rides the same signal as the Posting Schedule it summarises —
    // only roles with a scheduled posting cadence have an autopilot to surface. Its neighbour, the
    // Connections card, hides itself once integrations.js knows whether this role has any connectors.
    toggle('autopilot-status-card', mods.hasPostingSchedule !== false);
    // …and its Autopilot half, which shows only in Assistant Settings ▸ When and how I post (Fix pipeline #112).
    toggle('autopilot-engine-card', mods.hasPostingSchedule !== false);
    window._syncStatusRow();
    toggle('module-social-strategy', mods.hasSocialStrategy !== false);

    // Overview — the post-based Impact & ROI card is meaningless for non-social roles (they publish
    // nothing); their role KPI cards carry the Overview instead. A dataset flag makes the hide stick
    // even though _fetchAndRenderAssistantMetrics runs asynchronously and would otherwise un-hide it.
    // Issue #206: the Time/Money strip moved into the always-visible hero header, so it needs the
    // same role gate — otherwise a non-social role shows a permanent "—" ROI strip under its name.
    const impactOn = mods.hasImpactRoi !== false;
    for (const id of ['autopilot-platform-breakdown', 'detail-roi-strip']) {
        const node = document.getElementById(id);
        if (!node) continue;
        if (impactOn) { delete node.dataset.roleHidden; }
        else { node.dataset.roleHidden = '1'; node.classList.add('hidden'); }
    }
    // A role with its OWN ROI source (registry `roiSource`, e.g. the Lead Generator's ledger-backed
    // figures) gets the strip back — and only the strip. The platform breakdown beside it stays
    // role-hidden above, because that one really is about posts.
    //
    // ⚠️ The dataset flag has to be cleared, not just the class: _fetchAndRenderAssistantMetrics
    // re-checks `roleHidden` after its await and would re-hide the strip underneath us.
    const roiStripNode = document.getElementById('detail-roi-strip');
    if (roiStripNode && cfg.roiSource) {
        delete roiStripNode.dataset.roleHidden;
        roiStripNode.dataset.roiSource = cfg.roiSource;
    } else if (roiStripNode) {
        delete roiStripNode.dataset.roiSource;
    }
    // Profile ▸ Creative Brief — the marketing cards (objective/CTA, audience/voice/pillars,
    // reference style) and the Sales Context playbook. Business Information & the AI-disclosure
    // cards stay for every role, so the tab itself is never hidden.
    toggle('module-creative-objective', mods.hasCreativeBrief !== false);
    toggle('module-creative-audience', mods.hasCreativeBrief !== false);
    toggle('module-reference-style', mods.hasCreativeBrief !== false);
    toggle('module-sales-context', mods.hasSalesContext !== false);
    // Profile ▸ Brand Safety ▸ Empty-Library Draft Fallback, and Notifications ▸ Review-alert
    // cadence — both only make sense when there's a posting Review Queue.
    toggle('module-empty-library', mods.hasEmptyLibraryFallback !== false);
    toggle('module-review-cadence', mods.hasReviewCadence !== false);
    // Operating File nav-card subtitles — when the social cards inside are hidden, the subtitle
    // shouldn't promise them. For these roles the card keeps only the voice builder / content mix
    // (Blog, Email); the brand moved to its own "Your brand" card (2026-11-06), and a role with neither
    // loses the card altogether — _syncStrategyCard, once the data has said which cards show.
    if (mods.hasCreativeBrief === false) {
        setText('opcard-strategy-title', 'How I write');
        setText('opcard-strategy-sub', 'Voice and the kinds of piece I write');
        // "When and how I post" is the social role's card; every other role's is about its work.
        setText('opcard-operation-title', 'When and how I work');
        setText('operation-heading', 'When and how I work');
    }
    if (mods.hasPostingSchedule === false) {
        setText('opcard-operation-sub', 'Trigger and content source');
    }

    // Automation (autonomous posting + media sources) — entirely post/media-centric, lives in the
    // profile's Operational Setup section (issue #194: moved out of its own main tab).
    toggle('module-content-automation', mods.hasContentAutomation !== false);

    // Overview primary action — relabel + rebind by role. 'chat' opens the assistant's chat intake
    // (how Data Hub roles receive work); the Blog Writer opens the Blog Studio modal (authored as
    // the user, this assistant supporting); anything else keeps the post-generation sheet.
    const pa = cfg.primaryAction;
    const paBtn = document.getElementById('btn-primary-action');
    const paLabel = document.getElementById('primary-action-label');
    // Issue #177: the button starts hidden in markup (its label/onclick are the SMM defaults) —
    // reveal it only now that the role-specific label/handler below are actually being applied.
    // Roles with no Data Hub tab (social/blog) never reveal it at all: the panel it sits in is
    // hidden for them, and the Posts/Blogs tab header already carries the same "Create a Post".
    //
    // A role may also decline the button outright by omitting cfg.primaryAction (the Lead
    // Generator: its work arrives from the Searches tab and its scoring is automatic, so a manual
    // "do the thing" button had nothing to trigger). That MUST hide it rather than fall through —
    // the branches below only relabel/rebind when they have something to apply, so revealing it
    // with no config would ship the markup's SMM defaults: an "Assign New Task" button wired to
    // the post-generation sheet on a role that cannot post.
    const showPrimaryAction = showDataHub && (!!pa || data.roleKey === 'blog_writer');
    toggleBtn('btn-primary-action', showPrimaryAction);
    // This is now the bar's only child, so the bar lives and dies with it — drop it rather than
    // leave an empty row holding open its bottom margin above the records table. toggleBtn, not
    // toggle: the bar carries `flex`, and while `.hidden` currently wins over `.flex` in the
    // compiled style.css it loses to `.inline-flex` — which side of that line a utility lands on is
    // an artefact of build order, so force the display rather than bet the layout on it surviving
    // the next CSS rebuild.
    toggleBtn('detail-action-bar', showPrimaryAction);
    if (data.roleKey === 'blog_writer') {
        if (paLabel) paLabel.textContent = 'New blog post';
        if (paBtn) paBtn.onclick = () => { if (window.openBlogStudio) window.openBlogStudio({ assistantId: data.id }); };
    } else if (data.roleKey === 'newsletter_editor') {
        // The Email Studio is a VIEW rather than a modal (unlike Blog Studio): an issue is
        // edited alongside its list and its audience, which does not fit a dialog. Routed through
        // the workspace router so it is a view swap, not a page reload that drops app state.
        if (paLabel) paLabel.textContent = 'New email';
        // ⚠️ Hand the Studio the assistant on the way in. Without it the Studio has no name to put
        // on its buttons ("the assistant" about somebody the user named themselves) AND every issue
        // it creates has a null assistant_id — invisible on the Issues tab of the very page the
        // user just left, which filters by it.
        if (paBtn) paBtn.onclick = () => { window._newsletterAssistantId = data.id; window.loadView?.('newsletter'); };
    } else if (pa) {
        if (paLabel) paLabel.textContent = pa.label || 'Assign New Task';
        if (paBtn) {
            if (pa.kind === 'meetingForm') {
                paBtn.onclick = () => _openRoleForm(pa.kind, data);
            } else if (pa.kind === 'chat') {
                // The same pop-up as the header Chat button — this was a full page load, so the two
                // doors into one conversation behaved differently (review, 2026-10-22).
                paBtn.onclick = () => {
                    // A button worded as a question asks it (the Shopkeeper). Where the chat is docked beside
                    // this tab, ask it there: a pop-up over the same conversation would be a second door.
                    const dock = pa.send && _tabChat?.dock?.connected?.() && _tabChat.docksOn(document.querySelector('.main-tab-btn.active-tab')?.dataset.maintab) ? _tabChat.dock : null;
                    if (dock) { dock.ask(pa.send); return; }
                    // No question to ask: bring up the docked chat on screen, as the menu's Chat does (#114).
                    if (!pa.send && window.ChatPane?.focusOnScreen?.()) return;
                    if (typeof window.openAssistantChat === 'function') window.openAssistantChat({ assistantId: data.id, ...(pa.send ? { send: pa.send } : {}) });
                    else window.location.href = `assistant-chat.html?assistantId=${data.id}`;
                };
            } else {
                // Pass the id the same way the blog branch above does, rather than leaning on the
                // _currentAssistantId global — this handler closes over the assistant it was built
                // for, so it should say so.
                paBtn.onclick = () => { if (window.openGeneratePostSheet) window.openGeneratePostSheet(data.id); };
            }
        }
    }

    // Data Hub tab — a CORE tab on every assistant (its workspace/database). Every role now has
    // a hubTab: records (Leads / Ledger / …) for data-hub roles, or a content library
    // (kind:'content_library') for social/blog. Always shown; label + data model come from hub.
    const hub = cfg.hubTab;
    // showDataHub is resolved up with the review-queue block above — social roles retire the
    // "Content Library" tab (cfg.hideDataHub) because the Posts pipeline now owns the full post
    // lifecycle, so there's nothing left for a separate library tab to show.
    toggle('maintab-btn-datahub', showDataHub);
    if (hub && showDataHub) {
        setText('datahub-tab-label', hub.label);
        // The Email Assistant's tab is the owner's sorted email, not assistant_records (assistant-mailbox.js).
        // The Shopkeeper's tab is the workspace's shop (assistant-shop.js → shop.ts), not assistant_records either.
        window._detailHubKind = hub.kind || 'records';
        if (hub.kind === 'mailbox') window.AssistantMailbox?.init({ hub, assistantId: data.id, assistantName: data.name });
        else if (hub.kind === 'shop') window.AssistantShop?.init({ hub, assistantId: data.id, assistantName: data.name });
        else window.AssistantDataHub?.init({ hub, assistantId: data.id, assistantName: data.name });
    }

    // Calendar tab — a CORE tab on every assistant, scoped to just this assistant. Registered
    // here with the assistant id; rendered lazily on first _activateMainTab('calendar').
    window.AssistantCalendar?.register({ assistantId: data.id, roleKey: data.roleKey });

    // Knowledge Base tab — only roles with a kbTab config (tier1_support_agent):
    // the articles that ground the assistant's Resolved answers (KB phase).
    const kb = cfg.kbTab;
    toggle('maintab-btn-kb', !!kb);
    if (kb) {
        setText('kb-tab-label', kb.label);
        window.AssistantKnowledgeBase?.init({ kb, assistantId: data.id });
    }

    // Campaigns tab — Campaign Assistant only (campaignsTab: campaign_orchestrator): one row per
    // campaign, and the only place a campaign can be started. init() loads eagerly because its
    // counts drive both the tab badge AND the Budget & Control strip, which sits above the tab bar
    // and is therefore visible from tabs that never activate this one. The panel itself renders
    // lazily on first _activateMainTab('campaigns').
    // Email campaigns — the Email Marketing Assistant's automatic series (emailCampaignsTab).
    toggle('maintab-btn-email-campaigns', !!cfg.emailCampaignsTab);
    if (cfg.emailCampaignsTab) window.AssistantEmailCampaigns?.init({ assistantId: data.id });

    const campaignsTab = cfg.campaignsTab;
    toggle('maintab-btn-campaigns', !!campaignsTab);
    if (campaignsTab) {
        setText('campaigns-tab-label', campaignsTab.label || 'Campaigns');
        window.AssistantCampaigns?.init({ assistantId: data.id, cfg: campaignsTab, assistantName: data.name });
    } else {
        // The strip lives outside the tab, so hiding the tab button is not enough to hide it. Every
        // other role must never see a capacity meter for a feature it does not have.
        document.getElementById('campaign-control-strip')?.classList.add('hidden');
    }

    // Suggestions tab — Business Mentor only (mentorTab: business_mentor): what it suggests, by stage
    // (assistant-mentor-overview.js → mentor.ts). The same module paints
    // Reviews and Customers on its Results tab, and "What I can see" in its Assistant Settings.
    const mentorTab = cfg.mentorTab;
    toggle('maintab-btn-mentor', !!mentorTab);
    const mentorResultsHost = document.getElementById('mentor-results-host');
    const mentorSeesCard = document.querySelector('#tab-profile-home .detail-tab-btn[data-tab="mentorsees"]');
    [mentorResultsHost, mentorSeesCard].forEach((el) => {
        if (!el) return;
        el.classList.toggle('hidden', !mentorTab);
        el.style.display = mentorTab ? '' : 'none';
    });
    if (mentorTab) {
        setText('mentor-tab-label', mentorTab.label || 'Suggestions');
        window.AssistantMentorOverview?.init({ assistantId: data.id, assistantName: data.name });
    }
    // Plan tab — Business Mentor only (mentorPlanTab): plans, calculator, research, playbook (assistant-mentor-plan.js).
    const mentorPlanTab = cfg.mentorPlanTab;
    toggle('maintab-btn-mentorplan', !!mentorPlanTab);
    if (mentorPlanTab) {
        setText('mentorplan-tab-label', mentorPlanTab.label || 'Plan');
        window.AssistantMentorPlan?.init({ assistantId: data.id, assistantName: data.name });
    }
    // Commitments — Business Mentor only (mentorCommitments): top of its Results tab (mentor-commitments.js).
    const commitHost = document.getElementById('mentor-commitments-host');
    if (commitHost) {
        commitHost.classList.toggle('hidden', !cfg.mentorCommitments);
        commitHost.style.display = cfg.mentorCommitments ? '' : 'none';
        if (cfg.mentorCommitments) window.MentorCommitments?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Briefs tab — Brand Designer only (briefsTab: brand_designer). init() loads eagerly: the count
    // of briefs waiting for a decision is the tab badge, visible from every tab.
    const briefsTab = cfg.briefsTab;
    toggle('maintab-btn-briefs', !!briefsTab);
    if (briefsTab) {
        setText('briefs-tab-label', briefsTab.label || 'Briefs');
        window.AssistantBriefs?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Videos tab — Video Producer only (videosTab: video_producer). init() loads eagerly: the count of
    // storyboards waiting for the owner is the tab badge, visible from every tab.
    const videosTab = cfg.videosTab;
    toggle('maintab-btn-videos', !!videosTab);
    if (videosTab) {
        setText('videos-tab-label', videosTab.label || 'Videos');
        window.AssistantVideos?.init({ assistantId: data.id, assistantName: data.name, setup: data.context });
    }

    // Website tab — Mystery Shopper only (siteAuditTab: mystery_shopper). init() loads eagerly: the
    // count of fixes waiting for a decision is the tab badge, visible from every tab.
    // Website tab — Website Assistant only (siteEditorTab: website_assistant).
    const siteEditorTab = cfg.siteEditorTab;
    toggle('maintab-btn-sitebuilder', !!siteEditorTab);
    // Enquiries always; Orders and Bookings once the editor knows the site's features (it re-toggles).
    toggle('maintab-btn-siteenquiries', !!siteEditorTab);
    toggle('maintab-btn-siteorders', !!siteEditorTab);
    toggle('maintab-btn-sitebookings', !!siteEditorTab);
    // Listings: shown by the editor once the site lists things (the feature, or a listings section).
    toggle('maintab-btn-sitelistings', false);
    if (siteEditorTab) {
        setText('sitebuilder-tab-label', siteEditorTab.label || 'Website');
        siteEditor((ed) => ed.init({ assistantId: data.id, assistantName: data.name }));
    }

    const siteAuditTab = cfg.siteAuditTab;
    toggle('maintab-btn-website', !!siteAuditTab);
    if (siteAuditTab) {
        setText('website-tab-label', siteAuditTab.label || 'Website');
        window.AssistantSiteAudit?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Leads board — lead roles only (leadBoard: lead_qualifier), docs/lead-board-plan.md. PREVIEW until
    // step 5: shown only when the registry enables it or this browser opted in (window.LeadBoardFlag,
    // ?leadBoard=1). It is then the landing tab; the old All leads / Outreach tabs stay beside it.
    // ⚠️ reset() on every other role: the view is reused across assistant switches.
    const leadBoardOn = !!cfg.leadBoard && !!window.LeadBoardFlag?.isOn(cfg.leadBoard);
    toggle('maintab-btn-leadboard', leadBoardOn);
    if (leadBoardOn) {
        setText('leadboard-tab-label', cfg.leadBoard.label || 'Leads');
        window.AssistantLeadBoard?.init({ assistantId: data.id, assistantName: data.name });
        const btn = document.getElementById('maintab-btn-leadboard');
        const tabsRow = btn?.parentNode;
        if (btn && tabsRow && tabsRow.firstElementChild !== btn) tabsRow.insertBefore(btn, tabsRow.firstElementChild);
        window._detailDefaultMainTab = 'leadboard';
        // The page's Needs-you card counts what the BOARD says is waiting (to approve + replies),
        // fed by assistant-lead-board.js setBadge, and opens Leads — not Outreach's pending total.
        window._detailNeedsYouSource = 'module';
        window._detailNeedsYouModule = { tab: 'leadboard', where: 'Leads' };
    } else {
        window.AssistantLeadBoard?.reset?.();
    }

    // Signal Inbox tab — lead roles only (signalInbox: lead_qualifier): everything that came IN
    // before it became a lead. init() loads eagerly because its counts drive the tab badge;
    // the panel itself renders lazily on first _activateMainTab('signals').
    const signalInbox = cfg.signalInbox;
    toggle('maintab-btn-signals', !!signalInbox);
    if (signalInbox) {
        setText('signals-tab-label', signalInbox.label || 'Searches');
        window.AssistantSignalInbox?.init({ assistantId: data.id, cfg: signalInbox });
    }

    // Discussions tab — lead roles only (discussionsTab: lead_qualifier): forum threads worth replying
    // to. init() loads eagerly because the count of new threads is the tab badge.
    const discussionsTab = cfg.discussionsTab;
    toggle('maintab-btn-discussions', !!discussionsTab);
    if (discussionsTab) {
        setText('discussions-tab-label', discussionsTab.label || 'Discussions');
        window.AssistantDiscussions?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Engagement tab — Social Media only (engagementTab: social_media_manager; owner 2026-12-21). One tab
    // for the Comments, Engage and Messages sources, in two sections (assistant-engagement.js): Replies
    // (comments + messages) and Join conversations (Engage). Each source still loads eagerly, because the
    // tab badge adds up what waits in all three, and each says whether it shows: messages hide on a server
    // where they're switched off (META_MESSAGING_ENABLED) and nothing has ever arrived, Engage hides while
    // the engage_tab flag is off (docs/engage-tab-plan.md).
    const engagementTab = cfg.engagementTab;
    toggle('maintab-btn-engagement', !!engagementTab);
    if (engagementTab) {
        setText('engagement-tab-label', engagementTab.label || 'Engagement');
        window.AssistantEngagement?.init({ assistantId: data.id, assistantName: data.name });
        if (cfg.commentsTab) window.AssistantComments?.init({ assistantId: data.id, assistantName: data.name });
        if (cfg.engageTab) window.AssistantEngage?.init({ assistantId: data.id, assistantName: data.name });
        if (cfg.messagesTab) window.AssistantMessages?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Watch list tab — lead roles only (watchListTab: lead_qualifier): Companies House news on customers,
    // leads and companies added by hand. init() loads eagerly: the week's news count is the tab badge.
    const watchListTab = cfg.watchListTab;
    toggle('maintab-btn-watchlist', !!watchListTab);
    if (watchListTab) {
        setText('watchlist-tab-label', watchListTab.label || 'Watch list');
        window.AssistantWatchList?.init({ assistantId: data.id, assistantName: data.name });
    }

    // Staged Outreach — lead roles only (reviewQueue.staged: lead_qualifier). The Outreach tab is
    // laid out as the steps a lead goes through (assistant-lead-outreach.js), and its Following up /
    // Replied / Finished stages are the conversations list (assistant-lead-threads.js), which loads
    // now because the stage strip's counts come from it. This replaced the Conversations tab.
    // ⚠️ reset() on every other role: this view is reused across assistant switches, and a strip
    // left over from a Lead Generator would hide another role's lifecycle columns.
    if ((cfg.reviewQueue || {}).staged) {
        window.AssistantLeadOutreach?.init({ assistantId: data.id });
        window.AssistantLeadThreads?.init({ assistantId: data.id });
    } else {
        window.AssistantLeadOutreach?.reset();
    }
    // The Email Assistant's Review is ONE list (assistant-mailbox.js renderReview), not lifecycle columns.
    // After the reset() above, which shows the strip again for every other role.
    if ((cfg.reviewQueue || {}).source === 'mailbox') {
        const strip = document.getElementById('detail-rq-colstrip');
        if (strip) { strip.classList.add('hidden'); strip.style.display = 'none'; }
        // Its count (badge, Needs-you card, pop-up) comes from _prefetchDetailRqBadge's 'mailbox' branch.
    }

    // Strategy tab — lead roles only (strategyTab: lead_qualifier) AND gated on the
    // `strategy_agent` plan feature, which is DEFAULT OFF. The registry entry is necessary but not
    // sufficient: init() asks the server whether the workspace has the feature and reveals its own
    // tab button only if so, because there is no client-side feature map to check here.
    const strategy = cfg.strategyTab;
    // Profile ▸ Operational Setup ▸ Strategy Proposals rides the SAME registry declaration as the
    // tab, deliberately: a role that gets the tab gets the consent switch for it, with no second
    // list to keep in step. Shown even when the workspace isn't entitled — the card locks itself
    // (🔒 chip, disabled switch) rather than vanishing, so the setting is discoverable before the
    // plan has it. Do not narrow this to a roleKey.
    toggle('module-strategy-agent', !!strategy);
    if (strategy) {
        setText('strategy-tab-label', strategy.label || 'Strategy');
        window.AssistantStrategy?.init({ assistantId: data.id, cfg: strategy });
    } else {
        toggle('maintab-btn-strategy', false);
    }

    // The "Ask your memory" panel was initialised here, off cfg.memoryPanel. Both the registry key
    // and the component are gone — see the note on the lead_qualifier block in
    // assistant-dashboard-registry.js for why a second question box inside the Leads tab was worse
    // than none.

    // Inspo tab — only the content roles (inspoTab: social_media_manager, blog_writer):
    // the styles/tones/ideas the assistant studies and applies to every draft.
    const inspo = cfg.inspoTab;
    toggle('maintab-btn-inspo', !!inspo);
    if (inspo) {
        setText('inspo-tab-label', inspo.label);
        // roleKey/name/role are for the card's "Write a … from this" button, which opens this
        // assistant's chat seeded with the item — the wording and the chat header both come
        // from the role, so a Blog Writer is never asked for a "social post".
        window.AssistantInspo?.init({
            inspo, assistantId: data.id,
            roleKey: data.roleKey, assistantName: data.name, assistantRole: data.role,
        });
    }

    // My Content tab — the roles that make or use media (myContentTab: social_media_manager,
    // blog_writer, brand_designer, video_producer): the content library (issue #213).
    // `type` = the media type it opens on (the Video Producer's videos), read by assistant-my-content.js.
    const myContent = cfg.myContentTab;
    toggle('maintab-btn-mycontent', !!myContent);
    if (myContent) setText('mycontent-tab-label', myContent.label);
    const mcHost = document.getElementById('mycontent-host');
    if (mcHost) mcHost.dataset.type = (myContent && myContent.type) || '';
}

// Blog / Email set-up answers that are RECORDS now (content_pillars rows, src/utils/pillar-profiles.ts):
// shown as a list in Operational Setup and never sent by the autosave (the server keeps the derived text).
const _TOPIC_RECORD_KEYS = ['blogTopics', 'newsletterTopics'];

// Steps from the role's schema-driven onboarding definition
// (src/config/assistant-onboarding-schemas.js) — [] when the role has none
// (social assistants use the hand-built drawer fields instead).
function _roleSchemaSteps(roleKey) {
    const schema = (window.AssistantOnboardingSchemas || {})[roleKey];
    if (!Array.isArray(schema) || !schema.length) return [];
    return schema.every(s => Array.isArray(s?.fields)) ? schema : [{ fields: schema }];
}

// Flattened field list across all of a role's onboarding steps.
function _roleSchemaFields(roleKey) {
    return _roleSchemaSteps(roleKey).flatMap(s => (s.fields || []).filter(f => f && f.key && f.type));
}

// Human-readable value for a schema answer (option label for radio/dropdown,
// Yes/No for toggles). '' means "not answered" and the row is omitted.
// A field may map answers saved under an older option list onto today's options (schema `legacy`), so the
// edit control shows them selected and the profile shows a real label (Fix pipeline #69: notion/jira/asana → external).
function _schemaLegacyValue(field, value) {
    const m = field && field.legacy;
    return m && value != null && Object.prototype.hasOwnProperty.call(m, String(value)) ? m[String(value)] : value;
}
function _formatSchemaAnswer(field, value) {
    value = _schemaLegacyValue(field, value);
    if (field.type === 'toggle') return (value === undefined || value === null) ? '' : (value ? 'Yes' : 'No');
    if (value === undefined || value === null || String(value).trim() === '') return '';
    if (field.picker === 'voice') return window.VoicePicker?.describe(value) || String(value);
    if (field.picker === 'captionStyle') return window.CaptionStyle?.describe(typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value) || '';
    if ((field.type === 'radio' || field.type === 'dropdown') && Array.isArray(field.options)) {
        const opt = field.options.find(o => String(o.value) === String(value));
        if (opt) return String(opt.label ?? opt.value);
    }
    return String(value);
}

// Shared control renderer for schema-driven onboarding answers, used by the Operational Setup
// section (idPrefix 'edit_op_'). Inputs get an id starting `edit_` (so the [id^="edit_"]
// autosave wiring picks them up) and
// carry data-onboarding-key (so _detailCollect writes them back into onboardingContext under
// their original keys). radio/dropdown render as a <select> for a compact edit surface.
function _onboardingFieldControl(f, ctx, idPrefix) {
    const esc = _escapeHtml;
    const inputCls = 'w-full border border-gray-300 rounded-lg p-3 text-sm bg-white focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700 transition shadow-sm';
    const common = `id="${esc(idPrefix + f.key)}" data-onboarding-key="${esc(f.key)}"`;
    const v = _schemaLegacyValue(f, ctx[f.key]);
    // Chosen by ear / with a live sample (voice-picker.js, caption-style.js): a hidden input the
    // autosave reads, which those components set and dispatch `change` on.
    if (f.picker === 'voice' && window.VoicePicker) return window.VoicePicker.fieldHtml({ attrs: common, value: v ?? '' });
    if (f.picker === 'captionStyle' && window.CaptionStyle) return window.CaptionStyle.fieldHtml({ attrs: `${common} data-onb-type="json"`, value: v ?? null });
    switch (f.type) {
        case 'textarea':
            return `<textarea ${common} rows="3" placeholder="${esc(f.placeholder || '')}" class="${inputCls} resize-y">${esc(v ?? '')}</textarea>`;
        case 'number':
            return `<input type="number" ${common} data-onb-type="number" value="${esc(v ?? '')}"
                ${f.min !== undefined ? `min="${esc(f.min)}"` : ''} ${f.max !== undefined ? `max="${esc(f.max)}"` : ''}
                placeholder="${esc(f.placeholder || '')}" class="${inputCls}">`;
        case 'dropdown':
        case 'radio':
            return `<select ${common} class="${inputCls}">
                <option value="">${esc(f.placeholder || 'Please select…')}</option>
                ${(f.options || []).map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(v ?? '') ? 'selected' : ''}>${esc(o.label ?? o.value)}</option>`).join('')}
            </select>`;
        case 'toggle':
            return `<label class="inline-flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <input type="checkbox" ${common} class="rounded text-emerald-700 focus:ring-emerald-700" ${v ? 'checked' : ''}> Enabled
            </label>`;
        default: // text
            return `<input type="text" ${common} value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}" class="${inputCls}">`;
    }
}

// Belt-and-braces: sync select values programmatically as well as via the `selected`
// attribute, so stored answers always pre-select their option after innerHTML render.
function _syncSchemaSelects(fields, ctx, idPrefix) {
    fields.forEach(f => {
        if (f.type !== 'dropdown' && f.type !== 'radio') return;
        const sel = document.getElementById(idPrefix + f.key);
        const v = ctx[f.key];
        if (sel && v !== undefined && v !== null) sel.value = String(v);
    });
}

// Role-specific Operational Setup section (profile ▸ Operational Setup tab). Schema-driven
// roles render ALL of their onboarding fields into #operation-role-fields — this is the one
// editable home for those answers (see issue #169) — and hide the generic Trigger/Content
// Source block (#operation-generic); social/legacy roles keep the generic block.
function _renderOperationSection(data) {
    const host = document.getElementById('operation-role-fields');
    const generic = document.getElementById('operation-generic');
    if (!host) return;
    // "Writing voice" (tone_of_voice) is edited in the Voice builder on roles that have one — showing
    // it here as well gave the same setting two homes that could disagree (2026-10-06).
    // Same rule for the cadence: where the Publishing/Posting Schedule card shows (it edits
    // posting_frequency and the draft horizon, with days and times), the setup's own simpler
    // dropdowns were a SECOND control for one setting, with different options (seen on the Blog
    // Writer, 2026-10-09). The card wins; the setup wizard still asks them at hire.
    const _mods = (window.AssistantDashboardRegistry?.get?.(data.roleKey) || {}).modules || {};
    const scheduleCardShown = _mods.hasPostingSchedule !== false && _mods.hasScheduleCard !== false;
    const fields = _roleSchemaFields(data.roleKey)
        .filter((f) => !(f.key === 'tone_of_voice' && _VB_ROLES.includes(data.roleKey)))
        .filter((f) => !(scheduleCardShown && (f.key === 'posting_frequency' || f.key === 'draft_horizon_days')));
    if (!fields.length) {
        host.innerHTML = '';
        if (generic) generic.classList.remove('hidden');
        // Reset the intro in case a schema role was viewed earlier this session (the Operating
        // File subtitle is reset per-load by _applyDashboardRegistry, so it's left alone here).
        const intro0 = document.getElementById('operation-intro');
        if (intro0) intro0.textContent = 'When does your assistant run, and where does it get its content from?';
        return;
    }
    if (generic) generic.classList.add('hidden');
    // Retitle the section + Operating File card away from the social "Trigger / content source"
    // wording (_applyDashboardRegistry) now that role-specific operational questions show here.
    const intro = document.getElementById('operation-intro');
    if (intro) intro.textContent = 'The settings that control how this assistant runs — when it works, what it acts on, and how it hands off.';
    const opSub = document.getElementById('opcard-operation-sub');
    if (opSub) opSub.textContent = 'How this assistant runs day to day';
    const ctx = (data.context && typeof data.context === 'object') ? data.context : {};
    const esc = _escapeHtml;

    host.innerHTML = fields.map(f => _TOPIC_RECORD_KEYS.includes(f.key)
        // Blog / Email topics are RECORDS (src/components/pillar-list.js, docs/pillar-records-plan.md §7):
        // a list, saved row by row, with NO data-onboarding-key input, so _detailCollect never writes it.
        ? `
        <div>
          <h4 id="topics-heading" class="block text-sm font-bold text-gray-700 mb-1">${esc(f.label || 'Topics')}</h4>
          <p class="text-xs text-gray-500 mb-2">Up to 8 topics switched on. Each new draft takes the topic used least lately, so every topic gets its turn. Add a description to say what belongs under a topic.</p>
          <div id="topics-list" aria-labelledby="topics-heading"></div>
        </div>`
        : `
        <div>
          <label for="edit_op_${esc(f.key)}" class="block text-sm font-bold text-gray-700 mb-1">${esc(f.label || f.key)}</label>
          ${f.helpText ? `<p class="text-xs text-gray-500 mb-2">${esc(window.RoleLabels ? window.RoleLabels.fill(f.helpText) : f.helpText)}</p>` : ''}
          ${_onboardingFieldControl(f, ctx, 'edit_op_')}
        </div>`).join('');

    _syncSchemaSelects(fields.filter((f) => !_TOPIC_RECORD_KEYS.includes(f.key)), ctx, 'edit_op_');
    const topicField = fields.find((f) => _TOPIC_RECORD_KEYS.includes(f.key));
    if (topicField) {
        window.PillarList?.mount(document.getElementById('topics-list'), {
            assistantId: data.id, initialText: typeof ctx[topicField.key] === 'string' ? ctx[topicField.key] : '', contextKey: topicField.key,
        });
    }
}

// Human labels for the Operational Setup answers, keyed by the radio value that is actually
// stored. Used for the prose triggerText/sourceText fields the onboarding brief prints; the
// canonical answer is always the key, never the label.
const _OPERATIONAL_LABELS = {
    on_demand: 'On Demand', reactive: 'Reactive', scheduled: 'Scheduled',
    client_provided: 'Client Provided', assistant_generated: 'Assistant Generated', hybrid: 'Hybrid',
};

// Strategy Agent card (Operational Setup) — reflect the two independent states it has.
//
// The switch is per-assistant CONSENT and the user owns it. The 🔒 chip is the org-wide
// `strategy_agent` plan ENTITLEMENT and the user does not — assistant-strategy.js calls
// window._setStrategyAgentEntitled() once the server resolves it, because there is no client-side
// feature map to read here. Unresolved is treated as entitled: the chip appears, it never
// disappears wrongly.
let _strategyAgentEntitled = true;

function _applyStrategyAgentUi() {
    const el = document.getElementById('edit_strategy_agent');
    const on = el ? el.checked : true;
    if (el) el.disabled = !_strategyAgentEntitled;
    // A disabled input does not change the label's cursor on its own, and the compiled CSS has no
    // peer-disabled:cursor-not-allowed to do it declaratively — so swap the two classes here.
    const swLabel = document.getElementById('strategy-agent-switch-label');
    if (swLabel) {
        swLabel.classList.toggle('cursor-pointer', _strategyAgentEntitled);
        swLabel.classList.toggle('cursor-not-allowed', !_strategyAgentEntitled);
    }
    // The "switched off" note is about production, and production is already stopped by the plan
    // gate when the workspace isn't entitled — showing both notes would state the same silence twice.
    const offNote = document.getElementById('strategy-agent-off-note');
    if (offNote) offNote.classList.toggle('hidden', on || !_strategyAgentEntitled);
    const lockedNote = document.getElementById('strategy-agent-locked-note');
    if (lockedNote) lockedNote.classList.toggle('hidden', _strategyAgentEntitled);
    const lock = document.getElementById('strategy-agent-lock');
    if (lock) lock.classList.toggle('hidden', _strategyAgentEntitled);
}

window._setStrategyAgentEntitled = function (entitled) {
    _strategyAgentEntitled = entitled !== false;
    _applyStrategyAgentUi();
};

// The Posting Schedule controls (days, times, timezone, draft horizon) painted from a context — on load
// (_detailHydrate) and when the chat changes the schedule (assistant:scheduleChanged below), so the form
// and the in-memory context never disagree and the next autosave cannot undo the chat's change.
// Issue #48: the Posting Schedule offered only the 12 curated zones, so Europe/Athens (offered in My
// Account) could not be chosen. Keep the curated zones on top and add every other zone the browser knows
// under "All timezones", once. Browsers without Intl.supportedValuesOf keep the curated list.
function _ensureAllTimezones(sel) {
    if (!sel || sel.dataset?.allZones === '1') return;
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
    const have = new Set(Array.from(sel.options).map((o) => o.value));
    const rest = zones.filter((z) => !have.has(z));
    if (rest.length) {
        const group = document.createElement('optgroup');
        group.label = 'All timezones';
        for (const z of rest) {
            const opt = document.createElement('option');
            opt.value = z; opt.textContent = z.replace(/_/g, ' ');
            group.appendChild(opt);
        }
        sel.appendChild(group);
    }
    if (sel.dataset) sel.dataset.allZones = '1';
}

function _paintPostingSchedule(ctx, data) {
    const _days = (Array.isArray(ctx.posting_days) && ctx.posting_days.length)
        ? ctx.posting_days.map(d => String(d).toLowerCase().slice(0, 3))
        : _POSTING_DEFAULT_DAYS;
    _POSTING_DAY_KEYS.forEach(d => {
        const el = document.getElementById('edit_day_' + d);
        if (el) el.checked = _days.includes(d);
    });
    _renderPostingTimes(ctx.posting_times);
    // Inject a stored timezone that isn't in the curated list so it round-trips.
    const tzSel = document.getElementById('edit_timezone');
    const tzVal = ctx.posting_timezone || _POSTING_DEFAULT_TZ;
    if (tzSel) {
        _ensureAllTimezones(tzSel);
        if (!Array.from(tzSel.options).some(o => o.value === tzVal)) {
            const opt = document.createElement('option');
            opt.value = tzVal; opt.textContent = tzVal;
            tzSel.appendChild(opt);
        }
        tzSel.value = tzVal;
    }
    const horizonEl = document.getElementById('posting-horizon-input');
    if (horizonEl) horizonEl.value = data.draftHorizonDays ?? 7;
    // State the resulting plan as soon as the saved schedule is on screen, not only after an edit.
    window._syncScheduleOutcome?.();
}

function _detailHydrate(data) {
    const ctx = data.context || {};
    const cfg = data.configuration || {};
    const inputs = cfg.inputs || {};

    _detailSetVal('edit_problem', ctx.problem_statement || inputs.problem || '');
    _setFrequencySelect(ctx.posting_frequency || _POSTING_DEFAULT_FREQ);

    // ── Posting Schedule: days / times / timezone / draft horizon ──
    _paintPostingSchedule(ctx, data);

    // Objective
    const objectiveVal = ctx.primary_objective || inputs.primary_objective || '';
    if (objectiveVal) {
        const r = document.querySelector(`input[name="edit_objective"][value="${objectiveVal}"]`);
        if (r) r.checked = true;
    }
    // Core message + CTA
    _detailSetVal('edit_core_message', ctx.core_message || inputs.core_message || '');
    _detailSetVal('edit_cta', ctx.cta || inputs.cta || '');
    _detailSetVal('edit_incentive', ctx.incentive || inputs.incentive || '');
    _detailSetVal('edit_audience', ctx.target_audience || '');
    _detailSetVal('edit_tone', ctx.tone_of_voice || '');
    _renderContentMix(data);
    _renderVoiceBuilder(data);
    _syncStrategyCard();
    const pillarText = Array.isArray(ctx.content_pillars) ? ctx.content_pillars.join(', ') : (ctx.content_pillars || '');
    _detailSetVal('edit_pillars', pillarText);
    window._pillarsTextDirty = false;
    // One record per pillar, Social Media assistants only (the only role that balances pillars).
    if (data.roleKey === 'social_media_manager') {
        window.PillarList?.mount(document.getElementById('pillars-list'), { assistantId: data.id, initialText: pillarText });
    }
    // Sales context — feeds the auto-responder objection playbook (P4) and DM drafting.
    // Products & Services are SHOWN from Business Information, not edited here (one place).
    _renderOfferingsBox(ctx);
    _detailSetVal('edit_objections', ctx.sales_objections || '');
    // Reference style link + per-platform hashtag/algorithm strategy (parity with onboarding).
    _detailSetVal('edit_reference_url', ctx.reference_style_url || '');
    _hydratePlatformStrategy(data);
    _hydrateAutoPublish(data);
    // AI-media auto-publish opt-in (Autopilot card). Off unless explicitly stored true.
    const allowAiMediaEl = document.getElementById('edit_allow_ai_media');
    if (allowAiMediaEl) allowAiMediaEl.checked = ctx.allowAiMediaAutoPublish === true;
    // Strategy Agent per-assistant consent (Operational Setup). DEFAULT ON — absence means on, so
    // only an explicit false switches it off. Mirrors isStrategyAgentEnabledForAssistant() in
    // src/config/strategy-proposals.ts; if you change the default, change it in BOTH places or the
    // card will disagree with the worker about what is running.
    const strategyAgentEl = document.getElementById('edit_strategy_agent');
    if (strategyAgentEl) {
        strategyAgentEl.checked = ctx.strategyAgentEnabled !== false;
        // Property assignment, not addEventListener: _detailHydrate runs on every load, and a
        // listener added each time would stack. Autosave binds separately via [id^="edit_"].
        strategyAgentEl.onchange = _applyStrategyAgentUi;
        _applyStrategyAgentUi();
    }
    // workflowText is Be More Swan IP — not displayed to the user

    // Radios — trigger / source.
    // Onboarding may store these as the radio value (e.g. "on_demand") OR as a human label
    // (e.g. "On Demand" in triggerText/sourceText). Normalise labels → value keys so the radio
    // pre-selects either way ("On Demand" → "on_demand", "Client Provided" → "client_provided").
    const _toOptionValue = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const _checkRadio = (name, ...candidates) => {
        for (const c of candidates) {
            const v = _toOptionValue(c);
            if (!v) continue;
            const r = document.querySelector(`input[name="${name}"][value="${v}"]`);
            if (r) { r.checked = true; return; }
        }
    };
    // onboardingContext first: that is where onboarding now writes the answer, and it's the copy
    // the blueprint reads. configuration.inputs is the profile page's own save target, and the
    // scraped *Text labels are the last resort for assistants hired before either existed (only
    // "On Demand" ever normalised cleanly out of those — every other label produced a key that
    // matched no radio, which is why this section looked empty).
    _checkRadio('edit_trigger', ctx.trigger_type, inputs.trigger_type, inputs.triggerText);
    _checkRadio('edit_source', ctx.content_source, inputs.content_source, inputs.sourceText);

    // Platforms are rendered dynamically in the Connections tab — see initAssistantConnections()

    // Guardrails — separate knowledge base out of strictRules
    const allStrict = inputs.strictRules || [];
    const kbLine = allStrict.find(r => r.includes('KNOWLEDGE BASE (TEXT)'));
    const otherRules = allStrict.filter(r => !r.includes('KNOWLEDGE BASE (TEXT)'));
    _renderStrictRules(otherRules);
    if (kbLine) {
        const m = kbLine.match(/:\s*"([^"]+)"/);
        _detailSetVal('edit_knowledge', m ? m[1] : '');
    }

    // Per-assistant AI disclosure (EU AI Act transparency rules — Art. 50)
    _detailSetVal('edit_ai_disclosure', data.disclosureText || '');
    _renderDisclosureHelp(data);

    // Size the auto-growing brief fields to their loaded content (visible tab only — the rest
    // are resized when their tab is first shown, see the tab-switching handler).
    _initBriefAutoGrow();
    requestAnimationFrame(_resizeBriefAutoGrow);
}

// Tailor the AI-disclosure guidance to what this assistant actually produces.
// Social/posting assistants generate images, video and text published under the user's
// brand → the deployer (the user's business) must label AI-generated media (EU AI Act
// Art. 50). Conversational/other assistants need the "you're talking to an AI" notice.
function _isSocialPostingAssistant(data) {
    // Registry first. The keyword test below matched the catalogue CATEGORY "Marketing & Sales" on
    // /marketing/, so the Campaign Assistant, Lead Generator, CRM Data Assistant and Brand Designer
    // were all told they "label the content they publish" — three of them publish nothing (seen on
    // prod 2026-10-09). A role that publishes (hasPostingSchedule) or makes pictures (the Brand
    // Designer, briefsTab) labels content; every other known role gets the AI-interaction notice.
    const reg = data.roleKey && window.AssistantDashboardRegistry?.REGISTRY?.[data.roleKey];
    if (reg) return (reg.modules || {}).hasPostingSchedule !== false || !!reg.briefsTab;
    const role = `${data.role || ''} ${data.category || ''}`.toLowerCase();
    if (/social|media|content|community|post/.test(role)) return true;
    const platforms = []
        .concat(data.context?.primary_platforms || [])
        .concat(data.configuration?.inputs?.platforms || [])
        .map(p => String(p).toLowerCase());
    return platforms.some(p => /instagram|facebook|linkedin|twitter|^x$|tiktok|youtube|threads|pinterest/.test(p));
}

function _renderDisclosureHelp(data) {
    const box = document.getElementById('disclosure-examples');
    const desc = document.getElementById('disclosure-desc');
    const field = document.getElementById('edit_ai_disclosure');
    if (!box) return;

    // A single post can mix image, video and text — each may need its own disclosure line.
    // Each example is therefore a TOGGLE that adds/removes its line, so several can be combined.
    const example = (icon, label, text, note) => `
        <div class="flex items-start gap-3 rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2.5">
            <span class="text-base leading-5 shrink-0">${icon}</span>
            <div class="min-w-0 flex-1">
                <p class="text-xs font-bold text-gray-700">${label}</p>
                <p class="text-xs text-gray-600 italic">&ldquo;${text}&rdquo;</p>
                <p class="text-[11px] text-gray-500 mt-0.5">${note}</p>
            </div>
            <button type="button" role="switch" aria-checked="false" data-disclosure-example="${_escapeHtml(text)}"
                title="Include this disclosure"
                class="ar-disclosure-toggle relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none self-center bg-gray-300">
                <span class="pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ease-in-out translate-x-0"></span>
            </button>
        </div>`;

    if (_isSocialPostingAssistant(data)) {
        if (desc) desc.textContent = "How this assistant labels the content it publishes as AI-generated, as required by the EU AI Act's transparency rules (Art. 50). A single post can mix image, video and text — switch on every disclosure that applies and they'll be combined. This must be set before the assistant can be activated in the Kick Off Meeting.";
        if (field) field.placeholder = 'Switch on the disclosures that apply above, or write your own — e.g. Some content on this account is created with the help of Be More Swan AI.';
        box.innerHTML = `
            <p class="text-xs font-semibold text-gray-500 mb-2">Switch on every disclosure that applies — combine image, video and text as needed, then fine-tune the wording below:</p>
            <div class="space-y-2">
                ${example('🖼️', 'AI-generated images', 'Image created with Be More Swan AI.',
                    'Required for realistic or altered AI images (Art. 50 — “deepfake” labelling).')}
                ${example('🎬', 'AI-generated video', 'Video generated with Be More Swan AI.',
                    'Required for AI-generated or AI-manipulated video.')}
                ${example('✍️', 'AI-generated text / captions', 'Written with the help of Be More Swan AI.',
                    'Required only for posts on matters of public interest (news, politics, health) where no human took editorial responsibility — routine marketing copy is generally exempt.')}
            </div>`;
    } else {
        if (desc) desc.textContent = "The notice shown to people interacting with this assistant, confirming they're dealing with an AI system, as required by the EU AI Act's transparency rules (Art. 50). This must be set before the assistant can be activated in the Kick Off Meeting.";
        if (field) field.placeholder = "e.g. You're chatting with an AI assistant working on behalf of [your business]. Responses are AI-generated.";
        box.innerHTML = `
            <p class="text-xs font-semibold text-gray-500 mb-2">Switch on the disclosure to use it, or write your own:</p>
            <div class="space-y-2">
                ${example('💬', 'AI interaction notice', "You're chatting with an AI assistant working on behalf of [your business]. Responses are AI-generated.",
                    'Shown to people the moment they interact with the assistant (Art. 50 — AI-interaction transparency).')}
            </div>`;
    }

    // Each toggle adds/removes its disclosure line so multiple content types can be combined in
    // one post. The textarea stays the saved source of truth; toggling fires its input listener
    // (the existing auto-save) and keeps the switch in sync with what's actually in the field.
    const fieldLines = () => (field?.value || '').split('\n').map(l => l.trim()).filter(Boolean);
    const setToggleVisual = (btn, on) => {
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.classList.toggle('bg-emerald-500', on);
        btn.classList.toggle('bg-gray-300', !on);
        const dot = btn.querySelector('span');
        if (dot) { dot.classList.toggle('translate-x-5', on); dot.classList.toggle('translate-x-0', !on); }
    };

    const toggles = Array.from(box.querySelectorAll('.ar-disclosure-toggle'));
    const syncToggles = () => {
        const present = fieldLines();
        toggles.forEach(b => setToggleVisual(b, present.includes((b.dataset.disclosureExample || '').trim())));
    };

    toggles.forEach(btn => {
        btn.addEventListener('click', () => {
            if (!field) return;
            const line = (btn.dataset.disclosureExample || '').trim();
            const lines = fieldLines();
            const idx = lines.indexOf(line);
            if (idx >= 0) lines.splice(idx, 1); else lines.push(line);
            field.value = lines.join('\n');
            field.dispatchEvent(new Event('input', { bubbles: true }));
            _autoGrowField(field);
            syncToggles();
        });
    });

    // Reflect the saved disclosure (and any manual edits) in the switches.
    syncToggles();
    if (field && !field._disclosureSyncBound) {
        field._disclosureSyncBound = true;
        field.addEventListener('input', syncToggles);
    }
}

// Which of fb/ig/li/x/threads/tiktok/youtube this assistant actually uses. Platforms are
// stored inconsistently across versions — context.primary_platforms as short codes
// (["fb","ig"], with "th"/"tt"/"yt" for the newer platforms) OR configuration.inputs.platforms
// as labels ("Facebook (https://…)") — so scan both and match on known tokens.
function _platformCodes(data) {
    const ctx = data.context || {};
    const raw = []
        .concat(Array.isArray(ctx.primary_platforms) ? ctx.primary_platforms : [])
        .concat(Array.isArray(data.configuration?.inputs?.platforms) ? data.configuration.inputs.platforms : [])
        .map(p => String(p).toLowerCase());
    const codes = new Set();
    raw.forEach(p => {
        if (p === 'fb' || p.includes('facebook')) codes.add('fb');
        if (p === 'ig' || p.includes('instagram')) codes.add('ig');
        if (p === 'li' || p.includes('linkedin')) codes.add('li');
        if (p === 'x' || p.includes('twitter') || /(^|\W)x(\W|$)/.test(p)) codes.add('x');
        if (p === 'th' || p.includes('threads')) codes.add('threads');
        if (p === 'tt' || p.includes('tiktok')) codes.add('tiktok');
        if (p === 'yt' || p.includes('youtube')) codes.add('youtube');
    });
    return codes;
}

// Show a per-platform strategy block only for the platforms in use, and fill it from
// context.platform_strategy (written by both onboarding and this form).
function _hydratePlatformStrategy(data) {
    const codes = _platformCodes(data);
    const ps = (data.context && typeof data.context.platform_strategy === 'object' && data.context.platform_strategy) || {};
    const emptyEl = document.getElementById('platform-strategy-empty');
    if (emptyEl) emptyEl.classList.toggle('hidden', codes.size > 0);

    ['fb', 'ig', 'li', 'x', 'threads', 'tiktok', 'youtube'].forEach(p => {
        const block = document.getElementById(`edit_algo_block_${p}`);
        if (block) block.classList.toggle('hidden', !codes.has(p));
        const s = ps[p] || {};
        const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val ?? ''; };
        const check = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
        set(`edit_algo_tags_${p}`, s.tags || '');
        if (p === 'fb') { set('edit_algo_strategy_fb', s.strategy || 'strict_custom'); check('edit_fb_opt_groups', s.groups); }
        if (p === 'ig') { set('edit_ig_opt_format', s.format || 'mix'); check('edit_ig_opt_audio', s.audio); }
        if (p === 'li') { check('edit_li_opt_links', s.links_first_comment); check('edit_li_opt_sliders', s.sliders); }
        if (p === 'x')  { set('edit_x_opt_length', s.length || 'mix'); check('edit_x_opt_media', s.media); }
        if (p === 'threads') { check('edit_threads_opt_conversational', s.conversational); }
        if (p === 'tiktok')  { check('edit_tiktok_opt_hooks', s.hooks); }
        if (p === 'youtube') {
            set('edit_youtube_opt_format', s.format || 'mix');
            set('edit_youtube_opt_content_type', s.contentType || '');
            set('edit_youtube_opt_cadence', s.cadence || '');
            check('edit_youtube_opt_repurpose', s.repurpose);
            check('edit_youtube_opt_hooks', s.hooks);
            check('edit_youtube_opt_seo', s.seo);
        }
    });
}

// Read the strategy blocks back into a structured object for context.platform_strategy. Only
// visible (in-use) blocks are read; hidden platforms keep their previously stored strategy so a
// save never wipes settings for a platform that isn't currently surfaced.
function _collectPlatformStrategy(prior) {
    const val = (id) => document.getElementById(id)?.value || '';
    const on  = (id) => !!document.getElementById(id)?.checked;
    const visible = (p) => !document.getElementById(`edit_algo_block_${p}`)?.classList.contains('hidden');
    const out = { ...(prior && typeof prior === 'object' ? prior : {}) };
    if (visible('fb')) out.fb = { tags: val('edit_algo_tags_fb'), strategy: val('edit_algo_strategy_fb'), groups: on('edit_fb_opt_groups') };
    if (visible('ig')) out.ig = { tags: val('edit_algo_tags_ig'), format: val('edit_ig_opt_format'), audio: on('edit_ig_opt_audio') };
    if (visible('li')) out.li = { tags: val('edit_algo_tags_li'), links_first_comment: on('edit_li_opt_links'), sliders: on('edit_li_opt_sliders') };
    if (visible('x'))  out.x  = { tags: val('edit_algo_tags_x'), length: val('edit_x_opt_length'), media: on('edit_x_opt_media') };
    if (visible('threads')) out.threads = { conversational: on('edit_threads_opt_conversational') };
    if (visible('tiktok'))  out.tiktok  = { tags: val('edit_algo_tags_tiktok'), hooks: on('edit_tiktok_opt_hooks') };
    if (visible('youtube')) out.youtube = {
        format: val('edit_youtube_opt_format'),
        contentType: val('edit_youtube_opt_content_type'),
        cadence: val('edit_youtube_opt_cadence'),
        repurpose: on('edit_youtube_opt_repurpose'),
        hooks: on('edit_youtube_opt_hooks'),
        seo: on('edit_youtube_opt_seo'),
    };
    return out;
}

// ── Autopilot mode (context.publishPolicy) ───────────────────────────────────
// Autopilot is one feature with two modes. The status card above (_renderAutopilotCard) reports the
// DRAFTING half — the always-on engine that fills the posting schedule. This controls what happens
// to each finished draft, per platform: publish it, or hold it for human review (the default).
//
// The gate in src/utils/publish-policy.ts keys off scheduled_posts.platform values, NOT the
// fb/ig/li short codes _platformCodes() returns — so map across the two keyspaces here.
const _AUTOPUBLISH_PLATFORMS = [
    { code: 'fb',      value: 'facebook',  label: 'Facebook'  },
    { code: 'ig',      value: 'instagram', label: 'Instagram' },
    { code: 'li',      value: 'linkedin',  label: 'LinkedIn'  },
    { code: 'x',       value: 'x',         label: 'X'         },
    { code: 'threads', value: 'threads',   label: 'Threads'   },
    { code: 'tiktok',  value: 'tiktok',    label: 'TikTok'    },
    { code: 'youtube', value: 'youtube',   label: 'YouTube'   },
];

// Which platforms an autonomous drafter actually exists for. Served by get-assistant-context
// from AUTONOMOUS_DRAFT_PLATFORMS in src/utils/publish-policy.ts — never hardcode it here, or
// adding a drafter server-side would leave this toggle greyed out and insisting otherwise.
// The empty-set fallback is deliberate: if the backend didn't say, offer no live toggles rather
// than guess and imply auto-publish works somewhere it doesn't.
function _autoPublishLivePlatforms(data) {
    return new Set(Array.isArray(data?.autoPublishPlatforms) ? data.autoPublishPlatforms : []);
}

function _hydrateAutoPublish(data) {
    const listEl = document.getElementById('autopublish-platform-list');
    const emptyEl = document.getElementById('autopublish-empty');
    if (!listEl) return;

    const codes = _platformCodes(data);
    const policy = (data.context && typeof data.context.publishPolicy === 'object' && data.context.publishPolicy) || {};
    const live = _autoPublishLivePlatforms(data);
    const rows = _AUTOPUBLISH_PLATFORMS.filter(p => codes.has(p.code));

    // Volume sentence comes from the server, computed by the same helper that enforces the ceiling,
    // so what the user reads can't disagree with what's applied. Shown only once a platform is in
    // publish mode — it's meaningless while everything routes to review.
    const volumeEl = document.getElementById('autopublish-volume');
    if (volumeEl) {
        const anyPublishing = rows.some(p => live.has(p.value) && policy[p.value] === 'auto_publish');
        volumeEl.textContent = anyPublishing ? (data.autoPublishVolumeText || '') : '';
        volumeEl.classList.toggle('hidden', !anyPublishing || !data.autoPublishVolumeText);
    }

    emptyEl?.classList.toggle('hidden', rows.length > 0);
    listEl.innerHTML = rows.map(p => {
        const on = policy[p.value] === 'auto_publish';
        const inert = !live.has(p.value);
        const subtitle = inert
            ? 'Autopilot doesn\'t draft for this platform yet — your choice is saved for when it does.'
            : on
                ? 'Publishing without review. Drafts that fail a safety check still come to you.'
                : 'Holding every draft for your review before it publishes.';
        return `
          <label class="flex items-center justify-between gap-4 p-3 border border-gray-200 rounded-lg ${inert ? '' : 'cursor-pointer hover:bg-gray-50'}">
            <span>
              <span class="block text-sm font-bold text-gray-900">${p.label}</span>
              <span class="block text-xs ${inert ? 'text-gray-500' : 'text-gray-500'} mt-0.5">${subtitle}</span>
            </span>
            <span class="relative inline-flex shrink-0">
              <input type="checkbox" data-autopublish-platform="${p.value}" class="sr-only peer" ${on ? 'checked' : ''} ${inert ? 'disabled' : ''}>
              <span class="w-11 h-6 bg-gray-200 rounded-full peer-checked:bg-emerald-700 peer-disabled:opacity-40 transition
                after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:bg-white after:rounded-full after:shadow after:transition-all peer-checked:after:translate-x-5"></span>
            </span>
          </label>`;
    }).join('');

    // Flipping a toggle changes the subtitle and reveals/hides the volume line — re-render in place.
    listEl.querySelectorAll('[data-autopublish-platform]').forEach(el => {
        el.addEventListener('change', () => {
            const next = { ...policy, [el.dataset.autopublishPlatform]: el.checked ? 'auto_publish' : 'review' };
            _hydrateAutoPublish({ ...data, context: { ...data.context, publishPolicy: next } });
        });
    });
}

// Read the rendered toggles back into context.publishPolicy. Platforms that aren't currently
// surfaced keep their stored value, so a save never silently flips an unrendered platform to
// review — same guarantee _collectPlatformStrategy() makes.
function _collectPublishPolicy(prior) {
    const out = { ...(prior && typeof prior === 'object' ? prior : {}) };
    document.querySelectorAll('#autopublish-platform-list [data-autopublish-platform]').forEach(el => {
        // A disabled (inert) toggle still reports its stored state — don't downgrade it.
        if (el.disabled) return;
        out[el.dataset.autopublishPlatform] = el.checked ? 'auto_publish' : 'review';
    });
    return out;
}

// ── Content mix (Social Media + Blog assistants) ────────────────────────────────────────────────
// Which kinds of post / article the assistant may rotate through. The generators read the same keys
// (src/utils/content-shapes.ts — allowedSocialShapes / allowedArticleTypes), and an empty or unknown
// list falls back to all of them there too, so this card can never leave a slot with no shape.
const _CONTENT_MIX_ROLES = {
    social_media_manager: {
        key: 'allowed_post_shapes', list: () => window.ContentShapes?.socialShapes || [],
        desc: 'The kinds of post your assistant can write. Each scheduled post gets a different one — a short thought one day, a story the next — so your feed never repeats the same template.',
    },
    blog_writer: {
        key: 'allowed_article_types', list: () => window.ContentShapes?.articleTypes || [],
        desc: 'The kinds of article your assistant can write. It rotates through these so no two posts in a row share a structure. You can still pick a specific type for one post in Blog Studio.',
    },
};

function _renderContentMix(data) {
    const card = document.getElementById('module-content-mix');
    const host = document.getElementById('content-mix-list');
    if (!card || !host) return;
    const cfg = _CONTENT_MIX_ROLES[data?.roleKey];
    const items = cfg ? cfg.list() : [];
    if (!cfg || !items.length) { card.classList.add('hidden'); card.style.display = 'none'; host.innerHTML = ''; return; }
    const stored = (data.context || {})[cfg.key];
    const allowed = Array.isArray(stored) && stored.some((k) => items.some((i) => i.key === k)) ? new Set(stored) : null;
    const esc = _escapeHtml;
    document.getElementById('content-mix-desc').textContent = cfg.desc;
    host.innerHTML = items.map((i) => `
        <label class="flex items-start gap-3 p-3 border border-gray-200 rounded-lg cursor-pointer hover:bg-gray-50 has-[:checked]:bg-emerald-50">
            <input type="checkbox" id="edit_mix_${esc(i.key)}" data-content-mix="${esc(i.key)}" ${!allowed || allowed.has(i.key) ? 'checked' : ''}
                class="mt-0.5 h-4 w-4 rounded text-emerald-700 focus:ring-emerald-700 border-gray-300">
            <span class="min-w-0">
                <span class="block text-sm font-bold text-gray-900">${esc(i.label)}</span>
                <span class="block text-xs text-gray-500 mt-0.5">${esc(i.summary)}</span>
            </span>
        </label>`).join('');
    // "More lists" — only meaningful while the Top list kind is ticked.
    const more = document.getElementById('edit_mix_more_lists');
    if (more) more.checked = (data.context || {}).list_frequency === 'more';
    _syncMoreListsRow();
    card.classList.remove('hidden');
    card.style.display = '';
}

// Top lists (FR#34): the "More lists" row shows only while "Top list" (key 'list') is ticked.
function _syncMoreListsRow() {
    const row = document.getElementById('content-mix-more-lists-row');
    if (!row) return;
    const listBox = document.querySelector('#content-mix-list [data-content-mix="list"]');
    row.classList.toggle('hidden', !listBox || !listBox.checked);
}
document.addEventListener('change', (e) => {
    if (e.target.closest?.('[data-content-mix="list"]')) _syncMoreListsRow();
});

// At least one kind must stay on. Bound once, on document — the list re-renders on every hydrate.
document.addEventListener('change', (e) => {
    const box = e.target.closest?.('[data-content-mix]');
    if (!box || box.checked) return;
    if (!document.querySelector('#content-mix-list [data-content-mix]:checked')) {
        box.checked = true;
        window.showToast?.('Keep at least one kind ticked — your assistant needs something to write.');
    }
});

// ── Voice builder (Social Media, Blog, Email Marketing) ─────────────────────────────────────────
// Personalities, four sliders, emoji/exclamation/spelling, a never-say list and a writing sample,
// plus "Hear it". State lives in _vb; every change is mirrored into the hidden #edit_voice_json and
// a `change` is dispatched on it, which is how the profile's [id^="edit_"] autosave picks it up.
// Handlers are bound ONCE on document — the body re-renders on every change.
const _VB_ROLES = ['social_media_manager', 'blog_writer', 'newsletter_editor'];

// "Read aloud" voice: chosen in the voice picker and remembered on this browser (a convenience, not a
// setting of the assistant). One <audio> for the page; a second press stops it.
const _VB_READ_KEY = 'bms.readaloud.voice';
let _vbAudio = null;
let _vbAudioBtn = null;
function _vbReadVoice() {
    let v = null;
    try { v = localStorage.getItem(_VB_READ_KEY); } catch { /* private window */ }
    return v || 'british_woman';
}
function _vbStopReading() {
    if (_vbAudio) { try { _vbAudio.pause(); } catch { /* already stopped */ } }
    if (_vbAudioBtn) _vbAudioBtn.textContent = '🔊 Read aloud';
    _vbAudioBtn = null;
}
async function _vbReadAloud(btn) {
    if (_vbAudioBtn === btn) { _vbStopReading(); return; }
    _vbStopReading();
    window.VoicePicker?.stop();
    const text = btn.closest('[data-vb-sample-card]')?.querySelector('[data-vb-sample-text]')?.textContent || '';
    if (!text.trim()) return;
    _vbAudioBtn = btn;
    btn.textContent = '… Getting the voice';
    try {
        const res = await fetch('/.netlify/functions/read-aloud', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, voice: _vbReadVoice() }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'It couldn’t be read aloud just now.');
        if (_vbAudioBtn !== btn) return;   // stopped, or another sample pressed, while it loaded
        if (!_vbAudio) { _vbAudio = new Audio(); _vbAudio.addEventListener('ended', _vbStopReading); }
        _vbAudio.src = `data:${d.mimeType || 'audio/mpeg'};base64,${d.audio}`;
        btn.textContent = '■ Stop';
        await _vbAudio.play();
    } catch (err) {
        _vbStopReading();
        window.showToast?.(err.message || 'It couldn’t be read aloud just now.');
    }
}
const _VB_SLIDERS = [
    ['formality', 'Formality', 'Very formal', 'Very casual'],
    ['playfulness', 'Humour', 'Completely serious', 'Very playful'],
    ['energy', 'Energy', 'Understated', 'High energy'],
    ['colour', 'Language', 'Plain', 'Colourful'],
];
let _vb = null;

function _vbDefaults() {
    return { personalities: [], formality: 3, playfulness: 3, energy: 3, colour: 3, emoji: 'auto', exclamations: 'auto', spelling: 'auto',
        // Empty by default (2026-10-06) — the clichés are offered as suggestions, not pre-banned.
        neverSay: [], sample: '' };
}

// The "What I post about" / "How I write" card only shows while its panel has something in it. Since the brand
// moved to "Your brand" (2026-11-06), a role without the social cards, voice builder or content mix (every role
// but Social, Blog and Email) would open an empty panel, so its card goes, and the right-hand menu with it.
function _syncStrategyCard() {
    const tab = document.getElementById('tab-strategy');
    const card = document.querySelector('#tab-profile-home .detail-tab-btn[data-tab="strategy"]');
    if (!tab || !card) return;
    const shown = [...tab.children].some((c) => !c.classList.contains('hidden') && c.style.display !== 'none');
    card.classList.toggle('hidden', !shown);
    if (document.getElementById('assistant-detail-content')?.classList.contains('detail-v2')) _renderRightMenu();
}

function _renderVoiceBuilder(data) {
    const card = document.getElementById('module-voice-builder');
    if (!card) return;
    if (!_VB_ROLES.includes(data?.roleKey) || !window.VoiceBuilder) {
        card.classList.add('hidden'); card.style.display = 'none'; return;
    }
    const stored = (data.context || {}).voice;
    _vb = { ..._vbDefaults(), ...(stored && typeof stored === 'object' ? stored : {}) };
    if (!Array.isArray(_vb.neverSay)) _vb.neverSay = [];
    // No personality picked yet: start from the setup's "Writing voice" answer (tone_of_voice), so
    // the builder shows the voice the assistant already has rather than a blank slate. The builder
    // is now where that answer is edited — Operational Setup no longer repeats it.
    if (!_vb.personalities.length) {
        const tone = String((data.context || {}).tone_of_voice || '').toLowerCase();
        const match = window.VoiceBuilder.personalities.filter((p) => tone && (tone.includes(p.key) || tone.includes(p.label.toLowerCase().split(' ')[0]))).slice(0, 2);
        _vb.personalities = match.map((p) => p.key);
    }
    card.classList.remove('hidden'); card.style.display = '';
    _vbPaint();
    _vbMirror(false);
}

function _vbMirror(notify) {
    const h = document.getElementById('edit_voice_json');
    if (!h || !_vb) return;
    h.value = JSON.stringify(_vb);
    if (notify) h.dispatchEvent(new Event('change', { bubbles: true }));
}

function _vbPaint() {
    const host = document.getElementById('voice-builder-body');
    if (!host || !_vb) return;
    const esc = _escapeHtml;
    // Selected = brand pink border, set inline: border-emerald-700 is not in the prebuilt style.css.
    const chip = (on) => `px-3 py-1.5 text-xs font-bold rounded-full border cursor-pointer ${on ? 'bg-emerald-50 text-emerald-800" style="border-color:#ff007f' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`;
    const sel = (key, opts) => `<select data-vb-select="${key}" class="w-full border border-gray-300 rounded-lg p-2 text-sm bg-white">${opts.map(([v, l]) => `<option value="${v}" ${_vb[key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    host.innerHTML = `
      <div>
        <p class="text-sm font-bold text-gray-700 mb-1">Personality <span class="font-normal text-gray-500">— pick up to two</span></p>
        <div class="flex flex-wrap gap-2">${window.VoiceBuilder.personalities.map((p) => `<button type="button" data-vb-personality="${esc(p.key)}" class="${chip(_vb.personalities.includes(p.key))}">${esc(p.label)}</button>`).join('')}</div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
        ${_VB_SLIDERS.map(([k, label, lo, hi]) => `<div>
          <p class="text-sm font-bold text-gray-700 mb-1">${label}</p>
          <input type="range" min="1" max="5" step="1" value="${Number(_vb[k]) || 3}" data-vb-slider="${k}" class="w-full cursor-pointer" style="accent-color:#d6006b" aria-label="${label}">
          <div class="flex justify-between text-[11px] text-gray-500"><span>${lo}</span><span>Balanced</span><span>${hi}</span></div>
        </div>`).join('')}
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label class="block"><span class="block text-sm font-bold text-gray-700 mb-1">Emoji</span>${sel('emoji', [['auto', 'Assistant decides'], ['none', 'None'], ['few', 'One or two at most']])}</label>
        <label class="block"><span class="block text-sm font-bold text-gray-700 mb-1">Exclamation marks</span>${sel('exclamations', [['auto', 'Assistant decides'], ['never', 'Never'], ['rarely', 'One at most']])}</label>
        <label class="block"><span class="block text-sm font-bold text-gray-700 mb-1">Spelling</span>${sel('spelling', [['auto', 'Assistant decides'], ['british', 'British English'], ['american', 'American English']])}</label>
      </div>
      <div>
        <p class="text-sm font-bold text-gray-700 mb-1">Never say</p>
        <p class="text-xs text-gray-500 mb-2">Words and phrases your assistant must never use. Add your own, or pick from the suggestions below.</p>
        <div class="flex flex-wrap gap-1.5 mb-2">${_vb.neverSay.map((p, i) => `<span class="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-full bg-gray-100 border border-gray-200 text-gray-700">${esc(p)}<button type="button" data-vb-remove-never="${i}" aria-label="Remove ${esc(p)}" class="w-4 h-4 inline-flex items-center justify-center rounded-full text-gray-500 hover:text-gray-700 cursor-pointer">&times;</button></span>`).join('') || '<span class="text-xs text-gray-500">Nothing banned yet.</span>'}</div>
        <div class="flex gap-2"><input type="text" data-vb-never-input maxlength="60" placeholder="Add a word or phrase, then Enter" class="flex-1 border border-gray-300 rounded-lg p-2 text-sm">
          <button type="button" data-vb-add-never class="btn-secondary px-3 py-2 text-xs font-bold border rounded-lg cursor-pointer">Add</button></div>
        ${(() => {
            const have = new Set(_vb.neverSay.map((x) => x.toLowerCase()));
            const left = (window.VoiceBuilder.defaultNeverSay || []).filter((x) => !have.has(x.toLowerCase()));
            return left.length ? `<p class="text-[11px] text-gray-500 mt-3 mb-1.5">Suggestions — phrases that often make copy sound cheesy. Click to ban one, or <button type="button" data-vb-add-all-never class="link font-semibold">ban them all</button>.</p>
              <div class="flex flex-wrap gap-1.5">${left.map((x) => `<button type="button" data-vb-suggest-never="${esc(x)}" class="px-2.5 py-1 text-xs rounded-full border border-dashed border-gray-300 text-gray-500 hover:text-gray-800 hover:border-gray-400 cursor-pointer">+ ${esc(x)}</button>`).join('')}</div>` : '';
        })()}
      </div>
      <div>
        <p class="text-sm font-bold text-gray-700 mb-1">Write like this <span class="font-normal text-gray-500">— optional style reference</span></p>
        <textarea data-vb-sample rows="3" maxlength="1500" placeholder="Paste something you wrote yourself — an email, a post, your About page. Your assistant copies its rhythm and word choice, not its words." class="w-full border border-gray-300 rounded-lg p-3 text-sm resize-y">${esc(_vb.sample || '')}</textarea>
      </div>
      <div class="rounded-xl border border-gray-200 bg-gray-50 p-4">
        <p class="text-sm font-bold text-gray-700 mb-1">Preview</p>
        <p class="text-xs text-gray-500 mb-2">Try the voice on your own words — your assistant rewrites them in this voice and writes one fresh example. Leave it empty for two fresh examples. Nothing here is saved.</p>
        <textarea id="vb-try-text" rows="3" maxlength="1200" placeholder="e.g. We help small businesses get their admin done so they can focus on customers." class="w-full border border-gray-300 rounded-lg p-3 text-sm resize-y bg-white mb-2"></textarea>
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 mb-2 text-xs text-gray-600">
          <span class="font-bold">Read aloud by:</span>
          <span data-vb-read-name data-voice-name-of="${esc(_vbReadVoice())}" class="min-w-0 truncate text-gray-800">${esc(window.VoicePicker?.describe(_vbReadVoice()) || '')}</span>
          <button type="button" data-vb-read-voice class="font-bold text-emerald-700 hover:text-emerald-900 cursor-pointer">Change voice or language</button>
        </div>
        <div class="flex justify-end">
          <button type="button" data-vb-hear class="btn-assistant inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg cursor-pointer">
            <img src="/images/BeMoreSwan_SwanAI.png" alt="" class="ai-wand-img w-4 h-4 object-contain"> Preview</button>
        </div>
        <div id="vb-samples" class="space-y-3 mt-3"></div>
      </div>`;
}

document.addEventListener('click', async (e) => {
    if (!_vb) return;
    const p = e.target.closest('[data-vb-personality]');
    if (p) {
        const k = p.dataset.vbPersonality;
        const on = _vb.personalities.includes(k);
        if (on) _vb.personalities = _vb.personalities.filter((x) => x !== k);
        else if (_vb.personalities.length >= 2) { window.showToast?.('Pick up to two — untick one first.'); return; }
        else _vb.personalities = [..._vb.personalities, k];
        _vbPaint(); _vbMirror(true); return;
    }
    const rm = e.target.closest('[data-vb-remove-never]');
    if (rm) { _vb.neverSay.splice(Number(rm.dataset.vbRemoveNever), 1); _vbPaint(); _vbMirror(true); return; }
    if (e.target.closest('[data-vb-add-never]')) { _vbAddNever(); return; }
    const sug = e.target.closest('[data-vb-suggest-never]');
    if (sug) { _vb.neverSay.push(sug.dataset.vbSuggestNever); _vbPaint(); _vbMirror(true); return; }
    if (e.target.closest('[data-vb-add-all-never]')) {
        const have = new Set(_vb.neverSay.map((x) => x.toLowerCase()));
        _vb.neverSay.push(...(window.VoiceBuilder?.defaultNeverSay || []).filter((x) => !have.has(x.toLowerCase())));
        _vbPaint(); _vbMirror(true); return;
    }
    if (e.target.closest('[data-vb-read-voice]')) {
        window.VoicePicker?.open({
            value: _vbReadVoice(), title: 'Who should read your samples aloud?',
            onSelect: (id) => {
                try { localStorage.setItem(_VB_READ_KEY, id); } catch { /* private window */ }
                document.querySelectorAll('[data-vb-read-name]').forEach((n) => { n.dataset.voiceNameOf = id; n.textContent = window.VoicePicker.describe(id); });
            },
        });
        return;
    }
    const say = e.target.closest('[data-vb-say]');
    if (say) {
        // "Read aloud" — a real voice the owner picked (read-aloud.ts), never the browser's robotic
        // speech (owner, 2026-11-02). Pressing it again while it plays stops it.
        _vbReadAloud(say);
        return;
    }
    const hear = e.target.closest('[data-vb-hear]');
    if (hear) {
        const out = document.getElementById('vb-samples');
        hear.disabled = true;
        hear.querySelector('img')?.classList.add('is-casting');
        if (out) out.innerHTML = '<p class="text-xs text-gray-500">Writing samples…</p>';
        try {
            const res = await fetch('/.netlify/functions/voice-preview', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                // The samples are written in the read-aloud voice's language, so a French voice reads French.
                body: JSON.stringify({ assistantId: window._detailCurrentData?.id, tone: document.getElementById('edit_tone')?.value || undefined, voice: _vb, text: document.getElementById('vb-try-text')?.value || undefined, language: window.VoicePicker?.voice(_vbReadVoice())?.lang || undefined }),
            });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(d.error || 'Could not write a preview.');
            if (out) out.innerHTML = (d.samples || []).map((s) => `<div class="bg-white border border-gray-200 rounded-lg p-3" data-vb-sample-card>
                <div class="flex items-center justify-between gap-2 mb-1">
                  <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">${_escapeHtml(s.shape || 'Sample')}</p>
                  <button type="button" data-vb-say class="link text-xs font-semibold">🔊 Read aloud</button>
                </div>
                <p class="text-sm text-gray-800 whitespace-pre-line" data-vb-sample-text>${_escapeHtml(s.text)}</p>
                ${s.note ? `<p class="text-[11px] text-gray-500 mt-2">✓ ${_escapeHtml(s.note)}</p>` : ''}</div>`).join('')
                + '<p class="text-[11px] text-gray-500">Not quite right? Move a slider or add the words that grate to Never say, then preview again.</p>';
        } catch (err) {
            if (out) out.innerHTML = `<p class="text-xs text-red-600">${_escapeHtml(err.message)}</p>`;
        } finally {
            hear.disabled = false;
            hear.querySelector('img')?.classList.remove('is-casting');
        }
    }
});
document.addEventListener('change', (e) => {
    if (!_vb) return;
    const sl = e.target.closest('[data-vb-slider]');
    if (sl) { _vb[sl.dataset.vbSlider] = Number(sl.value); _vbMirror(true); return; }
    const se = e.target.closest('[data-vb-select]');
    if (se) { _vb[se.dataset.vbSelect] = se.value; _vbMirror(true); return; }
    if (e.target.closest('[data-vb-sample]')) { _vb.sample = e.target.value.slice(0, 1500); _vbMirror(true); }
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest?.('[data-vb-never-input]')) { e.preventDefault(); _vbAddNever(); }
});
function _vbAddNever() {
    const input = document.querySelector('[data-vb-never-input]');
    const v = (input?.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!v) return;
    if (!_vb.neverSay.some((x) => x.toLowerCase() === v.toLowerCase())) _vb.neverSay.push(v);
    _vbPaint(); _vbMirror(true);
    document.querySelector('[data-vb-never-input]')?.focus();
}

function _collectContentMix(currentData) {
    const cfg = _CONTENT_MIX_ROLES[currentData?.roleKey];
    const boxes = [...document.querySelectorAll('#content-mix-list [data-content-mix]')];
    if (!cfg || !boxes.length) return null;
    const on = boxes.filter((b) => b.checked).map((b) => b.dataset.contentMix);
    // "More lists" counts only while the Top list is allowed; otherwise it is cleared, not kept dormant.
    const more = document.getElementById('edit_mix_more_lists');
    const moreLists = !!(more && more.checked && on.includes('list'));
    return { key: cfg.key, value: on.length === boxes.length || !on.length ? null : on, listFrequency: moreLists ? 'more' : null };
}

// ── Strict Rules: one row per rule ────────────────────────────────────────────
// Entered like Assistant Rules — an "Add Rule" button and a row each — instead of a textarea that
// asked the user to start every line with a dash. Storage is unchanged: configuration.inputs
// .strictRules, one entry per rule in the "- NON-NEGOTIABLE: …" form onboarding writes
// (src/utils/onboarding-guardrails.ts), so the blueprint's §3 reads exactly what it read before.
// The prefix is machine format: shown to nobody, written back on every row.
const STRICT_RULE_PREFIX = '- NON-NEGOTIABLE: ';
function _strictRuleText(stored) {
    return String(stored || '').replace(/^\s*[-–•]\s*/, '').replace(/^NON-NEGOTIABLE:\s*/i, '').trim();
}
function _buildStrictRuleRow(text) {
    const row = document.createElement('div');
    row.className = 'sr-row flex items-start gap-3 px-4 py-3 group';
    row.innerHTML = `
        <textarea rows="1" placeholder="e.g. Always use British English spelling"
            class="sr-input flex-1 min-w-0 w-full px-3 py-2 text-sm rounded-lg border border-transparent hover:border-gray-300 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none bg-transparent focus:bg-white resize-none overflow-hidden">${_escapeHtml(text || '')}</textarea>
        <button type="button" class="sr-del text-gray-500 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 mt-1.5" aria-label="Delete rule" title="Delete rule">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>`;
    return row;
}
function _strictRulesEmptyHint() {
    const div = document.createElement('div');
    div.className = 'sr-empty-hint px-4 py-3 text-sm text-gray-400';
    div.textContent = 'No strict rules yet — click “Add Rule” to create one.';
    return div;
}
function _renderStrictRules(stored) {
    const list = document.getElementById('strict-rules-list');
    if (!list) return;
    list.innerHTML = '';
    // A pre-change textarea save may hold several rules in one entry (one per line) — split them.
    const texts = (Array.isArray(stored) ? stored : [])
        .flatMap(r => String(r || '').split('\n')).map(_strictRuleText).filter(Boolean);
    if (!texts.length) { list.appendChild(_strictRulesEmptyHint()); return; }
    texts.forEach(t => list.appendChild(_buildStrictRuleRow(t)));
    requestAnimationFrame(() => list.querySelectorAll('.sr-input').forEach(_autoGrowField));
}
function _collectStrictRules() {
    return [...document.querySelectorAll('#strict-rules-list .sr-input')]
        .map(el => _strictRuleText(el.value).replace(/\s*\n+\s*/g, ' '))
        .filter(Boolean)
        .map(t => STRICT_RULE_PREFIX + t);
}
// Bound once on the document (the detail view is re-injected on every navigation — see
// never-bind-from-a-render-path). Edits reach the profile autosave through _strictRulesChanged,
// which initAssistantDetail installs, the same hook pattern the posting-time rows use.
document.addEventListener('click', (e) => {
    const add = e.target.closest?.('#btn-add-strict-rule');
    if (add) {
        const list = document.getElementById('strict-rules-list');
        if (!list) return;
        list.querySelector('.sr-empty-hint')?.remove();
        const row = _buildStrictRuleRow('');
        list.appendChild(row);
        row.querySelector('.sr-input')?.focus();
        return; // an empty row saves nothing until it has text
    }
    const del = e.target.closest?.('#strict-rules-list .sr-del');
    if (del) {
        const list = document.getElementById('strict-rules-list');
        del.closest('.sr-row')?.remove();
        if (list && !list.querySelector('.sr-row')) list.appendChild(_strictRulesEmptyHint());
        window._strictRulesChanged?.();
    }
});
document.addEventListener('input', (e) => {
    if (!e.target.matches?.('#strict-rules-list .sr-input')) return;
    _autoGrowField(e.target);
    window._strictRulesChanged?.();
});

function _detailCollect(currentData) {
    // Platforms are managed via the dynamic platforms tab — preserve existing values
    const platforms = currentData.context?.primary_platforms || [];
    const platformsRaw = currentData.configuration?.inputs?.platforms || [];

    const strictLines = _collectStrictRules();
    const knowledge = document.getElementById('edit_knowledge')?.value || '';
    if (knowledge) strictLines.push(`- KNOWLEDGE BASE (TEXT): Consider the following brand stories and context: "${knowledge}"`);

    // update-assistant-context REPLACES onboarding_context wholesale, so spread the existing
    // context first to preserve fields not surfaced in this form (business_bio/profile_bios,
    // business_hours, business_category, etc.) — otherwise a save here would wipe them.
    const newContext = {
        ...(currentData.context || {}),
        problem_statement: document.getElementById('edit_problem')?.value || '',
        primary_objective: document.querySelector('input[name="edit_objective"]:checked')?.value || '',
        core_message: document.getElementById('edit_core_message')?.value || '',
        cta: document.getElementById('edit_cta')?.value || '',
        incentive: document.getElementById('edit_incentive')?.value || '',
        posting_frequency: document.getElementById('edit_frequency')?.value || '',
        posting_days: _collectPostingDays(),
        posting_times: _collectPostingTimes(),
        posting_timezone: document.getElementById('edit_timezone')?.value || _POSTING_DEFAULT_TZ,
        target_audience: document.getElementById('edit_audience')?.value || '',
        tone_of_voice: document.getElementById('edit_tone')?.value || '',
        // ⚠️ The records are the truth (src/utils/content-pillars-store.ts). Pillar text is sent ONLY
        // when the AI wand or strategy fix wrote some; otherwise the key is left out below and the
        // server carries the stored list across. Sending the page's copy clobbered the records on
        // staging (2026-11-08): a save built before a pillar change landed after it, and the server
        // reconciled the records back to the old list.
        content_pillars: _parsePillars(document.getElementById('edit_pillars')?.value),
        sales_objections: document.getElementById('edit_objections')?.value || '',
        reference_style_url: document.getElementById('edit_reference_url')?.value || '',
        platform_strategy: _collectPlatformStrategy(currentData.context?.platform_strategy),
        publishPolicy: _collectPublishPolicy(currentData.context?.publishPolicy),
        // AI-media auto-publish opt-in (Autopilot card). Read from the toggle; default off.
        allowAiMediaAutoPublish: document.getElementById('edit_allow_ai_media')?.checked === true,
        // Strategy Agent per-assistant consent. DEFAULT ON, so a MISSING checkbox must read true —
        // `?.checked === true` would write false for any role whose card is not on the page, and
        // silently opt future roles out of a feature they were meant to inherit.
        strategyAgentEnabled: document.getElementById('edit_strategy_agent')?.checked !== false,
        // Operational Setup — mirrored into onboarding_context, not just configuration.inputs.
        // The blueprint only ever reads onboarding_context, so an edit that landed solely in
        // configuration.inputs changed what this page displayed and nothing the assistant knew.
        // Preserve the stored answer when nothing is selected, so a save from a role whose
        // Operational Setup section is hidden (#operation-generic is social/legacy only) does not
        // blank an answer the user gave at onboarding.
        trigger_type: document.querySelector('input[name="edit_trigger"]:checked')?.value
            || currentData.context?.trigger_type || null,
        content_source: document.querySelector('input[name="edit_source"]:checked')?.value
            || currentData.context?.content_source || null,
        primary_platforms: platforms,
    };
    // Only the fields of cards this role shows (registry profileKeysOff). A hidden card's field keeps
    // its stored value, or stays absent: never the page's social default ("3 times a week", Mon–Fri…).
    // Runs before the role's own set-up answers below, so a schema field of the same name still wins.
    const _stored = currentData.context || {};
    const _keep = (key) => {
        if (Object.prototype.hasOwnProperty.call(_stored, key)) newContext[key] = _stored[key];
        else delete newContext[key];
    };
    (window.AssistantDashboardRegistry?.profileKeysOff?.(currentData.roleKey) || []).forEach(_keep);
    // Trigger / Content Source are the generic Operational Setup block (#operation-generic), shown only to
    // roles without set-up questions of their own; platforms are carried, never edited here.
    const _genericOn = !document.getElementById('operation-generic')?.classList.contains('hidden');
    if (!_genericOn) { _keep('trigger_type'); _keep('content_source'); }
    if (!Object.prototype.hasOwnProperty.call(_stored, 'primary_platforms')) delete newContext.primary_platforms;
    if (!window._pillarsTextDirty) delete newContext.content_pillars;
    // ⚠️ Same rule for Blog / Email topics (records since docs/pillar-records-plan.md §7): the page's copy
    // is never sent, or a save built before a topic change could reconcile the rows back to an old list.
    for (const k of _TOPIC_RECORD_KEYS) delete newContext[k];

    // Content mix — only when the card is on the page (Social Media / Blog assistants); otherwise the
    // stored value rides through untouched on the spread above. All ticked is saved as null = "every
    // kind", so a shape added to the product later is included rather than silently left out.
    const mix = _collectContentMix(currentData);
    if (mix) { newContext[mix.key] = mix.value; newContext.list_frequency = mix.listFrequency; }
    // Voice builder — only when its card is on the page; otherwise the stored value rides through.
    const vb = document.getElementById('edit_voice_json');
    if (vb && vb.value && !document.getElementById('module-voice-builder')?.classList.contains('hidden')) {
        try { newContext.voice = JSON.parse(vb.value); } catch { /* keep the stored value */ }
    }

    // Role-specific onboarding answers (schema-driven roles) — inputs in the Operational Setup
    // section (#operation-role-fields) carry data-onboarding-key; write each back under its
    // original onboardingContext key so assistant-setup.html answers stay editable here.
    document.querySelectorAll('#operation-role-fields [data-onboarding-key]').forEach(el => {
        const key = el.dataset.onboardingKey;
        if (!key) return;
        if (el.type === 'checkbox') {
            newContext[key] = el.checked;
        } else if (el.dataset.onbType === 'number') {
            const n = Number(el.value);
            newContext[key] = (el.value.trim() === '' || !Number.isFinite(n)) ? null : n;
        } else if (el.dataset.onbType === 'json') {
            let parsed = null;
            try { parsed = el.value ? JSON.parse(el.value) : null; } catch { parsed = null; }
            newContext[key] = parsed;
        } else {
            newContext[key] = el.value;
        }
    });

    const newConfiguration = {
        ...(currentData.configuration || {}),
        inputs: {
            ...(currentData.configuration?.inputs || {}),
            problem: document.getElementById('edit_problem')?.value || '',
            // Same values as newContext above (see the note there), kept here so the profile page
            // still round-trips for assistants whose onboarding_context predates the fix.
            trigger_type: newContext.trigger_type || '',
            content_source: newContext.content_source || '',
            // …and the prose forms, which the onboarding brief prints verbatim. These used to be
            // overwritten with the raw key, so a save turned "On a Schedule" into "scheduled".
            triggerText: _OPERATIONAL_LABELS[newContext.trigger_type] || newContext.trigger_type || '',
            sourceText: _OPERATIONAL_LABELS[newContext.content_source] || newContext.content_source || '',
            platforms: platformsRaw,
            generalPreferences: [
                document.getElementById('edit_audience')?.value ? `- Target Audience: ${document.getElementById('edit_audience').value}` : '',
                document.getElementById('edit_pillars')?.value ? `- Core Topics: ${document.getElementById('edit_pillars').value}` : '',
                document.getElementById('edit_tone')?.value ? `- Preferred Tone: ${document.getElementById('edit_tone').value}` : '',
            ].filter(Boolean),
            workflowText: currentData.configuration?.inputs?.workflowText || '', // preserved, not editable
            strictRules: strictLines,
        }
    };
    // Same rule for the copies in configuration.inputs: a role without the generic block keeps what it had.
    if (!_genericOn) {
        const storedInputs = currentData.configuration?.inputs || {};
        for (const k of ['trigger_type', 'content_source', 'triggerText', 'sourceText', 'platforms']) {
            if (Object.prototype.hasOwnProperty.call(storedInputs, k)) newConfiguration.inputs[k] = storedInputs[k];
            else delete newConfiguration.inputs[k];
        }
    }

    return { newContext, newConfiguration };
}

function _detailSetSaveStatus(msg, colour) {
    const el = document.getElementById('detail-save-status');
    if (el) {
        el.className = `text-sm font-semibold transition-all ${colour || 'text-emerald-600'}`;
        el.textContent = msg;
    }
    // Mirror into the slide-over header — the page header status sits behind the drawer
    // backdrop, so edits made inside the drawer need their own visible save indicator.
    const drawerEl = document.getElementById('brief-drawer-save');
    if (drawerEl) {
        drawerEl.style.color = /fail|error/i.test(msg) ? '#dc2626' : (/saving/i.test(msg) ? '#9ca3af' : '#059669');
        drawerEl.textContent = msg;
    }
}

// ── Per-card loading skeletons (Overview) ─────────────────────────────────────
// The Overview's dynamic cards each fill from their own async fetch (metrics, KPIs,
// connections), so without a placeholder they pop in one-by-one and the status row
// reflows mid-load — the page looks "done" while cards are still arriving. These two
// helpers drop a spinning circle over a card while its data loads and clear it when the
// data lands. A card that only reveals itself once its data exists (Connections) is
// un-hidden first so its skeleton reserves the slot; _endCardLoading leaves the card's
// own hidden/shown decision untouched. Styling lives in assistant-detail.html
// (.card-loading-overlay / .card-loading-spinner).
//
// Which cards get skeletons is decided per role in initAssistantDetail — currently only
// the social media assistant. Rolling out to other roles is just widening that list.
function _beginCardLoading(id) {
    const card = document.getElementById(id);
    if (!card) return;
    // Reserve the slot for a card that hasn't revealed itself yet (e.g. Connections, which
    // stays hidden until its fetch confirms there are channels). Its own renderer re-decides
    // hidden state when it runs, so we don't need to restore anything on clear.
    if (card.classList.contains('hidden')) card.classList.remove('hidden');
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
    if (card.querySelector(':scope > .card-loading-overlay')) return; // already loading
    const ov = document.createElement('div');
    ov.className = 'card-loading-overlay';
    ov.setAttribute('aria-hidden', 'true');
    ov.innerHTML = '<div class="card-loading-spinner"></div>';
    card.appendChild(ov);
}

function _endCardLoading(id) {
    document.getElementById(id)?.querySelector(':scope > .card-loading-overlay')?.remove();
}

// The four KPI cards are no longer skeletoned — the Performance Metrics section paints its final
// state synchronously (_setMetricsEmptyState('pending')), so there is nothing to wait for. _KPI_KEYS
// is the surviving list of the same four keys.

// ⚠️ Stale-response guard. Each call takes a ticket; only the newest call may touch the page after
// an await. Without it, a slow get-assistant-context for one assistant (Orbit Scribe) landed after
// the user had already opened another (Felix) and repainted Felix's page as Orbit Scribe — name,
// "New meeting" button, _detailReviewQueue and all. A ticket, not an id compare: A → B → A leaves
// two calls for A in flight, and only the second may paint.
let _detailInitSeq = 0;
// The same ticket for the loaders the call starts (metrics, activity, goals, rules, connections,
// audience, the Review badge…). Each one fetches for ONE assistant and then looks its cards up by
// id, so a slow answer for Orbit Scribe landed in Felix's cards. A loader takes a ticket as it
// starts — `const stale = _detailTicket();` — and checks `if (stale()) return;` after every await,
// before it paints or sets a global. Also used from integrations.js, hence the window copy.
function _detailTicket() {
    const t = _detailInitSeq;
    return () => t !== _detailInitSeq;
}
window._detailTicket = _detailTicket;
// Leaving the assistant page for another view (loadView in workspace.html) takes a ticket too, so a
// late answer for the page just left can't set _currentAssistantName, _detailReviewQueue or a
// card on the next view.
window._leaveAssistantDetail = () => { _detailInitSeq++; };
window.initAssistantDetail = async function(assistantId, loadViewCb) {
    const _detailSeq = ++_detailInitSeq;
    const _detailStale = () => _detailSeq !== _detailInitSeq;
    if (!assistantId) {
        // No assistant to load — don't leave the loading skeleton stuck on screen forever.
        document.getElementById('assistant-detail-skeleton')?.classList.add('hidden');
        document.getElementById('assistant-detail-content')?.classList.remove('hidden');
        return;
    }
    window.activeAssistantId = assistantId;
    window._currentAssistantId = assistantId;
    window._currentAssistantName = '';

    // ⚠️ Drop the cached outreach readiness on every entry to this page, not just on a change of
    // assistant. The banner's own CTA sends the user to Business Information via loadView, which
    // swaps the DOM but keeps this module's state — so the answer fetched BEFORE the postal address
    // was saved survived, and a user who did exactly what the banner asked came back to the same
    // banner and no way to clear it short of a full browser reload. The re-fetch is one POST, only
    // on the lead queue's Review/Approved columns, and only when this view is opened.
    _rqReadinessFor = null;
    _rqReadiness = null;

    // Back button
    const btnBack = document.getElementById('btn-back-assistants');
    if (btnBack) {
        const newBtn = btnBack.cloneNode(true);
        btnBack.parentNode.replaceChild(newBtn, btnBack);
        newBtn.addEventListener('click', () => loadViewCb('assistants'));
    }

    // Issue #197: header "Chat" CTA — always visible, regardless of tab or role.
    // Opens the conversation as a popup modal (assistant-chat-modal.js) so the user keeps
    // their place on the Detail page; falls back to the standalone page if the modal isn't loaded.
    const btnChat = document.getElementById('btn-detail-chat');
    if (btnChat) {
        btnChat.onclick = () => {
            if (window.ChatPane?.focusOnScreen?.()) return;
            if (typeof window.openAssistantChat === 'function') {
                window.openAssistantChat({ assistantId });
            } else {
                window.location.href = `assistant-chat.html?assistantId=${assistantId}`;
            }
        };
    }

    // ── Tab switching ─────────────────────────────────────────────
    // Both main tabs (Overview / Goals & Automation / Configuration) and the nested
    // Configuration child tabs are handled by module-level delegated click listeners
    // (see top of file) so they survive this view being re-injected on every navigation.

    // Deep-link to a specific section. 'goals' (and other tabs that don't depend on the
    // assistant-context fetch below) can activate immediately; every other target —
    // review-queue/datahub/calendar main tabs (e.g. issue #178's per-assistant dashboard
    // Quick Actions, or chat's "View in Review Queue" link) and the Configuration child
    // tabs (e.g. post-OAuth returning to Connections) — needs that data first, so it's
    // consumed by the matching block after "Load & hydrate" below. Activating a
    // records-backed queue early would render it with the wrong (default 'posts') renderer.
    if (window._assistantDetailInitialTab === 'goals') {
        window._assistantDetailInitialTab = null;
        window._activateMainTab?.('goals');
    }

    // ── Platform handle toggles ───────────────────────────────────
    ['fb', 'ig', 'li', 'x'].forEach(p => {
        const chk = document.getElementById('plat_' + p);
        if (chk) chk.addEventListener('change', () => _detailToggleHandle(p));
    });

    // ── Load assistant data ───────────────────────────────────────
    let currentData = {};
    let saveTimeout = null;

    // The Creative Brief's old free-text products box, cleared once its notes are moved into (or
    // deleted in favour of) Business Information ▸ Products & Services. Through the normal save.
    // The pillar list (src/components/pillar-list.js) saves on its own; it hands the derived names
    // back here so the next autosave sends the same list and leaves the records alone.
    window._detailSetContextKey = function (key, value) {
        currentData.context = { ...(currentData.context || {}), [key]: value };
    };

    window._detailClearOfferingNotes = async function () {
        currentData.context = { ...(currentData.context || {}), service_offerings: '' };
        await persistChanges();
        _renderOfferingsBox(currentData.context);
    };

    async function persistChanges() {
        _detailSetSaveStatus('Saving…', 'text-gray-400');
        const { newContext, newConfiguration } = _detailCollect(currentData);
        const sentPillarText = window._pillarsTextDirty === true;
        // Also save the name
        const nameInput = document.getElementById('detail-name-input');
        const newName = nameInput ? nameInput.value.trim() : null;
        // Per-assistant AI disclosure (EU AI Act Art. 52) — saved alongside the context.
        const disclosureEl = document.getElementById('edit_ai_disclosure');
        // Sent only when it changed: an assistant saved without one (rows made outside hire-assistant.ts)
        // got '' on EVERY autosave, and the server refuses '' on an active assistant (422
        // DISCLOSURE_MISSING), so even renaming it failed. Clearing a stored one is still refused there.
        const _disclosureNow = disclosureEl ? disclosureEl.value.trim() : undefined;
        const disclosureText = _disclosureNow !== undefined && _disclosureNow !== String(currentData.disclosureText || '').trim()
            ? _disclosureNow : undefined;
        try {
            const body = { assistantId: parseInt(assistantId), newContext, newConfiguration };
            if (newName) body.newName = newName;
            if (disclosureText !== undefined) body.disclosureText = disclosureText;
            // Always stated, never inferred: newConfiguration REPLACES configuration server-side, so
            // an autosave that stayed silent about the colour would depend on the endpoint's
            // carry-across to survive. `null` is the explicit "back to automatic" reset.
            if (window._detailChosenColor !== undefined) body.avatarColor = window._detailChosenColor;
            // Same for the custom icon letter: null = back to the name's initial.
            if (window._detailChosenLetter !== undefined) body.avatarLetter = window._detailChosenLetter;
            const res = await fetch('/.netlify/functions/update-assistant-context', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (res.ok) {
                const renamed = !!newName && newName !== currentData.name;
                // A change to what the posts are ABOUT (pillars, core message, audience…) only reaches
                // posts drafted after it, weeks out — offer to redraft the upcoming ones
                // (src/components/redraft-upcoming.js). Compared before currentData is overwritten.
                const before = currentData.context || {};
                // Pillars not sent = not changed by this save (pillar-list.js offers its own redraft).
                const topicChanged = (window.REDRAFT_TOPIC_KEYS || []).some((k) => (k !== 'content_pillars' || sentPillarText)
                    && JSON.stringify(before[k] ?? null) !== JSON.stringify(newContext[k] ?? null));
                currentData.context = sentPillarText ? newContext : { ...newContext, content_pillars: before.content_pillars };
                currentData.configuration = newConfiguration;
                // The server turned wand/strategy pillar text into records: show them.
                if (sentPillarText) { window._pillarsTextDirty = false; window.PillarList?.reload(); }
                if (topicChanged) window.offerRedraftUpcoming?.(parseInt(assistantId));
                // The Outreach tab's send-readiness (mailbox, chasers, signature) is read from these
                // answers and cached per assistant — drop it so the next paint re-reads what was saved.
                _rqReadinessFor = null;
                // Reflect any posting-schedule change (frequency/days/times/timezone) on the Autopilot card.
                window._renderAutopilotCard(currentData);
                if (disclosureText !== undefined) currentData.disclosureText = disclosureText;
                if (newName) {
                    currentData.name = newName;
                    window._paintDetailAvatarLetter();
                }
                if (renamed) _assistantRenamed(parseInt(assistantId), newName);
                // Keep the in-memory record in step, so a later save that rebuilds newConfiguration
                // from currentData carries the colour rather than a stale one.
                currentData.configuration = { ...(currentData.configuration || {}) };
                if (window._detailChosenColor) currentData.configuration.avatarColor = window._detailChosenColor;
                else delete currentData.configuration.avatarColor;
                if (window._detailChosenLetter) currentData.configuration.avatarLetter = window._detailChosenLetter;
                else delete currentData.configuration.avatarLetter;
                _detailSetSaveStatus('✓ Saved', 'text-emerald-600');
                setTimeout(() => _detailSetSaveStatus(''), 3000);
                // Refresh the Kick Off readiness so "AI disclosure acknowledged" (and any
                // other items affected by this save) re-evaluate without a page reload.
                if (typeof _renderKickOff === 'function') _renderKickOff(assistantId);
            } else {
                const err = await res.json().catch(() => ({}));
                _detailSetSaveStatus(err.error && /disclosure/i.test(err.error) ? 'Disclosure required' : 'Save failed', 'text-red-500');
            }
        } catch {
            _detailSetSaveStatus('Save failed', 'text-red-500');
        }
    }

    function triggerAutoSave() {
        _detailSetSaveStatus('Unsaved changes…', 'text-gray-400');
        clearTimeout(saveTimeout);
        saveTimeout = setTimeout(persistChanges, 1200);
    }

    // Closing the drawer (X / backdrop / Escape) right after typing would otherwise leave the
    // 1200ms debounce pending — the edit (and the Kick Off checklist refresh it triggers) only
    // lands in the background afterwards, so the checklist reads stale until the user happens to
    // re-check it later. Flush immediately so a close always reflects the save.
    window._flushAssistantDetailSave = () => {
        if (saveTimeout) {
            clearTimeout(saveTimeout);
            saveTimeout = null;
            persistChanges();
        }
    };

    function attachAutoSave() {
        const selectors = [
            '[id^="edit_"]',
            'input[name="edit_trigger"]', 'input[name="edit_source"]', 'input[name="edit_objective"]',
            '#detail-name-input'
        ].join(', ');
        document.querySelectorAll(selectors).forEach(el => {
            el.addEventListener('input', triggerAutoSave);
            el.addEventListener('change', triggerAutoSave);
            // The frequency select, day checkboxes and timezone all match [id^="edit_"], so the
            // outcome line re-derives from whatever the form now says. Cheap and idempotent.
            el.addEventListener('change', () => window._syncScheduleOutcome?.());
        });
    }

    // ── Posting Schedule wiring ───────────────────────────────────
    // Day checkboxes / timezone autosave via the generic [id^="edit_"] handler above. The dynamic
    // time rows + "Add a time" button notify through this global hook; the draft horizon has its
    // own endpoint (set-draft-horizon) with gap-fill / archive side-effects, so it saves separately.
    function _wirePostingSchedule() {
        // Time rows are dynamic, so they report changes through this hook rather than a bound
        // listener — the outcome line has to be refreshed here too, or adding a time updates the
        // saved schedule while the sentence under the days keeps describing the old one.
        window._postingScheduleChanged = () => { triggerAutoSave(); window._syncScheduleOutcome?.(); };
        window._strictRulesChanged = triggerAutoSave;

        const addBtn = document.getElementById('btn-add-posting-time');
        if (addBtn) addBtn.addEventListener('click', () => {
            _addPostingTimeRow('09:00');
            triggerAutoSave();
            window._syncScheduleOutcome?.();
        });

        const horizonEl = document.getElementById('posting-horizon-input');
        const statusEl  = document.getElementById('posting-horizon-status');
        if (horizonEl) {
            let horizonTimer = null;
            const setStatus = (msg, cls) => { if (statusEl) { statusEl.textContent = msg; statusEl.className = `text-sm font-semibold ${cls || ''}`; } };
            const saveHorizon = async () => {
                let days = parseInt(horizonEl.value, 10);
                if (!Number.isInteger(days)) return;
                days = Math.max(1, Math.min(30, days));
                horizonEl.value = days;
                setStatus('Saving…', 'text-gray-400');
                try {
                    const res = await fetch('/.netlify/functions/set-draft-horizon', {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ assistantId: parseInt(assistantId), draftHorizonDays: days }),
                    });
                    if (res.ok) {
                        const out = await res.json().catch(() => ({}));
                        currentData.draftHorizonDays = days;
                        window._renderAutopilotCard(currentData);
                        setStatus(out.gapFillEnqueued ? `✓ Saved — drafting ${out.gapFillEnqueued} new post${out.gapFillEnqueued === 1 ? '' : 's'}` : '✓ Saved', 'text-emerald-600');
                        setTimeout(() => setStatus(''), 4000);
                    } else {
                        setStatus('Save failed', 'text-red-500');
                    }
                } catch {
                    setStatus('Save failed', 'text-red-500');
                }
            };
            horizonEl.addEventListener('change', () => { clearTimeout(horizonTimer); horizonTimer = setTimeout(saveHorizon, 600); });
        }
    }

    // ── Load & hydrate ────────────────────────────────────────────
    // Started beside the context read, not after it (see _prefetchDetail). Same URLs as their loaders.
    _prefetchDetail([
        `/.netlify/functions/get-assistant-readiness?id=${assistantId}`,
        `/.netlify/functions/get-assistant-metrics?id=${assistantId}&period=all`,
        `${GOALS_API}?assistantId=${parseInt(assistantId)}`,
    ]);
    // Shared-cache reads the page makes later (check-capacity / get-usage-summary for the task strip).
    window.bmsCachedFetch?.('/.netlify/functions/check-capacity').catch(() => {});
    window.bmsCachedFetch?.('/.netlify/functions/get-usage-summary').catch(() => {});
    try {
        const res = await fetch(`/.netlify/functions/get-assistant-context?id=${assistantId}`);
        if (_detailStale()) return;
        if (res.status === 403) {
            const errBody = await res.json().catch(() => ({}));
            if (_detailStale()) return;
            if (errBody.code === 'DPA_REQUIRED') {
                // Show blocking DPA acceptance modal — user cannot view assistant config until accepted
                const modal = document.getElementById('modal-dpa-required');
                if (modal) {
                    modal.classList.remove('hidden');
                    modal.classList.add('flex');
                    // Wire up accept button with the assistantId so we can reload after acceptance
                    const acceptBtn = document.getElementById('btn-dpa-accept');
                    if (acceptBtn) acceptBtn.dataset.assistantId = assistantId;
                }
                return;
            }
            throw new Error('Failed to load');
        }
        if (!res.ok) throw new Error('Failed to load');
        const _ctx = await res.json();
        // Checked BEFORE anything is written: every line below paints the page or sets a window.* global.
        if (_detailStale()) return;
        currentData = _ctx;
        // Read by list cards that name the assistant ("Written by Bella"), outside this closure.
        window._currentAssistantName = currentData.name || '';

        // Review-alert cadence for the Profile › Notifications panel (saved via
        // set-review-notif-prefs; stashed here so the panel doesn't refetch context).
        window._reviewNotifPreference = currentData.reviewNotifPreference || 'immediate';
        // Timely angles from search trends (Phase 3, src/utils/trend-angles.ts): the role and current value.
        window._assistantRoleType = (currentData.configuration && currentData.configuration.type) || '';
        window._trendAngleFrequency = (currentData.configuration && currentData.configuration.trendAngleFrequency) || 'occasionally';

        // Hero header
        const nameInput = document.getElementById('detail-name-input');
        if (nameInput) {
            nameInput.value = currentData.name || 'Your Assistant';
            window._fitDetailNameInput();
            // Bound once per page: the view is re-injected on every visit, so the node is new.
            if (!nameInput.dataset.fitBound) {
                nameInput.dataset.fitBound = '1';
                nameInput.addEventListener('input', () => { window._fitDetailNameInput(); window._paintDetailAvatarLetter(); });
            }
        }

        // Assistant Settings slide-over title — "[Name]'s Profile" (header button keeps its
        // static "Assistant Settings" label; the personalised title shows on the drawer home).
        window._assistantProfileTitle = (currentData.name || 'Your Assistant') + "'s Settings";
        const homeTitleEl = document.getElementById('brief-drawer-title');
        if (homeTitleEl && !document.body.classList.contains('brief-drawer-open')) {
            homeTitleEl.textContent = window._assistantProfileTitle;
        }

        const _storedLetter = (currentData.configuration || {}).avatarLetter;
        window._detailChosenLetter = window.AssistantColors?.cleanLetter(_storedLetter || '') || null;
        const letterInput = document.getElementById('assistant-avatar-letter');
        if (letterInput) letterInput.value = window._detailChosenLetter || '';
        window._paintDetailAvatarLetter();
        // Identity colour: cache what this assistant's record says, then paint the hero avatar and
        // the picker from the single resolver every other surface uses. _detailChosenColor is the
        // EXPLICIT choice (null = automatic) and is what gets saved; _detailAvatarColor is what is
        // actually drawn, which for an unstyled assistant is the id-derived fallback.
        const _storedColor = (currentData.configuration || {}).avatarColor;
        window.AssistantColors?.remember({ id: currentData.id ?? assistantId, avatarColor: _storedColor });
        window._detailChosenColor = window.AssistantColors?.isValid(_storedColor) ? _storedColor.toLowerCase() : null;
        window._detailAvatarColor = window.AssistantColors?.colorFor(currentData.id ?? assistantId, _storedColor) || null;
        window._applyDetailAvatarColor();

        const roleEl = document.getElementById('detail-role');
        if (roleEl) roleEl.textContent = currentData.role || 'Digital Assistant';

        // Status pill (Epic 1 AC1.1.2). Cache the record so the pill can re-render
        // reactively when operational signals (active jobs / pending reviews) arrive.
        window._detailCurrentData = currentData;
        window._renderStatusPill(currentData);

        // Lifecycle "Pause Assistant" button (Profile drawer). Its label follows the pill; it had no
        // handler at all after the Kick-Off card's own pause button went (issue #115), so clicking
        // it did nothing. Pause runs the same manage-assistant transition as the My Assistants grid
        // (window._assistantTogglePause); Resume / Initiate Kick-Off go to the Kick-Off card, since
        // resuming re-runs the kick-off summary and never resumes silently (US4 AC4.4).
        const toggleStatusBtn = document.getElementById('btn-toggle-status');
        if (toggleStatusBtn) toggleStatusBtn.onclick = async () => {
            const live = window._detailCurrentData || currentData;
            if (window._resolveAssistantBadge(live, window._detailOpSignals).toggle !== 'Pause Assistant') {
                window._closeBriefDrawer?.();
                await _renderKickOff(assistantId);
                document.getElementById('kickoff-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                return;
            }
            const ok = await window.confirmModal('It will stop all actions until you kick it off again.', {
                title: 'Pause this assistant?',
                confirmLabel: 'Yes, pause',
                cancelLabel: 'Keep working',
            });
            if (!ok) return;
            toggleStatusBtn.disabled = true;
            try {
                const r = await fetch(`/.netlify/functions/manage-assistant?id=${assistantId}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'pause' }),
                });
                if (!r.ok) { const d = await r.json().catch(() => ({})); window.showToast?.(d.error || 'Failed to pause assistant.', { icon: '⚠️' }); return; }
                window.showToast?.('Assistant paused.');
                live.lifecycleStatus = 'paused';
                live.isActive = false;
                window._renderStatusPill?.();
                // The Kick-Off card reappears for a paused assistant — it is the way back to working.
                await _renderKickOff(assistantId);
            } catch { window.showToast?.('Network error — please try again.', { icon: '⚠️' }); }
            finally { toggleStatusBtn.disabled = false; }
        };

        // US6 AC5.1: Archive Assistant — stops it and removes it from the active workspace.
        // Issue #191: no longer immediately permanent — a 14-day reinstate window follows.
        const archiveBtn = document.getElementById('btn-archive-assistant');
        if (archiveBtn) archiveBtn.onclick = async () => {
            const name = currentData.name || 'this assistant';
            const message = `Archive "${name}"? This stops the assistant and removes it from your active workspace. You'll have 14 days to reinstate it (subject to your plan's assistant limit) before it and all of its data are permanently deleted.`
                // Its site goes offline with it (site-offline.ts); reinstating does not republish it.
                + (currentData.roleKey === 'website_assistant' ? ' Its website is taken offline straight away; if you reinstate it, press Publish to put the site back.' : '');
            const doArchive = async () => {
                archiveBtn.disabled = true;
                try {
                    const r = await fetch(`/.netlify/functions/manage-assistant?id=${assistantId}`, { method: 'DELETE' });
                    if (!r.ok) { const d = await r.json().catch(() => ({})); window.showToast?.(d.error || 'Failed to archive assistant.', { icon: '⚠️' }); archiveBtn.disabled = false; return; }
                    window.showToast?.('Assistant archived.');
                    window.loadView?.('dashboard');
                } catch { window.showToast?.('Network error — please try again.', { icon: '⚠️' }); archiveBtn.disabled = false; }
            };
            // No confirm() fallback any more: the dialogs live in /dialogs.js, which every page
            // running this script loads in <head>.
            window.showConfirmModal(message, doArchive, { title: 'Archive assistant?', confirmLabel: 'Yes, archive', cancelLabel: 'Keep assistant' });
        };

        // Issue #191: an archived assistant can't be archived or paused/resumed again — hide
        // both "More actions" entries and show a reinstate banner with the countdown instead
        // (below). The banner's own button is the one live path back from archived.
        const isArchived = currentData.lifecycleStatus === 'archived';
        // The Business Mentor can be quietened but never paused or archived (registry
        // noPauseOrArchive; manage-assistant.ts refuses both): no entries, so no "…" menu either.
        const lockedIn = !!window.AssistantDashboardRegistry?.get(currentData.roleKey)?.noPauseOrArchive;
        if (archiveBtn) archiveBtn.classList.toggle('hidden', isArchived || lockedIn);
        document.getElementById('btn-toggle-status')?.classList.toggle('hidden', isArchived || lockedIn);
        // Both entries are hidden when archived, so the "…" trigger has nothing left to open.
        document.getElementById('btn-more-actions')?.classList.toggle('hidden', isArchived || lockedIn);

        // Issue #191 — Safe Archiving reinstate window: archived assistants are reachable only
        // via the archive notification's deep link (they're filtered out of the "My Assistants"
        // grid), so this banner is the one place a user can reinstate one within its 14-day
        // window, gated server-side on the plan's assistant limit (manage-assistant.ts).
        const existingArchivedBanner = document.getElementById('archived-assistant-banner');
        if (existingArchivedBanner) existingArchivedBanner.remove();
        if (currentData.lifecycleStatus === 'archived') {
            const deletionAt = currentData.scheduledDeletionAt ? new Date(currentData.scheduledDeletionAt) : null;
            const daysLeft = deletionAt ? Math.max(0, Math.ceil((deletionAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000))) : null;
            const deletionLabel = deletionAt ? deletionAt.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : null;
            const banner = document.createElement('div');
            banner.id = 'archived-assistant-banner';
            banner.className = 'mx-4 mt-4 p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-3';
            banner.innerHTML = `
                <span class="text-2xl flex-shrink-0">🗄️</span>
                <div class="flex-1">
                    <p class="text-sm font-bold text-red-800">This assistant is archived.</p>
                    <p class="text-sm text-red-700 mt-0.5">
                        ${daysLeft !== null
                            ? `You have ${daysLeft} day${daysLeft === 1 ? '' : 's'} left (until ${deletionLabel}) to reinstate it, subject to your plan's assistant limit.`
                            : `You have a limited time to reinstate it, subject to your plan's assistant limit.`}
                        After that, this assistant and all of its associated data will be permanently deleted — this cannot be undone.
                    </p>
                    <button type="button" id="btn-reinstate-assistant" class="btn-primary mt-2.5 px-4 py-2 text-sm font-bold rounded-lg transition-colors cursor-pointer">
                        Reinstate assistant
                    </button>
                </div>`;
            // Issue #191 follow-up: 'assistant-detail-view'/'content-container' don't exist
            // anywhere in the DOM — assistant-detail.html is loaded as a fragment into
            // #workspace-content (workspace.html), so those lookups always returned null and
            // silently dropped the banner (and its Reinstate button) instead of ever rendering it.
            const detailEl = document.getElementById('workspace-content');
            if (detailEl) detailEl.prepend(banner);

            const reinstateBtn = document.getElementById('btn-reinstate-assistant');
            if (reinstateBtn) reinstateBtn.onclick = async () => {
                reinstateBtn.disabled = true;
                const original = reinstateBtn.textContent;
                reinstateBtn.textContent = 'Reinstating…';
                try {
                    const r = await fetch(`/.netlify/functions/manage-assistant?id=${assistantId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'reinstate' }),
                    });
                    if (!r.ok) {
                        const d = await r.json().catch(() => ({}));
                        window.showToast?.(d.error || 'Failed to reinstate assistant.', { icon: '⚠️' });
                        reinstateBtn.disabled = false;
                        reinstateBtn.textContent = original;
                        return;
                    }
                    window.showToast?.('Assistant reinstated.');
                    window.routeToAssistantDetail?.(assistantId);
                } catch {
                    window.showToast?.('Network error — please try again.', { icon: '⚠️' });
                    reinstateBtn.disabled = false;
                    reinstateBtn.textContent = original;
                }
            };
        }

        // US-ADM-4.1.1: Show deprecation banner if assistant's master role is deprecated
        const existingBanner = document.getElementById('deprecated-assistant-banner');
        if (existingBanner) existingBanner.remove();
        if (currentData.lifecycleState === 'deprecated') {
            const banner = document.createElement('div');
            banner.id = 'deprecated-assistant-banner';
            banner.className = 'mx-4 mt-4 p-4 bg-orange-50 border border-orange-200 rounded-xl flex items-start gap-3';
            banner.innerHTML = `
                <span class="text-2xl flex-shrink-0">⚠️</span>
                <div class="flex-1">
                    <p class="text-sm font-bold text-orange-800">This assistant is being retired.</p>
                    <p class="text-sm text-orange-700 mt-0.5">
                        This assistant role will be archived soon and may lose functionality.
                        ${currentData.replacementAssistantId
                            ? `A recommended replacement is available — <a href="#" onclick="window.routeToAssistantDetail && window.routeToAssistantDetail(${currentData.replacementAssistantId}); return false;" class="underline font-semibold">switch now</a>.`
                            : 'Contact support for guidance on migrating your workflows.'}
                    </p>
                </div>`;
            // Insert before main content area or at top of detail container
            const detailEl = document.getElementById('workspace-content');
            if (detailEl) detailEl.prepend(banner);
        }

        // Set window.cachedContext so fetchAndRenderIntegrations can use it
        window.cachedContext = currentData.context || {};

        // Role-aware dashboard: KPI card copy + social-only module visibility
        // (must run before attachAutoSave so the operational-setup editor inputs exist).
        _applyDashboardRegistry(currentData);
        _detailHydrate(currentData);
        _scheduleAssistantNudges(currentData);
        _renderMandateSuggestions(currentData);
        _renderOnboardingSummary(currentData);
        _renderOutreachEmailConnect(currentData);
        _renderOperationSection(currentData);
        _renderMeetingsBrief(currentData);
        _hydrateAutonomousToggle(currentData);
        window._renderAutopilotCard(currentData);
        attachAutoSave();
        if (document.getElementById('assistant-detail-content')?.classList.contains('detail-v2')) _renderRightMenu();
        _wirePostingSchedule();
        _renderKickOff(assistantId);

        // Deep-link (continued from above): review-queue/datahub/calendar main tabs read
        // window._detailReviewQueue (just set by _applyDashboardRegistry above) and other
        // data hydrated here, so they're only safe to activate now — e.g. chat's "View in
        // Review Queue" link (chat-session.js / workspace.html's ?view=assistant-detail&tab=)
        // must not fire detailRqOpenStatus() before _detailReviewQueue.kind is known, or a
        // records-backed queue would render with the wrong (default 'posts') renderer.
        if (window._assistantDetailInitialTab) {
            let wanted = window._assistantDetailInitialTab;
            window._assistantDetailInitialTab = null;
            // ?tab=conversations (the retired tab) → the staged Outreach tab; _activateMainTab
            // carries the alias the rest of the way.
            if (wanted === 'conversations' && window.AssistantLeadOutreach?.isStaged()) {
                window._assistantDetailInitialRqStatus = window._assistantDetailInitialRqStatus || 'conversations';
                wanted = 'review-queue';
            }
            // :not(.hidden) — a role-hidden tab (e.g. social's retired Data Hub) must not be
            // reachable by deep-link either, or activating it re-shows a panel the role retired.
            if ((_SITE_SUBTAB_OF[wanted] && !document.getElementById('maintab-btn-sitebuilder')?.classList.contains('hidden'))
                || (_ENGAGEMENT_OLD_TABS.includes(wanted) && !document.getElementById('maintab-btn-engagement')?.classList.contains('hidden'))) {
                window._activateMainTab?.(wanted);
            } else if (document.querySelector(`.main-tab-btn[data-maintab="${wanted}"]:not(.hidden)`)) {
                window._activateMainTab?.(wanted);
            } else {
                const target = document.querySelector(`.detail-tab-btn[data-tab="${wanted}"]`);
                if (target) target.click();
                // Nothing matched (an unknown or role-hidden tab name) — land on the role's
                // default rather than leaving every panel closed.
                else _activateDefaultMainTab();
            }
        } else {
            _activateDefaultMainTab();
        }
        if (window._assistantDetailOpenSettings) {
            const which = window._assistantDetailOpenSettings;
            window._assistantDetailOpenSettings = null;
            window._openContentSettingsCard(which);
        }
    } catch (e) {
        console.error('Failed to load assistant detail:', e);
    } finally {
        // Issue #177 follow-up: reveal the real (now role-correct) markup and drop the generic
        // loading skeleton — runs on success, failure, and the DPA-required early return alike,
        // so the skeleton never gets stuck showing. Not for a superseded call: the newer call owns
        // the skeleton, and revealing it here would show its page half-built.
        if (!_detailStale()) {
            document.getElementById('assistant-detail-skeleton')?.classList.add('hidden');
            document.getElementById('assistant-detail-content')?.classList.remove('hidden');
        }
    }
    // A superseded call that failed (the catch above) must not go on to start the loaders below.
    if (_detailStale()) return;

    // ── First-run welcome ─────────────────────────────────────────
    // A just-onboarded assistant (arriving with ?welcome=1, lifted onto the flag in
    // workspace.html) greets its new owner in character — the same hello + Chat pointer the
    // schema-setup screen shows — so the social flow no longer drops the user here cold.
    // Consumed once: the flag is cleared immediately and the query string was already stripped,
    // so a reload won't repeat it.
    if (window._assistantDetailShowWelcome) {
        window._assistantDetailShowWelcome = false;
        try {
            const contentEl = document.getElementById('assistant-detail-content');
            if (contentEl && window.AssistantWelcomeMessages && !contentEl.querySelector('[data-assistant-welcome]')) {
                const wrap = document.createElement('div');
                wrap.innerHTML = window.AssistantWelcomeMessages.buildBannerHtml({
                    assistantId,
                    roleKey: currentData.roleKey,
                    roleLabel: currentData.role,
                    assistantName: currentData.name,
                    draftsQueued: 0,
                });
                const banner = wrap.firstElementChild;
                if (banner) {
                    contentEl.insertBefore(banner, contentEl.firstChild);
                    banner.querySelector('[data-welcome-dismiss]')?.addEventListener('click', () => banner.remove());
                    // Keep the user on the Detail page: open the in-page chat modal rather than
                    // navigating away when it's available (falls back to the href otherwise).
                    const chatLink = banner.querySelector('[data-welcome-chat]');
                    if (chatLink && typeof window.openAssistantChat === 'function') {
                        chatLink.addEventListener('click', (e) => {
                            e.preventDefault();
                            window.openAssistantChat({ assistantId });
                        });
                    }
                }
            }
        } catch (e) {
            console.error('[initAssistantDetail] welcome banner failed:', e);
        }
    }

    // ── Overview loading skeletons ────────────────────────────────
    // The content is revealed above, but the Overview's dynamic cards fill from the async
    // fetches kicked off below and would otherwise pop in one at a time. Skeleton the cards
    // this role actually shows, and clear each where its fetch resolves (below):
    //   • KPI grid  — NOT skeletoned, and no longer awaited. See the _loadAssistantMetrics call
    //                 immediately below for why.
    //   • Autopilot — only the posting-schedule roles (SMM, Blog), detected by _applyDashboardRegistry
    //                 having left the card visible; filled by _fetchAndRenderAssistantMetrics.
    //   • Connections — social only. It's the one role where the card is guaranteed to stay on
    //                 screen (see connections-card-social-always-visible); every other role's card
    //                 self-hides when it has no connectors, so a skeleton there would flash a
    //                 spinner and then vanish. _beginCardLoading un-hides what it skeletons, so we
    //                 must NOT call it on a card a role keeps hidden — hence the explicit guards.
    const _skelAutopilot = !document.getElementById('autopilot-status-card')?.classList.contains('hidden');
    if (_skelAutopilot) _beginCardLoading('autopilot-status-card');
    // ── Performance Metrics — paint now, fetch in the background ───
    // Fired here (early, and deliberately NOT awaited) because it paints its explanatory panel
    // synchronously on its first line: for every workspace today the honest answer is "not yet",
    // and there is no reason to spin four skeletons for seconds to arrive at it. post_insights has
    // no ingester beyond Instagram and no rows in any environment (performance-metrics-build), so
    // the round-trip almost never changes what is on screen — but it still runs, so the real cards
    // light up on their own the moment a platform does report back. Nothing below depends on it.
    // Its own try/catch covers the fetch; this one catches the DOM paint, which is now nobody's
    // awaited promise and would otherwise surface only as an unhandled rejection.
    _loadAssistantMetrics(assistantId, currentData.roleKey).catch(err => console.error('[performance-metrics] load failed:', err));
    // Goal Progress — safe to skeleton for every role: the card never hides itself (it has an empty
    // state), and the goals fetch is late in this function's sequence, so without a placeholder the
    // card sits visibly blank while everything below it fills in. Cleared by _renderGoalProgressCard.
    _beginCardLoading('goal-progress-panel');
    // ── Icon colour picker ────────────────────────────────────────
    // Sits beside the name because the name and the colour are the same thing to a user: which
    // assistant this is. The chosen colour is stored on the assistant (configuration.avatarColor)
    // and read back by every surface that draws its icon — the My Assistants cards, this hero
    // avatar, the calendar's chips/legend/filters and the notification inbox — through the one
    // resolver in /assistant-colors.js. Nothing here knows the palette; it renders whatever
    // window.AssistantColors offers.
    const colorBtn = document.getElementById('btn-assistant-color');
    const colorMenu = document.getElementById('assistant-color-menu');
    const swatchWrap = document.getElementById('assistant-color-swatches');
    const AC = window.AssistantColors;

    if (colorBtn && colorMenu && swatchWrap && AC) {
        const closeMenu = () => {
            colorMenu.classList.add('hidden');
            colorMenu.style.display = 'none';
            colorBtn.setAttribute('aria-expanded', 'false');
        };
        const openMenu = () => {
            colorMenu.classList.remove('hidden');
            colorMenu.style.display = '';
            colorBtn.setAttribute('aria-expanded', 'true');
        };

        // Marks the live swatch so the menu says which colour is currently in force, including the
        // "automatic" case where no swatch is selected at all.
        const paintSelection = () => {
            const chosen = window._detailChosenColor || null;
            swatchWrap.querySelectorAll('[data-color]').forEach(el => {
                const on = chosen && el.dataset.color === chosen;
                el.setAttribute('aria-pressed', String(!!on));
                // The selected ring is an inline box-shadow rather than ring-2/ring-offset-2:
                // ring-offset-* isn't in the prebuilt style.css, so the utility would render as a
                // flat swatch with no indication of which colour is actually in force.
                el.style.boxShadow = on
                    ? '0 0 0 2px #fff, 0 0 0 4px #111827'
                    : 'inset 0 0 0 1px rgba(0,0,0,0.1)';
            });
        };

        swatchWrap.innerHTML = AC.PALETTE.map(c =>
            `<button type="button" data-color="${c.value}" title="${c.name}" aria-label="${c.name}"
                 aria-pressed="false" class="w-8 h-8 rounded-lg cursor-pointer"
                 style="background:${c.value};box-shadow:inset 0 0 0 1px rgba(0,0,0,0.1)"></button>`).join('');

        // A colour change is saved through the SAME debounced autosave as the name, so the header's
        // "Saving… / ✓ Saved" status covers it and a rename plus a recolour land in one request.
        const choose = (value) => {
            window._detailChosenColor = value;
            // Update the shared cache BEFORE resolving: "reset to automatic" passes null, and
            // colorFor falls back to the cache when it has no explicit colour — so resolving first
            // would hand back the very colour the user just cleared.
            AC.remember({ id: assistantId, avatarColor: value });
            window._detailAvatarColor = AC.colorFor(assistantId, value);
            window._applyDetailAvatarColor();
            paintSelection();
            triggerAutoSave();
            closeMenu();
        };

        swatchWrap.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-color]');
            if (btn) choose(btn.dataset.color);
        });
        // Explicit null, not undefined: the endpoint reads null as "reset to the automatic colour"
        // and undefined as "the caller said nothing", which would keep the old choice.
        document.getElementById('btn-assistant-color-auto')?.addEventListener('click', () => choose(null));

        colorBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (colorMenu.classList.contains('hidden')) { paintSelection(); openMenu(); } else closeMenu();
        });
        // The icon letter, edited in the same menu. Saved through the same autosave as the colour.
        const letterInput = document.getElementById('assistant-avatar-letter');
        letterInput?.addEventListener('input', () => {
            const cleaned = AC.cleanLetter ? AC.cleanLetter(letterInput.value) : letterInput.value.trim().slice(0, 2).toUpperCase();
            window._detailChosenLetter = cleaned || null;
            window._paintDetailAvatarLetter();
            triggerAutoSave();
        });
        document.addEventListener('click', (e) => {
            if (!colorMenu.classList.contains('hidden') && !colorMenu.contains(e.target) && e.target !== colorBtn) closeMenu();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

        paintSelection();
    }

    // ── Name generator ────────────────────────────────────────────
    const genBtn = document.getElementById('btn-generate-name');
    if (genBtn) {
        genBtn.addEventListener('click', () => {
            // Brief "casting" flourish so the click registers as an action even though it's instant.
            const wandImg = genBtn.querySelector('img');
            if (wandImg) {
                wandImg.classList.add('is-casting');
                setTimeout(() => wandImg.classList.remove('is-casting'), 600);
            }
            _namePoolIdx = (_namePoolIdx + 1) % _namePool.length;
            const nameInput = document.getElementById('detail-name-input');
            if (nameInput) {
                nameInput.value = _namePool[_namePoolIdx];
                window._fitDetailNameInput();
                window._paintDetailAvatarLetter();
                triggerAutoSave();
            }
        });
    }

    // ── Everything below loads CONCURRENTLY ───────────────────────
    // These fetches used to be awaited one after another — metrics → activity → connections →
    // workspace defaults → rules → goals — none of which needs another's answer, so opening a
    // workspace cost the SUM of eight round trips (a cold function each, on a bad day). Each card
    // has its own skeleton or empty state, so each now fills as its own fetch lands; the function
    // still awaits them all at the end, so loadView's busy spinner keeps its old meaning.
    // ⚠️ Metrics is fetched ONCE, here. A second, un-awaited call further down used to fire the
    // same request again on every visit.
    const _loads = [];
    // Autopilot's post totals (Created/Scheduled/Published) fill from the metrics fetch — clear its
    // skeleton when they're in.
    _loads.push(_fetchAndRenderAssistantMetrics(assistantId)
        .finally(() => { if (_skelAutopilot && !_detailStale()) _endCardLoading('autopilot-status-card'); }));
    // Not awaited: the hero is complete without it, and the strip reveals itself when it lands.
    _renderAssistantTaskShare(assistantId);
    // Results ▸ Autopilot: posts per content pillar (Social), or per topic (Blog, Email) — src/components/pillar-list.js.
    if (['social_media_manager', 'blog_writer', 'newsletter_editor'].includes(currentData.roleKey)) window.PillarList?.renderUsage(assistantId);
    // Audience counts hit the platform APIs, so they're deliberately not awaited — the Autopilot
    // card is already complete without them and the block reveals itself when they land.
    // Registry-driven, like metricsSource: a role whose audience isn't social gets its own renderer
    // rather than another roleKey compared inline here.
    const _audienceSource = window.AssistantDashboardRegistry?.get?.(currentData.roleKey)?.audienceSource;
    if (_audienceSource === 'blog_destinations') {
        _fetchAndRenderBlogDestinations();
    } else if (_audienceSource === 'newsletter_list') {
        _fetchAndRenderNewsletterList();
    } else if (_skelAutopilot) {
        // The follower bars live inside the Autopilot card: with the card hidden (the Brand Designer)
        // there is nothing to fill, and the read asks every connected platform.
        _fetchAndRenderFollowerCounts();
    }

    // ── Recent Activity ───────────────────────────────────────────
    // TWO feeds behind one renderer. The default (get-assistant-activity) reads the content
    // tables: generation jobs, scheduled posts, post ideas, media jobs. A role that publishes
    // nothing writes to none of them, so for the Lead Generator that endpoint answered "no
    // activity" in every timeframe while the assistant was in fact discovering, scoring, emailing
    // and closing leads all week — a permanently empty tab under a heading promising a history.
    //
    // `activitySource: 'lead'` (assistant-dashboard-registry.js) routes to get-lead-activity.ts,
    // which projects the revenue ledger + task runs into the SAME item shape. Only the URL changes;
    // everything below this line is shared, and must stay that way — a second activity renderer is
    // how the two feeds start disagreeing about what "Needs attention" means.
    const activityList = document.getElementById('recent-activity-list');
    if (activityList) {
        const _activityCfg = window.AssistantDashboardRegistry?.get(currentData.roleKey) || {};
        const _activityUrl = _activityCfg.activitySource === 'lead'
            ? '/.netlify/functions/get-lead-activity'
            : '/.netlify/functions/get-assistant-activity';
        const loadActivity = async (timeframe = '1d') => {
        // update button styles
        document.querySelectorAll('.activity-tf-btn').forEach(btn => {
            const active = btn.dataset.tf === timeframe;
            btn.className = `activity-tf-btn px-2.5 py-1 text-xs font-bold rounded-md transition ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`;
            btn.setAttribute('aria-pressed', String(active));
        });
        activityList.innerHTML = '<div class="h-10 bg-gray-50 rounded-lg border border-dashed border-gray-200 flex items-center justify-center text-sm text-gray-500">Loading activity…</div>';
        try {
            const res = await fetch(`${_activityUrl}?id=${assistantId}&timeframe=${timeframe}`);
            if (_detailStale()) return;
            if (res.ok) {
                const { logs, activeJobCount } = await res.json();
                if (_detailStale()) return;
                // Feed the operational status pill (Epic 1 AC1.1.2): mid-flight jobs → "Executing Task".
                window._updateOpSignals?.({ activeJobCount: activeJobCount || 0 });
                if (logs && logs.length > 0) {
                    const iconSvg = (icon) => {
                        const icons = {
                            sparkles: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"/></svg>`,
                            'check-circle': `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>`,
                            check: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>`,
                            calendar: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
                            clock: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
                            lightbulb: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"/></svg>`,
                            image: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
                            video: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>`,
                            users: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path stroke-linecap="round" stroke-linejoin="round" d="M23 21v-2a4 4 0 00-3-3.87"/><path stroke-linecap="round" stroke-linejoin="round" d="M16 3.13a4 4 0 010 7.75"/></svg>`,
                            settings: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path stroke-linecap="round" stroke-linejoin="round" d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>`,
                            edit: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>`,
                            alert: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>`,
                            x: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
                            rocket: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.59 14.37a6 6 0 01-5.84 7.38v-4.82m5.84-2.56a14.98 14.98 0 006.16-12.12A14.98 14.98 0 009.631 8.41m5.96 5.96a14.926 14.926 0 01-5.841 2.58m-.119-8.54a6 6 0 00-7.381 5.84h4.82m2.56-5.84a14.98 14.98 0 00-2.58 5.84m2.699 2.7c-.103.021-.207.041-.311.06a15.09 15.09 0 01-2.448-2.448 14.9 14.9 0 01.06-.312m-2.24 2.39a4.493 4.493 0 00-1.757 4.306 4.493 4.493 0 004.306-1.758M16.5 9a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z"/></svg>`,
                            shield: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>`,
                            link: `<svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>`,
                        };
                        return icons[icon] || icons.settings;
                    };
                    const iconBg = (icon) => {
                        const map = {
                            sparkles: 'bg-violet-100 text-violet-600',
                            'check-circle': 'bg-emerald-100 text-emerald-600',
                            check: 'bg-emerald-100 text-emerald-600',
                            calendar: 'bg-blue-100 text-blue-600',
                            clock: 'bg-amber-100 text-amber-600',
                            lightbulb: 'bg-yellow-100 text-yellow-600',
                            image: 'bg-pink-100 text-pink-600',
                            video: 'bg-pink-100 text-pink-600',
                            users: 'bg-teal-100 text-teal-600',
                            settings: 'bg-gray-100 text-gray-500',
                            edit: 'bg-indigo-100 text-indigo-600',
                            alert: 'bg-red-100 text-red-500',
                            x: 'bg-gray-100 text-gray-400',
                            rocket: 'bg-emerald-100 text-emerald-600',
                            shield: 'bg-blue-100 text-blue-600',
                            link: 'bg-purple-100 text-purple-600',
                        };
                        return map[icon] || 'bg-gray-100 text-gray-500';
                    };
                    // Status tag (Epic 2.2). Info/neutral rows get no tag to keep the history clean.
                    const statusTag = (s) => {
                        const tags = {
                            success:     ['Success',     'bg-emerald-100 text-emerald-700'],
                            failed:      ['Failed',      'bg-red-100 text-red-700'],
                            needs_input: ['Needs Input', 'bg-amber-100 text-amber-700'],
                            in_progress: ['In Progress', 'bg-blue-100 text-blue-700'],
                        };
                        const t = tags[s];
                        return t ? `<span class="shrink-0 px-2 py-0.5 rounded-full text-xs font-bold ${t[1]}">${t[0]}</span>` : '';
                    };
                    // Attention rows (failed / needs_input) get an inline tint + coloured left edge
                    // (inline style avoids the prebuilt-CSS arbitrary-class gotcha).
                    const rowHtml = (log, attention) => {
                        const tint = log.status === 'failed' ? 'background:#fef2f2;border-left:3px solid #f87171'
                                   : log.status === 'needs_input' ? 'background:#fffbeb;border-left:3px solid #fbbf24' : '';
                        // Epic 3.1 entry point: attention rows tied to a post get a "Tune" affordance.
                        const postMatch = log.type === 'scheduled_post' && /^post-(\d+)$/.exec(log.id || '');
                        const tuneBtn = (attention && postMatch)
                            ? `<button type="button" onclick="window._openTuningSession({ postId:${Number(postMatch[1])} })" class="mt-1 inline-flex items-center gap-1 text-xs font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"/></svg>Tune</button>`
                            : '';
                        // A post that could not be written (get-assistant-activity → generation-failure.ts):
                        // what they can do, and "Try again" when trying again can help.
                        const f = log.failure && /^[0-9a-f-]{8,64}$/i.test(String(log.failure.jobId || '')) ? log.failure : null;
                        const failureHtml = f ? `
                            ${f.action ? `<p class="text-xs text-gray-600 mt-1">${_escapeHtml(f.action)}</p>` : ''}
                            ${f.canRetry ? `<button type="button" onclick="window._retryGeneration('${f.jobId}', this)" class="btn-secondary border mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer">Try again</button>` : ''}
                            <p class="text-xs font-semibold mt-1 hidden" data-retry-status></p>` : '';
                        const focused = f && window._activityFocusJobId && window._activityFocusJobId === f.jobId;
                        return `
                        <div class="flex items-start gap-3 py-2.5 px-2 rounded-lg border-b border-gray-100 last:border-0"${f ? ` data-gen-job="${f.jobId}"` : ''}${attention ? ` style="${tint}${focused ? ';outline:2px solid #f87171' : ''}"` : ''}>
                            <div class="w-6 h-6 rounded-full ${iconBg(log.icon)} flex items-center justify-center shrink-0 mt-0.5">${iconSvg(log.icon)}</div>
                            <div class="flex-1 min-w-0">
                                <div class="flex items-start justify-between gap-2">
                                    <p class="text-sm text-gray-700">${_escapeHtml(log.description || log.actionType)}</p>
                                    ${statusTag(log.status)}
                                </div>
                                <p class="text-xs text-gray-500 mt-0.5">${log.createdAt ? new Date(log.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</p>
                                ${tuneBtn}
                                ${failureHtml}
                            </div>
                        </div>`;
                    };
                    const sectionLabel = (txt) => `<p class="text-xs font-bold text-gray-500 uppercase tracking-widest mb-1.5">${txt}</p>`;
                    // Pin Failed + Needs-Input into a "Needs attention" group above the chronological list.
                    const attention = logs.filter(l => l.status === 'failed' || l.status === 'needs_input');
                    const rest = logs.filter(l => l.status !== 'failed' && l.status !== 'needs_input');
                    let html = '';
                    if (attention.length) html += sectionLabel('Needs attention') + attention.map(l => rowHtml(l, true)).join('');
                    if (rest.length) {
                        if (attention.length) html += '<div class="h-4"></div>';
                        html += sectionLabel('Recent') + rest.map(l => rowHtml(l, false)).join('');
                    }
                    activityList.innerHTML = html || '<p class="text-sm text-gray-500 text-center py-3">No activity yet.</p>';
                    // Arrived from a "couldn't write a post" notification: bring that row into view, once.
                    if (window._activityFocusJobId) {
                        const row = activityList.querySelector(`[data-gen-job="${window._activityFocusJobId}"]`);
                        window._activityFocusJobId = null;
                        if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    }
                } else {
                    // Name the range: "No activity yet" over a one-day window read as an idle assistant
                    // on roles that work weekly (review, 2026-10-22).
                    activityList.innerHTML = timeframe === 'all'
                        ? '<p class="text-sm text-gray-500 text-center py-3">No activity yet — your assistant is ready to get to work.</p>'
                        : `<p class="text-sm text-gray-500 text-center py-3">Nothing in the ${_ACTIVITY_TF_WORDS[timeframe] || 'selected period'}. Pick a longer range above to see earlier work.</p>`;
                }
            } else {
                _activityLoadFailed();
            }
        } catch {
            if (!_detailStale()) _activityLoadFailed();
        }
        }; // end loadActivity
        // A failed read is not an empty history — it used to say "No activity yet" either way.
        const _activityLoadFailed = () => {
            activityList.innerHTML = `<div class="text-center py-3">
                <p class="text-sm text-gray-700">Couldn’t load activity just now.</p>
                <button type="button" data-activity-retry class="btn-secondary min-h-[44px] sm:min-h-0 mt-2 px-3 py-1.5 border text-xs font-bold rounded-lg transition">Try again</button>
            </div>`;
            activityList.querySelector('[data-activity-retry]')?.addEventListener('click', () => loadActivity(_activityTf));
        };

        // Only a social-posting role fans one post out to several platforms; elsewhere the
        // control would be a switch that changes nothing. ⚠️ `__defaulted` is the registry's
        // placeholder queue for roles with NONE (the Brand Designer) — it reads kind 'posts' but is
        // not one, and the switch showed on its Activity tab.
        const _rq = _activityCfg.reviewQueue || {};
        const _crossPosts = _activityCfg.activitySource !== 'lead' && _rq.kind === 'posts' && !_rq.source && !_rq.__defaulted;
        // A social assistant posts daily, so a day is a full screen. Every other role works weekly or
        // less — one day was usually empty — so they open on a month.
        let _activityTf = _crossPosts ? '1d' : '30d';
        document.querySelectorAll('.activity-tf-btn').forEach(btn => {
            btn.addEventListener('click', () => { _activityTf = btn.dataset.tf; loadActivity(_activityTf); });
        });
        // "Combine platforms" (crosspost-view.js) — the server merges, so a change is a re-fetch of
        // the timeframe on screen. This view is rebuilt per navigation: replace, never stack.
        const _cpWrap = document.getElementById('activity-crosspost-toggle');
        if (_cpWrap) { _cpWrap.classList.toggle('hidden', !_crossPosts); _cpWrap.style.display = _crossPosts ? '' : 'none'; }
        window.CrossPostView?.hydrate();
        window.CrossPostView?.sync();
        if (window._activityCrossPostListener) window.removeEventListener('bms:crosspost-view', window._activityCrossPostListener);
        window._activityCrossPostListener = () => { if (document.body.contains(activityList)) loadActivity(_activityTf); };
        window.addEventListener('bms:crosspost-view', window._activityCrossPostListener);
        // From a failure notification the post may be days old: open on 30 days so its row is there.
        if (window._activityFocusJobId) _activityTf = '30d';
        _loads.push(loadActivity(_activityTf));
    }

    // Performance Metrics is no longer loaded from here — it is fired, un-awaited, near the top of
    // this function alongside the other skeleton setup. Awaiting it here put a cold-start plus a
    // post_insights join in front of Connections, Synced actions and the onboarding answers.

    // ── Connections (full connect/manage UI, scoped to this assistant) ──
    // No _endCardLoading here: the connections card never starts a skeleton now (see above). It
    // still renders from this call — that is what decides whether it shows at all for a non-social
    // role — but it no longer BLOCKS on it.
    _loads.push(window.initAssistantConnections(assistantId, currentData).then(() => {
        if (_detailStale()) return;
        // Synced actions — this assistant's Integration Scenario Library recipes, in the same tab.
        // Reads relevance from window._detailReviewQueue.recordType (set by the dashboard registry).
        window.AssistantIntegrations?.init({ assistantId });
        // Now that supportedTools have loaded, fold them into "Your Onboarding Answers".
        _renderOnboardingConnections();
    }));

    // ── Workspace defaults (Brand Profile) ────────────────────────
    _loads.push(_fetchAndRenderWorkspaceDefaults(assistantId, currentData, triggerAutoSave));

    // ── Per-assistant Assistant Rules (content_rules → this assistant's brief) ──
    _loads.push(_fetchAndRenderAssistantRules(assistantId));

    // ── Learned Directives (issue #113: lives alongside Assistant Rules) ──
    window._renderRunbookDirectives?.(assistantId);
    window._renderLeadRejectionEvidence?.(assistantId);

    // ── SMART Goals (Feature 1) ───────────────────────────────────
    _loads.push(_fetchAndRenderGoals(assistantId));

    // ── AC6: Daily Relationship-Building Checklist ────────────────
    // Hidden — belongs to a future Engagement/CTA assistant, not SMM.
    // await _fetchAndRenderRelationshipChecklist(assistantId);

    // ── Review Queue tab — prefetch pending count so the badge shows without opening the tab ──
    // Kept as a promise so the assistant's pop-up waits for THIS assistant's count rather than
    // reading whatever the signal held when its timer fired (0, or the previous assistant's).
    window._detailRqBadgeReady = { assistantId: Number(assistantId), done: _prefetchDetailRqBadge(assistantId) };

    // allSettled, not all: in the old sequence a throw in one loader stopped every loader after
    // it. Running together, one failure must not hide the others — log it and let the rest paint.
    const _results = await Promise.allSettled(_loads);
    _results.forEach(r => { if (r.status === 'rejected') console.error('[initAssistantDetail] a section failed to load:', r.reason); });
};

// "3 Nov" / "today" for a Needs-you line; '' when there is no date.
function _nyWhen(v) {
    if (!v) return '';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    if (d.toDateString() === new Date().toDateString()) return 'today';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

async function _prefetchDetailRqBadge(assistantId) {
    const stale = _detailTicket();
    const rq = window._detailReviewQueue || {};
    try {
        let count = 0;
        let items = [];   // [{ id, label, sub }] for the Needs-you card
        // A role with no Review tab (hideReviewQueue, e.g. the Brand Designer) has no posts to count:
        // this read always answered 0. Say 0 without asking, so the signals settle exactly as before.
        if (rq.__defaulted) {
            window._setPendingReviewCount?.(0);
            window._updateOpSignals?.({ pendingReview: 0 });
            return;
        }
        if (rq.kind === 'records' && rq.recordType) {
            // Records-backed queue (data-hub roles): count assistant_records awaiting approval.
            const res = await fetch(`/.netlify/functions/assistant-records?assistantId=${assistantId}&recordType=${encodeURIComponent(rq.recordType)}&approvalStatus=pending_approval`);
            if (!res.ok) return;
            const records = (await res.json()).records || [];
            count = records.length;
            items = records.map((r) => ({ id: r.id, label: r.title || 'Untitled', sub: _nyWhen(r.createdAt) }));
        } else if (rq.source === 'blog_posts') {
            // Blog Writer: count long-form drafts awaiting review.
            const posts = await _fetchBlogPosts(assistantId).catch(() => null);
            if (!posts) return;
            const wanted = new Set(['draft', 'pending_approval', 'in_review']);
            const waiting = posts.filter((p) => wanted.has(p.status));
            count = waiting.length;
            items = waiting.map((p) => ({ id: p.id, label: p.title || 'Untitled article', sub: _nyWhen(p.updatedAt || p.createdAt) }));
        } else if (rq.source === 'mailbox') {
            // Email Assistant: the owner's waiting replies + clean-ups (assistant-mailbox.js). Without this
            // branch it fell through to get-social-drafts, got 0, and blanked the badge and signals.
            const sum = await window.AssistantMailbox?.reviewSummary?.();
            if (!sum) return;
            count = sum.count;
            items = sum.items;
        } else if (rq.source === 'newsletter_issues') {
            // Email Marketing: the Review column's statuses. This fell through to get-social-drafts,
            // which holds no emails, and zeroed the Emails badge and the Autopilot card's waiting
            // count after the queue had painted them (2026-10-22).
            const res = await fetch(`/.netlify/functions/newsletter-issues?assistantId=${assistantId}`);
            if (!res.ok) return;
            const waiting = ((await res.json()).issues || []).filter((i) => _RQ_NEWSLETTER_WAITING.includes(i.status));
            count = waiting.length;
            items = waiting.map((i) => ({ id: i.id, label: i.subject || 'Untitled email', sub: _nyWhen(i.scheduledFor || i.updatedAt) }));
        } else {
            // ⚠️ Paged (limit=1) so the server returns `total` counted in POSTS. Unpaged, this counted
            // ROWS — one per platform, capped at 50 — so a post going to three platforms counted
            // three, and the assistant's pop-up ("N things are waiting") disagreed with the Review
            // tab it pointed at (2026-11-04).
            // limit=5 (not 1) so the compact header's Needs-you card can name the first few posts.
            const res = await fetch(`/.netlify/functions/get-social-drafts?status=pending_approval&assistantId=${assistantId}&limit=5&offset=0`);
            if (!res.ok) return;
            const j = await res.json();
            count = typeof j.total === 'number' ? j.total : (j.drafts || []).length;
            // One row per platform: name each post once.
            const seen = new Set();
            for (const d of j.drafts || []) {
                const key = `${(d.caption || '').slice(0, 80)}|${d.publishDate || ''}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const words = String(d.caption || '').replace(/\s+/g, ' ').trim();
                items.push({ id: d.id, label: words ? (words.length > 70 ? words.slice(0, 70) + '…' : words) : 'Post with no caption yet', sub: _nyWhen(d.publishDate) });
            }
        }
        if (stale()) return;
        _setDetailRqTabBadge(count);
        window._setPendingReviewCount?.(count);
        // The compact header's Needs-you card names the first few (the Brand Designer's Briefs feed
        // their own). Not for the Video Producer, whose count also holds storyboards.
        if (Number(window._currentAssistantId) === Number(assistantId) && window._detailNeedsYouSource === 'review') {
            window._setNeedsYouItems?.(items.slice(0, 4));
        }
        // Feed the operational status pill (Epic 1 AC1.1.2): pending drafts → "Needs you".
        window._updateOpSignals?.({ pendingReview: count });
    } catch { /* non-critical */ }
}

// ─────────────────────────────────────────────────────────────────
// Impact & ROI metrics — per-assistant post counts + time/money saved.
// ─────────────────────────────────────────────────────────────────
// Default to 'all', not a calendar window: both of those reset hard at their
// boundary, so for many hours after each rollover an assistant with real
// historical activity legitimately has nothing yet in the brand-new window and
// this card reads as "broken" (0 hours/£ saved) despite the all-time post counts
// above it being nonzero. That was first seen at the Sunday boundary (#132) and
// "fixed" by defaulting to month — which only moved the cliff, and it then
// happened for real on the morning of 1 August. The dashboard hero was corrected
// the same way; see the matching comment in dashboard-content.html.
/**
 * The hero's Effort Saved / Money Saved strip for a role whose ROI is NOT post-based — today that
 * is the Lead Generator (registry `roiSource: 'lead'` → get-lead-roi.ts, over the revenue ledger).
 *
 * ── Why this role gets the strip at all ──────────────────────────────────────
 * It is the assistant sold hardest on "cheaper than hiring someone", and it was the only one with
 * nothing on screen saying what it had saved: the post-based endpoint's formula is structurally
 * zero for an assistant that publishes nothing, so the registry hid the strip and the question went
 * unanswered. The ledger can answer it — every lead researched, contact tracked down, email written
 * and reply triaged is already a row in revenue_events.
 *
 * ── The honesty rules, and they are not optional ─────────────────────────────
 *  • The caption says ESTIMATE, on screen, not in a tooltip. Nothing in the platform times a human
 *    doing this by hand; this is a costing at the platform's configured rate card. That distinction
 *    is exactly why "Hours Reclaimed" was struck off this role's four KPI cards, and printing this
 *    without the word would re-import the problem one card to the left.
 *  • The workings are one hover away — how many of each kind of work, and the minutes allowed for
 *    each. A number nobody can check is a number nobody should believe.
 *  • Money is blank, never £0, when no hourly rate is set. "£0" beside forty hours reads as a
 *    verdict on the assistant rather than a blank field in Settings.
 */
async function _fetchAndRenderLeadRoi(assistantId, period = 'all') {
    const stale = _detailTicket();
    const roiStrip = document.getElementById('detail-roi-strip');
    if (!roiStrip || roiStrip.dataset.roleHidden === '1') return;
    const el = id => document.getElementById(id);

    // The period toggle. Bound before the fetch so the control is live even if the request is slow,
    // and re-entering through this same function keeps the lead branch (the strip's dataset flag is
    // what routes it, and that is set once by _applyDashboardRegistry).
    roiStrip.querySelectorAll('.metrics-period-btn').forEach(btn => {
        const active = btn.dataset.period === period;
        btn.className = `metrics-period-btn min-h-[44px] sm:min-h-0 px-2.5 py-1 text-[11px] font-bold rounded-md transition ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`;
        btn.setAttribute('aria-pressed', String(active));
        btn.onclick = active ? null : () => _fetchAndRenderLeadRoi(assistantId, btn.dataset.period);
    });

    try {
        const res = await fetch(`/.netlify/functions/get-lead-roi?id=${assistantId}&period=${period}`);
        if (!res.ok) return;
        const d = await res.json();
        if (stale()) return;
        if (roiStrip.dataset.roleHidden === '1') return;   // role switched while we were awaiting

        // Nothing measured yet. Keeping the strip hidden — rather than showing "~0h" — is the same
        // rule the post-based path follows: a brand-new assistant has not failed at anything.
        if (!d.hasData) { roiStrip.classList.add('hidden'); return; }
        roiStrip.classList.remove('hidden');

        const periodLabel = d.periodLabel || 'all time';
        const note = el('metrics-period-note');
        if (note) {
            note.textContent = `Estimated effort & money saved ${periodLabel}`;
            note.title = `An estimate of the work this assistant did for you ${periodLabel}, costed at your hourly rate. Nothing here is a stopwatch reading — hover the figures to see the workings.`;
        }

        // "Effort Saved", not "Time Saved": this assistant does not save you drafting time, it
        // saves you the research, the writing and the chasing. The label is per-role for that
        // reason (see the id on it in assistant-detail.html).
        const label = el('metrics-hours-label');
        if (label) label.textContent = 'Effort Saved';

        // The workings, as a tooltip on both figures: "12 companies researched × 3 min".
        const workings = (d.breakdown || [])
            .map(b => `${b.count} ${b.label} × ${b.minutesEach} min`)
            .join('\n');

        const hours = el('metrics-hours-saved');
        if (hours) {
            hours.textContent = `~${d.hoursSaved}h`;
            hours.title = workings ? `Estimated, at the platform's standard rate card:\n${workings}` : '';
        }
        const hoursNote = el('metrics-hours-note');
        if (hoursNote) {
            hoursNote.textContent = `Estimated across ${d.items} ${d.items === 1 ? 'job' : 'jobs'} done for you`;
        }

        const gbp = el('metrics-gbp-saved');
        const roiNote = el('metrics-roi-note');
        if (d.gbpSaved !== null && d.gbpSaved !== undefined) {
            if (gbp) {
                gbp.textContent = `£${Number(d.gbpSaved).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                gbp.title = workings ? `Estimated hours at your configured hourly rate:\n${workings}` : '';
            }
            if (roiNote) roiNote.textContent = 'At your configured hourly rate';
        } else {
            if (gbp) { gbp.textContent = '—'; gbp.title = ''; }
            // Blank, never £0 — see the header note.
            if (roiNote) roiNote.innerHTML = `<a href="#" onclick="loadView && loadView('settings'); return false" class="text-emerald-600 hover:underline">Set your hourly rate</a> to see this`;
        }
    } catch {
        // Supplementary chrome on an always-rendered hero — a failure leaves the strip as it was
        // rather than replacing real figures with an error.
    }
}

/**
 * The hero's Time Saved / Money Saved strip for the Blog Writer (registry `roiSource: 'blog'`)
 * and the Email Marketing Assistant (`roiSource: 'newsletter'`). The registry declared 'newsletter'
 * from 2026-08-20 but nothing here read it, so that strip never appeared (review, 2026-10-22).
 *
 * Same endpoint as the social path — get-assistant-metrics, whose hours come from
 * src/utils/roi-activity.ts, and that module already counts blog_posts. What it does NOT do is
 * touch the Created/Scheduled/Published tiles or the per-platform breakdown: those read
 * scheduled_posts, which a Blog Writer never writes to, so the post path bails out on the
 * role-hidden breakdown card before it ever reaches the two figures.
 *
 * The markup, the period toggle and the wording are the shared ones, deliberately: this exists so
 * the same figure looks the same on all three assistants, not so the blog gets a third variant.
 */
// What the hours on the strip stand for, per roiSource — the one line that differs between them.
const _WRITTEN_ROI_HOURS_NOTE = {
    // Not "~N min per post": that multiplier prices a SOCIAL post, and a long-form article is
    // not one. The rate card is the platform's, and the strip says whose work it is costing.
    blog: 'Researching, drafting and formatting long-form posts',
    newsletter: 'Planning, writing and laying out your emails',
    // Campaign briefs and decisions are priced in roi-activity.ts (campaign_managed) — the strip was
    // simply never switched on for this role (review, 2026-10-22).
    campaign: 'Planning campaigns and briefing your other assistants',
    // Pictures you chose (roi-activity.ts `pictures`, platform-config picture_chosen) — 2026-10-22.
    brand: 'Finding and making on-brand pictures',
};

async function _fetchAndRenderWrittenRoi(assistantId, period = 'all') {
    const stale = _detailTicket();
    const roiStrip = document.getElementById('detail-roi-strip');
    if (!roiStrip || roiStrip.dataset.roleHidden === '1') return;
    const el = id => document.getElementById(id);

    // Bound before the fetch so the toggle is live even on a slow request. Re-entering here keeps
    // the blog branch — the strip's dataset flag is what routes it, set once by the registry.
    roiStrip.querySelectorAll('.metrics-period-btn').forEach(btn => {
        const active = btn.dataset.period === period;
        btn.className = `metrics-period-btn min-h-[44px] sm:min-h-0 px-2.5 py-1 text-[11px] font-bold rounded-md transition ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`;
        btn.setAttribute('aria-pressed', String(active));
        btn.onclick = active ? null : () => _fetchAndRenderWrittenRoi(assistantId, btn.dataset.period);
    });

    try {
        // The same one-shot prefetch as _fetchAndRenderAssistantMetrics: whichever loader the role runs
        // first takes it (the Brand Designer's ROI strip reads metrics here, not there).
        const res = await _fetchPrefetched(`/.netlify/functions/get-assistant-metrics?id=${assistantId}&period=${period}`);
        if (!res.ok) return;
        const d = await res.json();
        if (stale()) return;
        if (roiStrip.dataset.roleHidden === '1') return;   // role switched while we were awaiting

        // Nothing written yet. Hidden rather than "~0h", the same rule both other paths follow —
        // a brand-new assistant has not failed at anything.
        if (!d.hoursSaved) { roiStrip.classList.add('hidden'); return; }
        roiStrip.classList.remove('hidden');

        const periodLabel = period === 'all' ? 'all time' : period === 'month' ? 'this month' : 'this week';
        const dashLabel = period === 'all' ? 'All Time' : period === 'month' ? 'This Month' : 'This Week';
        const note = el('metrics-period-note');
        if (note) {
            note.textContent = `Time & money saved ${periodLabel}`;
            note.title = `Time & money saved ${periodLabel} (matches the dashboard's ${dashLabel} view)`;
        }

        // Reset explicitly: the Lead Generator's branch rewrites this heading to "Effort Saved",
        // and the page is reused across assistants without a reload.
        const hoursLabel = el('metrics-hours-label');
        if (hoursLabel) hoursLabel.textContent = 'Time Saved';
        const hours = el('metrics-hours-saved');
        if (hours) { hours.textContent = `~${d.hoursSaved}h`; hours.title = ''; }
        const hoursNote = el('metrics-hours-note');
        if (hoursNote) hoursNote.textContent = _WRITTEN_ROI_HOURS_NOTE[roiStrip.dataset.roiSource] || _WRITTEN_ROI_HOURS_NOTE.blog;

        const gbp = el('metrics-gbp-saved');
        const roiNote = el('metrics-roi-note');
        if (d.gbpSaved !== null && d.gbpSaved !== undefined) {
            if (gbp) { gbp.textContent = `£${Number(d.gbpSaved).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`; gbp.title = ''; }
            if (roiNote) roiNote.textContent = 'At your configured hourly rate';
        } else {
            if (gbp) { gbp.textContent = '—'; gbp.title = ''; }
            // Blank, never £0 — an unset rate is a blank field in Settings, not a verdict.
            if (roiNote) roiNote.innerHTML = `<a href="#" onclick="loadView && loadView('settings'); return false" class="text-emerald-600 hover:underline">Set your hourly rate</a> to see this`;
        }
    } catch {
        // Supplementary chrome on an always-rendered hero — leave it as it was rather than
        // replacing real figures with an error.
    }
}

// Which period the tiles/ROI strip are currently showing, and for which assistant. Remembered so a
// refresh triggered by a queue change repaints the view the user is actually looking at — re-running
// with the 'all' default would silently snap their This Week selection back to All Time mid-edit.
let _detailMetricsPeriod = 'all';
let _detailMetricsAssistantId = null;
let _detailMetricsRefreshTimer = null;

/**
 * Recount the Overview tiles for the assistant on screen, in the period on screen.
 *
 * Debounced, because one user action fans out into several refresh calls: approving a post runs
 * _rqReviewRefresh (list + badge + this), and the notification poll can land on top of it. Without
 * the trailing debounce a single approve fired three identical aggregation queries.
 */
window._refreshAssistantMetrics = function() {
    const aid = window._currentAssistantId;
    // No assistant, or the tiles are not on this page at all (org-wide views, records roles that
    // render a different card) — nothing to recount.
    if (!aid || !document.getElementById('metrics-total-created')) return;
    clearTimeout(_detailMetricsRefreshTimer);
    _detailMetricsRefreshTimer = setTimeout(() => {
        // Re-read the id at fire time: the user may have opened another assistant while we waited,
        // and repainting this card with the previous one's totals is worse than not repainting.
        const current = window._currentAssistantId;
        if (!current) return;
        const period = Number(current) === Number(_detailMetricsAssistantId) ? _detailMetricsPeriod : 'all';
        _fetchAndRenderAssistantMetrics(current, period);
    }, 250);
};

// Work finishes in the background and the page stays open, with a chat beside the list now: the strip used to
// keep the number from when the page opened. Refreshed, quietly, whenever a post moved or a notification came in.
let _taskShareTimer = null;
function _refreshTaskShareSoon() {
    clearTimeout(_taskShareTimer);
    _taskShareTimer = setTimeout(() => {
        const id = window._currentAssistantId;
        if (id && document.getElementById('detail-task-share')) _renderAssistantTaskShare(id, { fresh: true });
    }, 1500);
}
document.addEventListener('posts:changed', _refreshTaskShareSoon);
document.addEventListener('bms:notifications-arrived', _refreshTaskShareSoon);
// This assistant's share of the month's task allowance (#detail-task-share), beside what every other
// assistant used. Totals are the org's (check-capacity: usage_counters); the split is task_ledger by
// assistant (get-usage-summary) — the same two numbers the dashboard's "Tasks this month" card uses.
// Hidden when the plan has no task limit or the workspace is still on the old credits.
async function _renderAssistantTaskShare(assistantId, opts = {}) {
    const stale = _detailTicket();
    const strip = document.getElementById('detail-task-share');
    if (!strip) return;
    if (!opts.fresh) strip.classList.add('hidden');
    // The Campaign Orchestrator's Budget & Control strip already states the month's allowance, with
    // the work committed to campaigns beside it — two counts of one number (review, 2026-10-22).
    const roleKey = (window._detailCurrentData || {}).roleKey;
    if ((window.AssistantDashboardRegistry?.get?.(roleKey) || {}).allowanceInControlStrip) return;
    try {
        const get = (u) => (window.bmsCachedFetch ? window.bmsCachedFetch(u, { fresh: !!opts.fresh }) : fetch(u)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const [cap, us] = await Promise.all([get('/.netlify/functions/check-capacity'), get('/.netlify/functions/get-usage-summary')]);
        // The user may have opened another assistant (or another view) while this was loading.
        if (stale() || Number(window._currentAssistantId) !== Number(assistantId)) return;
        if (!cap || cap.taskLimit == null || !cap.taskLimit || !us || us.unit !== 'tasks') return;
        const limit = Number(cap.taskLimit);
        const total = Number(cap.taskCount || 0);
        const row = (us.byAssistant || []).find((r) => Number(r.assistantId) === Number(assistantId));
        const mine = Math.min(Number(row?.tasks || 0), total || Number(row?.tasks || 0));
        const pct = (v) => Math.round((v / limit) * 100);
        const minePct = Math.min(100, pct(mine));
        const othersPct = Math.max(0, Math.min(100 - minePct, pct(total) - minePct));
        const n = (v) => Number(v).toLocaleString('en-GB');
        // Use that rounds to 0 reads as "under 1%", never as nothing used.
        const label = (v) => (v > 0 && pct(v) === 0 ? 'under 1%' : `${Math.min(100, pct(v))}%`);
        const name = document.getElementById('detail-name-input')?.value?.trim() || 'This assistant';
        // Compact header: the headline is the whole bar (every assistant's use), and the note is its key —
        // "0% of your allowance" over a bar 4% full read as a contradiction (UX review, 2026-11-05).
        const compact = !!document.querySelector('.detail-v2');
        document.getElementById('task-share-pct').textContent = compact ? `${label(total)} of allowance used` : `${label(mine)} of your allowance`;
        document.getElementById('task-share-mine').style.width = `${minePct}%`;
        document.getElementById('task-share-others').style.width = `${othersPct}%`;
        document.getElementById('task-share-bar').setAttribute('aria-label', `${name} used ${minePct}% of the monthly task allowance; all assistants together ${Math.min(100, pct(total))}%`);
        // Bonus tasks sit on top of the allowance, and other screens count them in "tasks left" —
        // so a Briefs tab said 11,252 left under a strip that said "of 10,500" (SWAN-8).
        const bonus = Number(cap.bonusTasks) || 0;
        const noteEl = document.getElementById('task-share-note');
        if (compact) {
            const others = Math.max(0, total - mine);
            noteEl.innerHTML = `<span class="ts-key"><span class="ts-dot" style="background:#ec4899"></span>${_escapeHtml(name)}: ${n(mine)} task${mine === 1 ? '' : 's'}</span>`
                + `<span class="ts-key"><span class="ts-dot" style="background:#fbcfe8"></span>Other assistants: ${n(others)}</span>`
                + `<span class="ts-key">${n(total)} of ${n(limit)} this month${bonus > 0 ? ` · plus ${n(bonus)} bonus` : ''}</span>`;
        } else {
            noteEl.textContent =
                `${name}: ${n(mine)} task${mine === 1 ? '' : 's'} · all assistants: ${n(total)} of ${n(limit)} (${label(total)})`
                + (bonus > 0 ? ` · plus ${n(bonus)} bonus task${bonus === 1 ? '' : 's'}` : '');
        }
        strip.classList.remove('hidden');
    } catch { /* the strip just stays hidden */ }
}

// The Activity timeframe buttons, in words, for the empty state.
const _ACTIVITY_TF_WORDS = { '1d': 'last day', '7d': 'last 7 days', '30d': 'last 30 days', '90d': 'last 90 days' };

async function _fetchAndRenderAssistantMetrics(assistantId, period = 'all') {
    const stale = _detailTicket();
    // Remembered for _refreshAssistantMetrics above — the period toggle calls straight back into
    // here, so this is the one place that knows which view is on screen.
    _detailMetricsPeriod = period;
    _detailMetricsAssistantId = assistantId;
    // Issue: the "Content by platform" breakdown moved into the Autopilot card. `card` now points at
    // that relocated block (#autopilot-platform-breakdown); the Created/Scheduled/Published totals it
    // breaks down live alongside it in the same card and stay visible regardless of platform count.
    const card = document.getElementById('autopilot-platform-breakdown');
    // Issue #206: the Time/Money pair and their period toggle now live in the hero header, in a
    // strip of their own. The hero is always on screen, so the strip has to be shown and hidden
    // explicitly here rather than riding on the card's own hidden class the way it used to.
    const roiStrip = document.getElementById('detail-roi-strip');
    // A role with its own ROI source answers a different endpoint entirely, and must branch BEFORE
    // the `card` guard below — that guard returns early for exactly the roles this serves (the
    // platform breakdown is role-hidden for every non-posting role), so putting this after it would
    // mean the strip never filled.
    if (roiStrip && roiStrip.dataset.roiSource === 'lead') {
        return _fetchAndRenderLeadRoi(assistantId, period);
    }
    if (roiStrip && ['blog', 'newsletter', 'campaign', 'brand'].includes(roiStrip.dataset.roiSource)) {
        return _fetchAndRenderWrittenRoi(assistantId, period);
    }
    if (!card) return;
    // Non-social roles have no post-based ROI — the registry marks both role-hidden; respect it.
    if (card.dataset.roleHidden === '1') return;

    // Period toggle — mirrors the dashboard hero's All Time / This Month / This Week
    // tabs so the hours/£ figures here are always comparable with whichever view the
    // dashboard is showing.
    (roiStrip || card).querySelectorAll('.metrics-period-btn').forEach(btn => {
        const active = btn.dataset.period === period;
        btn.className = `metrics-period-btn min-h-[44px] sm:min-h-0 px-2.5 py-1 text-[11px] font-bold rounded-md transition ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`;
        btn.setAttribute('aria-pressed', String(active));
        btn.onclick = active ? null : () => _fetchAndRenderAssistantMetrics(assistantId, btn.dataset.period);
    });

    try {
        const res = await _fetchPrefetched(`/.netlify/functions/get-assistant-metrics?id=${assistantId}&period=${period}`);
        if (!res.ok) return;
        const d = await res.json();
        if (stale()) return;

        // Gate on any real ROI signal, not just post creation — hoursSaved already accounts for
        // completed task runs (see get-assistant-metrics.ts), so a task-driven assistant that
        // hasn't created any scheduledPosts yet still surfaces the card once it's done work.
        // ⚠️ "No recorded activity yet" hides the whole strip — but only while it IS still hidden.
        // Once the tiles are on screen this refetch is a REFRESH, and returning early would freeze
        // them at their last non-zero reading: an assistant whose only post is rejected would go on
        // claiming "Created 1" over a Review Queue that is empty in every column. Falling through
        // repaints the honest zeros instead.
        const stripShown = !!roiStrip && !roiStrip.classList.contains('hidden');
        if (!d.totalCreated && !d.hoursSaved && !stripShown) return;
        if (card.dataset.roleHidden === '1') return;  // role-hidden set while we were awaiting — respect it

        const el = id => document.getElementById(id);
        if (roiStrip) roiStrip.classList.remove('hidden');

        const periodLabel = period === 'all' ? 'all time' : period === 'month' ? 'this month' : 'this week';
        const dashLabel = period === 'all' ? 'All Time' : period === 'month' ? 'This Month' : 'This Week';
        // Short caption on screen; the sentence that explains how it lines up with the dashboard
        // is one hover away, rather than costing a line of the header.
        const note = el('metrics-period-note');
        note.textContent = `Time & money saved ${periodLabel}`;
        note.title = `Time & money saved ${periodLabel} (matches the dashboard's ${dashLabel} view)`;
        // These three count POSTS, not per-platform rows, and every status they roll up is served by
        // a visible Review Queue column — the shared vocabulary in src/config/post-status.ts is what
        // makes "Created 18" equal Review + Scheduled + Posted + Needs attention rather than
        // out-running them. The titles still say what each spans, because a total that legitimately
        // exceeds the tab you happen to be looking at needs explaining.
        el('metrics-total-created').textContent = d.totalCreated.toLocaleString();
        el('metrics-total-created').title = 'Every post this assistant has produced and you can still open — the Review, Scheduled, Posted and Needs attention tabs added together. Excludes ones you rejected or cancelled. Cross-posts count once.';
        el('metrics-total-scheduled').textContent = d.totalScheduled.toLocaleString();
        el('metrics-total-scheduled').title = 'Posts committed to go out and not yet published — the Scheduled tab, including any paused by a disconnected account or waiting on quota. Excludes anything still awaiting your review. Cross-posts count once.';
        el('metrics-total-published').textContent = d.totalPublished.toLocaleString();
        el('metrics-total-published').title = 'Posts that have gone live — the Posted tab. Cross-posts count once, even when they reached several platforms.';

        // Awaiting review + needs attention. The pending figure already has a home in the Autopilot
        // card ("Waiting for your review"), so it is reconciled there rather than given a fourth
        // tile; failures had no home at all, which is why 3 failed posts were invisible everywhere.
        _syncAutopilotPending(d.totalAwaitingReview ?? 0);
        const attention = el('metrics-needs-attention');
        if (attention) {
            const n = d.totalNeedsAttention || 0;
            attention.textContent = n === 1 ? '1 post failed to publish' : `${n} posts failed to publish`;
            attention.classList.toggle('hidden', !n);
        }

        // Reset the heading explicitly. The Lead Generator's branch rewrites it to "Effort Saved",
        // and this page is reused across assistants without a reload — leaving it would put that
        // heading over a post-drafting figure.
        const hoursLabel = el('metrics-hours-label');
        if (hoursLabel) hoursLabel.textContent = 'Time Saved';
        el('metrics-hours-saved').textContent = `~${d.hoursSaved}h`;
        el('metrics-hours-saved').title = '';
        if (d.minutesPerPost != null) el('metrics-hours-note').textContent = `Based on ~${d.minutesPerPost} min per post`;

        if (d.gbpSaved !== null) {
            el('metrics-gbp-saved').textContent = `£${d.gbpSaved.toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
            el('metrics-roi-note').textContent = `At your configured hourly rate`;
        } else {
            el('metrics-gbp-saved').textContent = '—';
            el('metrics-roi-note').innerHTML = `<a href="#" onclick="loadView && loadView('settings'); return false" class="text-emerald-600 hover:underline">Set your hourly rate</a> to see this`;
        }

        // Per-platform breakdown — absent entirely when this assistant has only ever posted to one
        // platform (the Autopilot card's totals already say it all). Since #206 left this list as
        // the card's only content, that condition now hides the whole card rather than just the
        // list — otherwise a single-platform assistant gets an empty titled box.
        const platformEl = el('metrics-by-platform');
        if (platformEl) {
            const entries = Object.entries(d.byPlatform || {})
                .filter(([, v]) => v.created > 0)
                .sort(([, a], [, b]) => b.created - a.created);
            card.classList.toggle('hidden', entries.length < 2);
            el('metrics-breakdown-label').textContent = `Content by platform (${entries.length})`;
            // These bars are per-platform SENDS, so they deliberately sum higher than the tiles above:
            // one cross-post to four platforms is 1 there and 4 here. Saying so is the difference
            // between a breakdown and an apparent contradiction.
            const bdNote = el('metrics-breakdown-note');
            if (bdNote) {
                bdNote.textContent = 'All-time, per platform';
                bdNote.title = 'Counts each platform a post went to, so a cross-post appears once per platform. The totals above count each post once.';
            }
            // Horizontal bar chart: bar length is each platform's created count, normalised to the
            // busiest platform, with the published/created figure alongside. Widths are inline (dynamic);
            // the fill uses bg-emerald-500 (the brand accent) which is present in the compiled CSS.
            const maxCreated = Math.max(1, ...entries.map(([, v]) => v.created));
            // Row gaps come from the space-y-2.5 wrapper. The per-row `mb-2.5 last:mb-0` this used to
            // carry was a no-op — neither class is compiled into the committed style.css — so the bars
            // sat flush against each other.
            platformEl.innerHTML = `<div class="space-y-2.5">${entries.map(([p, v]) => {
                const icon = (window._PLATFORM_ICONS || {})[p] || '';
                const label = (window._PLATFORM_LABEL || {})[p] || p.charAt(0).toUpperCase() + p.slice(1);
                const pct = Math.round((v.created / maxCreated) * 100);
                return `<div title="${label}: ${v.created} sent or queued · ${v.scheduled} scheduled · ${v.published} published (per-platform, so a cross-post counts here once per platform)">
                    <div class="flex items-center justify-between text-xs font-semibold mb-1">
                        <span class="flex items-center gap-1.5 text-gray-700"><span class="text-gray-500">${icon}</span>${label}</span>
                        <span class="text-gray-500" style="font-variant-numeric:tabular-nums">${v.published}/${v.created}</span>
                    </div>
                    <div class="rounded-full overflow-hidden" style="height:8px;background:#f3f4f6;">
                        <div class="bg-emerald-500 h-full rounded-full" style="width:${pct}%"></div>
                    </div>
                </div>`;
            }).join('')}</div>`;
        }
    } catch {
        // silently skip — metrics are supplementary
    }
}

// ─────────────────────────────────────────────────────────────────
// Audience — live follower/subscriber counts for each connected platform, rendered under the
// "Content by platform" breakdown in the Autopilot card. get-follower-counts.ts does the per-platform
// API calls and caches each result ~1h, so this is cheap to call on every detail load.
//
// Coverage is uneven and that's deliberate rather than a bug: YouTube gives subscriberCount (unless
// the channel hides it), Instagram/Facebook come from the Graph API, X depends on the app's API tier,
// and LinkedIn simply doesn't expose personal-profile follower counts. Anything unavailable renders
// "—" with the reason on hover instead of a fabricated number.
// ─────────────────────────────────────────────────────────────────
// Truncates rather than rounds (12,999 → 12.9k, never 13k) so the figure on screen is never larger
// than the real one. One decimal below 100k/100M, matching how the platforms themselves abbreviate.
function _formatFollowerCount(n) {
    const short = (v, unit) => `${(Math.floor(v * 10) / 10).toString().replace(/\.0$/, '')}${unit}`;
    if (n < 1000) return String(n);
    if (n < 1000000) return n < 100000 ? short(n / 1000, 'k') : `${Math.floor(n / 1000)}k`;
    return n < 100000000 ? short(n / 1000000, 'M') : `${Math.floor(n / 1000000)}M`;
}

// "3 min ago" / "2 hours ago" / "5 days ago". Floors every unit, so it never claims a figure is
// fresher than it is. Used for the Audience block's staleness stamp.
function _audienceTimeAgo(iso) {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return null;
    const mins = Math.floor((Date.now() - then) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
    const days = Math.floor(hrs / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
}

const _audienceFullTime = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Blog destinations — the Audience block's Blog Writer variant.
 *
 * Reuses the same panel (heading, list, footer note) because it answers the same question for this
 * role: where does this assistant's work reach people. What it does NOT do is invent a follower
 * count — none of the blog connectors (WordPress, WordPress.com, Ghost, Dev.to, Hashnode) exposes
 * one, and the social version's "—" row exists precisely so an unavailable figure is never faked.
 * So this renders reach as a LIST of destinations and their publish mode, with no bars at all.
 *
 * Every destination is listed, connected or not, for the same reason the social block keeps its
 * unavailable rows: the absence is the information, and a blog with nothing connected should read
 * as "nothing connected yet", not as an empty box.
 */
async function _fetchAndRenderBlogDestinations() {
    const stale = _detailTicket();
    const block = document.getElementById('autopilot-audience');
    const list = document.getElementById('audience-by-platform');
    if (!block || !list) return;

    const heading = block.querySelector('h4');
    const updatedNote = document.getElementById('audience-updated-note');
    const refreshNote = document.getElementById('audience-refresh-note');
    // Retitle: this panel is not "Audience" for a Blog Writer, and leaving the social heading over
    // blog connectors is the same category error as showing it Instagram counts.
    if (heading) heading.textContent = 'Publishing to';
    if (updatedNote) { updatedNote.textContent = 'Your blog + connected platforms'; updatedNote.title = ''; }
    block.classList.remove('hidden');

    const setFooter = (html) => {
        if (!refreshNote) return;
        refreshNote.innerHTML = html || '';
        refreshNote.classList.toggle('hidden', !html);
    };

    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { destinations } = await res.json();
        if (stale()) return;
        if (!Array.isArray(destinations) || !destinations.length) {
            list.innerHTML = '<p class="text-xs text-gray-500 py-1">No blog platforms available to connect.</p>';
            setFooter('');
            return;
        }

        // Connected first, then alphabetically — the useful rows lead, exactly as the follower bars
        // sort their available figures to the top.
        const rows = destinations.slice().sort((a, b) =>
            (Number(b.connected) - Number(a.connected)) || String(a.label).localeCompare(String(b.label)));
        const connectedCount = rows.filter(r => r.connected).length;

        list.innerHTML = `<div class="space-y-2.5">${rows.map(r => {
            const label = _escapeHtml(r.label || r.id);
            // publishMode is only meaningful once connected. 'draft' is the default and the safe
            // one — a post going live on our site must never surprise-publish on someone else's.
            const mode = r.publishMode === 'live' ? 'Publishes live' : 'Sends as a draft';
            const account = r.accountLabel ? ` · ${_escapeHtml(r.accountLabel)}` : '';
            const state = r.connected
                ? `<span class="text-[11px] font-semibold text-emerald-700">${_escapeHtml(mode)}${account}</span>`
                : '<span class="text-[11px] text-gray-500">Not connected</span>';
            const dot = r.connected ? 'bg-emerald-500' : 'bg-gray-200';
            return `<div class="flex items-center justify-between gap-3">
                <span class="flex items-center gap-2 text-xs font-semibold text-gray-700 min-w-0">
                    <span class="w-2 h-2 rounded-full shrink-0 ${dot}"></span>
                    <span class="truncate">${label}</span>
                </span>
                ${state}
            </div>`;
        }).join('')}</div>`;

        // Always states the one thing that is true regardless: the post goes live on the customer's
        // own blog first. A reader seeing "0 connected" should not conclude nothing gets published.
        setFooter(connectedCount
            ? 'Every published post goes to your own blog first, then syndicates to the platforms above.'
            : 'Published posts go to your own blog. Add more in <span class="font-semibold">Assistant Settings ▸ Connections</span> to syndicate them further.');
    } catch (err) {
        if (stale()) return;
        console.error('[blog-destinations] load failed:', err);
        // Its own copy, for the same reason the KPI cards keep error and no-data apart: a network
        // blip must never be reported to the user as "you have nothing connected".
        list.innerHTML = '<p class="text-xs text-gray-500 py-1">Couldn\'t load your publishing destinations just now.</p>';
        setFooter('');
    }
}

/**
 * Your list — the Audience block's Email Marketing Assistant variant.
 *
 * Reuses the same panel (heading, list, footer note) because it answers the same question for this
 * role: how many people does this assistant's work actually reach, and is that growing. What it
 * does NOT do is ask a social platform, because there isn't one — a newsletter's audience is an
 * email list that lives in this product, and the follower-count block on this role could only ever
 * say "no connected accounts yet", which reads as a broken dashboard on the one assistant whose
 * whole job is a mailing list.
 *
 * Four bars, and they are the four that matter to a sender:
 *   · Subscribed  — who an issue actually goes to
 *   · Not confirmed — signed up, never clicked the confirmation link. Invisible everywhere else,
 *     and on a double opt-in list it is routinely a third of sign-ups. It is also the only one of
 *     these the tenant can DO something about.
 *   · Unsubscribed — kept, and shown, because a list that only reports growth degrades quietly
 *   · Bounced or blocked — the addresses that damage the sending domain
 *
 * ⚠️ The audience is ORG-WIDE, shared with every assistant, and the footer says so. Scoping it to
 * one assistant would report a smaller number than that assistant's own send will reach.
 */
async function _fetchAndRenderNewsletterList() {
    const stale = _detailTicket();
    const block = document.getElementById('autopilot-audience');
    const list = document.getElementById('audience-by-platform');
    if (!block || !list) return;

    const heading = block.querySelector('h4');
    const updatedNote = document.getElementById('audience-updated-note');
    const refreshNote = document.getElementById('audience-refresh-note');
    // Retitled: "Audience" over an email list is not wrong, but "Your list" is what the person who
    // owns it calls it, and it distinguishes this panel from the social one at a glance.
    if (heading) heading.textContent = 'Your list';
    if (updatedNote) { updatedNote.textContent = 'Everyone you can email'; updatedNote.title = ''; }
    block.classList.remove('hidden');

    const setFooter = (html, title) => {
        if (!refreshNote) return;
        refreshNote.innerHTML = html || '';
        refreshNote.title = title || '';
        refreshNote.classList.toggle('hidden', !html);
    };

    // The one route to the people behind these numbers. The panel counts them but cannot list them,
    // and the list is a top-level view rather than a tab on this page (it is org-wide — see the
    // header comment in audience.html), so naming it in prose left the reader hunting the sidebar.
    // ⚠️ Built once and used by BOTH the empty state and the footer: two copies drift.
    const audienceLink = (label) =>
        `<a href="#" onclick="event.preventDefault(); window.loadView && window.loadView('audience'); return false"`
        + ` class="font-bold text-emerald-700 hover:underline cursor-pointer">${label}</a>`;

    try {
        const res = await fetch('/.netlify/functions/audience-contacts?countsOnly=1', { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (stale()) return;
        if (data.needsSetup) {
            list.innerHTML = '<p class="text-xs text-gray-500 py-1">The audience tables have not been set up on this environment yet.</p>';
            setFooter('');
            return;
        }

        const c = data.counts || {};
        const rows = [
            { key: 'subscribed', label: 'Subscribed', n: Number(c.subscribed || 0), bar: 'bg-emerald-500',
              note: 'People who confirmed they want to hear from you. This is who an email goes to.' },
            { key: 'pending', label: 'Not confirmed', n: Number(c.pending || 0), bar: 'bg-amber-400',
              note: 'They signed up but never clicked the confirmation link, so nothing can be sent to them. A reminder from the Audience page usually recovers some.' },
            ...(Number(c.not_opted_in || 0) ? [{ key: 'not_opted_in', label: 'Not opted in to emails', n: Number(c.not_opted_in), bar: 'bg-gray-300',
              note: 'Another website added them, such as your shop or app, but they did not ask for emails. Nothing is sent to them.' }] : []),
            { key: 'unsubscribed', label: 'Unsubscribed', n: Number(c.unsubscribed || 0), bar: 'bg-gray-300',
              note: 'They asked to stop. Kept so the address can never be added back by accident.' },
            {
                key: 'blocked', label: 'Bounced or blocked',
                n: Number(c.bounced || 0) + Number(c.complained || 0) + Number(c.suppressed || 0),
                bar: 'bg-red-400',
                note: 'Addresses that failed, marked you as spam, or are suppressed. These are the ones that damage your sending domain, so they are never retried.',
            },
        ];

        const total = Number(data.total || 0);
        if (!total) {
            // ⚠️ Its own state, and it is an INSTRUCTION rather than a report. "0 subscribers" on a
            // brand-new workspace is not news; where to get the first one is.
            list.innerHTML = `<p class="text-xs text-gray-500 py-1">Nobody on your list yet — add a sign-up form to your site, or import the people who have already said yes, from the ${audienceLink('Audience page')}.</p>`;
            setFooter('');
            return;
        }

        // Normalised to the largest row, exactly like "Content by platform" beside it, so the two
        // read as one chart pair. Max(1, …) keeps the divisor safe.
        const max = Math.max(1, ...rows.map(r => r.n));
        list.innerHTML = `<div class="space-y-2.5">${rows.map(r => {
            const pct = Math.round((r.n / max) * 100);
            return `<div title="${_escapeHtml(r.label)}: ${r.n.toLocaleString()} — ${_escapeHtml(r.note)}">
                <div class="flex items-center justify-between gap-3 mb-1">
                    <span class="text-xs font-semibold text-gray-700 truncate">${_escapeHtml(r.label)}</span>
                    <span class="text-sm font-black text-gray-900" style="font-variant-numeric:tabular-nums">${r.n.toLocaleString()}</span>
                </div>
                <div class="rounded-full overflow-hidden" style="height:8px;background:#f3f4f6;">
                    ${r.n ? `<div class="${r.bar} h-full rounded-full" style="width:${pct}%"></div>` : ''}
                </div>
            </div>`;
        }).join('')}</div>`;

        const grew = Number(data.newLast30Days || 0);
        setFooter(
            `${grew
                ? `<span class="font-semibold text-emerald-700">+${grew.toLocaleString()}</span> subscribed in the last 30 days. `
                : 'Nobody new in the last 30 days. '}`
            + 'Your list is shared with every assistant you hire, and is counted fresh each time this page loads. '
            + audienceLink('See who is on it →'),
            'These come straight from your own audience table — nothing is cached and no background job is involved, so there is nothing to wait for.');
    } catch (err) {
        if (stale()) return;
        console.error('[newsletter-list] load failed:', err);
        // A network blip must never be reported to the user as "your list is empty".
        list.innerHTML = '<p class="text-xs text-gray-500 py-1">Couldn\'t load your list just now.</p>';
        setFooter('');
    }
}

/**
 * Audience block — one horizontal bar per connected platform, plus the freshness of the figures.
 *
 * Always reveals the block, whatever comes back: real bars, an empty state when there are no
 * connections, or an error state. It used to stay `hidden` until at least one row arrived, which made
 * "you have no connected accounts", "the counts failed to load" and "this feature doesn't exist" all
 * look identical to the user.
 *
 * Bars are drawn the same way as "Content by platform" beside it (8px track, emerald fill, length
 * normalised to the largest count in the set) so the two read as one chart pair. A platform that
 * can't report a number keeps its row and its empty track rather than dropping out — the absence is
 * the information, and hiding the row would silently shrink the chart.
 */
async function _fetchAndRenderFollowerCounts() {
    const stale = _detailTicket();
    const block = document.getElementById('autopilot-audience');
    const list = document.getElementById('audience-by-platform');
    if (!block || !list) return;

    const updatedNote = document.getElementById('audience-updated-note');
    const refreshNote = document.getElementById('audience-refresh-note');
    // Reveal first, populate second: every branch below leaves the user with something to read, so
    // there's no path where an empty titled box survives.
    block.classList.remove('hidden');
    const setNotes = (headerText, headerTitle, footerHtml, footerTitle) => {
        if (updatedNote) { updatedNote.textContent = headerText; updatedNote.title = headerTitle || ''; }
        if (refreshNote) {
            refreshNote.innerHTML = footerHtml || '';
            refreshNote.title = footerTitle || '';
            refreshNote.classList.toggle('hidden', !footerHtml);
        }
    };
    // An empty chart still gets its axis-less track row per platform we know about, so the block has
    // the same shape whether or not there are numbers in it.
    const emptyState = (msg) => {
        list.innerHTML = `<p class="text-xs text-gray-500 py-1">${msg}</p>`;
    };

    try {
        const res = await fetch('/.netlify/functions/get-follower-counts');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // backgroundRefresh tells us whether refresh-follower-counts (the hourly cron) is keeping the
        // cache warm. It drives the footer wording, because the honest sentence differs: with the cron
        // these refresh on a schedule; without it they only refresh when someone opens the page. The
        // server owns that fact — never hardcode the optimistic version here.
        const { counts, cacheTtlMinutes, backgroundRefresh } = await res.json();
        if (stale()) return;

        if (!Array.isArray(counts) || !counts.length) {
            setNotes('Followers & subscribers', '', '');
            emptyState('No connected accounts yet — connect a platform to track your follower growth here.');
            return;
        }

        // Platforms that report a number sort to the top, largest first; the "—" rows trail behind
        // so the useful figures are the first thing read (and the bars descend, as a bar chart should).
        const rows = counts.slice().sort((a, b) => (b.available - a.available) || ((b.count || 0) - (a.count || 0)));
        // Bar lengths are normalised to the biggest count in the set, exactly like the platform
        // breakdown. Max(1, …) keeps the divisor safe when every row is unavailable.
        const maxCount = Math.max(1, ...rows.map(r => (r.available && r.count != null ? r.count : 0)));

        // Row gaps come from a space-y-2.5 wrapper, NOT per-row margins: style.css is prebuilt and
        // committed, and neither mb-2.5 nor last:mb-0 is compiled into it (space-y-2.5 is).
        list.innerHTML = `<div class="space-y-2.5">${rows.map(r => {
            const icon = (window._PLATFORM_ICONS || {})[r.platform] || '';
            const label = (window._PLATFORM_LABEL || {})[r.platform] || r.platform.charAt(0).toUpperCase() + r.platform.slice(1);
            const unit = r.platform === 'youtube' ? 'subscribers' : 'followers';
            const has = r.available && r.count != null;
            const pct = has ? Math.round((r.count / maxCount) * 100) : 0;
            const labelSpan = `<span class="flex items-center gap-1.5 text-xs font-semibold text-gray-700 min-w-0"><span class="text-gray-500 shrink-0" style="width:14px">${icon}</span><span class="truncate">${label}</span></span>`;
            const value = has
                ? `<span class="text-sm font-black text-gray-900" style="font-variant-numeric:tabular-nums">${_formatFollowerCount(r.count)}</span>`
                : `<span class="text-sm font-black text-gray-300">—</span>`;
            // Per-row tooltip: the exact figure, and when THIS platform was last checked. Row-level
            // rather than block-level because a cached row and a just-fetched row can differ by an hour.
            const rowTitle = [
                has ? `${label}: ${r.count.toLocaleString()} ${unit}` : `${label}: not available${r.note ? ` — ${r.note}` : ''}`,
                r.fetchedAt ? `Last checked ${_audienceFullTime(r.fetchedAt)}` : null,
                r.source === 'manual' ? 'Entered by you' : null,
            ].filter(Boolean).join(' · ');
            // A zero-length fill would be invisible, so an unavailable row shows the bare track —
            // present in the chart, plainly empty. bg-emerald-500 matches the breakdown's fill.
            const bar = `<div class="rounded-full overflow-hidden" style="height:8px;background:#f3f4f6;">
                        ${has ? `<div class="bg-emerald-500 h-full rounded-full" style="width:${pct}%"></div>` : ''}
                    </div>`;

            // Manual-entry platforms (LinkedIn): show the last-entered count with its date and an
            // Add/Update input, since the platform's API can't supply a follower count.
            if (r.manualAllowed) {
                // "as of {date}" sits UNDER the bar, not in the top row: these columns are ~215px wide
                // on a desktop Overview, and label + count + date + Update in one line squeezed the
                // platform name down to an unreadable "L…".
                const asOf = r.recordedAt ? `<p class="text-[10px] text-gray-500 mt-1">Entered by you, as of ${new Date(r.recordedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>` : '';
                // Say where else this number goes. It is the ONE input for a LinkedIn goal now, and
                // without this line people kept typing it into the goal as well.
                // Unconditional: this card can paint before the goals have loaded.
                const feedsGoal = r.platform === 'linkedin'
                    ? '<p class="text-[10px] text-gray-500 mt-0.5">This figure also drives any LinkedIn Followers goal.</p>' : '';
                const cta = r.available ? 'Update' : 'Add';
                return `<div title="${rowTitle}">
                    <div class="flex items-center justify-between gap-3 mb-1">
                        ${labelSpan}
                        <span class="flex items-center gap-1.5 shrink-0">${value}
                            <button type="button" onclick="window._toggleFollowerInput('${r.platform}')" class="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer">${cta}</button>
                        </span>
                    </div>
                    ${bar}
                    ${asOf}
                    ${feedsGoal}
                    <div id="follower-input-${r.platform}" class="hidden mt-1.5 flex items-center gap-2 justify-end">
                        <input type="number" min="0" inputmode="numeric" placeholder="Followers" class="w-28 border border-gray-300 rounded-lg px-2 py-1 text-xs focus:ring-2 focus:ring-emerald-300 focus:outline-none">
                        <button type="button" onclick="window._saveFollowerCount('${r.platform}', this)" class="btn-primary text-xs font-bold rounded-lg px-2.5 py-1 cursor-pointer">Save</button>
                        <span class="follower-input-err text-[11px] text-red-600 hidden"></span>
                    </div>
                </div>`;
            }

            return `<div title="${rowTitle}">
                <div class="flex items-center justify-between gap-3 mb-1">
                    ${labelSpan}
                    ${value}
                </div>
                ${bar}
            </div>`;
        }).join('')}</div>`;

        // ── Freshness. Only API-fetched rows count: a manually-entered LinkedIn figure carries its own
        // "as of" date and isn't refreshed by anything, so folding it in would misreport the block.
        // The OLDEST fetch is what gets stamped — saying "updated 2 min ago" because one of five
        // platforms was just re-checked would overstate the rest.
        const fetched = rows.map(r => r.fetchedAt).filter(Boolean).sort();
        if (!fetched.length) {
            setNotes('Followers & subscribers', '', '');
            return;
        }
        const oldest = fetched[0];
        // Cadence phrase built from the server's TTL so the sentence stays true if CACHE_TTL_MS moves.
        // Carries its own article ("once an hour" / "every 4 hours") — a bare unit reads as "an 30 minutes".
        // The fallback derives from this row's own fetchedAt→nextRefreshAt gap rather than assuming a
        // number: guessing a cadence the server didn't state is how the copy ends up lying.
        const gapMins = nextAt0 => nextAt0 ? Math.round((Date.parse(nextAt0) - Date.parse(oldest)) / 60000) : 0;
        const ttlMins = Number(cacheTtlMinutes) || gapMins(rows.find(r => r.fetchedAt === oldest)?.nextRefreshAt) || 240;
        const cadence = ttlMins === 60 ? 'once an hour'
            : ttlMins % 60 === 0 ? `every ${ttlMins / 60} hours`
            : `every ${ttlMins} minutes`;
        const nextAt = rows.map(r => r.nextRefreshAt).filter(Boolean).sort()[0];
        const due = nextAt && Date.parse(nextAt) <= Date.now();
        const nextLabel = nextAt ? _audienceFullTime(nextAt) : null;

        // Two different truths, and the wrong one is a lie the user can catch:
        //  • with the cron (refresh-follower-counts, every 4h) these refresh on a schedule whether or
        //    not anyone visits, so naming a time is fair;
        //  • without it, get-follower-counts only calls the platform APIs when someone opens the page
        //    with an expired cache, so the promise has to be a page load — "refreshes at 14:32" would
        //    be false on a workspace nobody opens.
        // `due` means the next refresh is already overdue: on the scheduled path that's the gap between
        // the cache expiring and the cron's next tick (it runs at :20), so don't claim it just happened.
        // If the background sweep is meant to be running and the newest figure is still hours stale,
        // the sweep is not reaching this workspace. Don't print an hourly promise directly beneath an
        // "Updated 2 days ago" that contradicts it — the user can see both lines at once.
        const wayOverdue = Date.now() - Date.parse(oldest) > ttlMins * 60000 * 3;
        const footer = backgroundRefresh
            ? (wayOverdue
                ? `These should refresh automatically ${cadence}, but haven't for a while — reloading this page will re-check them.`
                : due
                    ? `Refreshed automatically ${cadence} in the background — the next refresh is due now.`
                    : `Refreshed automatically ${cadence} in the background — next refresh around ${nextLabel}.`)
            : (due
                ? `Counts refresh at most ${cadence} — due now, so reloading this page will re-check them.`
                : `Counts refresh at most ${cadence} — these re-check the next time this page is opened after ${nextLabel || 'the hour is up'}.`);
        setNotes(
            `Updated ${_audienceTimeAgo(oldest)}`,
            `Oldest figure last checked ${_audienceFullTime(oldest)}`,
            footer,
            backgroundRefresh
                // Derived from `cadence`, not spelled out — the TTL lives in src/utils/follower-counts.ts
                // and a hardcoded "hourly" here would quietly become a lie the next time it changes.
                ? `A background job re-checks every workspace's follower counts ${cadence}, and the page serves the cached figures, so opening it never hammers the platform APIs.`
                : 'Follower counts are cached so opening this page never hammers the platform APIs. There is no background refresh job — a page load after the cache expires is what triggers the next check.',
        );
    } catch {
        if (stale()) return;
        // Supplementary data, but the block is already on screen — say so rather than leaving a
        // titled box with nothing in it.
        setNotes('Followers & subscribers', '', '');
        emptyState('Couldn\'t load follower counts just now. Reload the page to try again.');
    }
}

// Reveal / hide the manual follower-count input for a platform (LinkedIn).
window._toggleFollowerInput = function (platform) {
    const el = document.getElementById(`follower-input-${platform}`);
    if (!el) return;
    el.classList.toggle('hidden');
    const inp = el.querySelector('input');
    if (inp && !el.classList.contains('hidden')) inp.focus();
};

// Persist a manually-entered follower count (date-stamped server-side), then re-render the block so
// the new figure + "as of {today}" show immediately.
window._saveFollowerCount = async function (platform, btn) {
    const wrap = document.getElementById(`follower-input-${platform}`);
    if (!wrap) return;
    const inp = wrap.querySelector('input');
    const err = wrap.querySelector('.follower-input-err');
    if (err) { err.classList.add('hidden'); err.textContent = ''; }
    const val = Math.floor(Number(inp && inp.value));
    if (!Number.isFinite(val) || val < 0) {
        if (err) { err.textContent = 'Enter a number'; err.classList.remove('hidden'); }
        return;
    }
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
        const res = await fetch('/.netlify/functions/save-follower-count', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform, count: val }),
        });
        if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Could not save'); }
        await _fetchAndRenderFollowerCounts();
        // The LinkedIn Followers goal is measured from this very figure and the server has just
        // re-polled it — repaint the goals so the tile beside this card moves in the same moment.
        if (platform === 'linkedin' && _goalsAssistantId) await _fetchAndRenderGoals(_goalsAssistantId);
    } catch (e) {
        if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
        if (err) { err.textContent = e.message || 'Could not save'; err.classList.remove('hidden'); }
    }
};

// ─────────────────────────────────────────────────────────────────
// AC6: Daily Relationship-Building Checklist — loads today's actions, renders
// tickable items, persists completion. The card stays hidden for non-social
// assistants (the endpoint returns 403 CONNECTION_NOT_RELEVANT).
// ─────────────────────────────────────────────────────────────────
async function _fetchAndRenderRelationshipChecklist(assistantId) {
    const card = document.getElementById('relationship-checklist-card');
    const list = document.getElementById('rbc-list');
    if (!card || !list) return;
    window._rbcAssistantId = assistantId;
    try {
        const res = await fetch(`/.netlify/functions/relationship-checklist?assistantId=${assistantId}`);
        if (!res.ok) { card.classList.add('hidden'); return; }  // 403 for non-social assistants → stay hidden
        const data = await res.json();
        card.classList.remove('hidden');
        _rbcRender(data.items || []);
    } catch {
        card.classList.add('hidden');
    }
}

function _rbcRender(items) {
    const list = document.getElementById('rbc-list');
    const progress = document.getElementById('rbc-progress');
    if (!list) return;
    if (!items.length) {
        list.innerHTML = '<p class="text-sm text-gray-500 text-center py-3">No checklist items today.</p>';
        if (progress) progress.textContent = '';
        return;
    }
    const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const CAT = {
        engagement: { label: 'Engage', cls: 'bg-emerald-50 text-emerald-700' },
        outreach:   { label: 'Outreach', cls: 'bg-blue-50 text-blue-700' },
        community:  { label: 'Community', cls: 'bg-violet-50 text-violet-700' },
        follow_up:  { label: 'Follow-up', cls: 'bg-amber-50 text-amber-700' },
    };
    list.innerHTML = items.map(item => {
        const cat = CAT[item.category];
        const badge = cat ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded ${cat.cls} shrink-0">${cat.label}</span>` : '';
        return `<label class="flex items-start gap-3 p-3 rounded-lg border border-gray-100 hover:border-emerald-200 transition cursor-pointer" id="rbc-item-${item.id}">
            <input type="checkbox" ${item.completed ? 'checked' : ''} onchange="window._rbcToggle(${item.id}, this.checked)" class="mt-0.5 w-4 h-4 text-emerald-600 rounded focus:ring-emerald-500 cursor-pointer">
            <span class="flex-1 min-w-0">
                <span class="flex items-center gap-2 flex-wrap">
                    <span class="text-sm font-semibold ${item.completed ? 'text-gray-500 line-through' : 'text-gray-800'}" id="rbc-title-${item.id}">${esc(item.title)}</span>
                    ${badge}
                </span>
                ${item.description ? `<span class="block text-xs text-gray-500 mt-0.5">${esc(item.description)}</span>` : ''}
            </span>
        </label>`;
    }).join('');
    _rbcUpdateProgress(items);
    window._rbcItems = items;
}

function _rbcUpdateProgress(items) {
    const progress = document.getElementById('rbc-progress');
    if (!progress) return;
    const done = items.filter(i => i.completed).length;
    progress.textContent = `${done} of ${items.length} done${done === items.length ? ' — nice work! 🎉' : ''}`;
}

window._rbcToggle = async function (taskId, completed) {
    // Optimistic UI: update title styling + progress immediately, persist in the background.
    const titleEl = document.getElementById(`rbc-title-${taskId}`);
    if (titleEl) {
        titleEl.classList.toggle('line-through', completed);
        titleEl.classList.toggle('text-gray-400', completed);
        titleEl.classList.toggle('text-gray-800', !completed);
    }
    const item = (window._rbcItems || []).find(i => i.id === taskId);
    if (item) { item.completed = completed; _rbcUpdateProgress(window._rbcItems); }
    try {
        const res = await fetch('/.netlify/functions/relationship-checklist', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId, completed }),
        });
        if (!res.ok) throw new Error('save failed');
    } catch {
        // Revert on failure.
        const cb = document.querySelector(`#rbc-item-${taskId} input[type=checkbox]`);
        if (cb) cb.checked = !completed;
        if (titleEl) {
            titleEl.classList.toggle('line-through', !completed);
            titleEl.classList.toggle('text-gray-400', !completed);
            titleEl.classList.toggle('text-gray-800', completed);
        }
        if (item) { item.completed = !completed; _rbcUpdateProgress(window._rbcItems); }
        window.showToast?.('Could not save — please try again.');
    }
};

window._rbcRegenerate = async function () {
    const assistantId = window._rbcAssistantId;
    if (!assistantId) return;
    const btn = document.getElementById('rbc-regenerate-btn');
    const list = document.getElementById('rbc-list');
    if (btn) { btn.disabled = true; btn.textContent = 'Generating…'; }
    if (list) list.innerHTML = '<div class="h-10 bg-gray-50 rounded-lg border border-dashed border-gray-200 flex items-center justify-center text-sm text-gray-500">Generating a fresh checklist…</div>';
    try {
        const res = await fetch('/.netlify/functions/relationship-checklist', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assistantId, regenerate: true }),
        });
        const data = await res.json();
        if (data.ok) _rbcRender(data.items || []);
        else window.showToast?.(data.error || 'Could not regenerate the checklist.');
    } catch {
        window.showToast?.('Network error — please try again.');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Regenerate'; }
    }
};

// ─────────────────────────────────────────────────────────────────
// Where each Kick Off item is put right. Only "AI disclosure" used to have a way there, so every
// other outstanding item was a list of things to fix with no route to any of them (UX review,
// 2026-10-21). Keys come from get-assistant-readiness.ts. ⚠️ prohibited_use and conformity have NO
// customer-facing control at all — nothing in the app sets them — so they go to support, who can.
// Blueprint gaps (`blueprint:…`) carry their own "where" in the hint and get no link.
const _KICKOFF_FIX = {
    brand_strategy: { where: 'What I post about', go: "window._openBriefDrawer('strategy')" },
    connections:    { where: 'Connections', go: "window._openBriefDrawer('platforms')" },
    disclosure:     { where: 'Safety and legal', go: 'window._goToDisclosureField()' },
    guardrails:     { where: 'Do’s and don’ts', go: "window._openBriefDrawer('rules')" },
    tos:            { where: 'My Agreements', go: "Promise.resolve(window.loadView('settings')).then(() => window.activateSettingsTab?.('agreements'))" },
    dpa:            { where: 'My Agreements', go: "Promise.resolve(window.loadView('settings')).then(() => window.activateSettingsTab?.('agreements'))" },
    prohibited_use: { where: 'support', label: 'Ask us to review this →', go: "window.openCallbackForm ? window.openCallbackForm() : (location.href = '/workspace.html?help=contact')" },
    conformity:     { where: 'support', label: 'Ask us to review this →', go: "window.openCallbackForm ? window.openCallbackForm() : (location.href = '/workspace.html?help=contact')" },
};
// Defined once at load: it used to be assigned only on the checklist's normal path, so the
// blocked-provisioning list (which renders and returns first) offered a link to nothing.
window._goToDisclosureField = function() {
    document.querySelector('.detail-tab-btn[data-tab="guardrails"]')?.click();
    setTimeout(() => {
        const el = document.getElementById('edit_ai_disclosure');
        if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
    }, 120);
};
function _kickoffFixLink(key) {
    const fix = _KICKOFF_FIX[key];
    if (!fix) return '';
    // The strategy card is retitled per role ("How I write"), and hidden for a role with nothing on it,
    // where "Brand & strategy" is about the brand — so send it to "Your brand" (2026-11-06).
    const strategyCard = document.querySelector('#tab-profile-home .detail-tab-btn[data-tab="strategy"]');
    const toBrand = key === 'brand_strategy' && strategyCard?.classList.contains('hidden');
    const where = toBrand ? 'Your brand'
        : key === 'brand_strategy' ? (document.getElementById('opcard-strategy-title')?.textContent.trim() || fix.where)
        : fix.where;
    const go = toBrand ? "window._openBriefDrawer('brand')" : fix.go;
    return ` <button type="button" onclick="${go}" title="Opens ${_escapeHtml(where)}" class="link font-semibold cursor-pointer">${fix.label || 'Do this now →'}</button>`;
}

// Kick Off Meeting — readiness checklist + activation gate. Fetches
// get-assistant-readiness and renders the checklist; the Kick Off button is
// enabled only when all required items pass and the assistant isn't already
// working. Clicking it activates the assistant via manage-assistant (resume).
// ─────────────────────────────────────────────────────────────────
async function _renderKickOff(assistantId) {
    const stale = _detailTicket();
    const card      = document.getElementById('kickoff-card');
    const listEl    = document.getElementById('kickoff-checklist');
    const btn       = document.getElementById('btn-kick-off');
    const hintEl    = document.getElementById('kickoff-hint');
    const subEl     = document.getElementById('kickoff-subtitle');
    if (!card || !listEl || !btn) return;

    // Keep the card hidden until the readiness fetch tells us it should be shown. Revealing it
    // eagerly here made it flash on load for already-working assistants (e.g. SMM), which then
    // hide the card again once `data.working` comes back true (issue #115).

    // Collapsible body — wire the chevron toggle once; the default open/closed state is
    // set per branch below (working assistants start collapsed to keep the page tidy).
    const bodyEl   = document.getElementById('kickoff-body');
    const toggleEl = document.getElementById('kickoff-toggle');
    const chevron  = document.getElementById('kickoff-chevron');
    const setCollapsed = (collapsed) => {
        if (!bodyEl) return;
        bodyEl.classList.toggle('hidden', collapsed);
        if (chevron) chevron.style.transform = collapsed ? 'rotate(-90deg)' : 'rotate(0deg)';
        if (toggleEl) toggleEl.setAttribute('aria-expanded', String(!collapsed));
    };
    if (toggleEl && !toggleEl.dataset.wired) {
        toggleEl.dataset.wired = '1';
        toggleEl.addEventListener('click', () => setCollapsed(!bodyEl.classList.contains('hidden')));
    }
    // Default expanded; the working branch below overrides to collapsed.
    setCollapsed(false);

    let data;
    try {
        const res = await _fetchPrefetched(`/.netlify/functions/get-assistant-readiness?id=${assistantId}`);
        if (!res.ok) { card.classList.add('hidden'); return; }
        data = await res.json();
    } catch { if (!stale()) card.classList.add('hidden'); return; }
    if (stale()) return;

    // The card's heading follows what it is showing. Fix pipeline #64 (2026-11-16): a working assistant paused by a
    // lost X connection showed "Attention required — Reconnect X" under "🚀 Kick Off Meeting", months after its
    // kick-off. Reset on every render: the same card is reused when the page moves to another assistant.
    // Fix pipeline #111 (2026-12-01): the same holds for an assistant that was kicked off long ago and has since
    // stopped (paused by the user, or system-paused with the cause already resolved). The card is its only way back
    // to work (Pause/Resume button, US4 AC4.4; US5 recovery), so it must still show — but as "Restart", not as a
    // first Kick Off Meeting the owner rightly said this assistant should not be having.
    const restarting = !data.attention && !data.blocked
        && (data.lifecycleStatus === 'paused' || data.lifecycleStatus === 'system_paused');
    const iconEl  = document.getElementById('kickoff-icon');
    const titleEl = document.getElementById('kickoff-title');
    if (iconEl) iconEl.textContent = data.attention ? '⚠️' : restarting ? '⏸️' : '🚀';
    if (titleEl) titleEl.textContent = data.attention ? 'Needs your attention' : restarting ? 'Your assistant is stopped' : 'Kick Off Meeting';

    // US5 AC5.2: system_paused → red "Attention Required" diagnostic + targeted fix CTA,
    // replacing the normal kick-off flow (the kick-off endpoint also 409s on system_paused).
    if (data.attention) {
        const attn = data.attention;
        const CONN_LABELS = { x: 'X (Twitter)', instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn' };
        const svc = (attn.services || []).map(s => CONN_LABELS[s] || (s.charAt(0).toUpperCase() + s.slice(1)));
        let reason, ctaLabel, ctaKind;
        if (attn.kind === 'connection') {
            reason = `Reconnect ${svc.join(', ')} to put this assistant back to work.`;
            ctaLabel = `Reconnect ${svc[0] || 'account'}`; ctaKind = 'platforms';
        } else if (attn.kind === 'billing') {
            reason = 'Your subscription needs attention before this assistant can run.';
            ctaLabel = 'Fix Billing'; ctaKind = 'billing';
        } else if (attn.kind === 'limit') {
            reason = "This assistant is paused because your plan's assistant limit was exceeded.";
            ctaLabel = 'Manage Plan'; ctaKind = 'billing';
        } else if (attn.kind === 'quota') {
            // Monthly TASK allowance spent — the only self-clearing pause, so say so. Upgrading is
            // the way to resume now, but doing nothing also works, and the user should know that.
            reason = "Your workspace has used its monthly task allowance, so your assistants are paused. They restart automatically when the allowance resets on the 1st — or upgrade to resume now.";
            ctaLabel = 'Upgrade Plan'; ctaKind = 'billing';
        } else {
            reason = 'This assistant needs attention before it can run again.';
            ctaLabel = 'Review Connections'; ctaKind = 'platforms';
        }
        card.classList.remove('hidden');
        subEl.textContent = 'Attention required — resolve the issue below to resume.';
        listEl.innerHTML = '';
        const panel = document.getElementById('kickoff-summary');
        if (panel) {
            panel.className = 'mb-5 p-4 rounded-xl bg-red-50 border border-red-200';
            panel.innerHTML = `
                <p class="text-xs font-bold text-red-500 uppercase tracking-wider mb-1">⚠ Attention required</p>
                <p class="text-sm font-semibold text-red-800 mb-3">${reason}</p>
                <button type="button" id="btn-fix-attention" class="btn-destructive px-4 py-2 text-sm font-bold rounded-lg shadow-sm transition cursor-pointer">${ctaLabel}</button>`;
            const fix = document.getElementById('btn-fix-attention');
            if (fix) fix.onclick = () => {
                if (ctaKind === 'billing') window.loadView?.('billing');
                else document.querySelector('.detail-tab-btn[data-tab="platforms"]')?.click();
            };
        }
        btn.classList.add('hidden');
        hintEl.textContent = '';
        return;
    }

    // A compliance gate blocked provisioning → amber "Action Required" panel + Retry, replacing the
    // normal kick-off flow (kickoff-assistant also 409s with PROVISIONING_BLOCKED). Once the user
    // satisfies the precondition, retry re-fires provisioning and the assistant advances.
    if (data.blocked) {
        const b = data.blocked;
        card.classList.remove('hidden');
        subEl.textContent = 'Action required before this assistant can start.';
        const panel = document.getElementById('kickoff-summary');
        if (panel) {
            panel.className = 'mb-5 p-4 rounded-xl bg-red-50 border border-red-200';
            panel.innerHTML = `
                <p class="text-xs font-bold text-red-500 uppercase tracking-wider mb-1">⚠ ${b.title || 'Action required'}</p>
                <p class="text-sm font-semibold text-red-800 mb-3">${b.message || 'An action is needed before setup can finish.'}</p>
                <button type="button" id="btn-retry-prov" class="btn-utility px-4 py-2 text-sm font-bold rounded-lg shadow-sm transition cursor-pointer">${b.cta || 'Retry'} &amp; retry</button>`;
            const r = document.getElementById('btn-retry-prov');
            if (r) r.onclick = () => window.retryProvisioning?.(assistantId, r, () => _renderKickOff(assistantId));
        }
        // Render the checklist inline so the user sees exactly which gates failed — incomplete
        // items as red rows (rather than the normal gray-cross/green-tick neutral flow).
        const bItems = data.items || [];
        const bTick = `<svg class="w-4 h-4 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>`;
        const bCross = `<svg class="w-4 h-4 text-red-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke-width="2"/><path stroke-linecap="round" stroke-width="2.5" d="M9 9l6 6m0-6l-6 6"/></svg>`;
        listEl.innerHTML = bItems.map(it => `
            <li class="flex items-start gap-3">
                ${it.done ? bTick : bCross}
                <span class="min-w-0">
                    <span class="block text-sm font-semibold ${it.done ? 'text-gray-800' : 'text-red-700'}">${it.label}${it.required ? '' : ' <span class="text-xs font-normal text-gray-500">(recommended)</span>'}</span>
                    ${it.done ? '' : `<span class="block text-xs text-red-500 mt-0.5">${it.hint || ''}${_kickoffFixLink(it.key)}</span>`}
                </span>
            </li>`).join('') || '';
        btn.classList.add('hidden');
        hintEl.textContent = '';
        return;
    }

    const items = data.items || [];
    const tick = `<svg class="w-4 h-4 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>`;
    const cross = `<svg class="w-4 h-4 text-gray-300 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke-width="2"/></svg>`;

    // label/hint are escaped because they are no longer all hard-coded here: blueprint-derived
    // items (key `blueprint:…`) build their label from the assistant's own onboarding answers —
    // "Connect ${platform}" comes from primary_platforms, which the user types. Unescaped, an
    // unrecognised platform key would be injected straight into this list as markup.
    listEl.innerHTML = items.map(it => `
        <li class="flex items-start gap-3">
            ${it.done ? tick : cross}
            <span class="min-w-0">
                <span class="block text-sm font-semibold ${it.done ? 'text-gray-800' : 'text-gray-500'}">${_escapeHtml(it.label)}${it.required ? '' : ' <span class="text-xs font-normal text-gray-500">(recommended)</span>'}</span>
                ${it.done ? '' : `<span class="block text-xs text-gray-500 mt-0.5">${_escapeHtml(it.hint || '')}${_kickoffFixLink(it.key)}</span>`}
            </span>
        </li>`).join('') || '<li class="text-sm text-gray-500">No checklist items.</li>';

    // US3 AC3.1: summary — primary directive + active connections the user reviews before confirming.
    const summaryEl = document.getElementById('kickoff-summary');
    if (summaryEl) {
        const sm = data.summary || {};
        const CONN_LABELS = { x: 'X (Twitter)', instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn' };
        const conns = (sm.connections || []);
        const connPills = conns.length
            ? conns.map(c => `<span class="inline-flex items-center gap-1 text-xs font-semibold text-gray-700 bg-white border border-gray-200 px-2 py-0.5 rounded-full">${CONN_LABELS[c] || (c.charAt(0).toUpperCase() + c.slice(1))}</span>`).join(' ')
            : '<span class="text-xs text-gray-500 italic">No connected accounts yet</span>';
        summaryEl.className = 'mb-5 p-4 rounded-xl bg-gray-50 border border-gray-100' + (data.working ? ' hidden' : '');
        summaryEl.innerHTML = `
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">Primary directive</p>
            <p class="text-sm font-semibold text-gray-800 mb-3">${sm.directive || 'Digital Assistant'}</p>
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Active connections</p>
            <div class="flex flex-wrap gap-1.5">${connPills}</div>`;
    }

    // Issue #115: once kicked off, the Kick Off Meeting card has done its job — its detail
    // (primary directive + connections) now lives in the notification sent by
    // kickoff-assistant.ts, and pausing a working assistant is already available from the
    // My Assistants grid (window._assistantTogglePause), so the card no longer needs to
    // linger here at all.
    if (data.working) {
        card.classList.add('hidden');
        return;
    }

    // Not working and no gate → this is a genuine kick-off; now it's safe to reveal the card.
    card.classList.remove('hidden');
    btn.classList.remove('hidden');
    const outstanding = items.filter(i => i.required && !i.done);
    btn.textContent = restarting ? 'Restart working' : 'Confirm & Start Working';
    if (data.allRequiredDone) {
        subEl.textContent = restarting
            ? 'Everything is ready — restart it to put your assistant back to work.'
            : 'Everything is ready — kick off to put your assistant to work.';
        btn.disabled = false;
        hintEl.textContent = '';
    } else {
        subEl.textContent = restarting
            ? 'A few things to confirm before your assistant can start working again.'
            : 'A few things to confirm before your assistant can start working.';
        btn.disabled = true;
        hintEl.textContent = outstanding.length
            ? `Outstanding: ${outstanding.map(i => i.label).join(', ')}`
            : '';
    }

    // Wire the activation once (avoid stacking listeners across re-renders).
    btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        const original = btn.textContent;
        btn.textContent = 'Starting…';
        try {
            // US3 AC3.2/AC3.3: canonical kick-off — transitions ready_for_work → working via the
            // state-machine helper (server-side readiness gate + audit), then unlocks the assistant.
            const res = await fetch(`/.netlify/functions/kickoff-assistant?id=${assistantId}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
            });
            if (!res.ok) {
                const d = await res.json().catch(() => ({}));
                window.showToast?.(d.error || 'Could not start the assistant. Please check the checklist and try again.', { icon: '⚠️' });
                btn.disabled = false;
                btn.textContent = original;
                return;
            }
            // Reflect the new working state: refresh the kick-off card + the status pill.
            window.showToast?.(restarting ? 'Your assistant is working again.' : 'Your assistant is now working! 🚀', { icon: '🚀' });
            window.fireConfetti?.();
            await _renderKickOff(assistantId);
            if (window._detailCurrentData) { window._detailCurrentData.lifecycleStatus = 'working'; window._detailCurrentData.isActive = true; }
            window._renderStatusPill?.();
        } catch {
            window.showToast?.('Network error — please try again.', { icon: '⚠️' });
            btn.disabled = false;
            btn.textContent = original;
        }
    };
}

// ─────────────────────────────────────────────────────────────────
// Meetings tab — Foundational Brief read-only snapshot
// ─────────────────────────────────────────────────────────────────
function _renderMeetingsBrief(data) {
    const card    = document.getElementById('meetings-brief-summary');
    const content = document.getElementById('meetings-brief-content');
    if (!card || !content) return;

    const ctx  = data.context      || {};
    const conf = data.configuration || {};
    const CONN_LABELS = { x: 'X (Twitter)', instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn' };

    const rows = [];
    if (ctx.directive || ctx.problem)
        rows.push({ label: 'Primary Directive', value: ctx.directive || ctx.problem });
    if (data.role)
        rows.push({ label: 'Role', value: data.role });
    if (ctx.targetAudience)
        rows.push({ label: 'Target Audience', value: ctx.targetAudience });
    if (ctx.brandVoice)
        rows.push({ label: 'Brand Voice', value: ctx.brandVoice });
    const platforms = conf.platforms || [];
    if (platforms.length)
        rows.push({ label: 'Active Connections', value: platforms.map(p => CONN_LABELS[p] || p).join(', ') });

    if (!rows.length) { card.classList.add('hidden'); return; }

    content.innerHTML = rows.map(r => `
        <div class="border-t border-gray-100 pt-4 first:border-t-0 first:pt-0">
          <p class="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">${r.label}</p>
          <p class="text-sm text-gray-800">${r.value}</p>
        </div>`).join('');
    card.classList.remove('hidden');
}

// ─────────────────────────────────────────────────────────────────
// Performance Metrics — fetches get-assistant-metrics and populates the
// three KPI cards. Shows "—" honestly wherever a metric has no data or the
// platform doesn't expose it (e.g. CTR for Instagram's organic feed).
// ─────────────────────────────────────────────────────────────────
// ── Performance Metrics KPI cards ────────────────────────────────────────────
// A card with nothing real to report renders muted: grey value, grey curve, grey dot.
// Colour is reserved for a figure the user can act on.
//
// The curve is DECORATIVE while the card is empty — it stands in for a trend line rather
// than charting anything — so it must never sit under a real number. A card that has a
// value but no series hides its curve instead of drawing an invented one. `_sparkPath`
// is what draws a real one, the day the endpoint returns `series`.
const _KPI_KEYS = ['engagement', 'reach', 'ctr', 'value'];
const _SPARK_EMPTY_D = 'M0 22 L13 20 L26 23 L39 16 L52 13 L65 8 L80 5';

function _sparkPath(series) {
    if (!Array.isArray(series) || series.length < 2) return null;
    const min = Math.min(...series);
    const span = Math.max(...series) - min || 1;
    return series.map((v, i) => {
        const x = (i / (series.length - 1)) * 80;
        const y = 26 - ((v - min) / span) * 24;
        return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(' ');
}

function _setKpiCard(key, { empty, tone = 'brand', series = null } = {}) {
    const val = document.getElementById(`metric-${key}-value`);
    if (val) val.className = `text-2xl font-extrabold ${empty ? 'text-gray-300' : 'text-gray-900'}`;

    const spark = document.getElementById(`metric-${key}-spark`);
    if (!spark) return;
    const real = _sparkPath(series);
    const show = empty || !!real;
    spark.style.display = show ? '' : 'none';
    if (!show) return;
    spark.querySelector('path')?.setAttribute('d', real || _SPARK_EMPTY_D);
    spark.setAttribute('class', `w-20 h-7 shrink-0 ${
        empty ? 'text-gray-200' : tone === 'down' ? 'text-rose-400' : 'text-emerald-400'}`);
}

// Platforms whose results reach post_insights (run-insights-ingest.ts). Anything else published is
// real work these cards simply cannot see yet — the 'not-measured' copy names it.
const _METRICS_MEASURED_PLATFORMS = ['instagram', 'facebook'];
const _METRICS_PLATFORM_NAMES = { linkedin: 'LinkedIn', x: 'X', twitter: 'X', facebook: 'Facebook', instagram: 'Instagram' };

// Swaps the four KPI cards for a single panel that says why they're blank. Four cards reading "—"
// are indistinguishable from a broken page, and the section stays on screen for every role even
// where nothing can currently feed it. `mode` is 'cards' (real figures), 'pending' (painted before
// the fetch, so nothing spins), 'no-data' (nothing published to measure), 'campaign-no-data' (no
// campaign has been run — the Campaign Assistant's equivalent, which needs its own copy because it
// publishes nothing itself) or 'error' (we genuinely don't know). These are different truths and
// must not share copy, or a network blip would tell the user they've published nothing. 'not-measured'
// (posts went out, but only to platforms that report nothing back) carries `info` = { posts,
// platforms, periodDays } from get-assistant-performance's `published`.
//
// 'pending' exists so this section can render instantly. It says the same thing as 'no-data' MINUS
// the claim about the user's own publishing, which we have not checked yet at that point — that
// sentence is the one part that would be a lie if the fetch turned out to fail. Keep it that way.
function _setMetricsEmptyState(mode, info) {
    const grid  = document.getElementById('metrics-kpi-grid');
    const panel = document.getElementById('metrics-empty-state');
    const note  = document.getElementById('metrics-status-note');
    if (!grid || !panel) return;

    if (mode === 'cards') {
        grid.classList.remove('hidden');
        // `hidden` loses to the panel's own display, so clear both the class and the inline style.
        panel.classList.add('hidden');
        panel.style.display = 'none';
        return;
    }

    grid.classList.add('hidden');
    panel.classList.remove('hidden');
    panel.style.display = '';

    const title = document.getElementById('metrics-empty-title');
    const body  = document.getElementById('metrics-empty-body');
    document.getElementById('metrics-empty-cta')?.classList.toggle('hidden', mode !== 'blog-no-data');
    if (mode === 'error') {
        if (title) title.textContent = 'Performance metrics couldn’t be loaded';
        if (body)  body.textContent  = 'Something went wrong fetching them. Refresh the page to try again — this doesn’t affect your posts or scheduling.';
        // The period note would imply we know what happened in that window. We don't.
        if (note) note.textContent = '';
    } else if (mode === 'lead-no-data') {
        // Distinct from 'no-data' for exactly the reason this whole path exists: this assistant
        // publishes nothing, so "nothing has been published" is both confusing and PERMANENTLY
        // true of it. What is actually missing is lead activity, and that is something the user can
        // go and start.
        if (title) title.textContent = 'No lead activity to measure yet';
        if (body)  body.textContent  = 'These fill in as your assistant finds leads, you approve or turn them down, and outreach gets replies. Start or run a search from Find more leads ▸ Searches to get the first numbers in.';
        if (note) note.textContent = '';
    } else if (mode === 'blog-no-data') {
        // Distinct from 'no-data' for the same reason the lead and campaign variants are: this
        // assistant writes long-form to blog_posts, not social posts, so "nothing has been
        // published" points at the wrong thing entirely. Name the action that fills the cards.
        if (title) title.textContent = 'No blog activity to measure yet';
        if (body)  body.textContent  = 'These fill in as your assistant drafts posts, you approve them, and they go live. Write the first one or review what is waiting on the Blogs tab.';
        if (note) note.textContent = '';
    } else if (mode === 'shop-no-data') {
        // The Shopkeeper's cards fill from orders, so what is missing is a first order.
        if (title) title.textContent = 'No orders yet';
        if (body)  body.textContent  = 'These fill in once someone buys through your Buy buttons. Get your shop ready to sell on the Shop tab: connect Stripe and fill in your Delivery & returns details.';
        if (note) note.textContent = '';
    } else if (mode === 'records-no-data') {
        // Not "nothing published" — this assistant publishes nothing. What is missing is its work.
        if (title) title.textContent = 'Nothing to count yet';
        if (body)  body.textContent  = 'These fill in as your assistant works and you approve or turn down what it produces. Give it something to do in chat, or import a spreadsheet on its Data Hub tab.';
        if (note) note.textContent = '';
    } else if (mode === 'brand-no-data') {
        // This assistant publishes nothing, so "nothing has been published" would be permanently
        // true and point at the wrong thing. What is missing is a brief.
        if (title) title.textContent = 'No briefs yet';
        if (body)  body.textContent  = 'These fill in as you brief pictures and choose between the options. Press "New brief" on the Briefs tab, or describe what you need in chat.';
        if (note) note.textContent = '';
    } else if (mode === 'video-no-data') {
        // The Video Producer is a studio: it never posts, so what is missing is a finished video.
        if (title) title.textContent = 'No videos made yet';
        if (body)  body.textContent  = 'These fill in once your first video is made. Press "New video" on the Videos tab, or tell your assistant in chat what you would like a video about.';
        if (note) note.textContent = '';
    } else if (mode === 'site-no-data') {
        // This assistant publishes nothing; what is missing is the first check of the site.
        if (title) title.textContent = 'No website check yet';
        if (body)  body.textContent  = 'These fill in after the first check of your website. Add your website on the Website tab, or tell your assistant in chat.';
        if (note) note.textContent = '';
    } else if (mode === 'campaign-no-data') {
        // Distinct from 'no-data' on purpose. This assistant publishes nothing itself, so "nothing
        // has been published" would be both confusing and permanently true; what is actually
        // missing is a campaign to measure, and that is something the user can go and fix.
        if (title) title.textContent = 'No campaign has run yet';
        if (body)  body.textContent  = 'Set an objective on the Campaigns tab and start a campaign. These figures fill in as your assistants deliver the work it commissions.';
        if (note) note.textContent = '';
    } else {
        if (title) title.textContent = 'Performance metrics aren’t available yet';
        if (mode === 'not-measured') {
            // Posts DID go out, but nowhere we read results back from. Only Instagram and Facebook
            // feed these cards (run-insights-ingest.ts); LinkedIn and X report nothing to us yet. The
            // 'no-data' copy said "Nothing has been published" here — false for every LinkedIn-only
            // customer — and promised the cards would fill in, which for LinkedIn they never will.
            const n = info?.posts || 0;
            const unmeasured = (info?.platforms || []).filter(p => !_METRICS_MEASURED_PLATFORMS.includes(p));
            const names = unmeasured.map(p => _METRICS_PLATFORM_NAMES[p] || p);
            const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
            const counted = n === 1 ? 'it’s counted' : 'they’re counted';
            if (list && unmeasured.length === (info?.platforms || []).length) {
                if (title) title.textContent = `${list} results aren’t measured yet`;
                if (body) body.textContent = `Your assistant published ${n} post${n === 1 ? '' : 's'} in the last ${info.periodDays} days — ${counted} in Published above. ${list} ${names.length > 1 ? 'don’t' : 'doesn’t'} send us reach and engagement yet, so these cards stay empty for ${names.length > 1 ? 'those posts' : 'posts there'}.`;
            } else if (body) {
                // Some went to a platform we do measure; its figures just haven't come back yet.
                body.textContent = `Your assistant published ${n} post${n === 1 ? '' : 's'} in the last ${info.periodDays} days — ${counted} in Published above. Reach and engagement show here once the platform reports back on them.`;
            }
            if (note) note.textContent = '';
            return;
        }
        if (body)  body.textContent  = 'These fill in automatically once there’s published activity for this assistant to measure, and the platform reports back on it.'
            + (mode === 'no-data' ? ' Nothing has been published in the last 30 days.' : '');
        // The panel now says this better than the note did.
        if (note) note.textContent = '';
    }

    // The "Open Review Queue" button that used to be wired up here is gone (2026-07-30) — it did
    // not work, and the panel reads fine as pure explanation. Don't reinstate it without a target
    // that actually resolves; the review queue was never a route to performance data anyway.
}

// ── Blog Writer KPI cards ────────────────────────────────────────────────────
// Four cards, same markup as every other role, fed by get-blog-performance.ts instead of the
// The Email Marketing Assistant's four Overview cards, from get-newsletter-performance.ts. Routed here
// by `metricsSource: 'newsletter'` in the dashboard registry.
//
// ⚠️ Two figures are deliberately allowed to render as "—" rather than as a number:
//   • Delivery rate, when the provider webhook has never reported. "0%" there would read as total
//     delivery failure when the truth is that nobody is telling us — see deliveryUnknown.
//   • Unsubscribe rate, before the first issue has gone out. A rate over zero recipients is not 0%.
async function _loadNewsletterMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);

    // Card 4 on the social layout carries a "low reach, high value" callout with no newsletter
    // meaning; a role switch on a cached page would otherwise strand it under an unsubscribe rate.
    document.getElementById('metric-value-wins')?.classList.add('hidden');

    const setDot = (k, state) => {
        const el = dotEl(k);
        if (!el) return;
        el.className = 'w-2 h-2 rounded-full ' + (
            state === 'up' ? 'bg-emerald-400' : state === 'down' ? 'bg-rose-400' :
            state === 'live' ? 'bg-emerald-400' : 'bg-gray-200'
        );
    };

    try {
        const res = await fetch(`/.netlify/functions/get-newsletter-performance?assistantId=${encodeURIComponent(assistantId)}`);
        if (stale()) return;
        if (!res.ok) throw new Error(`performance ${res.status}`);
        const d = await res.json();
        if (stale()) return;

        if (d.needsSetup) {
            _setMetricsEmptyState('cards');
            _KPI_KEYS.forEach(k => _setKpiCard(k, { empty: true }));
            return;
        }
        if (!d.hasData) {
            // No subscribers and nothing sent — the honest zero state, not an error.
            _setMetricsEmptyState('cards');
            _KPI_KEYS.forEach(k => _setKpiCard(k, { empty: true }));
            if (valEl('engagement')) valEl('engagement').textContent = '0';
            if (trendEl('engagement')) trendEl('engagement').textContent = 'Add your first subscribers';
            return;
        }

        _setMetricsEmptyState('cards');
        const pct = (v) => (v === null || v === undefined) ? '—' : `${(v * 100).toFixed(1)}%`;

        // Card 1 — Subscribers.
        if (valEl('engagement')) valEl('engagement').textContent = Number(d.subscribers || 0).toLocaleString();
        if (trendEl('engagement')) trendEl('engagement').textContent = 'Shared across your assistants';
        setDot('engagement', d.subscribers > 0 ? 'live' : 'flat');
        _setKpiCard('engagement', { empty: !d.subscribers });

        // Card 2 — Issues sent.
        if (valEl('reach')) valEl('reach').textContent = Number(d.issuesSent || 0).toLocaleString();
        if (trendEl('reach')) trendEl('reach').textContent = d.lastIssue && d.lastIssue.sentAt
            ? `Last: ${new Date(d.lastIssue.sentAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
            : 'Nothing sent yet';
        setDot('reach', d.issuesSent > 0 ? 'live' : 'flat');
        _setKpiCard('reach', { empty: !d.issuesSent });

        // Card 3 — Open rate. ⚠️ Null when nothing measurable has been sent, and the trend line
        // says WHY rather than showing 0% — "nobody opened it" and "we cannot see opens" must never
        // look the same. A mailbox send can never be measured; a domain send with tracking off is
        // the tenant's own choice.
        if (valEl('ctr')) valEl('ctr').textContent = pct(d.openRate);
        if (trendEl('ctr')) {
            trendEl('ctr').textContent = d.openRate !== null
                ? 'Indicative — Apple Mail inflates this'
                : d.issuesSent > 0 ? 'Not measurable on these sends' : 'After your first email';
        }
        setDot('ctr', d.openRate === null ? 'flat' : d.openRate >= 0.2 ? 'up' : 'down');
        _setKpiCard('ctr', { empty: d.openRate === null });

        // Card 4 — Click rate. The deliberate act, and so the one to trust of the two.
        if (valEl('value')) valEl('value').textContent = pct(d.clickRate);
        if (trendEl('value')) {
            trendEl('value').textContent = d.clickRate !== null
                ? 'Readers who followed a link'
                : d.issuesSent > 0 ? 'Not measurable on these sends' : 'After your first email';
        }
        setDot('value', d.clickRate === null ? 'flat' : d.clickRate >= 0.02 ? 'up' : 'down');
        _setKpiCard('value', { empty: d.clickRate === null });
    } catch (err) {
        if (stale()) return;
        console.error('[newsletter metrics]', err);
        _setMetricsEmptyState('cards');
        _KPI_KEYS.forEach(k => _setKpiCard(k, { empty: true }));
    }
}

// social post_insights endpoint. Routed here by `metricsSource: 'blog'` in the dashboard registry.
//
// The old path could never populate: a Blog Writer writes to blog_posts and never to post_insights,
// so the shared endpoint answered hasData:false for ever while the registry painted Blog Writer
// labels over engagement-rate / reach / CTR fields. Both halves are fixed — the source, and the
// labels-to-fields correspondence (see the registry entry).
//
// The window is 90 days, not the social 30: blogs publish weekly at best, and 30 days on a
// fortnightly cadence reports "2" and makes an ordinary month look like a collapse.
async function _loadBlogMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);

    // The social card 4 carries a "low reach, high value" callout with no blog meaning. Cleared
    // defensively: a role switch on a cached page would otherwise strand it under a draft count.
    document.getElementById('metric-value-wins')?.classList.add('hidden');

    // Nothing on screen until the answer is in. The four cards used to show "—" and then, for a blog
    // with no figures yet, get swapped for the one-card empty panel — the tab jumped as it loaded.
    // _setMetricsEmptyState shows whichever of the two is right once we know.
    document.getElementById('metrics-kpi-grid')?.classList.add('hidden');

    // The green here is deliberate — it means "going well", not a leftover brand colour. The dot
    // was colour-only, so it now names its state for screen readers too.
    const _DOT_LABEL = { up: 'Trending up', down: 'Trending down', live: 'Live' };
    const setDot = (k, state) => {
        const el = dotEl(k);
        if (!el) return;
        el.className = 'w-2 h-2 rounded-full ' + (
            state === 'up' ? 'bg-emerald-400' : state === 'down' ? 'bg-rose-400' :
            state === 'live' ? 'bg-emerald-400' : 'bg-gray-200'
        );
        if (_DOT_LABEL[state]) {
            el.setAttribute('role', 'img');
            el.setAttribute('aria-label', _DOT_LABEL[state]);
            el.removeAttribute('aria-hidden');
        } else {
            el.removeAttribute('role');
            el.removeAttribute('aria-label');
            el.setAttribute('aria-hidden', 'true');
        }
    };

    // "Not tracked" on the two search cards used to be a dead end: the only Connect button was
    // inside a single post's editor in Blog Studio. Same OAuth route as Blog Studio's #bs-gsc-connect.
    const gscCta = (k, show) => {
        const line = trendEl(k)?.parentElement;
        if (!line) return;
        let cta = line.parentElement.querySelector('.kpi-gsc-cta');
        if (!show) { cta?.remove(); return; }
        if (cta) return;
        cta = document.createElement('a');
        // With the assistant, so the callback returns to its Connections tab, not integrations.html (#66).
        cta.href = '/.netlify/functions/oauth-integrations?provider=searchconsole&action=connect'
            + (window._currentAssistantId ? `&assistantId=${encodeURIComponent(window._currentAssistantId)}` : '');
        cta.className = 'kpi-gsc-cta btn-secondary inline-flex items-center min-h-[44px] sm:min-h-0 mt-2 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
        cta.textContent = 'Connect Google Search Console';
        line.after(cta);
    };

    // "2m 40s" / "45s". Minutes-and-seconds rather than a decimal: nobody reads "2.7 minutes" as
    // a duration, and the raw seconds figure is the one the beacon actually measured.
    const _fmtReadTime = (seconds) => {
        const total = Math.max(0, Math.round(Number(seconds) || 0));
        if (total < 60) return `${total}s`;
        const mins = Math.floor(total / 60);
        const rem = total % 60;
        return rem ? `${mins}m ${rem}s` : `${mins}m`;
    };

    try {
        const res = await fetch(`/.netlify/functions/get-blog-performance?id=${assistantId}`);
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        _renderBlogReaders(data.readers);

        if (!data.hasData) { _setMetricsEmptyState('blog-no-data'); return; }

        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = `Last ${data.periodDays || 90} days`;

        const m = data.metrics || {};
        const t = data.trends || {};

        // Card 1 — Posts Published. A count. Its trend carries the period-over-period comparison,
        // which is null (not 0%) when there is no prior window to compare against.
        valEl('engagement').textContent = String(m.postsPublished ?? 0);
        _setKpiCard('engagement', { empty: !m.postsPublished });
        if (trendEl('engagement')) trendEl('engagement').textContent = t.postsPublished || '—';
        if (m.postsPublished) setDot('engagement', m.publishedGrowth === null ? 'live' : (m.publishedGrowth >= 0 ? 'up' : 'down'));

        // Card 2 — Search Impressions. null means Search Console is not connected: that is "we
        // cannot see this", and it must not render as the measured zero that "0" would claim.
        const hasSearch = m.searchImpressions !== null && m.searchImpressions !== undefined;
        valEl('reach').textContent = hasSearch ? Number(m.searchImpressions).toLocaleString() : 'Not tracked';
        _setKpiCard('reach', { empty: !hasSearch || !m.searchImpressions });
        if (trendEl('reach')) trendEl('reach').textContent = t.searchImpressions || '—';
        if (hasSearch && m.searchImpressions) setDot('reach', 'live');
        gscCta('reach', !hasSearch);

        // Card 3 — Organic Clicks. Same null-vs-zero contract as card 2 above: null means Search
        // Console is not connected ("we cannot see this"), 0 means we asked and nobody clicked
        // through. Rendering the first as "0" would blame the author for a missing integration.
        // (Time Saved used to sit here; it now lives once, in the hero ROI strip.)
        const hasClicks = m.searchClicks !== null && m.searchClicks !== undefined;
        valEl('ctr').textContent = hasClicks ? Number(m.searchClicks).toLocaleString() : 'Not tracked';
        _setKpiCard('ctr', { empty: !hasClicks || !m.searchClicks });
        if (trendEl('ctr')) trendEl('ctr').textContent = t.searchClicks || '—';
        if (hasClicks && m.searchClicks) setDot('ctr', 'live');
        gscCta('ctr', !hasClicks);

        // Card 4 — Average Read Time, from the widget's anonymous engagement beacon. null means
        // nothing has been measured (the blog is not embedded anywhere, or nobody has opened a
        // post yet) — which is NOT the same as a zero-second read, and must not render as "0s".
        if (valEl('value')) {
            const secs = m.engagementSeconds;
            const hasRead = secs !== null && secs !== undefined;
            valEl('value').textContent = hasRead ? _fmtReadTime(secs) : 'Not tracked';
            _setKpiCard('value', { empty: !hasRead });
            if (trendEl('value')) trendEl('value').textContent = t.engagementSeconds || '—';
            // Two minutes is roughly the point where a reader has genuinely engaged with long-form
            // rather than bounced off the intro; below it the dot stays neutral rather than green,
            // so the card cannot congratulate a blog nobody is finishing.
            if (hasRead) setDot('value', secs >= 120 ? 'up' : 'none');
        }
    } catch (err) {
        if (stale()) return;
        console.error('[blog-metrics] load failed:', err);
        _setMetricsEmptyState('error');
    }
}

// ── Blog Writer: Readers panel ───────────────────────────────────────────────
// "How many people are reading my blog?" — per post, with the author's own blog and The Swan Index
// in separate columns (they are measured differently, and one reader may see both; they are never
// summed into one "total"). Lifetime figures: neither source keeps a daily history. Data and the
// rules behind it: src/utils/blog-readers.ts.
function _renderBlogReaders(readers) {
    const panel = document.getElementById('blog-readers-panel');
    if (!panel) return;
    if (!readers || !Array.isArray(readers.posts) || !readers.posts.length) { panel.classList.add('hidden'); return; }
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const n = (v) => Number(v || 0).toLocaleString();
    const secs = (v) => (v == null ? '—' : v < 60 ? `${v}s` : `${Math.floor(v / 60)}m${v % 60 ? ` ${v % 60}s` : ''}`);
    const t = readers.totals || {};
    const onSwan = t.postsOnSwan > 0;

    const rows = readers.posts.map((p) => {
        const swanCell = !p.swan
            ? '<span class="text-gray-300" title="Not sent to The Swan Index">—</span>'
            : p.swan.url
                ? `<a href="${esc(p.swan.url)}" target="_blank" rel="noopener" class="font-semibold text-gray-900 hover:underline">${n(p.swan.views)}<span class="sr-only"> (opens in new tab)</span></a> <span class="text-gray-500">· ${n(p.swan.reads)} engaged</span>`
                : `<span class="text-gray-500">${p.swan.status === 'pending' ? 'Waiting for an editor' : 'Not on the site'}</span>`;
        return `<tr class="border-t border-gray-100">
          <td class="py-2 pr-3 min-w-0"><p class="font-semibold text-gray-900" style="overflow-wrap:break-word" title="${esc(p.title)}">${esc(p.title)}</p>
            ${p.publishedAt ? `<p class="text-[11px] text-gray-500">${esc(new Date(p.publishedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}</p>` : ''}</td>
          <td class="py-2 px-3 text-right whitespace-nowrap font-semibold text-gray-900">${n(p.blogReads)}</td>
          <td class="py-2 px-3 text-right whitespace-nowrap text-gray-600">${secs(p.avgReadSeconds)}</td>
          ${onSwan ? `<td class="py-2 pl-3 text-right">${swanCell}</td>` : ''}
        </tr>`;
    }).join('');

    // Below sm the table had four columns in ~340px and squeezed every title to a few words a line.
    // A phone gets one stacked block per post instead; the table is for sm and up.
    const date = (p) => (p.publishedAt ? esc(new Date(p.publishedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) : '');
    const stacked = readers.posts.map((p) => {
        const swan = !onSwan ? '' : !p.swan ? '<span class="text-gray-300">Not on The Swan Index</span>'
            : p.swan.url
                ? `<a href="${esc(p.swan.url)}" target="_blank" rel="noopener" class="font-semibold text-gray-900 hover:underline">${n(p.swan.views)} Swan Index views<span class="sr-only"> (opens in new tab)</span></a>`
                : `<span class="text-gray-500">Swan Index: ${p.swan.status === 'pending' ? 'waiting for an editor' : 'not on the site'}</span>`;
        return `<li class="py-2 border-t border-gray-100">
          <p class="font-semibold text-gray-900" style="overflow-wrap:break-word">${esc(p.title)}</p>
          <p class="text-xs text-gray-600 mt-0.5">${date(p) ? `${date(p)} · ` : ''}<span class="font-semibold text-gray-900">${n(p.blogReads)}</span> reads · ${secs(p.avgReadSeconds)} avg</p>
          ${swan ? `<p class="text-xs mt-0.5">${swan}</p>` : ''}
        </li>`;
    }).join('');

    panel.innerHTML = `
      <div class="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <h4 class="text-sm font-bold text-gray-700 uppercase tracking-wide">Readers</h4>
        <span class="text-xs text-gray-500 font-medium">Since tracking began</span>
      </div>
      <div class="grid grid-cols-1 ${onSwan ? 'sm:grid-cols-2' : ''} gap-3 mb-4">
        <div class="rounded-xl bg-gray-50 border border-gray-100 p-3">
          <p class="text-2xl font-extrabold text-gray-900">${n(t.blogReads)}</p>
          <p class="text-xs text-gray-500">reads on your blog</p>
        </div>
        ${onSwan ? `<div class="rounded-xl bg-gray-50 border border-gray-100 p-3">
          <p class="text-2xl font-extrabold text-gray-900">${n(t.swanViews)}</p>
          <p class="text-xs text-gray-500">views on The Swan Index · ${n(t.swanReads)} stayed 15s+ or read past halfway</p>
        </div>` : ''}
      </div>
      <ul class="sm:hidden text-sm">${stacked}</ul>
      <div class="hidden sm:block overflow-x-auto">
        <table class="w-full text-sm">
          <thead><tr class="text-[11px] text-gray-500 uppercase tracking-wide">
            <th class="text-left font-bold pb-1 pr-3">Post</th>
            <th class="text-right font-bold pb-1 px-3">Reads</th>
            <th class="text-right font-bold pb-1 px-3">Avg read</th>
            ${onSwan ? '<th class="text-right font-bold pb-1 pl-3">Swan Index</th>' : ''}
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="text-[11px] text-gray-500 mt-3">Counted anonymously when someone reads a post on your embedded blog, your hosted blog pages${onSwan ? ' or The Swan Index' : ''}. Readers with JavaScript turned off, and copies you paste elsewhere, aren't counted.</p>`;
    panel.classList.remove('hidden');
}

// ── Campaign Assistant KPI cards ─────────────────────────────────────────────
// The four cards share their markup with every other role, but NOT their data source. The shared
// endpoint reads post_insights scoped to the assistant's own id, and this assistant owns no posts —
// the Social Media and Blog Writing assistants it commissions do — so it returned hasData:false for
// ever and these four labels sat above a permanent "nothing to report" panel. Routed here by
// `metricsSource: 'campaign'` in the dashboard registry.
//
// The window is the campaign's LIFETIME, so the period note is overwritten rather than left saying
// "Last 30 days": a 30-day window across a six-week flight cliff-drops at rollover and reports a
// collapse that is really an artefact of the window.
async function _loadCampaignMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);

    // The social card 4 carries an extra "low reach, high value" callout that has no campaign
    // meaning. It is only ever un-hidden by the social path, but clear it defensively — a role
    // switch on a cached page would otherwise strand it under a campaign figure.
    document.getElementById('metric-value-wins')?.classList.add('hidden');

    try {
        const res = await fetch(`/.netlify/functions/get-campaign-performance?id=${assistantId}`);
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;

        // No campaigns ever run. Four zeroes would read as a campaign that failed rather than one
        // that was never started, so the explanatory panel is the honest answer.
        if (!data.hasData) { _setMetricsEmptyState('campaign-no-data'); return; }

        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) {
            const c = data.campaigns || {};
            note.textContent = c.total === 1 ? 'This campaign, all time' : `${c.total} campaigns, all time`;
        }

        const m = data.metrics || {};
        const t = data.trends || {};

        // Card 1 — Outcomes Delivered. Published work and real leads only.
        valEl('engagement').textContent = String(m.outcomes ?? 0);
        _setKpiCard('engagement', { empty: !m.outcomes });
        if (trendEl('engagement')) trendEl('engagement').textContent = t.outcomes || '—';
        if (dotEl('engagement')) {
            dotEl('engagement').className = 'w-2 h-2 rounded-full ' + (m.outcomes ? 'bg-emerald-400' : 'bg-gray-200');
        }

        // Card 2 — Effort per Outcome. Null until there is something to divide by; "0 tasks each"
        // would claim the work was free.
        // The unit belongs on the figure: "2.4" under a label reading "Effort per Outcome" leaves
        // the reader to guess whether it is tasks, hours or pounds — and pounds is the one answer
        // that must never be implied here (Phase 1 campaigns spend no money at all).
        const hasRatio = m.effortPerOutcome !== null && m.effortPerOutcome !== undefined;
        valEl('reach').textContent = hasRatio
            ? `${m.effortPerOutcome} ${m.effortPerOutcome === 1 ? 'task' : 'tasks'}`
            : '—';
        _setKpiCard('reach', { empty: !hasRatio });
        if (trendEl('reach')) trendEl('reach').textContent = t.effort || '—';

        // Card 3 — Decisions Raised. What the autonomous run spotted on its own.
        valEl('ctr').textContent = String(m.decisionsRaised ?? 0);
        _setKpiCard('ctr', { empty: !m.decisionsRaised });
        if (trendEl('ctr')) trendEl('ctr').textContent = t.decisions || '—';

        // Card 4 — Needs You. Amber, not green: this is a number the user is meant to bring DOWN,
        // and colouring it like an achievement would invert its meaning.
        if (valEl('value')) {
            valEl('value').textContent = String(m.needsYou ?? 0);
            _setKpiCard('value', { empty: !m.needsYou });
            if (trendEl('value')) trendEl('value').textContent = t.needsYou || '—';
            if (dotEl('value')) {
                dotEl('value').className = 'w-2 h-2 rounded-full ' + (m.needsYou ? 'bg-amber-400' : 'bg-gray-200');
            }
        }
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Records assistants' KPI cards (AR Clerk, Support, CRM Data, Note Taker) ──
// Routed here by `metricsSource: 'records'`. Each card shows one count from assistant-records
// ?metrics=1, in the order the registry's `metricKeys` names. All time. "Needs You" (awaiting) is
// amber like every other role's — a number the user is meant to bring down.
async function _loadRecordsMetrics(assistantId, roleKey) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    const keys = window.AssistantDashboardRegistry?.get?.(roleKey)?.metricKeys || ['made', 'approved', 'awaiting', 'turnedDown'];
    try {
        const res = await fetch(`/.netlify/functions/assistant-records?metrics=1&assistantId=${assistantId}`);
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        if (!data.hasData) { _setMetricsEmptyState('records-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'All time';
        const m = data.metrics || {};
        ['engagement', 'reach', 'ctr', 'value'].forEach((card, i) => {
            const key = keys[i];
            if (!valEl(card) || !key) return;
            const n = Number(m[key] ?? 0);
            valEl(card).textContent = String(n);
            _setKpiCard(card, { empty: !n });
            if (trendEl(card)) trendEl(card).textContent = '—';
            if (key === 'awaiting' && dotEl(card)) dotEl(card).className = 'w-2 h-2 rounded-full ' + (n ? 'bg-amber-400' : 'bg-gray-200');
        });
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Brand Designer KPI cards ─────────────────────────────────────────────────
// Routed here by `metricsSource: 'brand'`. Same markup as every role; the figures come from
// brand-briefs.ts `performance`, because this assistant publishes nothing and the shared endpoint
// (post_insights) would report "nothing published" for ever.
async function _loadBrandMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    try {
        const res = await fetch('/.netlify/functions/brand-briefs', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'performance', assistantId }),
            bmsRead: true,   // a read: leaves the shared GET cache alone (cached-fetch.js)
        });
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        if (!data.hasData) { _setMetricsEmptyState('brand-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'All time';
        const m = data.metrics || {};

        valEl('engagement').textContent = String(m.approved ?? 0);
        _setKpiCard('engagement', { empty: !m.approved });
        if (trendEl('engagement')) trendEl('engagement').textContent = '—';

        // Amber, like the Campaign Assistant's "Needs You": a number the user is meant to bring down.
        valEl('reach').textContent = String(m.waiting ?? 0);
        _setKpiCard('reach', { empty: !m.waiting });
        if (trendEl('reach')) trendEl('reach').textContent = '—';
        if (dotEl('reach')) dotEl('reach').className = 'w-2 h-2 rounded-full ' + (m.waiting ? 'bg-amber-400' : 'bg-gray-200');

        // Null until something has been decided — "0%" would say every option was turned down.
        const hasRate = m.hitRate !== null && m.hitRate !== undefined;
        valEl('ctr').textContent = hasRate ? `${Math.round(m.hitRate * 100)}%` : '—';
        _setKpiCard('ctr', { empty: !hasRate });
        if (trendEl('ctr')) trendEl('ctr').textContent = '—';

        if (valEl('value')) {
            valEl('value').textContent = String(m.creditsSpent ?? 0);
            _setKpiCard('value', { empty: !m.creditsSpent });
            if (trendEl('value')) trendEl('value').textContent = '—';
        }
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Video Producer KPI cards ─────────────────────────────────────────────────
// Routed here by `metricsSource: 'video'`. A studio never posts, so reach and engagement would read
// "nothing published" for ever: these come from video-projects.ts ?performance=1 (src/lib/video-results.ts)
// — videos made, the share made without changes and average turnaround. Three cards: "Times Used" (in
// posts and articles) was removed 2026-11-10 — the owner wants nothing here about other assistants' work.
async function _loadVideoMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    try {
        const res = await fetch(`/.netlify/functions/video-projects?performance=1&assistantId=${encodeURIComponent(assistantId)}`, { credentials: 'same-origin', bmsRead: true });
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        if (!data.hasData) { _setMetricsEmptyState('video-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'All time · turnaround over the last 90 days';
        const m = data.metrics || {};
        const set = (k, text, empty) => {
            if (!valEl(k)) return;
            valEl(k).textContent = text;
            _setKpiCard(k, { empty });
            if (trendEl(k)) trendEl(k).textContent = '—';
        };
        set('engagement', String(m.made ?? 0), !m.made);
        const hasRate = m.madeWithoutChanges !== null && m.madeWithoutChanges !== undefined;
        set('reach', hasRate ? `${Math.round(m.madeWithoutChanges * 100)}%` : '—', !hasRate);
        const t = m.avgTurnaroundMin;
        const turn = t == null ? '—' : t < 60 ? `${Math.max(1, Math.round(t))} min` : t < 2880 ? `${Math.floor(t / 60)} h${Math.round(t % 60) ? ` ${Math.round(t % 60)} min` : ''}` : `${Math.round(t / 1440)} days`;
        set('ctr', turn, t == null);
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Email Assistant KPI cards ────────────────────────────────────────────────
// Routed here by `metricsSource: 'mailbox'`. Counts from mailboxes.ts `stats`, across the signed-in
// person's OWN mailboxes (a mailbox is one person's — docs/email-assistant-plan.md §7.3). All time.
// ── Shopkeeper KPI cards ─────────────────────────────────────────────────────
// Routed here by `metricsSource: 'shop'`. From shop.ts `get` stats: new orders, orders and money taken in
// the last 30 days (pounds, less refunds), refunded orders. Workspace-wide (the shop is the workspace's).
async function _loadShopMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    try {
        const res = await fetch('/.netlify/functions/shop', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'get', assistantId: Number(assistantId) }) });
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        const s = data.stats;
        if (!s || !(data.orders || []).length) { _setMetricsEmptyState('shop-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'Last 30 days · your whole shop';
        const pounds = (p) => `£${(Number(p || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
        [['engagement', s.newOrders, String(s.newOrders ?? 0)], ['reach', s.orders30, String(s.orders30 ?? 0)], ['ctr', s.takenPence30, pounds(s.takenPence30)], ['value', s.refunds30, String(s.refunds30 ?? 0)]].forEach(([card, raw, shown], i) => {
            if (!valEl(card)) return;
            const n = Number(raw ?? 0);
            valEl(card).textContent = shown;
            _setKpiCard(card, { empty: !n });
            if (trendEl(card)) trendEl(card).textContent = '—';
            if (i === 0 && dotEl(card)) dotEl(card).className = 'w-2 h-2 rounded-full ' + (n ? 'bg-amber-400' : 'bg-gray-200');
        });
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

async function _loadMailboxMetrics() {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    try {
        const res = await fetch('/.netlify/functions/mailboxes', { credentials: 'same-origin' });
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        if (!data.available || !(data.mailboxes || []).length || !data.stats) { _setMetricsEmptyState('records-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'All time · your own mailboxes';
        const s = data.stats;
        [['engagement', s.needsYou], ['reach', s.sorted], ['ctr', s.sortedWithoutAi], ['value', s.privateSenders]].forEach(([card, raw], i) => {
            if (!valEl(card)) return;
            const n = Number(raw ?? 0);
            valEl(card).textContent = String(n);
            _setKpiCard(card, { empty: !n });
            if (trendEl(card)) trendEl(card).textContent = '—';
            if (i === 0 && dotEl(card)) dotEl(card).className = 'w-2 h-2 rounded-full ' + (n ? 'bg-amber-400' : 'bg-gray-200');
        });
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Website Assistant KPI cards ──────────────────────────────────────────────
// Routed here by `metricsSource: 'site'`. From sites.ts `get`: pages built against the plan's cap,
// the [placeholders] still to fill, sections, and whether the site is live (publishing is step 3).
async function _loadSiteMetrics(assistantId) {
    const stale = _detailTicket();
    // Website Assistant: visitors to the LIVE site (counted at the edge, no cookies — site-visits.ts),
    // pages read, and what the site brought in, over the last 30 days; plus Draft / Live.
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    const post = (body) => fetch('/.netlify/functions/sites', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
    });
    try {
        const [siteRes, visitRes] = await Promise.all([post({ action: 'get', assistantId }), post({ action: 'visits', assistantId })]);
        if (stale()) return;
        if (!siteRes.ok) { _setMetricsEmptyState('error'); return; }
        const data = await siteRes.json();
        if (stale()) return;
        const v = visitRes.ok ? await visitRes.json() : null;
        if (stale()) return;
        _setMetricsEmptyState('cards');
        const live = data.site?.status === 'published';
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = live ? 'Last 30 days · counted without cookies' : 'Visitors are counted once your site is live';
        const s = v && v.stats;
        const vsBefore = (now, before) => {
            if (!before) return now ? 'New this month' : '—';
            const pct = Math.round(((now - before) / before) * 100);
            return `${pct > 0 ? '+' : ''}${pct}% vs the 30 days before`;
        };
        const put = (key, value, empty, series, trend) => {
            if (!valEl(key)) return;
            valEl(key).textContent = value;
            _setKpiCard(key, { empty, series, tone: s && trend && /^-/.test(trend) ? 'down' : 'brand' });
            if (trendEl(key)) trendEl(key).textContent = trend || '—';
        };
        if (live && s) {
            put('engagement', s.visitors.toLocaleString('en-GB'), !s.visitors, s.series.map((d) => d.visitors), vsBefore(s.visitors, s.prevVisitors));
            put('reach', s.views.toLocaleString('en-GB'), !s.views, s.series.map((d) => d.views), vsBefore(s.views, s.prevViews));
            const b = v.brought || {};
            const brought = (b.enquiries || 0) + (b.orders || 0) + (b.bookings || 0);
            put('ctr', String(brought), !brought, null, [b.enquiries ? `${b.enquiries} enquir${b.enquiries === 1 ? 'y' : 'ies'}` : '', b.orders ? `${b.orders} order${b.orders === 1 ? '' : 's'}` : '', b.bookings ? `${b.bookings} booking${b.bookings === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || '—');
        } else {
            put('engagement', '—', true, null, live ? 'Could not be read just now' : 'Counted once you publish');
            put('reach', '—', true, null, '—');
            put('ctr', '—', true, null, '—');
        }
        const holes = (data.placeholders || []).length;
        put('value', live ? 'Live' : 'Draft', !live, null, live ? (data.site?.unpublishedChanges ? 'Changes waiting to publish' : 'Up to date') : holes ? `${holes} part${holes === 1 ? '' : 's'} to fill in first` : 'Ready to publish');
        _paintSiteVisitDetail(live && s ? s : null);
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

/** Under the cards: the most-read pages and where visitors came from (sites.ts `visits`). */
function _paintSiteVisitDetail(s) {
    const grid = document.getElementById('metrics-kpi-grid');
    if (!grid) return;
    let box = document.getElementById('site-visit-detail');
    if (!s || (!s.topPages.length && !s.topRefs.length)) { box?.remove(); return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'site-visit-detail';
        box.className = 'grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4';
        grid.insertAdjacentElement('afterend', box);
    }
    const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const bars = (rows, label, count) => {
        const max = Math.max(1, ...rows.map(count));
        return rows.map((r) => `<li class="text-sm"><div class="flex justify-between gap-3"><span class="truncate text-gray-800">${esc(label(r))}</span><span class="font-bold text-gray-900">${count(r).toLocaleString('en-GB')}</span></div>
          <div class="h-1.5 bg-gray-100 rounded-full mt-1"><div class="h-1.5 rounded-full" style="width:${Math.round((count(r) / max) * 100)}%;background:#db2777"></div></div></li>`).join('');
    };
    box.innerHTML = `
      <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5"><p class="text-xs font-bold text-gray-500 uppercase tracking-wide">Most-read pages</p>
        <ul class="space-y-3 mt-3">${s.topPages.length ? bars(s.topPages, (r) => (r.path === '/' ? 'Home page' : r.path), (r) => r.views) : '<li class="text-sm text-gray-500">None yet.</li>'}</ul></div>
      <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5"><p class="text-xs font-bold text-gray-500 uppercase tracking-wide">Where visitors came from</p>
        <ul class="space-y-3 mt-3">${s.topRefs.length ? bars(s.topRefs, (r) => r.host, (r) => r.visits) : '<li class="text-sm text-gray-500">Everyone typed your address, used a bookmark, or came from an app that doesn\'t say.</li>'}</ul>
        ${s.topRefs.length ? '<p class="text-xs text-gray-500 mt-3">Visitors who typed your address or came from an app that doesn\'t say aren\'t listed.</p>' : ''}</div>`;
}

// ── Mystery Shopper KPI cards ────────────────────────────────────────────────
// Routed here by `metricsSource: 'site_audit'`. Same markup as every role; the figures come from
// site-audits.ts `performance` — this assistant publishes nothing, so the shared endpoint
// (post_insights) would report "nothing published" for ever.
async function _loadSiteAuditMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    document.getElementById('metric-value-wins')?.classList.add('hidden');
    try {
        const res = await fetch('/.netlify/functions/site-audits', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ action: 'performance', assistantId }),
        });
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;
        if (!data.hasData) { _setMetricsEmptyState('site-no-data'); return; }
        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = 'Latest check';
        const m = data.metrics || {};

        // Three tiles (registry kpis): fixes to decide, fixes live, competitor changes. The score is not repeated
        // here — the Overall Website Score card above it carries it (2026-12-04).
        // Amber, like the Brand Designer's "Needs You": a number the user is meant to bring down.
        valEl('engagement').textContent = String(m.fixesWaiting ?? 0);
        _setKpiCard('engagement', { empty: !m.fixesWaiting });
        if (trendEl('engagement')) trendEl('engagement').textContent = '—';
        if (dotEl('engagement')) dotEl('engagement').className = 'w-2 h-2 rounded-full ' + (m.fixesWaiting ? 'bg-amber-400' : 'bg-gray-200');

        valEl('reach').textContent = String(m.fixesDone ?? 0);
        _setKpiCard('reach', { empty: !m.fixesDone });
        if (trendEl('reach')) trendEl('reach').textContent = '—';
        if (dotEl('reach')) dotEl('reach').className = 'w-2 h-2 rounded-full bg-gray-200';

        // No competitors saved → "—" and say why, rather than a 0 that reads as "they did nothing".
        valEl('ctr').textContent = m.competitorCount ? String(m.competitorChanges ?? 0) : '—';
        _setKpiCard('ctr', { empty: !m.competitorChanges });
        // The changes themselves are listed in "Your competitors" just above (assistant-site-audit.js opens it).
        if (trendEl('ctr')) {
            if (m.competitorCount && m.competitorChanges) {
                trendEl('ctr').innerHTML = '<button type="button" data-sa-goto-competitors class="font-bold text-emerald-800 underline">See the changes</button>';
            } else {
                trendEl('ctr').textContent = m.competitorCount ? '—' : 'Add competitors in Settings on the Website tab';
            }
        }
    } catch {
        if (stale()) return;
        _setMetricsEmptyState('error');
    }
}

// ── Lead Generation Assistant KPI cards ──────────────────────────────────────
// Same markup as every other role, different data source: get-lead-performance reads the revenue
// ledger, because this assistant owns no posts and the shared endpoint (post_insights) reported
// hasData:false for ever — leaving four labels above a panel saying "nothing has been published in
// the last 30 days", which is a sentence about a Social Media Assistant. Routed here by
// `metricsSource: 'lead'` in the dashboard registry.
//
// ⚠️ Every figure is a 90-DAY window, and the period note is overwritten from the server's own
// `periodDays` rather than left at the markup's "Last 30 days". A lead pipeline read over 30 days
// reports zero closed deals for a perfectly healthy quarter.
async function _loadLeadMetrics(assistantId) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);

    // The social card 4 carries an extra "low reach, high value" callout with no lead meaning.
    // Cleared defensively: a role switch on a cached page would otherwise strand it under a
    // conversion figure.
    document.getElementById('metric-value-wins')?.classList.add('hidden');

    // 0–1 fraction → "12.3%", null → "—". Never "0.0%" from a missing denominator: a rate with
    // nothing underneath it is unknown, not zero, and the two must not look the same.
    const pct = (v) => (v === null || v === undefined) ? '—' : `${(v * 100).toFixed(1)}%`;
    const setDot = (k, state) => {
        const el = dotEl(k);
        if (!el) return;
        el.className = 'w-2 h-2 rounded-full ' + (
            state === 'up' ? 'bg-emerald-400' : state === 'down' ? 'bg-rose-400' : 'bg-gray-200'
        );
    };

    try {
        const res = await fetch(`/.netlify/functions/get-lead-performance?id=${assistantId}`);
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;

        // Nothing has happened in the window. Four zeroes would read as an assistant that tried and
        // failed rather than one that has not been given anything to do.
        if (!data.hasData) { _setMetricsEmptyState('lead-no-data'); return; }

        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = `Last ${data.periodDays || 90} days`;

        const m = data.metrics || {};
        const t = data.trends || {};
        const c = data.counts || {};
        // A null rate is unknown; a zero rate is a real, measured zero and stays coloured-in muted
        // rather than hidden — "0% of 40 leads kept" is the most useful number on the page.
        const blank = (v) => v === null || v === undefined;

        // Card 1 — Qualified Leads. A count, not a rate.
        valEl('engagement').textContent = String(m.qualifiedLeads ?? 0);
        _setKpiCard('engagement', { empty: !m.qualifiedLeads });
        if (trendEl('engagement')) trendEl('engagement').textContent = t.qualifiedLeads || '—';
        setDot('engagement', m.qualifiedLeads ? 'up' : 'none');

        // Card 2 — Qualification Rate. Over DECIDED leads, so a review backlog cannot drag it down.
        valEl('reach').textContent = pct(m.qualificationRate);
        _setKpiCard('reach', {
            empty: blank(m.qualificationRate),
            // Below half means most of what the search returns is being thrown away — that is a
            // targeting problem, and the card should say so in the only way it can.
            tone: m.qualificationRate !== null && m.qualificationRate < 0.5 ? 'down' : 'brand',
        });
        if (trendEl('reach')) trendEl('reach').textContent = t.qualificationRate || '—';
        if (!blank(m.qualificationRate)) setDot('reach', m.qualificationRate >= 0.5 ? 'up' : 'down');

        // Card 3 — Reply Rate, over leads actually EMAILED. Its trend carries the opt-out count,
        // which is the number that changes how a reply rate should be read.
        valEl('ctr').textContent = pct(m.replyRate);
        _setKpiCard('ctr', { empty: blank(m.replyRate) });
        if (trendEl('ctr')) trendEl('ctr').textContent = t.replyRate || '—';
        if (!blank(m.replyRate)) setDot('ctr', m.replyRate > 0 ? 'up' : 'none');

        // Card 4 — Deals Won. Value leads when there is one; otherwise the count, because "£0"
        // beside three won deals claims they were worth nothing rather than that nobody recorded
        // a figure.
        if (valEl('value')) {
            const hasValue = m.wonValueGbp !== null && m.wonValueGbp !== undefined;
            valEl('value').textContent = hasValue
                ? `£${Number(m.wonValueGbp).toLocaleString('en-GB', { maximumFractionDigits: 0 })}`
                : String(c.won ?? 0);
            _setKpiCard('value', { empty: !hasValue && !c.won });
            if (trendEl('value')) {
                // The conversion rate rides the trend line rather than replacing the headline: a
                // percentage with a denominator of four is not a headline.
                trendEl('value').textContent = blank(m.conversionRate)
                    ? (t.conversion || '—')
                    : `${t.conversion} · ${pct(m.conversionRate)} of those contacted`;
            }
            setDot('value', c.won ? 'up' : 'none');
        }
    } catch {
        if (stale()) return;
        // Network/parse failure. We don't know whether there is data, so say that rather than
        // leaving four "—" cards that read as broken.
        _setMetricsEmptyState('error');
    }
}

async function _loadAssistantMetrics(assistantId, roleKey) {
    const stale = _detailTicket();
    const valEl   = (k) => document.getElementById(`metric-${k}-value`);
    const trendEl = (k) => document.getElementById(`metric-${k}-trend`);
    const dotEl   = (k) => document.getElementById(`metric-${k}-dot`);
    if (!valEl('engagement')) return; // section not on this page

    // Start muted. Every path out of this function that doesn't produce a figure — fetch
    // failure, no published posts, a metric the platform doesn't report — leaves it that way.
    _KPI_KEYS.forEach(k => _setKpiCard(k, { empty: true }));
    // Blog Writer only; _loadBlogMetrics shows it again. Hidden here so a cached page that switches
    // role never strands one assistant's readers under another's cards.
    document.getElementById('blog-readers-panel')?.classList.add('hidden');

    // Role-specific data source. Registry-driven rather than a roleKey compared inline here, so a
    // second role needing its own figures is a registry entry and not another branch in this file.
    const source = window.AssistantDashboardRegistry?.get?.(roleKey)?.metricsSource;
    // The Website Assistant's visits panel belongs to its Results tab only.
    if (source !== 'site') document.getElementById('site-visit-detail')?.remove();
    if (source === 'campaign') {
        _setMetricsEmptyState('pending');
        return _loadCampaignMetrics(assistantId);
    }
    if (source === 'lead') {
        _setMetricsEmptyState('pending');
        return _loadLeadMetrics(assistantId);
    }
    if (source === 'records') {
        _setMetricsEmptyState('pending');
        return _loadRecordsMetrics(assistantId, roleKey);
    }
    if (source === 'brand') {
        _setMetricsEmptyState('pending');
        return _loadBrandMetrics(assistantId);
    }
    if (source === 'video') {
        _setMetricsEmptyState('pending');
        return _loadVideoMetrics(assistantId);
    }
    if (source === 'mailbox') {
        _setMetricsEmptyState('pending');
        return _loadMailboxMetrics();
    }
    if (source === 'shop') {
        _setMetricsEmptyState('pending');
        return _loadShopMetrics(assistantId);
    }
    if (source === 'site') {
        _setMetricsEmptyState('pending');
        return _loadSiteMetrics(assistantId);
    }
    if (source === 'site_audit') {
        _setMetricsEmptyState('pending');
        return _loadSiteAuditMetrics(assistantId);
    }
    if (source === 'blog') {
        _setMetricsEmptyState('pending');
        return _loadBlogMetrics(assistantId);
    }
    if (source === 'newsletter') {
        _setMetricsEmptyState('pending');
        return _loadNewsletterMetrics(assistantId);
    }

    // Show the explanatory panel BEFORE the fetch, synchronously. The overwhelmingly likely answer
    // is "nothing to report" (see the caller), and the user should not watch a spinner to be told
    // that. 'cards' below is what makes real figures win, so this can never mask them.
    _setMetricsEmptyState('pending');

    // 0–1 fraction → "12.3%". Null/undefined → "—".
    const pct = (v) => (v === null || v === undefined) ? '—' : `${(v * 100).toFixed(1)}%`;
    // Signed percentage for growth, with colour + arrow on the dot.
    const signedPct = (v) => {
        if (v === null || v === undefined) return '—';
        const s = `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
        return s;
    };
    const setDot = (k, state) => {
        const el = dotEl(k);
        if (!el) return;
        el.className = 'w-2 h-2 rounded-full ' + (
            state === 'up'   ? 'bg-emerald-400' :
            state === 'down' ? 'bg-rose-400' :
            state === 'live' ? 'bg-emerald-400' : 'bg-gray-200'
        );
    };

    try {
        // get-assistant-PERFORMANCE, not get-assistant-metrics: the latter owns the ROI strip and
        // the Created/Scheduled/Published totals and has never returned the KPI shape read below.
        // Pointing here at that endpoint is exactly what left these four cards permanently blank.
        const res = await fetch(`/.netlify/functions/get-assistant-performance?id=${assistantId}`);
        if (stale()) return;
        if (!res.ok) { _setMetricsEmptyState('error'); return; }
        const data = await res.json();
        if (stale()) return;

        if (!data.hasData) {
            // `published` says what actually went out in the window. Without it (older server, or
            // the count failed) we don't know, so say nothing about the user's publishing at all.
            const sent = data.published;
            if (!sent) { _setMetricsEmptyState('pending'); return; }
            if (!sent.posts) { _setMetricsEmptyState('no-data'); return; }
            _setMetricsEmptyState('not-measured', { ...sent, periodDays: data.periodDays || 30 });
            return;
        }

        _setMetricsEmptyState('cards');
        const note = document.getElementById('metrics-status-note');
        if (note) note.textContent = `Last ${data.periodDays || 30} days`;

        const m = data.metrics || {};
        const series = data.series || {};
        // A zero rate is as empty as a missing one — there is no movement to colour in.
        const blank = (v) => v === null || v === undefined || v === 0;

        // Engagement Rate
        valEl('engagement').textContent = pct(m.engagementRate);
        _setKpiCard('engagement', { empty: blank(m.engagementRate), series: series.engagement });
        if (!blank(m.engagementRate)) {
            trendEl('engagement').textContent = `${(data.current?.posts) || 0} posts`;
            setDot('engagement', 'live');
        }

        // Organic Reach Growth (period-over-period; can be negative)
        valEl('reach').textContent = signedPct(m.reachGrowth);
        _setKpiCard('reach', {
            empty: blank(m.reachGrowth),
            tone: m.reachGrowth < 0 ? 'down' : 'brand',
            series: series.reach,
        });
        if (!blank(m.reachGrowth)) {
            trendEl('reach').textContent = m.reachGrowth >= 0 ? 'Growing' : 'Declining';
            setDot('reach', m.reachGrowth >= 0 ? 'up' : 'down');
        }

        // Click-Through Rate (null for IG organic — stays "—")
        valEl('ctr').textContent = pct(m.clickThroughRate);
        _setKpiCard('ctr', { empty: blank(m.clickThroughRate), series: series.ctr });
        if (!blank(m.clickThroughRate)) {
            setDot('ctr', 'live');
        } else {
            trendEl('ctr').textContent = 'Not tracked on Instagram';
        }

        // Meaningful Engagement (AC8) — saves + shares + comments over reach, the value-weighted
        // headline. Trend shows the raw value signals so success isn't judged on views alone.
        if (valEl('value')) {
            valEl('value').textContent = pct(m.meaningfulEngagementRate);
            const down = m.valueScoreGrowth != null && m.valueScoreGrowth < 0;
            _setKpiCard('value', {
                empty: blank(m.meaningfulEngagementRate),
                tone: down ? 'down' : 'brand',
                series: series.value,
            });
            const c = data.current || {};
            const parts = [];
            if (c.saves != null)  parts.push(`${c.saves} saves`);
            if (c.shares != null) parts.push(`${c.shares} shares`);
            if (parts.length) trendEl('value').textContent = parts.join(' · ');
            if (!blank(m.meaningfulEngagementRate)) {
                setDot('value', down ? 'down' : 'up');
            }
            // Recognise high-value / low-reach posts as wins.
            const wins = (data.topValuePosts || []).filter(p => p.lowReachHighValue).length;
            const winsEl = document.getElementById('metric-value-wins');
            if (winsEl && wins > 0) {
                winsEl.textContent = `★ ${wins} post${wins === 1 ? '' : 's'} converted strongly on saves/shares despite low reach — counted as wins.`;
                winsEl.classList.remove('hidden');
            }
        }
    } catch {
        if (stale()) return;
        // Network/parse failure. We don't know whether there's data, so say that rather than
        // leaving four "—" cards that read as broken.
        _setMetricsEmptyState('error');
    }
}


// fetchAndRenderIntegrations now delegates to the merged Connections tab
window.fetchAndRenderIntegrations = async function() {
    // No-op: connections are rendered in the Connections tab (initAssistantConnections, integrations.js)
};

// ─────────────────────────────────────────────────────────────────
// Workspace Defaults renderer — Brand Profile + Assistant Rules
// ─────────────────────────────────────────────────────────────────
async function _fetchAndRenderWorkspaceDefaults(assistantId, currentData, triggerAutoSave) {
    // ── Assistant Rules now live per-assistant — see _fetchAndRenderAssistantRules() ──

    // ── Your brand (owner 2026-11-06) ─────────────────────────────
    // The workspace's Brand Assets inside the assistant: style + picture guidelines (brand-style-card.js →
    // brand-style-dialog.js → brand-kit.ts) and the files and links (brand-files.js, the same functions as
    // assets.js). Nothing is per assistant, so a change here is the change in Business Information ▸ Brand
    // Assets. The files are a strict rule every assistant reads; nothing here turns them off.
    const styleEl = document.getElementById('module-brand-style');
    if (styleEl && window.BrandStyleCard) {
        window.BrandStyleCard.mount(styleEl, { assistantName: document.getElementById('detail-name-input')?.value.trim() || null });
    }
    const knowledgeContainer = document.getElementById('business-knowledge-content');
    if (knowledgeContainer && window.BrandFiles) window.BrandFiles.mount(knowledgeContainer);
}

function _escapeHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─────────────────────────────────────────────────────────────────
// Per-assistant Assistant Rules — editable rules stored in content_rules
// and injected into THIS assistant's brief (assemble-blueprint § 4-content-rules).
// Replaces the old global-rules-with-toggles view.
// ─────────────────────────────────────────────────────────────────
const RULE_CATEGORIES = [
    { id: 'tone_of_voice',       title: 'Tone of Voice & Personality', placeholder: 'e.g. Always maintain a professional yet friendly tone.' },
    { id: 'response_formatting', title: 'Response Formatting',          placeholder: 'e.g. Always use short paragraphs; never use technical jargon.' },
    { id: 'core_knowledge',      title: 'Core Business Facts',          placeholder: 'e.g. Our flagship service is X, launched in 2024.' },
    { id: 'target_audience',     title: 'Target Audience Context',      placeholder: 'e.g. Speak to busy small-business owners aged 30–50.' },
];
const RULE_CATEGORY_TITLES = Object.fromEntries(RULE_CATEGORIES.map(c => [c.id, c.title]));
// Map rule categories to jargon-explainer slugs (see explainers.js GLOSSARY).
// Only categories with a glossary entry get a ⓘ; others are left plain.
const RULE_CATEGORY_EXPLAIN = {
    tone_of_voice: 'tone-of-voice',
    response_formatting: 'response-formatting',
    core_knowledge: 'core-business-facts',
    target_audience: 'target-audience',
};

let _rulesAssistantId = null;
const RULES_API = '/.netlify/functions/content-rules';
// Workspace-wide rules (FR#10): a rule with scope 'workspace' is followed by EVERY assistant, and
// shows on every assistant's list. Only owners and admins may add or change one — the GET says so
// (canManageWorkspaceRules, src/utils/workspace-rules.ts) and the endpoint enforces it again.
let _rulesCanManageWorkspace = false;

function _setRulesStatus(text, isError) {
    const el = document.getElementById('assistant-rules-status');
    if (!el) return;
    el.textContent = text || '';
    el.className = `text-sm font-bold shrink-0 transition-all ${isError ? 'text-red-600' : 'text-emerald-600'}`;
    if (text && !isError && /Saved/.test(text)) setTimeout(() => { if (el.textContent === text) el.textContent = ''; }, 2000);
}

async function _fetchAndRenderAssistantRules(assistantId) {
    const stale = _detailTicket();
    _rulesAssistantId = parseInt(assistantId);
    const editor = document.getElementById('assistant-rules-editor');
    if (!editor) return;

    // Before the fetch: the scope note is about the ROLE, not the rows, so it must be right even
    // if loading the rules fails.
    _applyAssistantRulesScope();

    let rules = [];
    try {
        const res = await _cachedGet(`${RULES_API}?assistantId=${_rulesAssistantId}`);
        if (stale()) return;
        if (res.ok) {
            const data = await res.json();
            if (stale()) return;
            rules = data.rules || [];
            _rulesCanManageWorkspace = data.canManageWorkspaceRules === true;
        }
    } catch (e) {
        console.warn('Could not load assistant rules:', e);
    }
    if (stale()) return;

    // Group rules by known category; anything else (legacy / rejection_feedback) → "Other rules"
    const byCat = {};
    RULE_CATEGORIES.forEach(c => { byCat[c.id] = []; });
    const other = [];
    rules.forEach(r => {
        if (r.category && byCat[r.category]) byCat[r.category].push(r);
        else other.push(r);
    });

    editor.innerHTML = '';
    RULE_CATEGORIES.forEach(cat => {
        editor.appendChild(_buildRuleCategoryCard(cat.id, cat.title, cat.placeholder, byCat[cat.id], false));
    });
    if (other.length) {
        editor.appendChild(_buildRuleCategoryCard('', 'Other rules', '', other, true));
    }

    // "Copy from another assistant" only makes sense with 2+ assistants — hide it otherwise.
    _toggleCopyRulesButton();
}

// Show the copy-rules button only when the user has another assistant to copy from.
// NOTE: the button is `inline-flex`, and in the prebuilt style.css `.inline-flex` is declared
// AFTER `.hidden`, so the `hidden` class can't hide it (display:inline-flex wins). We must toggle
// visibility via inline style.display, which beats any class-based display rule.
async function _toggleCopyRulesButton() {
    const btn = document.getElementById('btn-copy-rules');
    if (!btn) return;
    btn.style.display = 'none'; // default hidden until we confirm another assistant exists
    try {
        const res = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants'));
        if (!res.ok) return;
        const data = await res.json();
        const others = (data.assistants || []).filter(a =>
            a && a.id && parseInt(a.id) !== _rulesAssistantId &&
            a.lifecycleStatus !== 'archived' && a.status !== 'cancelled');
        if (others.length) btn.style.display = 'inline-flex'; // reveal with correct icon/text layout
    } catch { /* leave hidden on error — copying needs a successful list anyway */ }
}

function _buildRuleCategoryCard(catId, title, placeholder, rules, readOnlyAdd) {
    const card = document.createElement('div');
    card.className = 'border border-gray-200 rounded-xl overflow-hidden';
    card.innerHTML = `
        <div class="px-4 py-3 bg-gray-50/60 border-b border-gray-100 flex items-center justify-between">
            <h4 class="text-sm font-bold text-gray-800"${RULE_CATEGORY_EXPLAIN[catId] ? ` data-explain="${RULE_CATEGORY_EXPLAIN[catId]}"` : ''}>${_escapeHtml(title)}</h4>
            ${readOnlyAdd ? '' : `<button type="button" data-cat="${catId}" class="btn-primary ar-add-btn text-sm font-bold flex items-center gap-1 px-3 py-1.5 rounded-md transition-colors">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>Add Rule</button>`}
        </div>
        <div class="ar-rows divide-y divide-gray-100" data-cat="${catId}"></div>`;

    const rowsEl = card.querySelector('.ar-rows');
    if (rules && rules.length) {
        rules.forEach(r => rowsEl.appendChild(_buildRuleRow(catId, placeholder, r)));
    } else if (!readOnlyAdd) {
        rowsEl.appendChild(_buildEmptyHint(rowsEl));
    }

    const addBtn = card.querySelector('.ar-add-btn');
    if (addBtn) addBtn.addEventListener('click', () => {
        const hint = rowsEl.querySelector('.ar-empty-hint');
        if (hint) hint.remove();
        const row = _buildRuleRow(catId, placeholder, null);
        rowsEl.appendChild(row);
        row.querySelector('.ar-input')?.focus();
    });
    return card;
}

function _buildEmptyHint() {
    const div = document.createElement('div');
    div.className = 'ar-empty-hint px-4 py-3 text-sm text-gray-400';
    div.textContent = 'No rules yet — click “Add Rule” to create one.';
    return div;
}

function _buildRuleRow(catId, placeholder, rule) {
    const tr = document.createElement('div');
    tr.className = 'ar-row flex items-start gap-3 px-4 py-3 group';
    if (rule?.id) tr.dataset.ruleId = String(rule.id);
    tr.dataset.cat = catId;
    const active = rule ? rule.isActive !== false : true;
    const isFeedback = rule?.origin === 'rejection_feedback';
    // FR#10: a workspace-wide rule shows on every assistant's list. Owners and admins get a "Who
    // follows it" choice on every row (a new one too); anyone else sees a shared rule read-only.
    const shared = rule?.scope === 'workspace';
    tr.dataset.scope = shared ? 'workspace' : 'assistant';
    const canEdit = !shared || _rulesCanManageWorkspace;
    const scopeHtml = _rulesCanManageWorkspace
        ? `<label class="flex flex-wrap items-center gap-2 px-3 mt-1 text-xs text-gray-500">Who follows it
             <select class="ar-scope px-2 py-1 rounded-lg border border-gray-300 text-xs bg-white text-gray-700">
               <option value="assistant"${shared ? '' : ' selected'}>Just this assistant</option>
               <option value="workspace"${shared ? ' selected' : ''}>Every assistant</option>
             </select></label>`
        : shared ? `<p class="flex items-center gap-2 px-3 mt-1 text-xs text-gray-500">${_SHARED_RULE_CHIP} Set by a workspace owner or admin</p>` : '';

    tr.innerHTML = `
        <div class="flex-1 min-w-0">
            <textarea rows="1" placeholder="${_escapeHtml(placeholder || 'Describe the rule…')}"${canEdit ? '' : ' readonly'}
                class="ar-input w-full px-3 py-2 text-sm rounded-lg border border-transparent hover:border-gray-300 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none bg-transparent focus:bg-white resize-none overflow-hidden ${active ? '' : 'text-gray-500 line-through'}">${_escapeHtml(rule?.ruleText || '')}</textarea>
            ${isFeedback ? '<p class="text-xs text-amber-600 font-semibold px-3 mt-0.5">From rejected-post feedback</p>' : ''}
            ${scopeHtml}
        </div>
        <button type="button" aria-checked="${active}" class="ar-toggle relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none mt-1 ${active ? 'bg-emerald-500' : 'bg-gray-300'}">
            <span class="${active ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ease-in-out"></span>
        </button>
        <button type="button" aria-label="Delete this rule" title="Delete this rule" class="ar-del text-gray-500 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 mt-1.5">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>`;

    const input = tr.querySelector('.ar-input');
    const autoResizeRO = () => { input.style.height = ''; input.style.height = input.scrollHeight + 'px'; };
    if (!canEdit) {
        // Read-only for anyone who isn't an owner or admin: no switch, no delete.
        tr.querySelector('.ar-toggle')?.remove();
        tr.querySelector('.ar-del')?.remove();
        requestAnimationFrame(autoResizeRO);
        return tr;
    }
    const toggle = tr.querySelector('.ar-toggle');
    const dot = toggle.querySelector('span');

    // Who follows it (owners and admins only). An unsaved row just remembers the choice for its first
    // save; a saved one moves now, after saying what that means.
    const scopeSel = tr.querySelector('.ar-scope');
    if (scopeSel) scopeSel.addEventListener('change', async () => {
        const to = scopeSel.value === 'workspace' ? 'workspace' : 'assistant';
        const from = tr.dataset.scope;
        if (!tr.dataset.ruleId) { tr.dataset.scope = to; return; }
        const ok = await window.confirmModal(
            to === 'workspace'
                ? 'Every one of your assistants will follow it, not just this one. It shows on each assistant’s Do’s and don’ts.'
                : 'Only this assistant will follow it. Your other assistants stop following it.',
            { title: to === 'workspace' ? 'Make this a rule for every assistant?' : 'Make this rule just for this assistant?', confirmLabel: 'Yes, change it', cancelLabel: 'Keep it as it is' });
        if (!ok) { scopeSel.value = from; return; }
        _setRulesStatus('Saving…');
        try {
            const r = await fetch(RULES_API, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: Number(tr.dataset.ruleId), scope: to, assistantId: _rulesAssistantId }) });
            if (!r.ok) { scopeSel.value = from; const e = await r.json().catch(() => ({})); _setRulesStatus(e.error || 'Error saving', true); return; }
            tr.dataset.scope = to;
            _setRulesStatus(to === 'workspace' ? '✓ Saved for every assistant' : '✓ Saved');
            _renderKickOff(_rulesAssistantId);
        } catch { scopeSel.value = from; _setRulesStatus('Error saving', true); }
    });

    const autoResize = () => { input.style.height = ''; input.style.height = input.scrollHeight + 'px'; };
    requestAnimationFrame(autoResize);

    let saveTimer;
    input.addEventListener('input', () => {
        autoResize();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => _saveRuleRow(tr), 700);
    });
    input.addEventListener('blur', () => { clearTimeout(saveTimer); _saveRuleRow(tr); });

    toggle.addEventListener('click', async () => {
        const nowActive = toggle.getAttribute('aria-checked') !== 'true';
        if (!nowActive && tr.dataset.scope === 'workspace' && tr.dataset.ruleId && !(await window.confirmModal(
            'It switches off for every assistant, not just this one. You can switch it back on any time.',
            { title: 'Switch this rule off for every assistant?', confirmLabel: 'Switch it off', cancelLabel: 'Keep it on' }))) return;
        toggle.setAttribute('aria-checked', nowActive);
        toggle.className = `ar-toggle relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none mt-1 ${nowActive ? 'bg-emerald-500' : 'bg-gray-300'}`;
        dot.className = `${nowActive ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ease-in-out`;
        nowActive ? input.classList.remove('text-gray-400', 'line-through') : input.classList.add('text-gray-400', 'line-through');
        if (tr.dataset.ruleId) {
            _setRulesStatus('Saving…');
            try {
                const r = await fetch(RULES_API, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: Number(tr.dataset.ruleId), isActive: nowActive }) });
                _setRulesStatus(r.ok ? '✓ Saved' : 'Error saving', !r.ok);
                if (r.ok) _renderKickOff(_rulesAssistantId);
            } catch { _setRulesStatus('Error saving', true); }
        }
    });

    tr.querySelector('.ar-del').addEventListener('click', async () => {
        if (tr.dataset.ruleId) {
            const sharedRule = tr.dataset.scope === 'workspace';
            if (!(await window.confirmModal(sharedRule ? 'None of your assistants will follow it any more.' : 'It will no longer be applied to this assistant.', {
                title: sharedRule ? 'Delete this rule for every assistant?' : 'Delete this rule?', confirmLabel: 'Yes, delete', cancelLabel: 'Keep it',
            }))) return;
            _setRulesStatus('Saving…');
            try {
                const r = await fetch(`${RULES_API}?id=${tr.dataset.ruleId}`, { method: 'DELETE' });
                if (!r.ok) { _setRulesStatus('Error deleting', true); return; }
                _setRulesStatus('✓ Saved');
                _renderKickOff(_rulesAssistantId);
            } catch { _setRulesStatus('Error deleting', true); return; }
        }
        const rows = tr.parentElement;
        tr.remove();
        if (rows && !rows.querySelector('.ar-row') && rows.dataset.cat) rows.appendChild(_buildEmptyHint());
    });

    return tr;
}

// Create-on-first-save, then patch on subsequent edits. No-op for empty text on a new row.
async function _saveRuleRow(tr) {
    const input = tr.querySelector('.ar-input');
    const text = (input?.value || '').trim();
    const id = tr.dataset.ruleId ? Number(tr.dataset.ruleId) : null;

    if (!text) {
        // Empty existing rule → delete it; empty brand-new row → ignore
        if (id) {
            try { await fetch(`${RULES_API}?id=${id}`, { method: 'DELETE' }); } catch {}
            delete tr.dataset.ruleId;
            _renderKickOff(_rulesAssistantId);
        }
        return;
    }
    if (tr.dataset.savedText === text) return; // unchanged since last save

    _setRulesStatus('Saving…');
    try {
        let res;
        if (id) {
            res = await fetch(RULES_API, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ruleText: text }) });
        } else {
            res = await fetch(RULES_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assistantId: _rulesAssistantId, ruleText: text, category: tr.dataset.cat || null, ...(tr.dataset.scope === 'workspace' ? { scope: 'workspace' } : {}) }) });
            if (res.ok) {
                const data = await res.json();
                if (data.rule?.id) tr.dataset.ruleId = String(data.rule.id);
            }
        }
        if (res.ok) { tr.dataset.savedText = text; _setRulesStatus(tr.dataset.scope === 'workspace' ? '✓ Saved for every assistant' : '✓ Saved'); _renderKickOff(_rulesAssistantId); }
        else { const e = await res.json().catch(() => ({})); _setRulesStatus(e.error || 'Error saving', true); }
    } catch { _setRulesStatus('Error saving', true); }
}

// ── Copy rules from another assistant ─────────────────────────────
window._openCopyRules = async function () {
    const sel = document.getElementById('copy-rules-source');
    const errEl = document.getElementById('copy-rules-error');
    const preview = document.getElementById('copy-rules-preview');
    if (errEl) errEl.classList.add('hidden');
    if (preview) preview.textContent = '';
    if (sel) sel.innerHTML = '<option value="">Loading assistants…</option>';
    document.getElementById('modal-copy-rules')?.classList.remove('hidden');

    try {
        const res = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants'));
        const data = res.ok ? await res.json() : {};
        const list = (data.assistants || data || []).filter(a => a && a.id && parseInt(a.id) !== _rulesAssistantId);
        if (!sel) return;
        if (!list.length) {
            sel.innerHTML = '<option value="">No other assistants found</option>';
            return;
        }
        sel.innerHTML = '<option value="">Select an assistant…</option>' +
            list.map(a => `<option value="${a.id}">${_escapeHtml(a.name || ('Assistant #' + a.id))}</option>`).join('');
    } catch {
        if (sel) sel.innerHTML = '<option value="">Could not load assistants</option>';
    }
};

window._confirmCopyRules = async function () {
    const sel = document.getElementById('copy-rules-source');
    const errEl = document.getElementById('copy-rules-error');
    const btn = document.getElementById('btn-copy-rules-confirm');
    const sourceId = sel?.value ? Number(sel.value) : null;
    if (errEl) errEl.classList.add('hidden');
    if (!sourceId) { if (errEl) { errEl.textContent = 'Please select a source assistant.'; errEl.classList.remove('hidden'); } return; }

    if (btn) { btn.disabled = true; btn.classList.add('opacity-60'); }
    try {
        const res = await fetch(`${RULES_API}?assistantId=${sourceId}`);
        const srcRules = res.ok ? ((await res.json()).rules || []) : [];
        // Workspace-wide rules are already followed here too (FR#10) — copying one would make a duplicate.
        const toCopy = srcRules.filter(r => r.ruleText && r.isActive !== false && r.scope !== 'workspace');
        if (!toCopy.length) {
            if (errEl) { errEl.textContent = 'That assistant has no active rules to copy.'; errEl.classList.remove('hidden'); }
            return;
        }
        for (const r of toCopy) {
            await fetch(RULES_API, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ assistantId: _rulesAssistantId, ruleText: r.ruleText, category: r.category || null, platform: r.platform || null }) });
        }
        document.getElementById('modal-copy-rules')?.classList.add('hidden');
        await _fetchAndRenderAssistantRules(_rulesAssistantId);
        _setRulesStatus(`✓ Copied ${toCopy.length} rule${toCopy.length === 1 ? '' : 's'}`);
    } catch {
        if (errEl) { errEl.textContent = 'Could not copy rules. Please try again.'; errEl.classList.remove('hidden'); }
    } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('opacity-60'); }
    }
};

// ══════════════════════════════════════════════════════════════════
// SMART Goals (Feature 1) — per-assistant goal builder + list
// ══════════════════════════════════════════════════════════════════
const GOALS_API = '/.netlify/functions/manage-goals';
let _goalsAssistantId = null;
let _goalMetrics = [];   // available metric catalog entries for this workspace (AC1.1.3)
let _goalsCache = [];    // last-loaded goals for this assistant (Goals tab, Goal Progress card, review modal)
let _goalsLoadFailed = false; // last fetch errored — the Overview card must not call that "no goals"
let _goalHeadlineId = null;  // server's pick of which goal represents this assistant (goal-summary.ts)
// How often poll-goal-telemetry may re-check this org's goals, in hours — served by manage-goals
// because the cadence is per plan tier (AC4.1.1). Never default it to a number here: the Goal
// Progress card prints this cadence to the user, and a guessed one is a guessed promise.
let _goalPollCadenceHours = null;
let _goalEntitlements = { aiRecommendations: false, magicWand: false, autonomous: false }; // Feature 3 tier gates
let _autonomousGoalSeeking = false;
let _autonomousMediaEnabled = false;   // Epic 2 US5
let _autonomousMediaCap = 20;
let _planMonthlyCredits = 0;           // org's plan-included monthly AI credit allowance (issue #64)

// Media Source Selection — ordered list of enabled sources (priority = order). Default matrix.
// Keep both lists in step with DEFAULT_ORDER / MEDIA_SOURCE_LABELS in src/utils/media-sources.ts:
// a source missing from _ALL_MEDIA_SOURCES is not just hidden, it is stripped by
// _normalizeMediaSources on load and silently removed the next time this panel saves.
let _mediaSources = ['manual', 'stock', 'brand_card', 'ai'];
const _MEDIA_SOURCE_META = {
    manual:     { label: 'Manual Upload', desc: 'Pick from your uploaded content library.' },
    stock:      { label: 'AI Stock Search', desc: 'Search Pexels for a relevant photo or video.' },
    brand_card: { label: 'Branded Text Card', desc: 'Set the post\'s key line as type in your brand colours. Free, and used in the order you rank it.' },
    ai:         { label: 'AI Generation', desc: 'Generate a fresh image on demand.' },
};
const _ALL_MEDIA_SOURCES = ['manual', 'stock', 'brand_card', 'ai'];

const _GOAL_STATUS_META = {
    pending:            { label: 'Pending',        dot: 'bg-gray-300',    text: 'text-gray-500'   },
    on_track:           { label: 'On Track',       dot: 'bg-emerald-500', text: 'text-emerald-600' },
    at_risk:            { label: 'At Risk',        dot: 'bg-amber-500',   text: 'text-amber-600'  },
    off_track:          { label: 'Off Track',      dot: 'bg-red-500',     text: 'text-red-600'    },
    data_disconnected:  { label: 'Data Disconnected', dot: 'bg-gray-400', text: 'text-gray-500'   },
    // Manual metrics only. Amber, not red: the goal is fine, we're just waiting on this period's
    // number. Deliberately worded as a prompt to the user rather than as a fault in the assistant.
    awaiting_update:    { label: 'Update Due',     dot: 'bg-amber-400',  text: 'text-amber-600'  },
    // Once the deadline has gone by (server field `deadlineOutcome`, src/utils/goal-deadline.ts) a pace
    // verdict is about a date already behind the goal, so the card says how it ended instead.
    reached:            { label: 'Target Reached', dot: 'bg-emerald-500', text: 'text-emerald-600' },
    missed:             { label: 'Deadline Passed', dot: 'bg-gray-400',   text: 'text-gray-600'   },
};
/** The key into _GOAL_STATUS_META / _REVIEW_BANNER: how the goal ended once its deadline is over, else its status. */
function _goalShownStatus(g) {
    return (g && (g.deadlineOutcome === 'reached' || g.deadlineOutcome === 'missed')) ? g.deadlineOutcome : g?.status;
}

function _goalMetricLabel(key) {
    const m = _goalMetrics.find(x => x.key === key);
    return m ? { label: m.label, unit: m.unit } : { label: key, unit: '' };
}
window._goalMetricLabel = _goalMetricLabel;

/**
 * Label + unit for a goal, preferring what the SERVER sent on the goal row.
 *
 * `_goalMetricLabel` looks the metric up in `availableMetrics`, which is the list of metrics you may
 * pick RIGHT NOW — a goal can outlive that list (its connection was removed, or the metric was
 * marked unmeasurable), and then the card fell back to rendering the raw key: "manual_bookings —
 * target: 400". manage-goals already sends `metricLabel` and `unit` on every goal for exactly this
 * reason; this just uses them, with the catalog lookup as the fallback rather than the primary.
 */
function _goalLabel(g) {
    const fromCatalog = _goalMetricLabel(g.metricKey);
    return {
        label: g.metricLabel || fromCatalog.label,
        unit: g.unit != null && g.unit !== '' ? g.unit : fromCatalog.unit,
    };
}

/**
 * Format a value with its unit. Currency and percentage units are written the way people write them
 * — "£250,000", "45%" — not as a suffixed word. The manual metrics made this visible: "250,000 £"
 * is how a revenue target rendered before, on the card, in the header bar and in the entry field.
 */
function _fmtGoalValue(n, unit) {
    if (n == null) return '—';
    const num = Number(n).toLocaleString();
    if (!unit) return num;
    if (unit === '%') return `${num}%`;
    // Any leading currency symbol (£, $, €) prefixes rather than suffixes.
    if (/^[£$€]$/.test(unit)) return `${unit}${num}`;
    return `${num} ${unit}`;
}

/** True when the unit is written tight against the number (£250,000, 45%) rather than after it. */
function _unitIsTight(unit) {
    return unit === '%' || /^[£$€]$/.test(unit || '');
}

/**
 * The "progress / target" line under a goal bar.
 *
 * A word unit is written ONCE, at the end — "12,000 / 20,000 followers", not "12,000 followers /
 * 20,000 followers". A tight unit has to repeat, because "150,000 / £250,000" reads as though only
 * one side is money.
 */
function _fmtGoalPair(latest, target, unit) {
    if (_unitIsTight(unit)) {
        return `${_fmtGoalValue(latest, unit)} / ${_fmtGoalValue(target, unit)}`;
    }
    const left = latest == null ? '—' : Number(latest).toLocaleString();
    return `${left} / ${_fmtGoalValue(target, unit)}`;
}

async function _fetchAndRenderGoals(assistantId) {
    const stale = _detailTicket();
    _goalsAssistantId = parseInt(assistantId);
    const list = document.getElementById('goals-list');
    if (!list) return;

    let goals = [];
    try {
        const res = await _fetchPrefetched(`${GOALS_API}?assistantId=${_goalsAssistantId}`);
        if (stale()) return;
        _goalsLoadFailed = !res.ok;
        if (res.ok) {
            const data = await res.json();
            if (stale()) return;
            goals = data.goals || [];
            _goalHeadlineId = data.headlineGoalId ?? null;
            _goalPollCadenceHours = data.pollCadenceHours ?? null;
            _goalMetrics = data.availableMetrics || [];
            _goalEntitlements = data.entitlements || _goalEntitlements;
            _autonomousGoalSeeking = !!data.autonomousGoalSeeking;
            _autonomousMediaEnabled = !!data.autonomousMediaEnabled;
            _autonomousMediaCap = data.autonomousMediaMonthlyCap ?? 20;
            _planMonthlyCredits = data.planMonthlyCredits ?? 0;
            _mediaSources = _normalizeMediaSources(data.mediaSources);
        }
    } catch (e) {
        if (stale()) return;
        _goalsLoadFailed = true;
        console.warn('Could not load goals:', e);
    }

    _goalsCache = goals;
    window._goalsCache = goals; // keep window reference in sync for IIFE closures
    _populateGoalMetricDropdown();
    // No _renderPrimaryGoalHeader() — the header's single-goal bar was removed 2026-07-30. The
    // Goal Progress card is the one surface for goal progress on this page now.
    _renderGoalProgressCard();
    _syncReviewButton();
    _applyGoalEntitlementsUi();
    _applyAutonomousMediaUi();
    _applyMediaSourcesUi();

    if (!goals.length) {
        list.innerHTML = `<div class="py-8 text-center text-sm text-gray-500 bg-gray-50 rounded-lg border border-dashed border-gray-200">
            No goals yet. Click <span class="font-bold text-emerald-600">Add New Goal</span> to set your first target.</div>`;
        return;
    }
    list.innerHTML = goals.map(_buildGoalCard).join('');

    // AC2.2.1 — a dashboard "Review Progress" click deep-links here; open the modal once.
    if (window._reviewProgressOnLoad) {
        window._reviewProgressOnLoad = false;
        setTimeout(() => window._openReviewProgress(), 150);
    }
}

// AC2.1.2's headline goal bar in the assistant-detail header (_renderPrimaryGoalHeader, plus its
// #detail-primary-goal slot in assistant-detail.html) was removed on 2026-07-30. It compressed one
// goal's title, status pill, bar, "0 / 100 accounts" pair and a "+N more" link into the identity
// line next to the role, and _renderGoalProgressCard below now renders every goal in full on
// Overview — so the header was a cramped duplicate of a better surface.
//
// _goalHeadlineId is still read: the server's headline pick (src/utils/goal-summary.ts) is what
// sorts the Goal Progress card's first tile, so the card and the dashboard still agree on which
// goal leads. Don't delete it with the bar.

/**
 * Overview "Goal Progress" card — every goal the user has set for this assistant, with its bar.
 *
 * Reads _goalsCache, so it is always the same data (and the same status/percentage arithmetic) as the
 * Goals tab list and the header bar; it renders wherever _fetchAndRenderGoals runs, which is every
 * save/delete/manual-entry path, so it cannot go stale against them.
 *
 * Read-only by design: edit, delete and manual figure entry stay in the Goals tab. Putting an entry
 * field here would mean two inputs for one goal on one page, and only one of them re-renders.
 * Each tile is a button through to that tab instead.
 *
 * The primary/headline goal is pulled to the front — the server picks it (goal-summary.ts) and the
 * header bar shows the same one, so the card leads with it rather than with whatever order the API
 * happened to return.
 */
/**
 * "Check again now" — re-measure this assistant's goals on the spot.
 *
 * ⚠️ The button exists because `goals.latest_value` is a CACHE, not a live reading. It moves only
 * when poll-goal-telemetry sweeps: hourly at best, daily on the entry tier, and on staging (a
 * Netlify branch deploy, where scheduled functions never fire) only when an external scheduler
 * pokes run-goal-telemetry. That was tolerable until a metric turned out to be measuring the wrong
 * thing — `qualified_leads` counted Be More Swan's own trial pipeline and read 0 forever — because
 * fixing the query changed nothing on screen until the next sweep, and the person looking at the
 * wrong number had no way to tell a stale cache from a broken feature.
 *
 * Bound fresh on every render (the card's innerHTML is rewritten wholesale, but this button lives
 * in the static header ABOVE it, so the handler is assigned rather than added — re-adding a
 * listener on each repaint would fire the request N times on the Nth press).
 */
function _wireGoalRefreshButton() {
    const btn = document.getElementById('btn-refresh-goals');
    if (!btn) return;
    // Nothing to re-measure, and nothing loaded yet, are both "don't offer it".
    const on = !!_goalsAssistantId && _goalsCache.length > 0;
    btn.classList.toggle('hidden', !on);
    if (!on) return;

    btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'Checking…';
        try {
            const res = await fetch('/.netlify/functions/refresh-goal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ assistantId: _goalsAssistantId }),
            });
            if (!res.ok) throw new Error('refresh failed');
            // Refetch rather than patching from the response: _goalsCache feeds the Goals tab too,
            // and the two surfaces must not be able to disagree about the same goal.
            await _fetchAndRenderGoals(_goalsAssistantId);
            btn.textContent = 'Up to date';
            setTimeout(() => { btn.textContent = _goalRefreshLabel(btn); btn.disabled = false; }, 2500);
        } catch {
            // Say what failed. "Check again now" silently doing nothing is the exact experience
            // this button was added to end.
            btn.textContent = 'Could not check — try again';
            setTimeout(() => { btn.textContent = _goalRefreshLabel(btn); btn.disabled = false; }, 3000);
        }
    };
}

/**
 * The button's resting label, from the layout it is in NOW — not from its text when pressed: the view is reused across
 * assistants, so a label saved at the click (or "Checking…" saved by the Mystery Shopper's layout) could be put back
 * on the wrong assistant (review of #1066).
 */
function _goalRefreshLabel(btn) {
    return btn.dataset.gmLabel ? 'Update goal progress' : 'Check again now';
}

function _renderGoalProgressCard() {
    const body = document.getElementById('goal-progress-body');
    if (!body) return;
    _endCardLoading('goal-progress-panel');

    _renderGoalFreshnessNote();
    _wireGoalRefreshButton();

    if (!_goalsCache.length) {
        // Two different truths: "you have no goals" invites a goal, "we couldn't load them" must not.
        body.innerHTML = _goalsLoadFailed
            ? `<div class="flex items-start gap-4">
                    <span aria-hidden="true" class="shrink-0 w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-500">
                        <svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M10 6.5v5m0 2.5h.01M10 2.5 2.5 16.5h15L10 2.5Z" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </span>
                    <div class="min-w-0">
                        <p class="text-sm font-bold text-gray-700">Couldn't load your goals</p>
                        <p class="text-xs text-gray-500 mt-1 leading-relaxed">Your goals are safe — this card just couldn't reach them. Reload the page to try again.</p>
                    </div>
                </div>`
            : `<div class="flex items-start justify-between gap-4 flex-wrap">
                    <div class="flex items-start gap-4 min-w-0">
                        <span aria-hidden="true" class="shrink-0 w-9 h-9 rounded-full bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
                            <svg class="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3"/></svg>
                        </span>
                        <div class="min-w-0">
                            <p class="text-sm font-bold text-gray-700">No goals set yet</p>
                            <p class="text-xs text-gray-500 mt-1 leading-relaxed">Set a target — followers, engagement, leads — and this card tracks how close your assistant is getting.</p>
                        </div>
                    </div>
                    <button type="button" onclick="window._addGoalFromOverview()"
                        class="btn-secondary shrink-0 px-3.5 py-2 text-xs font-bold rounded-lg border transition cursor-pointer">Set your first goal</button>
                </div>`;
        return;
    }

    const headlineFirst = [..._goalsCache].sort((a, b) => {
        const rank = (g) => (Number(g.id) === Number(_goalHeadlineId) ? 0 : (g.isPrimary ? 1 : 2));
        return rank(a) - rank(b);
    });

    // Two columns from lg up: goal tiles are short, and a single column left a wide card mostly
    // whitespace. A lone goal simply takes the first cell.
    // gap-x-6/gap-y-4 (not gap-y-5): style.css is prebuilt and committed, so only classes already
    // compiled into it can be used here — gap-y-5 isn't one of them.
    body.innerHTML = `<div class="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-4">
        ${headlineFirst.map(_buildGoalProgressTile).join('')}
    </div>`;
}

/**
 * "Measured automatically once an hour in the background — next check around 1 Aug, 21:21."
 *
 * The Goal Progress card's answer to the same question the Audience block answers: these bars are a
 * snapshot of something measured elsewhere, and without a line like this the user has no way to tell
 * whether a figure is a minute old or two days old, or why it hasn't moved since they last looked.
 *
 * Three states, and printing the wrong one is a lie the user can catch:
 *  • polled goals — poll-goal-telemetry (hourly cron) fetches the metric, throttled to the org's
 *    tier cadence. Naming a next-check time is fair, because it happens whether or not anyone visits.
 *  • user-reported goals — nothing measures them. There is no schedule to promise; the only honest
 *    sentence sends the user to the Goals tab.
 *  • both — the polled sentence, with the manual ones called out so their stillness makes sense.
 *
 * Reuses _audienceTimeAgo/_audienceFullTime so the two cards phrase timestamps identically.
 */
function _renderGoalFreshnessNote() {
    const note = document.getElementById('goal-progress-refresh-note');
    if (!note) return;
    // A LinkedIn Followers goal is "polled" like the others, but what it polls is the figure typed on
    // the Audience card — say so, or "measured automatically" sends people looking for a feed.
    const liTail = _goalsCache.some(g => g.metricKey === 'linkedin_followers')
        ? ' LinkedIn Followers comes from the figure you enter on the Audience card.' : '';
    const set = (text, title) => {
        if (text && liTail) text += liTail;
        note.textContent = text || '';
        note.title = title || '';
        note.classList.toggle('hidden', !text);
    };
    // No goals (or a failed load): the card is already showing its own explanation, and a cadence
    // promise underneath "Couldn't load your goals" would be noise at best.
    if (!_goalsCache.length) return set('');

    const manual = _goalsCache.filter(g => g.isManual);
    const polled = _goalsCache.filter(g => !g.isManual);
    const manualTail = manual.length && polled.length
        ? ` ${manual.length === 1 ? 'One of these' : `${manual.length} of these`} you report yourself, ${_goalsPlace()}.`
        : '';

    if (!polled.length) {
        const one = manual.length === 1;
        return set(
            `You report ${one ? 'this figure' : 'these figures'} yourself — nothing measures ${one ? 'it' : 'them'} automatically. Update ${one ? 'it' : 'them'} ${_goalsPlace()}.`,
            'User-reported metrics have no data source we can poll (revenue and enquiry counts live in your books, not in a connected platform), so the bar moves when you enter a new figure and not before.',
        );
    }

    // Cadence comes from the server (per plan tier); with no number, say the honest vaguer thing
    // rather than inventing one. Carries its own article, like the Audience note's phrase.
    const hrs = Number(_goalPollCadenceHours) || 0;
    const cadence = hrs === 1 ? 'once an hour' : hrs === 24 ? 'once a day' : hrs ? `every ${hrs} hours` : null;
    const measured = polled.map(g => g.lastMeasuredAt).filter(Boolean).sort();

    if (!cadence) {
        return set(
            `Measured automatically in the background${measured.length ? ` — last checked ${_audienceTimeAgo(measured[0])}` : ''}.`,
            'A background job re-checks each goal against its connected platform and writes the figure these bars are drawn from.',
        );
    }
    const tip = `A background job re-checks each goal's metric ${cadence} and writes the figure these bars are drawn from, so opening this page never waits on the platform APIs.`;

    // Nothing measured yet — every goal is brand new (or its metric has never returned a figure).
    // The tiles already say "Awaiting first data sync"; this says when that sync is coming.
    if (!measured.length) return set(`Measured automatically ${cadence} in the background — the first check hasn't landed yet.${manualTail}`, tip);

    // The OLDEST measurement is what gets stamped, for the same reason the Audience block does it:
    // one goal checked a minute ago says nothing about the other four on the card.
    const oldest = measured[0];
    const cadenceMs = hrs * 3600000;
    // The cron fires on the hour, so the next check is the next hour boundary at or after the
    // cadence expires — not the cadence expiry itself, which would name a minute nothing happens on.
    const nextAt = new Date(Math.ceil((Date.parse(oldest) + cadenceMs) / 3600000) * 3600000);
    const due = nextAt.getTime() <= Date.now();
    // If the sweep is meant to be running and the freshest figure is still several cadences old, it
    // is not reaching this workspace — don't print a promise directly above a bar that contradicts it.
    const wayOverdue = Date.now() - Date.parse(oldest) > cadenceMs * 3;

    set(
        wayOverdue
            ? `These should update ${cadence}, but haven't been measured since ${_audienceFullTime(oldest)} — check the goal's connection is still live.${manualTail}`
            : due
                ? `Measured automatically ${cadence} in the background — the next check is due now.${manualTail}`
                : `Measured automatically ${cadence} in the background — next check around ${_audienceFullTime(nextAt.toISOString())}.${manualTail}`,
        `${tip} Oldest figure on this card was measured ${_audienceFullTime(oldest)}.`,
    );
}

/** One goal as a compact Overview tile: name, status, bar, progress figures, deadline. */
function _buildGoalProgressTile(g) {
    const meta = _GOAL_STATUS_META[_goalShownStatus(g)] || _GOAL_STATUS_META.pending;
    const { label, unit } = _goalLabel(g);
    const target = Number(g.targetValue);
    const latest = g.latestValue != null ? Number(g.latestValue) : null;
    const pct = (latest != null && target > 0) ? Math.max(0, Math.min(100, Math.round((latest / target) * 100))) : 0;
    const due = g.targetDate ? new Date(g.targetDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null;
    // A goal with no figure yet reads as 0% otherwise, which looks like failure rather than "not
    // measured yet" — and the two are different for a manual metric the user simply hasn't filled in.
    const pending = latest == null
        ? (g.isManual ? 'No figure entered yet' : 'Awaiting first data sync')
        : null;

    return `<button type="button" onclick="window._openGoalFromOverview(${JSON.stringify(String(g.id)).replace(/"/g, '&quot;')})"
        title="Go to this goal to update it"
        class="text-left w-full group cursor-pointer">
        <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                    <p class="text-sm font-bold text-gray-900 truncate">${_escapeHtml(g.title || label)}</p>
                    ${g.isPrimary ? '<span class="text-[10px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-100 px-1.5 py-0.5 rounded">Primary</span>' : ''}
                </div>
                <p class="text-[11px] text-gray-500 mt-0.5 truncate">${_escapeHtml(label)}${due ? ' · by ' + due : ''}</p>
            </div>
            <span class="inline-flex items-center gap-1.5 text-[11px] font-bold shrink-0 ${meta.text}">
                <span class="w-2 h-2 rounded-full ${meta.dot}"></span>${meta.label}
            </span>
        </div>
        <div class="mt-2 h-2 w-full bg-gray-100 rounded-full overflow-hidden">
            <div class="h-full ${meta.dot} transition-all" style="width:${pct}%"></div>
        </div>
        <div class="flex items-center justify-between gap-3 mt-1.5">
            <p class="text-xs font-semibold text-gray-600 truncate">${pending ? `<span class="font-medium text-gray-500">${pending}</span>` : _escapeHtml(_fmtGoalPair(latest, target, unit))}</p>
            <p class="text-xs font-bold text-gray-500 shrink-0">${pending ? _escapeHtml(`Target ${_fmtGoalValue(target, unit)}`) : pct + '%'}</p>
        </div>
    </button>`;
}

/**
 * Overview tile → that goal on the Goals tab. Switching the tab alone left the page scrolled where
 * the Overview card was, so the click looked like it had done nothing: the Goals tab opened out of
 * sight below. Scroll to the goal's own card and flash it, so the eye lands where the click went.
 */
window._openGoalFromOverview = function (goalId) {
    window._activateMainTab && window._activateMainTab('goals');
    requestAnimationFrame(() => {
        const card = document.querySelector(`[data-goal-card="${CSS.escape(String(goalId))}"]`)
            || document.getElementById('maintab-goals');
        if (!card) return;
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.style.boxShadow = '0 0 0 3px rgba(236, 72, 153, 0.45)';
        setTimeout(() => { card.style.boxShadow = ''; }, 1800);
    });
};

/**
 * "Goals & Metrics" (owner, 2026-12-04, the Mystery Shopper — registry `goalsAndMetrics`): the Results tab as ONE
 * section, Goals first, then Metrics. Goal Progress showed the same goals as the Goals card just below it, so it is
 * hidden and its "Check again now" button (here "Update goal progress", so it isn't read as checking the website) and freshness note move into the Goals card, which starts open; Metrics holds the role's own
 * score cards (#site-audit-results-host, assistant-site-audit.js puts them in #results-gm-metrics) and Performance
 * Metrics. Elements keep their ids, so everything that fills them still does.
 *
 * `false` puts everything back where the markup has it: workspace.html reuses this view across assistant switches.
 */
function _layoutGoalsAndMetrics(on) {
    const panel = document.getElementById('maintab-goals');
    const goalsList = document.getElementById('tab-goals');
    if (!panel || !goalsList) return;
    const progress = document.getElementById('goal-progress-card');
    const refreshBtn = document.getElementById('btn-refresh-goals');
    const refreshNote = document.getElementById('goal-progress-refresh-note');
    const metrics = document.getElementById('performance-metrics-card');
    const scoreHost = document.getElementById('site-audit-results-host');
    let wrap = document.getElementById('results-goals-metrics');
    if (!on) {
        if (!wrap) return;
        const manage = progress?.querySelector('[onclick*="_openGoalsList"]');
        if (refreshBtn && manage) manage.before(refreshBtn);
        const progressBody = document.getElementById('goal-progress-body');
        if (refreshNote && progressBody) progressBody.after(refreshNote);
        if (progress) progress.style.display = '';
        wrap.after(goalsList);
        goalsList.classList.add('mb-8');
        goalsList.querySelector('[data-gm-open]')?.remove();
        if (refreshBtn) { delete refreshBtn.dataset.gmLabel; if (!refreshBtn.disabled) refreshBtn.textContent = _goalRefreshLabel(refreshBtn); }
        document.getElementById('metrics-title')?.classList.remove(..._GM_METRICS_TITLE_ON);
        document.getElementById('metrics-title')?.classList.add(..._GM_METRICS_TITLE_OFF);
        if (metrics) { metrics.classList.remove(..._GM_METRICS_CARD); metrics.classList.add('mb-8'); panel.insertBefore(metrics, goalsList); }
        if (scoreHost) { panel.prepend(scoreHost); scoreHost.classList.add('mb-8'); }
        wrap.remove();
        return;
    }
    if (!wrap) {
        wrap = document.createElement('section');
        wrap.id = 'results-goals-metrics';
        wrap.className = 'mb-8';
        wrap.setAttribute('aria-labelledby', 'results-gm-title');
        wrap.innerHTML = `
            <h2 id="results-gm-title" class="text-lg font-black text-gray-900 mb-4">Goals &amp; Metrics</h2>
            <div id="results-gm-goals" class="mb-4"></div>
            <div id="results-gm-metrics" class="space-y-4"></div>`;
        goalsList.before(wrap);
    }
    const goalsBox = document.getElementById('results-gm-goals');
    const metricsBox = document.getElementById('results-gm-metrics');
    goalsBox.appendChild(goalsList);
    goalsList.classList.remove('mb-8');
    // Goal Progress repeats the Goals card: hidden (style too — `hidden` loses to the toggles that re-show it).
    if (progress) progress.style.display = 'none';
    const reviewBtn = document.getElementById('btn-review-progress');
    if (refreshBtn && reviewBtn) reviewBtn.before(refreshBtn);
    if (refreshBtn) {
        refreshBtn.dataset.gmLabel = '1';
        if (!refreshBtn.disabled) refreshBtn.textContent = _goalRefreshLabel(refreshBtn);
    }
    const list = document.getElementById('goals-list');
    if (refreshNote && list) list.after(refreshNote);
    if (scoreHost) { metricsBox.prepend(scoreHost); scoreHost.classList.remove('mb-8'); }
    // Framed like the cards around it (owner review 2026-12-05): unframed, its tiles floated between the score
    // card and "Your competitors". Other roles keep the plain block — the class list is undone above.
    if (metrics) { metrics.classList.remove('mb-8'); metrics.classList.add(..._GM_METRICS_CARD); metricsBox.appendChild(metrics); }
    // The goals are what this tab is for: open on arrival (owner 2026-12-04), unlike the closed-by-default cards
    // below. A marker the fold reads when it wraps the card, and the card opened directly if it already has.
    if (list && !goalsList.querySelector('[data-gm-open]')) {
        const marker = document.createElement('span');
        marker.hidden = true;
        marker.setAttribute('data-gm-open', '');
        marker.setAttribute('data-fold-open', '');
        list.after(marker);
    }
    const goalsFold = goalsList.querySelector('details[data-fold]');
    if (goalsFold) goalsFold.open = true;
    // The metrics card's title reads as a card title, not as a third section label under "Goals & Metrics".
    document.getElementById('metrics-title')?.classList.add(..._GM_METRICS_TITLE_ON);
    document.getElementById('metrics-title')?.classList.remove(..._GM_METRICS_TITLE_OFF);
}
const _GM_METRICS_CARD = ['bg-white', 'rounded-2xl', 'border', 'border-gray-200', 'shadow-sm', 'p-6'];
const _GM_METRICS_TITLE_ON = ['font-black', 'text-gray-900'];
const _GM_METRICS_TITLE_OFF = ['font-bold', 'text-gray-700', 'uppercase', 'tracking-wide'];

/** "Manage goals" on the Goal Progress card: open the goals list, and bring it into view — on a
 *  role whose Goal Progress card already sits in the Goals tab, switching tabs alone does nothing. */
window._openGoalsList = function () {
    window._activateMainTab && window._activateMainTab('goals');
    document.getElementById('tab-goals')?.scrollIntoView({ block: 'start' });
};

/** Where the user goes to change a goal, said in the Goal Progress card's own words: the card is
 *  either on the page above the tabs, or (goalsTab.bringsResults) in the same tab as the goals. */
function _goalsPlace() {
    return window._detailResultsInGoalsTab ? 'in Goals below' : 'from the Goals tab';
}

/** Overview empty-state CTA — jump to the Goals tab with the builder already open. */
window._addGoalFromOverview = function () {
    window._activateMainTab('goals');
    // Into view as well: with the Goal Progress card in the same tab (goalsTab.bringsResults) the
    // form opens below it — just off the bottom of a phone screen.
    setTimeout(() => {
        window._toggleGoalBuilder(true);
        document.getElementById('goal-builder-heading')?.scrollIntoView({ block: 'center' });
    }, 80);
};

function _syncReviewButton() {
    // Always visible — Review Meeting is not gated on goals existing.
}

// No goals yet — Review Progress has nothing to chart, so send the user to add one instead
// (keeps the hero CTA from ever being a dead end).
window._openReviewMeeting = function () {
    window._activateMainTab('goals');
    setTimeout(() => window._toggleGoalBuilder(true), 80);
};

// Objective labels — mirror GOAL_OBJECTIVES in src/config/goal-metrics.ts. 'outcome' is the
// non-social bucket (invoices chased, tickets resolved…) that replaces the marketing funnel.
const _GOAL_OBJECTIVE_LABELS = {
    awareness: 'Grow my Audience (Awareness)',
    engagement: 'Increase Interaction (Engagement)',
    action: 'Drive Traffic (Action)',
    outcome: 'Business Outcome',
};
const _GOAL_OBJECTIVE_ORDER = ['awareness', 'engagement', 'action', 'outcome'];

// US-01 AC1.1/AC1.2 — the Objective dropdown drives which metrics appear; AC1.1.3 still gates the
// metrics by which apps are actually connected. The objectives shown are derived from the metrics
// this assistant's ROLE actually has (server-filtered), so a non-social role sees only "Business
// Outcome" and a social role sees the funnel objectives it can measure. Selecting an objective
// instantly (re)populates the Metric dropdown.
function _populateGoalMetricDropdown() {
    const objSel = document.getElementById('goal-objective');
    const sel = document.getElementById('goal-metric');
    const help = document.getElementById('goal-metric-help');
    if (!objSel || !sel) return;

    // Rebuild the objective options from the objectives present in this role's available metrics.
    const present = _GOAL_OBJECTIVE_ORDER.filter(o => _goalMetrics.some(m => m.objective === o));
    const single = present.length === 1;
    objSel.innerHTML = (single
        ? '' // no placeholder when there's only one objective — it's preselected below
        : '<option value="">Select an objective…</option>'
    ) + present.map(o => `<option value="${o}">${_escapeHtml(_GOAL_OBJECTIVE_LABELS[o] || o)}</option>`).join('');
    if (single) objSel.value = present[0];

    const renderMetrics = () => {
        const objective = objSel.value;
        if (help) help.textContent = '';
        if (!objective) {
            sel.innerHTML = '<option value="">Select an objective first…</option>';
            sel.disabled = true;
            return;
        }
        const metrics = _goalMetrics.filter(m => m.objective === objective);
        if (!metrics.length) {
            sel.innerHTML = '<option value="">No measurable metrics for this objective yet</option>';
            sel.disabled = true;
            if (help) help.innerHTML = 'Connect a social or data app on the <span class="font-semibold">Connections</span> tab to unlock metrics for this objective.';
            return;
        }
        sel.disabled = false;
        sel.innerHTML = '<option value="">Select a metric…</option>' +
            metrics.map(m => `<option value="${m.key}" data-unit="${_escapeHtml(m.unit)}">${_escapeHtml(m.label)}</option>`).join('');
    };

    objSel.onchange = renderMetrics;
    sel.onchange = () => {
        const m = _goalMetrics.find(x => x.key === sel.value);
        if (help) help.textContent = m ? m.description : '';
        _syncGoalPrimaryGate(m ? m.source === 'manual' : false);
    };
    renderMetrics();
}

/**
 * Enable or disable the "Primary goal" checkbox for the metric currently selected.
 *
 * A user-reported metric can never be primary (see manualPrimaryError in manage-goals.ts). The
 * server enforces it; this just stops the user filling in a whole goal before being told. Unchecks
 * as well as disables, so a box ticked for one metric can't be submitted after switching to another.
 */
function _syncGoalPrimaryGate(isManual) {
    const box = document.getElementById('goal-primary');
    const note = document.getElementById('goal-primary-note');
    if (box) {
        box.disabled = !!isManual;
        if (isManual) box.checked = false;
    }
    if (note) note.classList.toggle('hidden', !isManual);
}

function _buildGoalCard(g) {
    const meta = _GOAL_STATUS_META[_goalShownStatus(g)] || _GOAL_STATUS_META.pending;
    const { label, unit } = _goalLabel(g);
    const target = Number(g.targetValue);
    const latest = g.latestValue != null ? Number(g.latestValue) : null;
    const pct = (latest != null && target > 0) ? Math.max(0, Math.min(100, Math.round((latest / target) * 100))) : 0;
    const due = g.targetDate ? new Date(g.targetDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
    const fmt = (n) => _fmtGoalValue(n, unit);

    return `<div data-goal-card="${_escapeHtml(String(g.id))}" class="border border-gray-200 rounded-xl p-4 transition-shadow">
        <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                    <h4 class="text-sm font-bold text-gray-900">${_escapeHtml(g.title || label)}</h4>
                    ${g.isPrimary ? '<span class="text-[10px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-100 px-1.5 py-0.5 rounded">Primary</span>' : ''}
                </div>
                <p class="text-xs text-gray-500 mt-0.5">${g.title ? _escapeHtml(label) + ' — t' : 'T'}arget: <span class="font-semibold text-gray-700">${_escapeHtml(fmt(target))}</span> by ${due}</p>
                ${g.rationale ? `<p class="text-xs text-gray-500 mt-1.5 italic border-l-2 border-emerald-100 pl-2">${_escapeHtml(g.rationale)}</p>` : ''}
            </div>
            <div class="flex items-center gap-3 shrink-0">
                <span class="inline-flex items-center gap-1.5 text-xs font-bold ${meta.text}">
                    <span class="w-2 h-2 rounded-full ${meta.dot}"></span>${meta.label}
                </span>
                <button type="button" onclick="window._editGoal(${g.id})" aria-label="Edit goal ${_escapeHtml(g.title || label)}" title="Edit this goal" class="text-gray-300 hover:text-emerald-600 transition cursor-pointer">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                </button>
                <button type="button" onclick="window._deleteGoal(${g.id})" aria-label="Delete goal ${_escapeHtml(g.title || label)}" title="Delete this goal" class="text-gray-300 hover:text-red-500 transition cursor-pointer">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                </button>
            </div>
        </div>
        <div class="mt-3">
            <div class="flex items-center justify-between text-[11px] text-gray-500 mb-1">
                <span>${latest != null ? _escapeHtml(fmt(latest)) : (g.isManual ? 'No figure entered yet' : 'Awaiting first data sync')}</span>
                <span>${latest != null ? pct + '%' : ''}</span>
            </div>
            <div class="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                <div class="h-full ${meta.dot} transition-all" style="width:${pct}%"></div>
            </div>
        </div>
        ${g.isManual ? _buildManualEntryRow(g) : ''}
    </div>`;
}

/**
 * The entry row on a user-reported goal's card.
 *
 * A manual goal has to look different from a polled one at a glance, or the user has no way of
 * knowing the number is theirs to supply — it would just look like a goal that never updates. So the
 * card states when they last entered a figure, when the next one is due, and gives them the box to
 * type it in without leaving the tab.
 */
function _buildManualEntryRow(g) {
    const { label, unit } = _goalLabel(g);
    const last = g.lastEnteredAt ? new Date(g.lastEnteredAt) : null;
    const due = g.nextDueAt ? new Date(g.nextDueAt) : null;
    const dateStr = (d) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const overdue = due && due.getTime() < Date.now();

    const history = last
        ? `You last updated this on <span class="font-semibold text-gray-600">${dateStr(last)}</span>`
        : `Enter your first figure to start tracking`;
    const next = due
        ? (overdue
            ? `<span class="font-semibold text-amber-600">Update due</span>`
            : `Next update due ${dateStr(due)}`)
        : (g.updateCadenceDays ? `You'll update this every ${g.updateCadenceDays} days` : '');

    return `<div class="mt-3 pt-3 border-t border-dashed border-gray-200">
        <p class="text-[11px] text-gray-500 mb-2">${history}${next ? ' · ' + next : ''}</p>
        <div class="flex items-center gap-2">
            <input type="number" min="0" step="any" id="manual-value-${g.id}"
                placeholder="${/^[£$€]$/.test(unit) ? `Current amount in ${_escapeHtml(unit)}` : `Current ${_escapeHtml(unit || 'value')}`}"
                aria-label="Current value for ${_escapeHtml(g.title || label)}"
                class="flex-1 min-w-0 border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm bg-white focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition">
            <button type="button" onclick="window._recordGoalValue(${g.id})" id="manual-save-${g.id}"
                class="btn-primary shrink-0 px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer">Save</button>
        </div>
        <p id="manual-msg-${g.id}" class="hidden text-xs mt-1.5"></p>
    </div>`;
}

const RECORD_GOAL_VALUE_API = '/.netlify/functions/record-goal-value';

/**
 * Submit a user-reported figure. Re-renders the whole Goals tab on success rather than patching the
 * card: the server recomputes status, progress and the next due date, and a hand-patched card would
 * drift from what the next reload shows.
 */
window._recordGoalValue = async function (goalId) {
    const input = document.getElementById(`manual-value-${goalId}`);
    const btn = document.getElementById(`manual-save-${goalId}`);
    const msg = document.getElementById(`manual-msg-${goalId}`);
    if (!input) return;

    const show = (text, ok) => {
        if (!msg) return;
        msg.textContent = text;
        msg.className = `text-xs mt-1.5 font-medium ${ok ? 'text-emerald-600' : 'text-red-600'}`;
        msg.classList.remove('hidden');
    };
    if (msg) msg.classList.add('hidden');

    const value = Number(input.value);
    // 0 is a valid report ("no bookings this week"), so test for blank rather than falsiness.
    if (input.value.trim() === '' || !Number.isFinite(value) || value < 0) {
        return show('Enter a number of 0 or more.', false);
    }

    if (btn) { btn.disabled = true; btn.classList.add('opacity-60'); }
    try {
        const res = await fetch(RECORD_GOAL_VALUE_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ goalId, value }),
        });
        if (!res.ok) {
            const e = await res.json().catch(() => ({}));
            return show(e.error || 'Could not save that figure.', false);
        }
        await _fetchAndRenderGoals(_goalsAssistantId);
    } catch {
        show('Could not save that figure. Please try again.', false);
    } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('opacity-60'); }
    }
};

// Which goal the builder is currently editing, or null when it's in "add" mode. The builder is
// reused for both rather than duplicated into a modal, so the SMART explainers, the validation and
// the "Use <attainable>" prefill affordance all work identically on an edit.
let _editingGoalId = null;

/**
 * Put the builder into add or edit mode. In edit mode the Objective and Target Metric selects are
 * disabled — see the #goal-builder-locked-note comment in assistant-detail.html for why the metric
 * can't move once telemetry exists against it.
 */
function _setGoalBuilderMode(mode) {
    const isEdit = mode === 'edit';
    const heading = document.getElementById('goal-builder-heading');
    const note = document.getElementById('goal-builder-locked-note');
    const saveBtn = document.getElementById('btn-save-goal');
    const objSel = document.getElementById('goal-objective');
    const metricSel = document.getElementById('goal-metric');

    if (heading) heading.textContent = isEdit ? 'Edit goal' : 'Add a new goal';
    if (saveBtn) saveBtn.textContent = isEdit ? 'Save Changes' : 'Save Goal';
    if (note) note.classList.toggle('hidden', !isEdit);
    // `hidden` alone loses to a competing display, so these selects are toggled via .disabled only.
    if (objSel) objSel.disabled = isEdit;
    if (metricSel) metricSel.disabled = isEdit;
}

/**
 * Put the assistant's real name on the "Ask … to suggest" button beside "Why does this matter?".
 * The detail page is reused across assistants without a reload, so this runs every time the
 * builder opens rather than once — otherwise the previous assistant's name is still on the button.
 */
function _syncGoalRationaleAiLabel() {
    const nameEl = document.getElementById('goal-rationale-ai-name');
    if (!nameEl) return;
    nameEl.textContent = document.getElementById('detail-name-input')?.value?.trim() || 'your assistant';
}

window._toggleGoalBuilder = function (show) {
    const builder = document.getElementById('goal-builder');
    const err = document.getElementById('goal-builder-error');
    if (!builder) return;
    if (err) err.classList.add('hidden');
    if (show) {
        _editingGoalId = null;          // "Add New Goal" always starts a fresh create
        builder.classList.remove('hidden');
        const t = document.getElementById('goal-target'); if (t) t.value = '';
        const d = document.getElementById('goal-date'); if (d) d.value = '';
        const o = document.getElementById('goal-objective'); if (o) o.value = '';
        const m = document.getElementById('goal-metric'); if (m) m.value = '';
        const p = document.getElementById('goal-primary'); if (p) p.checked = false;
        const ti = document.getElementById('goal-title'); if (ti) ti.value = '';
        const ra = document.getElementById('goal-rationale'); if (ra) ra.value = '';
        const help = document.getElementById('goal-metric-help'); if (help) help.textContent = '';
        _syncGoalPrimaryGate(false);    // no metric chosen yet — nothing to gate on
        _syncGoalRationaleAiLabel();
        _setGoalBuilderMode('add');
        // Reset the Metric dropdown back to its "select an objective first" state.
        _populateGoalMetricDropdown();
    } else {
        _editingGoalId = null;
        builder.classList.add('hidden');
        _setGoalBuilderMode('add');     // never leave a locked metric behind for the next create
    }
};

/**
 * Open the builder pre-filled for an existing goal.
 *
 * The goal's own metric is force-selected even when it is no longer in `_goalMetrics` — a metric can
 * drop off the available list because its connection was removed, or because we marked it
 * unmeasurable (linkedin_followers). The user still needs to see what this goal tracks while they
 * edit its target, so the option is injected rather than leaving the select blank.
 */
window._editGoal = function (id) {
    const g = (_goalsCache || []).find(x => Number(x.id) === Number(id));
    const builder = document.getElementById('goal-builder');
    if (!g || !builder) return;

    _editingGoalId = Number(g.id);
    const err = document.getElementById('goal-builder-error');
    if (err) { err.textContent = ''; err.classList.add('hidden'); }

    document.getElementById('goal-title').value = g.title || '';
    document.getElementById('goal-rationale').value = g.rationale || '';
    document.getElementById('goal-target').value = g.targetValue != null ? String(Number(g.targetValue)) : '';
    document.getElementById('goal-primary').checked = !!g.isPrimary;

    // <input type="date"> needs YYYY-MM-DD. Take it off the stored string rather than via Date, so a
    // timestamp near midnight can't shift the displayed day in the viewer's timezone.
    const raw = String(g.targetDate || '');
    document.getElementById('goal-date').value = /^\d{4}-\d{2}-\d{2}/.test(raw)
        ? raw.slice(0, 10)
        : (g.targetDate ? new Date(g.targetDate).toISOString().slice(0, 10) : '');

    // Objective select: rebuild, then select this goal's objective. The server sends `objective` on
    // every goal, so this resolves even for a metric that has dropped off `availableMetrics`.
    _populateGoalMetricDropdown();
    const objective = g.objective || (_goalMetrics || []).find(m => m.key === g.metricKey)?.objective;
    const objSel = document.getElementById('goal-objective');
    if (objSel && objective) {
        if (![...objSel.options].some(o => o.value === objective)) {
            objSel.add(new Option(_GOAL_OBJECTIVE_LABELS[objective] || objective, objective));
        }
        objSel.value = objective;
        objSel.dispatchEvent(new Event('change'));   // repopulates the metric list for that objective
    }

    // Metric select: guarantee this goal's metric is present and selected.
    const metricSel = document.getElementById('goal-metric');
    if (metricSel) {
        if (![...metricSel.options].some(o => o.value === g.metricKey)) {
            metricSel.add(new Option(g.metricLabel || _goalMetricLabel(g.metricKey).label, g.metricKey));
        }
        metricSel.value = g.metricKey;
    }
    // After the metric is settled, not before — the gate is a property of the metric. `isManual`
    // comes from the server on every goal, so this holds even for a metric missing from _goalMetrics.
    _syncGoalPrimaryGate(!!g.isManual);

    _syncGoalRationaleAiLabel();
    _setGoalBuilderMode('edit');
    builder.classList.remove('hidden');
    builder.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    document.getElementById('goal-title').focus();
};

window._saveGoal = async function () {
    const err = document.getElementById('goal-builder-error');
    const btn = document.getElementById('btn-save-goal');
    const metricKey = document.getElementById('goal-metric')?.value;
    const targetValue = document.getElementById('goal-target')?.value;
    const targetDate = document.getElementById('goal-date')?.value;
    const isPrimary = document.getElementById('goal-primary')?.checked || false;
    const title = (document.getElementById('goal-title')?.value || '').trim();
    const rationale = (document.getElementById('goal-rationale')?.value || '').trim();

    /**
     * Show a save error. When the server rejects a target as unattainable it also returns
     * `attainableTarget` — a figure that WOULD pass for the chosen date. The realism checker has
     * always computed it "for prefilling a fix", but nothing ever read it, so the user was told
     * "try about 24,000" and then had to retype it by hand. Offer it as one click instead.
     *
     * Built with DOM nodes rather than innerHTML: the message is server text and the figure is a
     * number, so neither is interpolated into markup.
     */
    const fail = (msg, attainable) => {
        if (!err) return;
        err.textContent = msg;
        const n = Number(attainable);
        if (Number.isFinite(n) && n > 0) {
            const use = document.createElement('button');
            use.type = 'button';
            use.className = 'ml-2 underline font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer';
            use.textContent = `Use ${n.toLocaleString()}`;
            use.addEventListener('click', () => {
                const field = document.getElementById('goal-target');
                if (field) { field.value = String(n); field.focus(); }
                err.textContent = '';
                err.classList.add('hidden');
            });
            err.appendChild(use);
        }
        err.classList.remove('hidden');
    };
    if (err) err.classList.add('hidden');
    if (!metricKey) return fail('Please choose a target metric.');
    if (!targetValue || Number(targetValue) <= 0) return fail('Enter a positive target value.');
    if (!targetDate || Number.isNaN(new Date(targetDate).getTime())) return fail('Choose a valid target date.');
    // A future date is required only when CREATING. On an edit we match the server, which lets a past
    // date through — otherwise someone could not fix the wording of an already-overdue goal without
    // also being forced to move its deadline.
    if (!_editingGoalId && new Date(targetDate).getTime() <= Date.now()) {
        return fail('Choose a target date in the future.');
    }

    const editingId = _editingGoalId;
    let request;
    if (editingId) {
        // Send ONLY the fields that actually changed — never metricKey. PATCH treats an omitted key
        // as "leave alone" and an explicit null as "clear", so title/rationale go as null when
        // blanked rather than '' (which would store an empty string instead of clearing the column).
        //
        // Diffing matters beyond tidiness: the server re-runs the attainability check whenever
        // targetValue or targetDate is present. Time has passed since the goal was created, so a
        // target that was realistic then can be unreachable now — and re-sending an UNCHANGED target
        // would let a title-only edit be rejected with "that target needs about 5,781 followers per
        // day". Only a deliberate change to the number or the date should be re-judged.
        const orig = (_goalsCache || []).find(x => Number(x.id) === editingId) || {};
        const origDate = /^\d{4}-\d{2}-\d{2}/.test(String(orig.targetDate || ''))
            ? String(orig.targetDate).slice(0, 10)
            : (orig.targetDate ? new Date(orig.targetDate).toISOString().slice(0, 10) : '');

        const body = { id: editingId };
        if (Number(targetValue) !== Number(orig.targetValue)) body.targetValue = Number(targetValue);
        if (targetDate !== origDate) body.targetDate = targetDate;
        if (isPrimary !== !!orig.isPrimary) body.isPrimary = isPrimary;
        if ((title || null) !== (orig.title || null)) body.title = title || null;
        if ((rationale || null) !== (orig.rationale || null)) body.rationale = rationale || null;

        // Nothing to save — close rather than firing a pointless write and blueprint recompile.
        if (Object.keys(body).length === 1) { window._toggleGoalBuilder(false); return; }
        request = { method: 'PATCH', body };
    } else {
        request = {
            method: 'POST',
            body: { assistantId: _goalsAssistantId, metricKey, targetValue: Number(targetValue), targetDate, isPrimary, title, rationale },
        };
    }

    if (btn) { btn.disabled = true; btn.classList.add('opacity-60'); }
    try {
        const res = await fetch(GOALS_API, {
            method: request.method, headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request.body),
        });
        if (!res.ok) {
            const e = await res.json().catch(() => ({}));
            // attainableTarget only accompanies a GOAL_UNREALISTIC 422; absent on every other error.
            return fail(e.error || (editingId ? 'Could not save changes.' : 'Could not save goal.'), e.attainableTarget);
        }
        window._toggleGoalBuilder(false);
        await _fetchAndRenderGoals(_goalsAssistantId);
    } catch {
        fail(editingId ? 'Could not save changes. Please try again.' : 'Could not save goal. Please try again.');
    } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('opacity-60'); }
    }
};

window._deleteGoal = async function (id) {
    const doDelete = async () => {
        try {
            const res = await fetch(`${GOALS_API}?id=${id}`, { method: 'DELETE' });
            if (res.ok) await _fetchAndRenderGoals(_goalsAssistantId);
        } catch { /* no-op */ }
    };
    window.showConfirmModal('This cannot be undone.', doDelete, { title: 'Delete goal?', confirmLabel: 'Yes, delete goal', cancelLabel: 'Keep goal' });
};

// ── Review Progress (US2.2) — trendline vs trajectory chart + base-tier manual path ──
const GOAL_TELEMETRY_API = '/.netlify/functions/get-goal-telemetry';

const _REVIEW_BANNER = {
    on_track:          { tone: 'emerald', text: 'On track to hit your target by the deadline.' },
    at_risk:           { tone: 'amber',   text: 'Slightly behind pace. A small adjustment now keeps you on target.' },
    off_track:         { tone: 'red',     text: 'Off track — at the current rate this goal will miss its target.' },
    pending:           { tone: 'gray',    text: 'Gathering data. Status appears once a few data points are in.' },
    data_disconnected: { tone: 'gray',    text: 'We lost connection to the data source. Re-authenticate to resume tracking.' },
    // Not a fault — this goal tracks a figure only you can supply, and one is due.
    awaiting_update:   { tone: 'gray',    text: 'Waiting on your latest figure. Add it on the Goals tab to bring this up to date.' },
    reached:           { tone: 'emerald', text: 'The deadline has passed and you reached your target. Edit the goal to set a new target or deadline.' },
    missed:            { tone: 'gray',    text: 'The deadline has passed before the target was reached. Edit the goal to set a new deadline or target.' },
};
const _REVIEW_TONE_CLS = {
    emerald: 'bg-emerald-50 border-emerald-200 text-emerald-800',
    amber:   'bg-amber-50 border-amber-200 text-amber-800',
    red:     'bg-red-50 border-red-200 text-red-800',
    gray:    'bg-gray-50 border-gray-200 text-gray-600',
};

window._openReviewProgress = function (goalId) {
    const modal = document.getElementById('modal-review-progress');
    const sel = document.getElementById('review-goal-select');
    if (!modal || !sel) return;
    // No goals to review against yet — fall back to adding one so the hero CTA is never a dead end.
    if (!_goalsCache.length) { window._openReviewMeeting?.(); return; }
    sel.innerHTML = _goalsCache.map(g => {
        const { label } = _goalMetricLabel(g.metricKey);
        return `<option value="${g.id}">${_escapeHtml(label)}${g.isPrimary ? ' (Primary)' : ''}</option>`;
    }).join('');
    const initial = goalId || (_goalsCache.find(g => g.isPrimary) || _goalsCache[0]).id;
    sel.value = String(initial);
    modal.classList.remove('hidden');
    window._renderReviewChart(Number(initial));
};

window._renderReviewChart = async function (goalId) {
    const chart = document.getElementById('review-chart');
    const banner = document.getElementById('review-status-banner');
    const footer = document.getElementById('review-footer');
    if (!chart) return;
    chart.innerHTML = '<span class="text-sm text-gray-500">Loading chart…</span>';
    if (banner) banner.innerHTML = '';
    if (footer) footer.innerHTML = '';

    let data = null;
    try {
        const res = await fetch(`${GOAL_TELEMETRY_API}?id=${goalId}`);
        if (res.ok) data = await res.json();
    } catch { /* handled below */ }
    if (!data) { chart.innerHTML = '<span class="text-sm text-red-500">Could not load telemetry.</span>'; return; }

    const status = _goalShownStatus(data.goal);
    const b = _REVIEW_BANNER[status] || _REVIEW_BANNER.pending;
    if (banner) {
        banner.innerHTML = `<div class="flex items-start gap-2 text-sm font-medium border rounded-lg px-3 py-2.5 ${_REVIEW_TONE_CLS[b.tone]}">
            <span class="font-bold">${(_GOAL_STATUS_META[status] || _GOAL_STATUS_META.pending).label}:</span><span>${b.text}</span></div>`;
    }

    chart.innerHTML = _buildTelemetrySvg(data.actual || [], data.trajectory || []);

    const recsBox = document.getElementById('review-recommendations');
    if (recsBox) { recsBox.classList.add('hidden'); recsBox.innerHTML = ''; }

    // Footer: premium "Get AI Recommendations" (padlock if base tier, AC3.1.1) + base-tier
    // manual "Edit Assistant Brief" when off pace (AC2.2.3).
    if (footer) {
        const offPace = status === 'off_track' || status === 'at_risk';
        const lock = _goalEntitlements.aiRecommendations ? '' : '🔒 ';
        // US-03 — the headline resolution flow for a failing goal: diagnosis + a one-click strategy fix.
        // It's the primary CTA when off pace; "Get AI Recommendations" drops to a secondary outline.
        const fixBtn = offPace
            ? `<button type="button" onclick="window._openStrategyFix(${goalId})" class="btn-primary px-5 py-2 text-sm font-bold rounded-lg shadow transition cursor-pointer">${lock}One-Click Fix</button>`
            : '';
        // The assistant's own advice — the assistant colour; quieter (secondary) when the One-Click
        // Fix beside it is the action that matters.
        const recsCls = offPace ? 'btn-secondary border' : 'btn-assistant shadow';
        const assistantName = document.getElementById('detail-name-input')?.value?.trim() || 'Your assistant';
        const recsBtn = `<button type="button" onclick="window._getAiRecommendations(${goalId})" class="px-5 py-2 ${recsCls} text-sm font-bold rounded-lg transition cursor-pointer">${lock}${_escapeHtml(assistantName)}'s Recommendations</button>`;
        const editBtn = offPace
            ? `<button type="button" onclick="window._editBriefFromReview()" class="btn-secondary px-5 py-2 border text-sm font-bold rounded-lg transition cursor-pointer">Edit Assistant Brief</button>`
            : '';
        footer.innerHTML = editBtn + recsBtn + fixBtn;
    }
};

window._editBriefFromReview = function () {
    document.getElementById('modal-review-progress')?.classList.add('hidden');
    document.querySelector('.detail-tab-btn[data-tab="rules"]')?.click();
    setTimeout(() => {
        const el = document.querySelector('#strict-rules-list .sr-input') || document.getElementById('btn-add-strict-rule');
        if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
    }, 120);
};

// Dependency-free line chart: actual (solid emerald) vs required trajectory (dashed grey).
function _buildTelemetrySvg(actual, trajectory) {
    const all = [...actual, ...trajectory];
    if (!all.length) return '<span class="text-sm text-gray-500">No data yet — the first sync will populate this chart.</span>';

    const W = 560, H = 220, PAD = { l: 52, r: 16, t: 14, b: 28 };
    const xs = all.map(p => new Date(p.date).getTime());
    const ys = all.map(p => Number(p.value));
    let minX = Math.min(...xs), maxX = Math.max(...xs);
    let minY = Math.min(0, ...ys), maxY = Math.max(...ys);
    if (maxX === minX) maxX = minX + 1;
    if (maxY === minY) maxY = minY + 1;
    const plotW = W - PAD.l - PAD.r, plotH = H - PAD.t - PAD.b;
    const sx = t => PAD.l + ((t - minX) / (maxX - minX)) * plotW;
    const sy = v => PAD.t + (1 - (v - minY) / (maxY - minY)) * plotH;
    const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${sx(new Date(p.date).getTime()).toFixed(1)},${sy(Number(p.value)).toFixed(1)}`).join(' ');

    const trajPath = trajectory.length >= 2 ? `<path d="${path(trajectory)}" fill="none" stroke="#9ca3af" stroke-width="2" stroke-dasharray="5 5"/>` : '';
    const actPath = actual.length >= 2 ? `<path d="${path(actual)}" fill="none" stroke="#059669" stroke-width="2.5"/>` : '';
    const actDots = actual.map(p => `<circle cx="${sx(new Date(p.date).getTime()).toFixed(1)}" cy="${sy(Number(p.value)).toFixed(1)}" r="3" fill="#059669"/>`).join('');

    const fmtV = v => Number(v).toLocaleString();
    const fmtD = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const axis = `<line x1="${PAD.l}" y1="${PAD.t}" x2="${PAD.l}" y2="${H - PAD.b}" stroke="#e5e7eb"/><line x1="${PAD.l}" y1="${H - PAD.b}" x2="${W - PAD.r}" y2="${H - PAD.b}" stroke="#e5e7eb"/>`;
    const labels =
        `<text x="${PAD.l - 6}" y="${(sy(maxY) + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#9ca3af">${fmtV(maxY)}</text>` +
        `<text x="${PAD.l - 6}" y="${(sy(minY) + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#9ca3af">${fmtV(minY)}</text>` +
        `<text x="${PAD.l}" y="${H - 8}" text-anchor="start" font-size="10" fill="#9ca3af">${fmtD(minX)}</text>` +
        `<text x="${W - PAD.r}" y="${H - 8}" text-anchor="end" font-size="10" fill="#9ca3af">${fmtD(maxX)}</text>`;

    return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" xmlns="http://www.w3.org/2000/svg">${axis}${trajPath}${actPath}${actDots}${labels}</svg>`;
}

// ══════════════════════════════════════════════════════════════════
// Feature 3 — Premium AI Optimization (recommendations, magic wand, autonomous)
// ══════════════════════════════════════════════════════════════════
const GOAL_AI_API = '/.netlify/functions/goal-ai';
const _WAND_FIELD_LABELS = { tone_of_voice: 'Brand Voice', target_audience: 'Target Audience', content_pillars: 'Content Strategy', core_message: 'Core Message', problem_statement: 'Your Bottleneck' };

function _openUpgrade(msg) {
    if (typeof window.openUpgradeModal === 'function') {
        window.openUpgradeModal('Upgrade your plan', 'Premium AI optimization', msg);
    } else {
        window.showToast?.(msg, { icon: '⚠️' });
    }
}

// Reflect tier entitlements + autonomous state onto the UI (toggle, premium lock chip).
function _applyGoalEntitlementsUi() {
    const tog = document.getElementById('toggle-autonomous-goals');
    const dot = document.getElementById('toggle-autonomous-goals-dot');
    const lock = document.getElementById('autonomous-lock');
    if (tog && dot) {
        const on = _autonomousGoalSeeking;
        tog.setAttribute('aria-checked', on ? 'true' : 'false');
        tog.classList.toggle('bg-emerald-600', on);
        tog.classList.toggle('bg-gray-300', !on);
        dot.classList.toggle('translate-x-5', on);
        dot.classList.toggle('translate-x-0', !on);
    }
    if (lock) lock.classList.toggle('hidden', _goalEntitlements.autonomous);
}

// Epic 2 US5 — reflect autonomous media-suggestion state on the toggle + cap input.
function _applyAutonomousMediaUi() {
    const tog = document.getElementById('toggle-autonomous-media');
    const dot = document.getElementById('toggle-autonomous-media-dot');
    const capRow = document.getElementById('autonomous-media-cap-row');
    const capInput = document.getElementById('autonomous-media-cap');
    const capHint = document.getElementById('autonomous-media-cap-hint');
    if (tog && dot) {
        const on = _autonomousMediaEnabled;
        tog.setAttribute('aria-checked', on ? 'true' : 'false');
        tog.classList.toggle('bg-emerald-600', on);
        tog.classList.toggle('bg-gray-300', !on);
        dot.classList.toggle('translate-x-5', on);
        dot.classList.toggle('translate-x-0', !on);
    }
    if (capRow) capRow.classList.toggle('hidden', !_autonomousMediaEnabled);
    if (capInput) capInput.value = _autonomousMediaCap;
    if (capHint) {
        capHint.textContent = _planMonthlyCredits > 0
            ? `This assistant can make up to ${_autonomousMediaCap} AI media items a month on its own. ` +
              `Your plan includes ${_planMonthlyCredits} AI credits a month; when they run out it simply stops — you are never charged extra.`
            : `This assistant can make up to ${_autonomousMediaCap} AI images or videos a month on its own, ` +
              `using your monthly tasks. When your tasks run out it simply stops — you are never charged extra.`;
    }
}

// A setting changed from the assistant's chat (settings card → chat-session.js, same endpoints as the
// controls here). Repaint this page if it is showing that assistant, so the chat and the page never
// disagree. Bound once at load on document — never from a render path.
document.addEventListener('assistant:settingsChanged', (e) => {
    const d = e.detail || {};
    const id = Number(d.assistantId);
    if (!id) return;
    const data = window._detailCurrentData;
    const onThisPage = Number(window._currentAssistantId) === id;
    if (d.lifecycleStatus) {
        if (onThisPage && data) {
            data.lifecycleStatus = d.lifecycleStatus;
            data.isActive = d.lifecycleStatus === 'working';
            window._renderStatusPill?.();
            window._syncStatusRow?.();
        }
        if (document.getElementById('dashboard-assistants-grid')) window.fetchAndRenderAssistants?.('dashboard-assistants-grid');
        if (document.getElementById('directory-assistants-grid')) window.fetchAndRenderAssistants?.('directory-assistants-grid');
    }
    if (!onThisPage) return;
    if (d.draftHorizonDays != null) {
        const horizonEl = document.getElementById('posting-horizon-input');
        if (horizonEl) horizonEl.value = d.draftHorizonDays;
        if (data) { data.draftHorizonDays = d.draftHorizonDays; window._renderAutopilotCard?.(data); }
    }
    if (d.reviewNotifPreference) {
        window._reviewNotifPreference = d.reviewNotifPreference;
        document.querySelectorAll('input[name="review-cadence"]').forEach((rb) => { rb.checked = rb.value === d.reviewNotifPreference; });
    }
    if (d.trendAngleFrequency) {
        window._trendAngleFrequency = d.trendAngleFrequency;
        document.querySelectorAll('input[name="trend-angle"]').forEach((rb) => { rb.checked = rb.value === d.trendAngleFrequency; });
    }
    if (typeof d.autonomousMediaEnabled === 'boolean' && Number(_goalsAssistantId) === id) {
        _autonomousMediaEnabled = d.autonomousMediaEnabled;
        if (d.autonomousMediaMonthlyCap != null) _autonomousMediaCap = d.autonomousMediaMonthlyCap;
        _applyAutonomousMediaUi();
    }
});

// A goal changed from the assistant's chat (goal card → chat-session.js → manage-goals.ts): reload the
// Results tab's goals if this page is that assistant's. Bound once at load on document.
document.addEventListener('assistant:goalsChanged', (e) => {
    const id = Number(e.detail?.assistantId);
    if (id && Number(_goalsAssistantId) === id) _fetchAndRenderGoals(id);
});

// The posting schedule changed from the chat (schedule card → update-assistant-context.ts). Put the
// new keys into the in-memory context the autosave spreads, then repaint the controls and the Autopilot
// card — otherwise the next autosave on this page would write the old schedule back.
document.addEventListener('assistant:scheduleChanged', (e) => {
    const id = Number(e.detail?.assistantId);
    const data = window._detailCurrentData;
    if (!id || Number(window._currentAssistantId) !== id || !data) return;
    data.context = { ...(data.context || {}), ...(e.detail?.set || {}) };
    if (data.context.posting_frequency) _setFrequencySelect(data.context.posting_frequency);
    _paintPostingSchedule(data.context, data);
    window._renderAutopilotCard?.(data);
});

// The "Use for this assistant" switches changed — from the chat's platforms card, or from the switch
// itself (integrations.js). Both save through update-assistant-context.ts, but this page's autosave
// spreads its OWN copy of the context and configuration back over the row, so without this the next
// autosave here would put the old switches back. integrations.js repaints the switches.
document.addEventListener('assistant:platformsChanged', (e) => {
    const id = Number(e.detail?.assistantId);
    const data = window._detailCurrentData;
    if (!id || Number(window._currentAssistantId) !== id || !data || !Array.isArray(e.detail?.linked_integrations)) return;
    const linked = e.detail.linked_integrations;
    data.context = { ...(data.context || {}), primary_platforms: e.detail.primary_platforms || [], linked_integrations: linked };
    const cfg = data.configuration || {};
    data.configuration = { ...cfg, appliedDefaults: { ...(cfg.appliedDefaults || {}), platforms: linked } };
});

// A rule changed from the assistant's chat (rule card → chat-session.js → content-rules.ts). Reload
// both lists that show rules if this page is that assistant's. Bound once at load on document.
document.addEventListener('assistant:rulesChanged', (e) => {
    const id = Number(e.detail?.assistantId);
    if (!id || Number(window._currentAssistantId) !== id) return;
    _fetchAndRenderAssistantRules(id);
    window._renderRunbookDirectives?.(id);
});

async function _setAutonomousMedia(patch) {
    const res = await fetch('/.netlify/functions/set-autonomous-media', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assistantId: _goalsAssistantId, ...patch }),
    });
    if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        const err = new Error(payload.error || res.statusText);
        err.status = res.status;
        err.payload = payload;
        throw err;
    }
    return res.json();
}

window._toggleAutonomousMedia = async function () {
    const next = !_autonomousMediaEnabled;
    try {
        const data = await _setAutonomousMedia({ enabled: next });
        _autonomousMediaEnabled = !!data.autonomousMediaEnabled;
        _autonomousMediaCap = data.autonomousMediaMonthlyCap ?? _autonomousMediaCap;
        _applyAutonomousMediaUi();
    } catch (e) { window.showToast?.('Could not update the setting: ' + e.message, { icon: '⚠️' }); }
};

// The cap only limits how much AI media this assistant makes on its own each month. There is no
// overage: generation simply stops when the plan's allowance runs out, so there is nothing to
// confirm. (It used to warn "extra usage will be charged" — nothing ever billed it.)
window._saveAutonomousMediaCap = async function () {
    const input = document.getElementById('autonomous-media-cap');
    const cap = parseInt(input?.value, 10);
    if (!Number.isFinite(cap) || cap < 0) { input.value = _autonomousMediaCap; return; }
    try {
        const data = await _setAutonomousMedia({ monthlyCap: cap });
        _autonomousMediaCap = data.autonomousMediaMonthlyCap ?? cap;
        _applyAutonomousMediaUi();
        // issue #67: confirm the save — the input already shows the value, so silence looks like a no-op.
        window.showToast?.('Monthly AI media cap updated.');
    } catch (e) { window.showToast?.('Could not update the cap: ' + e.message, { icon: '⚠️' }); input.value = _autonomousMediaCap; }
};

// ── Media Source Selection ──────────────────────────────────────────
// Coerce the stored value into a clean ordered list of valid sources (mirrors the server helper).
function _normalizeMediaSources(raw) {
    const valid = new Set(_ALL_MEDIA_SOURCES);
    const out = [];
    if (Array.isArray(raw)) {
        for (const v of raw) {
            const s = String(v || '').toLowerCase();
            if (valid.has(s) && !out.includes(s)) out.push(s);
        }
    }
    return out.length ? out : [..._ALL_MEDIA_SOURCES];
}

// Render the enabled sources (in priority order, with reorder arrows) followed by disabled ones.
function _applyMediaSourcesUi() {
    const list = document.getElementById('media-sources-list');
    if (!list) return;
    const enabled = _mediaSources;
    const disabled = _ALL_MEDIA_SOURCES.filter(s => !enabled.includes(s));

    const row = (src, on, idx) => {
        const meta = _MEDIA_SOURCE_META[src];
        const arrows = on ? `
            <div class="flex flex-col">
              <button type="button" aria-label="Move up" onclick="window._reorderMediaSource('${src}',-1)"
                class="px-1 text-gray-500 hover:text-gray-700 disabled:opacity-30 disabled:hover:text-gray-400 cursor-pointer leading-none" ${idx === 0 ? 'disabled' : ''}>&#9650;</button>
              <button type="button" aria-label="Move down" onclick="window._reorderMediaSource('${src}',1)"
                class="px-1 text-gray-500 hover:text-gray-700 disabled:opacity-30 disabled:hover:text-gray-400 cursor-pointer leading-none" ${idx === enabled.length - 1 ? 'disabled' : ''}>&#9660;</button>
            </div>` : '<div class="w-[18px]"></div>';
        const badge = on ? `<span class="text-xs font-bold text-gray-500 w-5 text-center">${idx + 1}</span>` : '<span class="w-5"></span>';
        return `
        <div class="flex items-center gap-3 border ${on ? 'border-gray-200 bg-white' : 'border-dashed border-gray-200 bg-gray-50'} rounded-xl px-4 py-3">
          ${badge}
          ${arrows}
          <div class="flex-1 min-w-0">
            <p class="text-sm font-bold ${on ? 'text-gray-900' : 'text-gray-500'} inline-flex items-center" data-explain="media-source-${src}">${meta.label}</p>
            <p class="text-xs text-gray-500">${meta.desc}</p>
          </div>
          <button type="button" role="switch" aria-checked="${on}" aria-label="${on ? 'Disable' : 'Enable'} ${meta.label}"
            onclick="window._toggleMediaSource('${src}')"
            class="relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${on ? 'bg-emerald-600' : 'bg-gray-300'}">
            <span class="${on ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out"></span>
          </button>
        </div>`;
    };

    list.innerHTML = enabled.map((s, i) => row(s, true, i)).join('') + disabled.map(s => row(s, false, -1)).join('');
    const warn = document.getElementById('media-sources-empty-warning');
    if (warn) warn.classList.toggle('hidden', enabled.length > 0);
}

async function _persistMediaSources(prev) {
    try {
        const data = await _setAutonomousMedia({ mediaSources: _mediaSources });
        _mediaSources = _normalizeMediaSources(data.mediaSources);
    } catch (e) {
        _mediaSources = prev;   // revert on failure
        window.showToast?.('Could not update media sources: ' + e.message, { icon: '⚠️' });
    }
    _applyMediaSourcesUi();
}

window._toggleMediaSource = function (src) {
    if (!_ALL_MEDIA_SOURCES.includes(src)) return;
    const prev = [..._mediaSources];
    if (_mediaSources.includes(src)) {
        _mediaSources = _mediaSources.filter(s => s !== src);   // disable
    } else {
        _mediaSources = [..._mediaSources, src];                // enable (lowest priority)
    }
    _applyMediaSourcesUi();   // optimistic
    _persistMediaSources(prev);
};

window._reorderMediaSource = function (src, delta) {
    const i = _mediaSources.indexOf(src);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= _mediaSources.length) return;
    const prev = [..._mediaSources];
    const next = [..._mediaSources];
    [next[i], next[j]] = [next[j], next[i]];
    _mediaSources = next;
    _applyMediaSourcesUi();   // optimistic
    _persistMediaSources(prev);
};

// AC3.1 — premium AI recommendations for an off-track goal.
window._getAiRecommendations = async function (goalId) {
    if (!_goalEntitlements.aiRecommendations) {
        // Names the plans the gate ACTUALLY opens on: GOAL_AI_TIERS.recommendations is
        // ['buster','employee','enterprise']; `saver` (The Workflow Saver, £29) is the entry tier
        // that is locked OUT. See the tier-keys-read-backwards warning in goal-metrics.ts.
        return _openUpgrade('AI Recommendations are available on The Busywork Buster plan and above.');
    }
    const box = document.getElementById('review-recommendations');
    if (box) { box.classList.remove('hidden'); box.innerHTML = '<p class="text-sm text-gray-500 mt-3">Analysing your goal…</p>'; }
    try {
        const res = await fetch(GOAL_AI_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'recommend', goalId }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) { if (box) box.classList.add('hidden'); return _openUpgrade('AI Recommendations require a higher plan.'); }
        if (!res.ok || !Array.isArray(data.recommendations)) {
            if (box) box.innerHTML = `<p class="text-sm text-red-500 mt-3">${_escapeHtml(data.error || 'Could not generate recommendations.')}</p>`;
            return;
        }
        // US-02 — the diagnosis is steered by the metric's funnel stage; label it so the user sees why.
        const funnelTag = data.funnelStage
            ? `<span class="text-[10px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-100 px-1.5 py-0.5 rounded">${_escapeHtml(data.funnelStage)}</span>`
            : '';
        const assistantName = document.getElementById('detail-name-input')?.value?.trim() || 'Your assistant';
        if (box) box.innerHTML = `<div class="mt-3 space-y-3">
            <div class="flex items-center gap-2 flex-wrap">
                <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">${_escapeHtml(assistantName)}'s Recommendations</p>
                ${funnelTag}
            </div>
            <p class="text-xs text-gray-500">Select the recommendations you'd like to progress, then click <strong>Progress Selected</strong>.</p>
            <div class="space-y-2" id="recs-list">
                ${data.recommendations.map((r, i) => `<label class="flex items-start gap-3 text-sm text-gray-700 bg-emerald-50/60 border border-emerald-100 rounded-lg px-3 py-2.5 cursor-pointer hover:bg-emerald-50 transition has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50">
                    <input type="checkbox" data-rec-idx="${i}" class="rec-checkbox mt-0.5 accent-emerald-600 shrink-0 w-4 h-4 cursor-pointer">
                    <span>${_escapeHtml(r)}</span>
                </label>`).join('')}
            </div>
            <div class="flex items-center gap-2 flex-wrap pt-1">
                <button type="button" onclick="window._progressSelectedRecs()" class="btn-primary px-4 py-2 text-xs font-bold rounded-lg shadow transition cursor-pointer">Progress Selected</button>
                <button type="button" onclick="window._getAiRecommendations(${goalId})" class="btn-destructive px-4 py-2 border text-xs font-bold rounded-lg transition cursor-pointer">Reject &amp; Ask for More</button>
            </div>
        </div>`;
    } catch {
        if (box) box.innerHTML = '<p class="text-sm text-red-500 mt-3">Could not generate recommendations.</p>';
    }
};

// Progress selected recommendations — opens a checklist confirmation.
window._progressSelectedRecs = async function () {
    const checked = [...document.querySelectorAll('.rec-checkbox:checked')];
    if (!checked.length) {
        window.showToast?.('Please select at least one recommendation to progress.', { icon: '⚠️' });
        return;
    }
    // The recommendations are model-written text read back out of the DOM, so they are escaped
    // into the dialog rather than trusted as markup.
    const items = checked.map(cb => cb.closest('label')?.querySelector('span')?.textContent?.trim()).filter(Boolean);
    const list = items
        .map(t => `<span style="display:block;margin-top:.35rem;padding-left:.85rem;text-indent:-.85rem;">• ${window.escapeHtml(t)}</span>`)
        .join('');
    if (await window.confirmModal(`${list}<br><br>This will add them to your action plan.`, {
        title: `Progress ${items.length} recommendation${items.length > 1 ? 's' : ''}?`,
        confirmLabel: 'Yes, add them',
        cancelLabel: 'Not yet',
        confirmColor: '#059669',
    })) {
        const box = document.getElementById('review-recommendations');
        if (box) {
            box.innerHTML += `<div class="mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-medium">
                ✓ ${items.length} recommendation${items.length > 1 ? 's' : ''} added to your action plan.
            </div>`;
            box.querySelectorAll('.rec-checkbox').forEach(cb => { cb.disabled = true; });
            box.querySelectorAll('button').forEach(btn => { btn.disabled = true; btn.classList.add('opacity-50'); });
        }
    }
};

// AC3.2 — goal-aware field rewrite (magic wand).
window._magicWand = async function (field, inputId, btn) {
    if (!_goalEntitlements.magicWand) {
        // Names the plans the gate ACTUALLY opens on: GOAL_AI_TIERS.magicWand is
        // ['buster','employee','enterprise']; `saver` (The Workflow Saver, £29) is the entry tier
        // that is locked OUT. See the tier-keys-read-backwards warning in goal-metrics.ts.
        return _openUpgrade('The AI Magic Wand is available on The Busywork Buster plan and above.');
    }
    const input = document.getElementById(inputId);
    if (!input) return;
    const wandImg = btn ? btn.querySelector('img') : null;
    if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }
    wandImg?.classList.add('is-casting');   // visible "something's happening" feedback
    try {
        const res = await fetch(GOAL_AI_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'rewrite', assistantId: _goalsAssistantId, field, text: input.value }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) return _openUpgrade('The AI Magic Wand requires a higher plan.');
        if (!res.ok || !data.suggestion) { window.showToast?.(data.error || 'Could not generate a suggestion.', { icon: '⚠️' }); return; }
        _showWandSuggestion(field, inputId, data.suggestion);
    } catch {
        window.showToast?.('Could not generate a suggestion.', { icon: '⚠️' });
    } finally {
        if (btn) { btn.disabled = false; btn.style.opacity = ''; }
        wandImg?.classList.remove('is-casting');
    }
};

/**
 * "Ask <name> to suggest" beside the goal builder's "Why does this matter?".
 *
 * Unlike the Magic Wand this writes STRAIGHT into the textarea rather than opening a review modal.
 * The field is empty in the case that matters, so there is nothing to diff against — and a modal
 * over a form the user is still filling in puts a decision between them and a box they were about
 * to type in anyway. It is their draft to edit, and Cancel on the builder still discards it.
 *
 * The goal is not saved yet, so the half-built form is what gets sent (goal-ai action=rationale
 * takes the fields, never a goalId).
 */
window._suggestGoalRationale = async function (btn) {
    if (!_goalEntitlements.magicWand) {
        // ⚠️ Names the plans the gate ACTUALLY opens on: GOAL_AI_TIERS.magicWand is
        // ['buster','employee','enterprise'], and `saver` (The Workflow Saver, £29) is the entry
        // tier that is locked OUT. See the tier-keys-read-backwards warning in goal-metrics.ts.
        return _openUpgrade('Asking your assistant to draft this is available on The Busywork Buster plan and above.');
    }
    const box = document.getElementById('goal-rationale');
    if (!box || !_goalsAssistantId) return;

    // Never silently paste over something the user wrote. Their own words are the better brief.
    if (box.value.trim() && !(await window.confirmModal('', { title: 'Replace what you have written here with a fresh suggestion?', confirmLabel: 'Replace it', cancelLabel: 'Keep mine', tone: 'primary' }))) return;

    const label = btn ? btn.innerHTML : null;
    if (btn) { btn.disabled = true; btn.textContent = 'Thinking…'; }
    try {
        const res = await fetch(GOAL_AI_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'rationale',
                assistantId: _goalsAssistantId,
                title: document.getElementById('goal-title')?.value || '',
                objective: document.getElementById('goal-objective')?.value || '',
                metricKey: document.getElementById('goal-metric')?.value || '',
                targetValue: document.getElementById('goal-target')?.value || '',
                targetDate: document.getElementById('goal-date')?.value || '',
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) return _openUpgrade('Asking your assistant to draft this requires a higher plan.');
        if (!res.ok || !data.suggestion) {
            window.showToast?.(data.error || 'Could not draft this. Please try again.', { icon: '⚠️' });
            return;
        }
        box.value = data.suggestion;
        // Mirrors the Magic Wand's apply path — anything watching the field (autosave, counters)
        // has to see the change, and assigning .value fires no event of its own.
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.focus();
    } catch {
        window.showToast?.('Could not draft this. Please try again.', { icon: '⚠️' });
    } finally {
        if (btn) { btn.disabled = false; if (label !== null) btn.innerHTML = label; }
    }
};

function _showWandSuggestion(field, inputId, suggestion) {
    const lbl = document.getElementById('wand-field-label');
    const sug = document.getElementById('wand-suggestion');
    const accept = document.getElementById('wand-accept');
    if (lbl) lbl.textContent = _WAND_FIELD_LABELS[field] || field;
    if (sug) sug.textContent = suggestion;
    if (accept) accept.onclick = () => {            // AC3.2.3 — one-click apply (then autosave)
        const input = document.getElementById(inputId);
        if (input) { input.value = suggestion; input.dispatchEvent(new Event('input', { bubbles: true })); }
        document.getElementById('modal-wand')?.classList.add('hidden');
    };
    document.getElementById('modal-wand')?.classList.remove('hidden');
}

// ── US-03 One-Click Fix — diagnosis + side-by-side strategy diff + apply-all ──
// Strategy field (onboardingContext key) → the Guardrails-tab input that holds it. Applying a fix
// just writes these inputs and lets the detail page's debounced autosave persist them (the same
// path the Magic Wand uses), so all changed fields save together in one round-trip (AC3.4).
const _STRATEGY_FIELD_INPUTS = { tone_of_voice: 'edit_tone', target_audience: 'edit_audience', content_pillars: 'edit_pillars' };

window._openStrategyFix = async function (goalId) {
    if (!_goalEntitlements.aiRecommendations) {
        // Gated on aiRecommendations: GOAL_AI_TIERS.recommendations is ['buster','employee',
        // 'enterprise']; `saver` (The Workflow Saver, £29) is the entry tier that is locked OUT.
        // See the tier-keys-read-backwards warning in goal-metrics.ts.
        return _openUpgrade('One-Click Fix is available on The Busywork Buster plan and above.');
    }
    const modal = document.getElementById('modal-strategy-fix');
    const body = document.getElementById('strategy-fix-body');
    const footer = document.getElementById('strategy-fix-footer');
    if (!modal || !body) return;
    footer?.classList.add('hidden');
    body.innerHTML = '<div class="flex items-center justify-center py-10 text-sm text-gray-500">Analysing your strategy…</div>';
    modal.classList.remove('hidden');

    try {
        const res = await fetch(GOAL_AI_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'strategy', goalId }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 402) { modal.classList.add('hidden'); return _openUpgrade('One-Click Fix requires a higher plan.'); }
        if (!res.ok) {
            body.innerHTML = `<p class="text-sm text-red-500 py-6 text-center">${_escapeHtml(data.error || 'Could not generate a strategy fix.')}</p>`;
            return;
        }
        _renderStrategyFix(data);
    } catch {
        body.innerHTML = '<p class="text-sm text-red-500 py-6 text-center">Could not generate a strategy fix.</p>';
    }
};

function _renderStrategyFix(data) {
    const body = document.getElementById('strategy-fix-body');
    const footer = document.getElementById('strategy-fix-footer');
    const accept = document.getElementById('strategy-fix-accept');
    const changes = Array.isArray(data.changes) ? data.changes : [];

    // AC3.2 — plain-text diagnosis of why the goal is failing.
    const funnelTag = data.funnelStage
        ? `<span class="text-[10px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-100 px-1.5 py-0.5 rounded">${_escapeHtml(data.funnelStage)}</span>`
        : '';
    const diagnosis = data.diagnosis
        ? `<div class="space-y-2">
              <div class="flex items-center gap-2 flex-wrap">
                <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">Diagnosis</p>${funnelTag}
              </div>
              <p class="text-sm text-gray-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2.5">${_escapeHtml(data.diagnosis)}</p>
           </div>`
        : '';

    if (!changes.length) {
        // Diagnosis only — nothing to apply. Offer manual editing instead.
        if (body) body.innerHTML = `${diagnosis || '<p class="text-sm text-gray-600">No strategy changes are recommended right now.</p>'}
            <p class="text-sm text-gray-500">Your current strategy already looks well-aligned to this goal — no automatic changes are recommended.</p>`;
        footer?.classList.remove('hidden');
        if (accept) { accept.textContent = 'Edit Assistant Brief'; accept.onclick = () => { document.getElementById('modal-strategy-fix')?.classList.add('hidden'); window._editBriefFromReview(); }; }
        return;
    }

    // AC3.3 — Git-style side-by-side Current vs AI-Suggested diff for each changed field.
    const diffRows = changes.map(c => `
        <div class="border border-gray-200 rounded-xl overflow-hidden">
            <div class="px-3 py-2 bg-gray-50 border-b border-gray-200"><p class="text-xs font-bold text-gray-700">${_escapeHtml(c.label)}</p></div>
            <div class="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-gray-200">
                <div class="p-3 bg-red-50/40">
                    <p class="text-[10px] font-bold uppercase tracking-wide text-red-400 mb-1">− Current</p>
                    <p class="text-sm text-gray-600 whitespace-pre-wrap">${c.current ? _escapeHtml(c.current) : '<span class="italic text-gray-500">(empty)</span>'}</p>
                </div>
                <div class="p-3 bg-emerald-50/50">
                    <p class="text-[10px] font-bold uppercase tracking-wide text-emerald-600 mb-1">+ AI-Suggested</p>
                    <p class="text-sm text-gray-800 whitespace-pre-wrap">${_escapeHtml(c.suggested)}</p>
                </div>
            </div>
        </div>`).join('');

    if (body) body.innerHTML = `${diagnosis}
        <div class="space-y-3">
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">Suggested strategy changes</p>
            ${diffRows}
        </div>`;
    footer?.classList.remove('hidden');
    if (accept) { accept.textContent = 'Accept & Update Strategy'; accept.onclick = () => _applyStrategyFix(changes); }
}

// AC3.4 — apply every suggested field at once. Writes the Guardrails inputs and fires the input
// event so the detail page's debounced autosave persists the whole brief in one save.
function _applyStrategyFix(changes) {
    let applied = 0;
    changes.forEach(c => {
        const inputId = _STRATEGY_FIELD_INPUTS[c.field];
        const input = inputId && document.getElementById(inputId);
        if (input) {
            input.value = c.suggested;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            if (window.cachedContext) window.cachedContext[c.field] = c.suggested;
            applied++;
        }
    });
    const modal = document.getElementById('modal-strategy-fix');
    if (!applied) {
        // Detail inputs weren't on the page — fall back to opening the brief for manual editing.
        modal?.classList.add('hidden');
        window._editBriefFromReview();
        return;
    }
    // Confirm in-place, then close both the fix modal and Review Progress.
    const body = document.getElementById('strategy-fix-body');
    const footer = document.getElementById('strategy-fix-footer');
    if (body) body.innerHTML = `<div class="flex flex-col items-center justify-center py-10 text-center gap-2">
        <div class="w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 text-2xl">✓</div>
        <p class="text-sm font-bold text-gray-800">Strategy updated</p>
        <p class="text-xs text-gray-500">${applied} field${applied === 1 ? '' : 's'} updated and saving automatically.</p>
    </div>`;
    footer?.classList.add('hidden');
    setTimeout(() => {
        modal?.classList.add('hidden');
        document.getElementById('modal-review-progress')?.classList.add('hidden');
    }, 1600);
}

// AC3.3.1 — toggle Autonomous Goal Seeking (every plan; needs an active plan).
window._toggleAutonomousGoals = async function () {
    if (!_goalEntitlements.autonomous && !_autonomousGoalSeeking) {
        // GOAL_AI_TIERS.autonomous covers every plan (owner decision 2026-11-29), so this only
        // shows for a workspace with no active plan.
        return _openUpgrade('Autonomous Goal Seeking is part of every plan. Choose a plan to switch it on.');
    }
    const next = !_autonomousGoalSeeking;
    try {
        const res = await fetch(GOALS_API, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assistantId: _goalsAssistantId, autonomousGoalSeeking: next }),
        });
        if (res.ok) { _autonomousGoalSeeking = next; _applyGoalEntitlementsUi(); }
        else if (res.status === 402) _openUpgrade('Autonomous Goal Seeking is part of every plan. Choose a plan to switch it on.');
    } catch { /* no-op */ }
};

// ── Safe Content Benchmark modal + safety feedback (moved from instructions page) ──
window._openSafetyBenchmark = function () {
    document.getElementById('modal-safety-benchmark')?.classList.remove('hidden');
};

window._openSafetyFeedback = function () {
    const s = document.getElementById('safety-suggestion'); if (s) s.value = '';
    const c = document.getElementById('safety-context'); if (c) c.value = '';
    document.getElementById('safety-feedback-error')?.classList.add('hidden');
    document.getElementById('safety-feedback-success')?.classList.add('hidden');
    const btn = document.getElementById('btn-safety-submit');
    if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg> Submit Suggestion'; }
    document.getElementById('modal-safety-feedback')?.classList.remove('hidden');
};

window._submitSafetyFeedback = async function () {
    const suggestion = (document.getElementById('safety-suggestion')?.value || '').trim();
    const context = (document.getElementById('safety-context')?.value || '').trim();
    const errorEl = document.getElementById('safety-feedback-error');
    const successEl = document.getElementById('safety-feedback-success');
    const btn = document.getElementById('btn-safety-submit');
    errorEl?.classList.add('hidden');
    successEl?.classList.add('hidden');
    if (!suggestion) { if (errorEl) { errorEl.textContent = 'Please describe your suggested safety rule.'; errorEl.classList.remove('hidden'); } return; }
    if (btn) { btn.disabled = true; btn.innerHTML = '<svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" class="opacity-25"/><path fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" class="opacity-75"/></svg> Sending…'; }
    try {
        const res = await fetch('/.netlify/functions/safety-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suggestion, context }) });
        if (res.ok) {
            successEl?.classList.remove('hidden');
            if (btn) btn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg> Sent!';
            setTimeout(() => document.getElementById('modal-safety-feedback')?.classList.add('hidden'), 2200);
        } else {
            const data = await res.json().catch(() => ({}));
            if (errorEl) { errorEl.textContent = data.error || 'Submission failed. Please try again.'; errorEl.classList.remove('hidden'); }
            if (btn) { btn.disabled = false; btn.innerHTML = 'Submit Suggestion'; }
        }
    } catch {
        if (errorEl) { errorEl.textContent = 'Network error. Please check your connection and try again.'; errorEl.classList.remove('hidden'); }
        if (btn) { btn.disabled = false; btn.innerHTML = 'Submit Suggestion'; }
    }
};

// ==========================================
// 6. INTEGRATIONS — merged into Connections tab (integrations.js initAssistantConnections)

// ── Autonomous Posting Fallback toggle (US5) ─────────────────────
function _hydrateAutonomousToggle(data) {
    // Default ON when unset: the backend gap-fill treats a missing flag as "fallback enabled"
    // (assistant keeps drafting with AI/stock media), so the switch must reflect that same default.
    const isOn = data.configuration?.appliedDefaults?.autonomousFallback !== false;
    _applyAutonomousToggleState(isOn);
}

function _applyAutonomousToggleState(isOn) {
    const btn = document.getElementById('toggle-autonomous');
    const dot = document.getElementById('toggle-autonomous-dot');
    const onMsg = document.getElementById('autonomous-on-msg');
    const offMsg = document.getElementById('autonomous-off-msg');
    if (!btn) return;

    btn.setAttribute('aria-checked', isOn ? 'true' : 'false');
    btn.className = `relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none mt-1 ${isOn ? 'bg-emerald-500' : 'bg-gray-300'}`;
    if (dot) dot.className = `${isOn ? 'translate-x-5' : 'translate-x-0'} pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out`;
    if (onMsg) onMsg.classList.toggle('hidden', !isOn);
    if (offMsg) offMsg.classList.toggle('hidden', isOn);
}

window._toggleAutonomous = async function () {
    const btn = document.getElementById('toggle-autonomous');
    if (!btn) return;
    const currentlyOn = btn.getAttribute('aria-checked') === 'true';
    const newVal = !currentlyOn;
    _applyAutonomousToggleState(newVal);

    // Persist via update-assistant-context — get assistantId from URL/param
    const assistantId = window._currentAssistantId;
    if (!assistantId) return;

    try {
        await fetch('/.netlify/functions/update-assistant-context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                assistantId,
                appliedDefaults: { autonomousFallback: newVal },
            }),
        });
    } catch (e) {
        console.warn('Could not save autonomous toggle:', e);
        // Revert on failure
        _applyAutonomousToggleState(currentlyOn);
    }
};

// ── Creative Brief ▸ Sales Context ▸ Products & Services ─────────────────────────────────────────
// Products and prices are kept in ONE place: Business Information ▸ Products & Services, which every
// assistant reads (src/utils/org-products.ts). This box SHOWS that list and links to it. It used to
// be its own free-text field (service_offerings) that drifted from the real list (a stale £99 beside
// £69, 2026-10-20). Old notes stay visible until moved across — split into rows the owner checks
// (org-products.ts split_notes → offerings-import.ts), each saved as a normal product — or deleted.
// Assistants read them only while the catalogue is empty.
const _OFFER_API = '/.netlify/functions/org-products';
const _offEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let _offeringsNotes = '';

async function _renderOfferingsBox(ctx) {
    const list = document.getElementById('edit-offerings-list');
    if (!list) return;
    _offeringsNotes = String((ctx && ctx.service_offerings) || '').trim();
    let active = [];
    try {
        const res = await fetch(_OFFER_API);
        active = res.ok ? ((await res.json()).products || []).filter((p) => p.status === 'active') : [];
    } catch { /* shown as empty */ }
    list.innerHTML = active.length
        ? active.slice(0, 12).map((p) => `<li>${_offEsc(p.name)}${p.price ? ` <span class="text-gray-500">— ${_offEsc(p.price)}</span>` : ''}</li>`).join('')
            + (active.length > 12 ? `<li class="text-gray-500">and ${active.length - 12} more</li>` : '')
        : '<li class="text-gray-500">Nothing listed yet. Add what you sell there and every assistant uses it.</li>';
    const legacy = document.getElementById('edit-offerings-legacy');
    legacy.classList.toggle('hidden', !_offeringsNotes);
    document.getElementById('edit-offerings-legacy-text').textContent = _offeringsNotes;
    document.getElementById('edit-offerings-legacy-why').textContent = active.length
        ? 'Your assistants no longer use these — Products & Services has your list. Move anything missing across, then delete them.'
        : 'Your assistants use these only until Products & Services has something in it. Move them across so prices live in one place.';
    document.getElementById('edit-offerings-import').classList.add('hidden');
}

function _offeringsGoToCatalogue() {
    window._bizinfoInitialTab = 'products';
    if (typeof window.loadView === 'function') window.loadView('assets');
}

async function _offeringsPreviewImport() {
    const host = document.getElementById('edit-offerings-import');
    host.classList.remove('hidden');
    host.innerHTML = '<p class="text-xs text-gray-500">Reading your notes…</p>';
    let items = [];
    try {
        const res = await fetch(_OFFER_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'split_notes', text: _offeringsNotes }) });
        items = res.ok ? ((await res.json()).items || []) : [];
    } catch { /* falls through to the empty message */ }
    if (!items.length) { host.innerHTML = '<p class="text-xs text-red-600">Nothing to move could be read from these notes. Add them in Products & Services instead.</p>'; return; }
    host.innerHTML = `
      <p class="text-xs font-semibold text-gray-700">Check each one — untick anything you don't sell any more.</p>
      <div class="space-y-2 mt-2">${items.map((it, i) => `
        <div class="flex flex-wrap items-center gap-2 bg-white border border-amber-100 rounded-lg p-2" data-off-row="${i}">
          <input type="checkbox" data-off-keep checked aria-label="Add this one">
          <input type="text" data-off-name maxlength="120" value="${_offEsc(it.name)}" aria-label="Name" class="flex-1 min-w-[10rem] px-2 py-1 rounded border border-gray-300 text-sm">
          <input type="text" data-off-price maxlength="120" value="${_offEsc(it.price)}" placeholder="Price (optional)" aria-label="Price" class="w-36 px-2 py-1 rounded border border-gray-300 text-sm">
          <select data-off-kind aria-label="Product or service" class="px-2 py-1 rounded border border-gray-300 text-sm bg-white">
            <option value="product" ${it.kind !== 'service' ? 'selected' : ''}>Product</option>
            <option value="service" ${it.kind === 'service' ? 'selected' : ''}>Service</option>
          </select>
        </div>`).join('')}</div>
      <div class="flex flex-wrap gap-2 mt-2">
        <button type="button" id="edit-offerings-import-go" class="btn-primary px-3 py-1.5 text-sm font-bold rounded-md">Add to Products &amp; Services</button>
        <button type="button" id="edit-offerings-import-cancel" class="btn-secondary px-3 py-1.5 text-sm font-bold rounded-md border">Cancel</button>
      </div>
      <p id="edit-offerings-import-status" class="text-xs mt-1.5"></p>`;
}

async function _offeringsRunImport(btn) {
    const rows = [...document.querySelectorAll('#edit-offerings-import [data-off-row]')]
        .filter((r) => r.querySelector('[data-off-keep]').checked)
        .map((r) => ({ name: r.querySelector('[data-off-name]').value.trim(), price: r.querySelector('[data-off-price]').value.trim(), kind: r.querySelector('[data-off-kind]').value }))
        .filter((r) => r.name);
    const status = document.getElementById('edit-offerings-import-status');
    btn.disabled = true;
    let added = 0;
    for (const r of rows) {
        try {
            const res = await fetch(_OFFER_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not be added.');
            added++;
        } catch (err) {
            // Stop at the first refusal: what was added stays, the notes stay, and the reason shows.
            status.className = 'text-xs mt-1.5 text-red-600';
            status.textContent = `${added} added. "${r.name}" couldn't be: ${err.message} Your notes are kept.`;
            btn.disabled = false;
            return;
        }
    }
    // Everything ticked is in the catalogue — the notes have done their job.
    await window._detailClearOfferingNotes?.();
    window.showToast?.(`${added} added to Products & Services`, { icon: '✓' });
}

document.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'edit-offerings-open') return _offeringsGoToCatalogue();
    if (t.id === 'edit-offerings-move') return _offeringsPreviewImport();
    if (t.id === 'edit-offerings-import-cancel') { document.getElementById('edit-offerings-import').classList.add('hidden'); return; }
    if (t.id === 'edit-offerings-import-go') return _offeringsRunImport(t);
    if (t.id === 'edit-offerings-clear') {
        const ok = await window.confirmModal?.('Your assistants stop using these notes. Anything not in Products &amp; Services is gone from their view.', { title: 'Delete these notes?', confirmLabel: 'Delete', cancelLabel: 'Keep' });
        if (ok) await window._detailClearOfferingNotes?.();
    }
});
