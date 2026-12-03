// my-content.js — My Content Media Hub controller
// Wrapped in IIFE to avoid global scope collisions with other view controllers.
(function () {

// ── Section config ────────────────────────────────────────────────
const SECTIONS = [
    {
        key: 'pending',
        label: 'Pending',
        icon: `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>`,
        badge: 'bg-amber-100 text-amber-700 border-amber-200',
        dot: 'bg-amber-400',
        defaultExpanded: true,
        emptyMessage: 'No pending content. Upload images, videos, or links to get started.',
    },
    {
        key: 'scheduled',
        label: 'Scheduled',
        icon: `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>`,
        badge: 'bg-blue-100 text-blue-700 border-blue-200',
        dot: 'bg-blue-500',
        defaultExpanded: true,
        emptyMessage: 'No content is currently scheduled. Assets move here when an assistant queues them for a post.',
    },
    {
        key: 'posted',
        label: 'Posted',
        icon: `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>`,
        badge: 'bg-emerald-100 text-emerald-700 border-emerald-200',
        dot: 'bg-emerald-500',
        defaultExpanded: false,
        emptyMessage: 'No published content yet.',
    },
    {
        key: 'rejected',
        label: 'Rejected',
        icon: `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>`,
        badge: 'bg-red-100 text-red-700 border-red-200',
        dot: 'bg-red-500',
        defaultExpanded: false,
        emptyMessage: 'No rejected content.',
    },
];

// ── Facets: what an asset IS, and where it came from ──────────────
// Two questions the library can be sliced by, each with ONE definition used by the filter, the
// grouping and the badge alike. Written as key→label maps because every consumer needs both: the
// dropdown needs the label, the group header needs the label, and the filter compares the key.
//
// Media type is not simply assetType. A branded card is stored as an image with provider
// 'brand_card' — but nobody looking for "the cards I made" thinks of it as an image, so it gets its
// own type. 'audio' is shown as "Sound", which is what the rest of the app calls it.
const MEDIA_TYPES = {
    image: 'Image',
    video: 'Video',
    card:  'Branded card',
    // A printed flyer is stored as a PDF document, but nobody looks for "my flyers" under Document.
    flyer: 'Flyer',
    audio: 'Sound',
    document: 'Document',
    link:  'Link',
};

// Where it came from. Mirrors _sourceInfo exactly — see _sourceKey, which both are built on, so a
// badge reading "Created by Ava" is always reachable by filtering on Generated.
const MEDIA_SOURCES = {
    upload:    'Your upload',
    generated: 'Created by your assistant',
    sourced:   'Sourced by your assistant',
    canva:     'From Canva',
};

// The assistant whose detail page this library is embedded in (assistant-my-content.js passes
// it to initMyContent). Names media the server couldn't attribute to a post; '' on the
// standalone org-wide route, where no single assistant owns the library.
let _hostAssistantName = '';

/** Which of MEDIA_TYPES this asset is. */
function _mediaTypeKey(asset) {
    if (asset.provider === 'brand_card') return 'card';
    if (asset.provider === 'flyer') return 'flyer';
    const t = asset.assetType;
    return Object.prototype.hasOwnProperty.call(MEDIA_TYPES, t) ? t : 'link';
}

/**
 * Which of MEDIA_SOURCES this asset is.
 *
 * A branded card counts as GENERATED, not sourced. It is rendered deterministically for this
 * business rather than found somewhere — and it used to fall through to the generic "provider is
 * set" branch and label itself "Sourced by Assistant", which was wrong before the filter existed
 * and would now also hide cards from the Generated filter.
 */
function _sourceKey(asset) {
    if (asset.provider === 'canva') return 'canva';
    // 'video_producer' = a finished Video Producer video: made, not found — it read "Sourced" before.
    if (asset.provider === 'fal' || asset.provider === 'remotion' || asset.provider === 'brand_card' || asset.provider === 'flyer' || asset.provider === 'design' || asset.provider === 'video_producer') return 'generated';
    if (asset.provider) return 'sourced';
    return 'upload';
}

// ── State ─────────────────────────────────────────────────────────
let _assets = { pending: [], scheduled: [], posted: [], rejected: [] };
// Filters and grouping. 'all' means no filtering; grouping defaults to the status pipeline this
// page has always shown, so nothing moves for someone who never touches the controls.
let _filterSource = 'all';
let _filterType = 'all';
let _groupBy = 'status';
// "Due to be deleted" view: only files with a deletion date — where the deletion notice lands
// (loadView('my-content', { expiring: true })), with Keep all.
let _onlyExpiring = false;
// The workspace's storage against its plan ({ usedBytes, limitBytes|null }), from content-assets GET.
let _storage = null;
// Which sections the user has opened or closed, by group key. Kept because filtering re-renders,
// and re-applying defaultExpanded every time would slam a section shut mid-use.
let _sectionOpen = {};
let _pendingFiles = [];      // queued uploads: { id, file, url, status, pct, error }
let _pendingSeq = 0;         // stable per-entry id, so removing one doesn't reshuffle DOM ids
let _uploadingBatch = false; // true while the queue is being uploaded (locks removal)
let _activeTab = 'file';
let _assetToDelete = null;
let _assetToDetach = null;
let _orgId = null;
let _pollTimer = null;         // auto-refresh timer for pending-asset transitions
let _scanningAssetId = null;   // ID of asset currently being scanned (shown with indicator)
let _deepLinkAssetId = null;   // one-shot: asset to scroll-to/highlight/open after first render

// ── Init ──────────────────────────────────────────────────────────
window.initMyContent = async function (param) {
    document.getElementById('btn-open-upload')?.addEventListener('click', _openUploadModal);
    document.getElementById('btn-confirm-delete')?.addEventListener('click', _doDelete);
    document.getElementById('btn-confirm-detach')?.addEventListener('click', _doDetach);
    // Deep-link target (e.g. from a "Your AI video is ready" notification carrying
    // metadata.assetId). Accepts { assetId } or a raw id. Focused after the first render.
    _deepLinkAssetId = param && typeof param === 'object' ? param.assetId : param;
    _hostAssistantName = param && typeof param === 'object' && typeof param.assistantName === 'string'
        ? param.assistantName.trim() : '';
    // An assistant page's tab can open on one media type (the Video Producer's on Videos).
    if (param && typeof param === 'object' && Object.prototype.hasOwnProperty.call(MEDIA_TYPES, param.type)) _filterType = param.type;
    _onlyExpiring = !!(param && typeof param === 'object' && param.expiring);
    await _loadAssets();
    _startPollingIfNeeded();
    _mcRefreshHeaderCredits();
};

// Single task allowance (docs/task-metering.md): get-ai-credit-balance answers in TASKS
// (`unit: 'tasks'`, costs are task weights). Remembered from every balance read so the labels match.
let _mcUnit = 'credits';
let _mcVideoCost = 5;
function _mcRemember(d) {
    if (!d) return;
    _mcUnit = d.unit === 'tasks' ? 'tasks' : 'credits';
    if (typeof d.videoCost === 'number') _mcVideoCost = d.videoCost;
    _mcApplyUnitLabels(d);
}
function _mcAmount(n) {
    const word = _mcUnit === 'tasks' ? 'task' : 'credit';
    return `${n} ${word}${n === 1 ? '' : 's'}${_mcUnit === 'tasks' ? ' left' : ''}`;
}
function _mcApplyUnitLabels(d) {
    if (_mcUnit !== 'tasks') return;
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('mc-credit-unit', 'tasks left');
    set('ai-cost-label', `${d.imageCost ?? 1} task`);
    set('vid-cost-label', `${d.videoCost ?? 20} tasks`);
    set('vid-insufficient-unit', 'tasks left this month');
    const info = document.getElementById('mc-credit-info');
    if (info) {
        const t = 'Your monthly tasks cover all finished work. A set of AI images uses 1, an AI video 20 — uploads, stock and brand cards are free.';
        info.title = t; info.setAttribute('aria-label', t);
    }
    const pill = document.getElementById('mc-credit-pill');
    if (pill) pill.title = 'Tasks left this month';
}

// Show the persistent AI-credit balance pill in the page header.
async function _mcRefreshHeaderCredits() {
    const pill = document.getElementById('mc-credit-pill');
    const count = document.getElementById('mc-credit-count');
    if (!pill || !count) return;
    try {
        const res = await fetch('/.netlify/functions/get-ai-credit-balance');
        if (!res.ok) return;
        const d = await res.json();
        _mcRemember(d);
        const { balance } = d;
        count.textContent = balance;
        pill.classList.remove('hidden');
        pill.classList.add('flex');
    } catch { /* leave hidden */ }
}

// ── Load & render ─────────────────────────────────────────────────
async function _loadAssets() {
    try {
        const res = await fetch('/.netlify/functions/content-assets');
        if (!res.ok) throw new Error('fetch failed');
        const data = await res.json();
        _assets = { pending: [], scheduled: [], posted: [], rejected: [], ...data.assets };
        _storage = data.storage || null;
        // Try to capture orgId from first asset
        for (const bucket of Object.values(data.assets)) {
            if (Array.isArray(bucket) && bucket.length > 0) {
                _orgId = bucket[0].organisationId;
                break;
            }
        }
    } catch (e) {
        console.warn('Could not load assets:', e);
    }
    _renderSections();
    _startPollingIfNeeded();
}

/**
 * A thumbnail-sized URL for the 56px tile. Pexels hotlinks are stored at 940×650 (~60 KB each), so a
 * library of stock photos downloaded tens of MB to draw postage stamps; the Pexels CDN resizes on
 * request, so ask it for a 2× crop. Every other URL is returned untouched — R2 has no resizer, and
 * the lightbox (_mcViewAsset) still opens the full-size storageUrl.
 */
function _mcThumbUrl(url) {
    try {
        const u = new URL(url);
        if (u.hostname !== 'images.pexels.com') return url;
        u.searchParams.set('w', '112');
        u.searchParams.set('h', '112');
        u.searchParams.set('fit', 'crop');
        return u.toString();
    } catch { return url; }
}

// ── Smart polling ─────────────────────────────────────────────────
// While there are recently-uploaded pending assets, poll every 12s so the UI
// picks up any status transitions (pending → scheduled, scheduled → posted, etc.)
// driven by the calendar/assistant layer without requiring a manual refresh.
function _startPollingIfNeeded() {
    clearTimeout(_pollTimer);
    const recentPending = (_assets.pending || []).filter(a => {
        const age = Date.now() - new Date(a.createdAt).getTime();
        return age < 10 * 60 * 1000; // younger than 10 minutes
    });
    const scheduledCount = (_assets.scheduled || []).length;
    // Poll while there are young pending assets or any scheduled ones (could publish soon)
    if (recentPending.length > 0 || scheduledCount > 0) {
        _pollTimer = setTimeout(async () => {
            // The workspace swaps views without unloading this script, so the timer outlived the
            // page: leaving My Content kept re-reading the whole library (~1 MB, ~1.7 s) every 12 s
            // on every other view, for as long as anything was scheduled. Stop once the view is gone;
            // initMyContent starts it again on the next visit.
            if (!document.getElementById('content-sections')) return;
            await _loadAssets();
        }, 12_000);
    }
}

// ── Filtering & grouping ──────────────────────────────────────────
/** Every asset, regardless of which status bucket the server put it in. */
function _allAssets() {
    return SECTIONS.flatMap(sec => _assets[sec.key] || []);
}

/** True when this asset survives the current Source and Type filters. */
function _passesFilters(a) {
    if (_onlyExpiring && !a.libraryExpiresAt) return false;
    if (_filterSource !== 'all' && _sourceKey(a) !== _filterSource) return false;
    if (_filterType !== 'all' && _mediaTypeKey(a) !== _filterType) return false;
    return true;
}

// Neutral chrome for the derived groupings. Status keeps its own colours because those carry
// meaning (amber = waiting on you, red = rejected); "Image" and "Your upload" are just names, and
// giving them a palette would invent a significance they do not have.
const NEUTRAL_GROUP = { badge: 'bg-gray-100 text-gray-700 border-gray-200', dot: 'bg-gray-400' };

/**
 * The sections to render, in order, for the current grouping — each already filtered.
 *
 * Status is the original pipeline and keeps its fixed shape: all four sections show even when
 * empty, because "nothing is scheduled" is information about your pipeline. The derived groupings
 * do the opposite and omit empty groups: a "Sound (0)" header on a library with no audio is noise,
 * not news.
 */
function _currentSections() {
    if (_groupBy === 'status') {
        return SECTIONS.map(sec => ({ ...sec, items: (_assets[sec.key] || []).filter(_passesFilters) }));
    }
    const byType = _groupBy === 'type';
    const map = byType ? MEDIA_TYPES : _sourceLabels();
    const keyOf = byType ? _mediaTypeKey : _sourceKey;
    const items = _allAssets().filter(_passesFilters);
    return Object.entries(map).map(([key, label]) => ({
        key,
        label,
        ...NEUTRAL_GROUP,
        defaultExpanded: true,
        emptyMessage: '',
        items: items.filter(a => keyOf(a) === key),
    })).filter(sec => sec.items.length > 0);
}

/**
 * MEDIA_SOURCES with the assistant's own name filled in, when there is exactly one to fill.
 *
 * Shared by the dropdown and the group headers so they cannot say different things about the same
 * pile of assets — the options read "Created by Ava" while the header above the results said
 * "Created by your assistant" until this was one function.
 *
 * With several assistants in the library the generic wording is the honest label: "Created by
 * Ava" would be a lie about Ben's images. Assets on no post carry no name at all (the server
 * resolves it from the posts using them), so a library of unattached media stays generic too.
 */
function _sourceLabels() {
    const names = [...new Set(_allAssets()
        .map(a => (typeof a.assistantName === 'string' ? a.assistantName.trim() : ''))
        .filter(Boolean))];
    const who = names.length === 1 ? names[0] : (names.length ? '' : _hostAssistantName);
    if (!who) return { ...MEDIA_SOURCES };
    return { ...MEDIA_SOURCES, generated: `Created by ${who}`, sourced: `Sourced by ${who}` };
}

/** Is this section open? Remembers what the user did; falls back to the group's own default. */
function _isOpen(sec) {
    return Object.prototype.hasOwnProperty.call(_sectionOpen, sec.key)
        ? _sectionOpen[sec.key]
        : !!sec.defaultExpanded;
}

function _renderSections() {
    const container = document.getElementById('content-sections');
    if (!container) return;
    _mcRenderStorage();
    _mcRenderControls();
    const sections = _currentSections();
    const total = _allAssets().length;
    const shown = sections.reduce((n, s) => n + s.items.length, 0);

    if (total > 0 && shown === 0) {
        // Filtered down to nothing. An empty page with no explanation reads as "your content is
        // gone", so say what happened and offer the way back.
        container.innerHTML = `
          <div class="bg-white rounded-2xl border border-gray-200 shadow-sm px-6 py-12 text-center">
            <p class="text-sm font-bold text-gray-700">No content matches these filters.</p>
            <p class="text-sm text-gray-400 mt-1">You have ${total} ${total === 1 ? 'item' : 'items'} in your library.</p>
            <button type="button" onclick="window._mcClearFilters()"
              class="btn-secondary mt-4 px-4 py-2 text-xs font-bold rounded-lg border transition cursor-pointer">Clear filters</button>
          </div>`;
    } else {
        container.innerHTML = sections.map(sec => _sectionHTML(sec)).join('');
    }
    // One-shot deep-link focus (consumed so subsequent poll re-renders don't re-trigger).
    if (_deepLinkAssetId != null) {
        const target = _deepLinkAssetId;
        _deepLinkAssetId = null;
        _focusDeepLinkAsset(target);
    }
}

// ── The filter / group bar ────────────────────────────────────────
function _mcOption(value, label, count, selected) {
    // The count is on the OPTION, so you can see there is nothing to find before choosing it.
    const suffix = count == null ? '' : ` (${count})`;
    return `<option value="${value}"${value === selected ? ' selected' : ''}>${_mcEsc(label + suffix)}</option>`;
}

function _mcEsc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Build the Source / Type / Group-by controls.
 *
 * Labels are resolved per render because the Source ones carry the assistant's NAME — the same name
 * the badges show, taken from the same place (_sourceInfo), so the dropdown and the pills read
 * alike. Counts are computed against the OTHER filter only, so each dropdown answers "what would I
 * get if I picked this", not "what is on screen now" — a count that went to zero the moment you
 * filtered would make the control look broken.
 */
function _mcRenderControls() {
    const host = document.getElementById('mc-controls');
    if (!host) return;
    const all = _allAssets();
    if (!all.length) { host.classList.add('hidden'); host.innerHTML = ''; return; }

    const sourceLabels = _sourceLabels();

    const bySource = all.filter(a => _filterType === 'all' || _mediaTypeKey(a) === _filterType);
    const byType = all.filter(a => _filterSource === 'all' || _sourceKey(a) === _filterSource);

    const cls = 'text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600';
    const filtering = _filterSource !== 'all' || _filterType !== 'all' || _onlyExpiring;
    // Files with a deletion date, under the other filters — the "Due to be deleted" toggle.
    const expiring = all.filter(a => a.libraryExpiresAt && (_filterSource === 'all' || _sourceKey(a) === _filterSource) && (_filterType === 'all' || _mediaTypeKey(a) === _filterType));
    const keepable = expiring.filter(a => a.canKeep);

    host.innerHTML = `
      <label class="flex flex-col gap-1">
        <span class="text-xs font-bold text-gray-600">Source</span>
        <select id="mc-filter-source" onchange="window._mcSetFilter('source', this.value)" class="${cls}">
          ${_mcOption('all', 'All sources', bySource.length, _filterSource)}
          ${Object.keys(MEDIA_SOURCES).map(k =>
            _mcOption(k, sourceLabels[k], bySource.filter(a => _sourceKey(a) === k).length, _filterSource)).join('')}
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-xs font-bold text-gray-600">Media type</span>
        <select id="mc-filter-type" onchange="window._mcSetFilter('type', this.value)" class="${cls}">
          ${_mcOption('all', 'All types', byType.length, _filterType)}
          ${Object.keys(MEDIA_TYPES).map(k =>
            _mcOption(k, MEDIA_TYPES[k], byType.filter(a => _mediaTypeKey(a) === k).length, _filterType)).join('')}
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-xs font-bold text-gray-600">Group by</span>
        <select id="mc-group-by" onchange="window._mcSetGroupBy(this.value)" class="${cls}">
          <option value="status"${_groupBy === 'status' ? ' selected' : ''}>Status</option>
          <option value="type"${_groupBy === 'type' ? ' selected' : ''}>Media type</option>
          <option value="source"${_groupBy === 'source' ? ' selected' : ''}>Media source</option>
        </select>
      </label>
      ${expiring.length || _onlyExpiring ? `<button type="button" id="mc-only-expiring" aria-pressed="${_onlyExpiring}" onclick="window._mcToggleExpiring()"
        title="Files that will be deleted unless you keep them"
        class="${_onlyExpiring ? 'bg-amber-100 border-amber-300 text-amber-900' : 'btn-secondary'} px-3 py-2 text-xs font-bold rounded-lg border transition cursor-pointer">Due to be deleted (${expiring.length})</button>` : ''}
      ${_onlyExpiring && keepable.length ? `<button type="button" id="mc-keep-all" onclick="window._mcKeepAll()"
        class="btn-primary px-3 py-2 text-xs font-bold rounded-lg transition cursor-pointer">Keep all ${keepable.length}</button>` : ''}
      ${filtering ? `<button type="button" onclick="window._mcClearFilters()"
        class="btn-secondary px-3 py-2 text-xs font-bold rounded-lg border transition cursor-pointer">Clear filters</button>` : ''}`;
    host.classList.remove('hidden');
}

// ── Storage bar ───────────────────────────────────────────────────
// The workspace's stored bytes against its plan's allowance (content-assets GET `storage`, from
// src/utils/library-retention.ts storageMeter). Amber from 80 %, red from 95 %. A plan with no
// limit says so instead of drawing a bar that can never fill.
function _mcRenderStorage() {
    const host = document.getElementById('mc-storage');
    if (!host) return;
    if (!_storage) { host.classList.add('hidden'); host.innerHTML = ''; return; }
    const used = Number(_storage.usedBytes) || 0;
    const limit = _storage.limitBytes == null ? null : Number(_storage.limitBytes);
    const usedText = used ? _formatBytes(used) : '0 MB';
    let inner;
    if (!limit) {
        inner = `<div class="flex items-center justify-between gap-3 text-sm">
            <span class="font-bold text-gray-700">Storage</span>
            <span class="text-gray-600">${usedText} used · no limit on your plan</span>
          </div>`;
    } else {
        const pct = Math.min(100, Math.round((used / limit) * 1000) / 10);
        const bar = pct >= 95 ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-600';
        const note = pct >= 95 ? ' You’re almost out of space: delete files you don’t need, or upgrade your plan.'
            : pct >= 80 ? ' Getting full.' : '';
        inner = `<div class="flex items-center justify-between gap-3 text-sm mb-2">
            <span class="font-bold text-gray-700">Storage</span>
            <span class="text-gray-600"><strong class="text-gray-900">${pct}%</strong> used · ${usedText} of ${_formatBytes(limit)}</span>
          </div>
          <div class="h-2 rounded-full bg-gray-100 overflow-hidden" role="progressbar" aria-label="Storage used"
               aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
            <div class="h-full ${bar} rounded-full" style="width:${Math.max(pct, used ? 1 : 0)}%"></div>
          </div>
          ${note ? `<p class="text-xs mt-2 ${pct >= 95 ? 'text-red-700' : 'text-amber-800'}">${note.trim()}</p>` : ''}`;
    }
    host.innerHTML = `<div class="bg-white rounded-2xl border border-gray-200 shadow-sm px-4 py-3">${inner}
        <p class="text-xs text-gray-500 mt-2">Files used in posts are deleted 30 days after posting, and unused generated cards 30 days after they’re made. You’re told a week before, and anything you Keep is never deleted.</p>
      </div>`;
    host.classList.remove('hidden');
}

window._mcSetFilter = function (which, value) {
    if (which === 'source') _filterSource = value;
    else _filterType = value;
    // Section open/closed state is per GROUP, and filtering does not change which groups exist in
    // status mode — but in the derived modes a group can disappear and come back, so a remembered
    // "closed" would survive as a surprise. Only the filters are reset here; the toggles are not.
    _renderSections();
};

window._mcSetGroupBy = function (value) {
    if (!['status', 'type', 'source'].includes(value)) return;
    _groupBy = value;
    // Keys mean different things per grouping ('image' is a type, 'pending' is a status), so a
    // remembered toggle from one grouping must not decide anything in another.
    _sectionOpen = {};
    _renderSections();
};

window._mcClearFilters = function () {
    _filterSource = 'all';
    _filterType = 'all';
    _onlyExpiring = false;
    _renderSections();
};

window._mcToggleExpiring = function () {
    _onlyExpiring = !_onlyExpiring;
    _renderSections();
};

// Scroll to, highlight, and (for visual assets) open the deep-linked asset. Expands
// the asset's collapsed section first so the row is actually visible.
function _focusDeepLinkAsset(assetId, retried = false) {
    const id = Number(assetId);
    // Which section holds it depends on the grouping in force, not on the status buckets — under
    // "Group by: media type" the asset lives in 'video', and expanding 'posted' would do nothing.
    const asset = _allAssets().find(a => a.id === id);
    if (!asset) return;
    const sectionKey = _currentSections().find(sec => sec.items.some(a => a.id === id))?.key;
    // Filtered out of view: focusing a row that is not rendered would scroll nowhere. Drop the
    // filters so the deep link always lands — arriving from a notification and seeing nothing is
    // worse than losing a filter you set a minute ago. Once only: clearing the filters cannot fail
    // to reveal the asset, so a second miss is a bug, not something to keep retrying.
    if (!sectionKey) {
        if (retried) return;
        _filterSource = 'all';
        _filterType = 'all';
        _renderSections();
        requestAnimationFrame(() => _focusDeepLinkAsset(id, true));
        return;
    }

    const body = document.getElementById(`section-body-${sectionKey}`);
    if (body && body.classList.contains('hidden')) window._mcToggleSection(sectionKey);

    // Defer to next frame so layout reflects the expanded section before scrolling.
    requestAnimationFrame(() => {
        const row = document.querySelector(`[data-asset-id="${id}"]`);
        if (row) {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            row.style.transition = 'background-color 0.6s ease';
            row.style.backgroundColor = 'rgba(16,185,129,0.14)'; // emerald tint
            setTimeout(() => { row.style.backgroundColor = ''; }, 2600);
        }
        // For a video/image, open the viewer straight away — that's the whole point of the link.
        if (asset.assetType === 'video' || asset.assetType === 'image') {
            window._mcViewAsset(id);
        }
    });
}

function _sectionHTML(sec) {
    // The section carries its OWN items now — already filtered, and in the derived groupings not
    // sourced from a status bucket at all. Reading _assets[sec.key] here would have made "Image"
    // and "Your upload" look up a status that does not exist and render empty.
    const items = sec.items || [];
    const count = items.length;
    const expanded = _isOpen(sec);

    const rows = count === 0
        ? `<div class="px-6 py-8 text-center text-sm text-gray-400">${sec.emptyMessage || 'Nothing here.'}</div>`
        : items.map(a => _assetRow(a, sec)).join('');

    return `
    <div class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
      <button type="button" data-section="${sec.key}"
        onclick="window._mcToggleSection('${sec.key}')"
        class="w-full px-6 py-4 flex items-center justify-between hover:bg-gray-50 transition cursor-pointer">
        <div class="flex items-center gap-3">
          <span class="inline-flex items-center gap-1.5 text-sm font-bold px-2.5 py-1 rounded-full border ${sec.badge}">
            <span class="w-1.5 h-1.5 rounded-full ${sec.dot}"></span>
            ${sec.label}
          </span>
          <span class="text-sm text-gray-400 font-medium">${count} ${count === 1 ? 'item' : 'items'}</span>
        </div>
        <svg id="chevron-${sec.key}" class="w-5 h-5 text-gray-400 transition-transform ${expanded ? 'rotate-180' : ''}"
          fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>
        </svg>
      </button>
      <div id="section-body-${sec.key}" class="${expanded ? '' : 'hidden'}">
        <div class="border-t border-gray-100 divide-y divide-gray-100">
          ${rows}
        </div>
      </div>
    </div>`;
}

function _assetRow(asset, sec) {
    const icon = _typeIcon(asset.assetType, asset.mimeType);
    const date = new Date(asset.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const fileSize = asset.fileSize ? _formatBytes(asset.fileSize) : '';
    const source = _sourceInfo(asset);

    // Keep: on any file that something could delete — a date already set, or media on a post (which
    // goes 30 days after posting) — unless already kept or refused by the safety check.
    const deletable = !!asset.libraryExpiresAt || asset.status === 'scheduled' || asset.status === 'posted' || asset.provider === 'brand_card';
    const keepBtn = asset.canKeep && deletable && !(asset.status === 'pending' && asset.libraryExpiresAt)
        ? `<button type="button" onclick="window._mcKeepAsset(${asset.id})" title="Keep this file for good — it will never be deleted"
            class="btn-secondary text-xs font-bold border px-3 py-1.5 rounded-lg transition cursor-pointer">Keep</button>` : '';

    // Actions depend on status
    let actions = '';
    if (asset.status === 'pending' && asset.libraryExpiresAt) {
        // An unused generated card on its 30-day clock. Keep comes FIRST and reads as the primary
        // action, because the countdown next to it is a deadline the user did not choose — the row
        // has to offer the way out before it offers the bin.
        actions = `
          <button type="button" onclick="window._mcKeepAsset(${asset.id})"
            title="Keep this file for good — it will never be deleted"
            class="btn-secondary text-xs font-bold border px-3 py-1.5 rounded-lg transition cursor-pointer">
            Keep
          </button>
          <button type="button" onclick="window._mcPromptDelete(${asset.id})"
            title="Delete"
            class="p-1.5 text-gray-400 hover:text-red-500 transition cursor-pointer rounded-lg hover:bg-red-50">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
          </button>`;
    } else if (asset.status === 'pending') {
        actions = `
          <button type="button" onclick="window._mcPromptDelete(${asset.id})"
            title="Delete"
            class="p-1.5 text-gray-400 hover:text-red-500 transition cursor-pointer rounded-lg hover:bg-red-50">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
          </button>`;
    } else if (asset.status === 'scheduled') {
        actions = `
          <button type="button" onclick="window._mcPromptDetach(${asset.id})"
            class="btn-destructive text-xs font-bold border px-3 py-1.5 rounded-lg transition cursor-pointer">
            Remove from Post
          </button>`;
    } else if (asset.status === 'posted') {
        // Its deletion date is in the notice under the name; Keep stops it.
        actions = '';
    } else if (asset.status === 'rejected') {
        // Rejected assets: no actions (reason is read-only, per spec)
        actions = '';
    }

    // Rejection reason — uneditable, per Scenario 3 spec
    const rejectionBadge = asset.status === 'rejected' && asset.rejectionReason
        ? `<div class="flex items-start gap-1.5 mt-1.5 px-2.5 py-1.5 bg-red-50 border border-red-200 rounded-lg">
             <svg class="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clip-rule="evenodd"/></svg>
             <span class="text-xs text-red-700 font-medium leading-snug select-none">${_escHtml(asset.rejectionReason)}</span>
           </div>`
        : '';

    // ── Unused-card expiry notice ────────────────────────────────────────────────────────────────
    // Generated brand cards used to pile up in the library for ever — nothing attached them to a
    // lifecycle, so a card whose post was deleted, replaced or never published stayed a "reusable
    // asset" indefinitely. They now expire 30 days after they are made IF they were never used on a
    // post and never opened in the card editor. This line is the whole reason that is acceptable:
    // the rule is only fair if the user can see the clock and stop it, so the date is stated in
    // words next to a Keep button rather than being a silent background delete.
    //
    // libraryExpiresAt is server-computed (content-assets.ts) from the same predicate
    // content-retention.ts purges by, so this countdown cannot promise a date the sweep disagrees
    // with. It is null for everything that is not an expiring card, which is what keeps this block
    // off every other row in the library.
    // Since 2026-11-10 any file with a deletion date shows it (posted and rejected media too), and
    // the date is never sooner than a week after its owner is told (src/utils/library-retention.ts).
    const deleteOn = asset.libraryExpiresAt
        ? new Date(asset.libraryExpiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const expiryNotice = asset.libraryExpiresAt
        ? `<div class="flex items-start gap-1.5 mt-1.5 px-2.5 py-1.5 bg-amber-50 border border-amber-200 rounded-lg">
             <svg class="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
             <span class="text-xs text-amber-800 font-medium leading-snug">
               ${asset.provider === 'brand_card' && asset.status === 'pending' ? 'Unused card — d' : 'D'}eleted on ${deleteOn} (in ${_daysUntilPurge(asset.libraryExpiresAt)}).${asset.canKeep ? ' Press Keep to keep it for good.' : ''}
             </span>
           </div>`
        : asset.libraryKeptAt && !asset.purgedAt
        ? `<div class="mt-1.5"><span class="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full" title="You kept this file — it will never be deleted">Kept</span></div>`
        : '';

    // Scheduled post context badge
    const scheduledBadge = asset.status === 'scheduled' && asset.scheduledPostId
        ? `<span class="text-[10px] text-blue-600 font-bold bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded-full">Post #${asset.scheduledPostId}</span>`
        : '';

    // A visual asset (image/video) with a resolved URL can be opened in the viewer
    // lightbox. The backend (content-assets.ts GET) presigns storageUrl for both images
    // and videos, or falls back to externalUrl — so AI-generated videos are viewable here.
    // A flyer's tile and viewer show its preview picture; the PDF itself is what Print and Download fetch.
    const isFlyer = asset.provider === 'flyer';
    const viewUrl = isFlyer && !asset.purgedAt ? (asset.previewUrl || asset.storageUrl || '')
        : (asset.assetType === 'image' || asset.assetType === 'video') && !asset.purgedAt
        ? (asset.storageUrl || asset.externalUrl || '')
        : '';
    const canView = !!viewUrl;

    // Play-triangle overlay so video tiles read as playable.
    const playOverlay = asset.assetType === 'video'
        ? `<span class="absolute inset-0 flex items-center justify-center pointer-events-none">
             <span class="w-6 h-6 rounded-full bg-black/50 flex items-center justify-center">
               <svg class="w-3 h-3 text-white" style="margin-left:2px" fill="currentColor" viewBox="0 0 20 20"><path d="M6.3 4.5v11l9-5.5-9-5.5z"/></svg>
             </span>
           </span>`
        : '';
    // Corner chip on the thumbnail so ownership/source reads at a glance, without
    // having to read the row text (the ask in issue #54).
    const sourceChip = source
        ? `<span title="${source.label}" class="absolute bottom-0 right-1 w-4 h-4 rounded-full ${source.chipClass} shadow flex items-center justify-center pointer-events-none">${source.icon}</span>`
        : '';
    // Lazy: a library holds hundreds of rows (772 in one workspace), and without it the browser
    // downloaded every thumbnail on the page the moment it rendered.
    const thumbInner = (isFlyer && asset.previewUrl)
        ? `<img src="${_mcThumbUrl(asset.previewUrl)}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover object-top rounded-lg">${sourceChip}`
        : (asset.assetType === 'image' && asset.storageUrl)
        ? `<img src="${_mcThumbUrl(asset.storageUrl)}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover rounded-lg">${playOverlay}${sourceChip}`
        : (asset.assetType === 'video' && asset.storageUrl)
            ? `<video src="${asset.storageUrl}" class="w-full h-full object-cover rounded-lg" preload="metadata" muted playsinline></video>${playOverlay}${sourceChip}`
            : `<div class="w-full h-full flex items-center justify-center text-gray-400">${icon}</div>${playOverlay}${sourceChip}`;
    const tile = canView
        ? `<button type="button" onclick="window._mcViewAsset(${asset.id})" title="View"
             class="relative w-14 h-14 rounded-xl bg-gray-100 overflow-hidden shrink-0 border border-gray-200 cursor-pointer hover:ring-2 hover:ring-emerald-400 transition">${thumbInner}</button>`
        : `<div class="relative w-14 h-14 rounded-xl bg-gray-100 overflow-hidden shrink-0 border border-gray-200">${thumbInner}</div>`;

    // A "View" action for visual assets, shown alongside the status-specific actions.
    const viewBtn = canView
        ? `<button type="button" onclick="window._mcViewAsset(${asset.id})" title="View"
             class="p-1.5 text-gray-400 hover:text-emerald-600 transition cursor-pointer rounded-lg hover:bg-emerald-50">
             <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
           </button>`
        : '';

    return `
    <div class="flex items-center gap-4 px-5 py-4 group hover:bg-gray-50 transition" data-asset-id="${asset.id}">
      ${tile}
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <p class="text-sm font-bold text-gray-900 truncate">${_escHtml(asset.name)}</p>
          ${source ? `<span class="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${source.badgeClass}">${source.label}</span>` : ''}
          ${scheduledBadge}
        </div>
        <p class="text-xs text-gray-400 mt-0.5">${isFlyer ? `Flyer${asset.prompt ? ' · ' + _escHtml(asset.prompt) : ''}` : _typeLabel(asset.assetType)}${fileSize ? ' · ' + fileSize : ''} · ${date}</p>
        ${expiryNotice}
        ${rejectionBadge}
      </div>
      <div class="shrink-0 flex items-center gap-2">${viewBtn}${keepBtn}${actions}</div>
    </div>`;
}

// ── Asset viewer (lightbox) ───────────────────────────────────────
// Opens an image/video asset in the #modal-view-asset lightbox. Looks the asset up
// across all status groups so it works from any section.
window._mcViewAsset = function (id) {
    const asset = Object.values(_assets).flat().find(a => a.id === id);
    if (!asset) return;
    const isFlyer = asset.provider === 'flyer';
    const url = isFlyer ? (asset.previewUrl || '') : (asset.storageUrl || asset.externalUrl || '');
    const modal = document.getElementById('modal-view-asset');
    const vid = document.getElementById('view-asset-video');
    const img = document.getElementById('view-asset-image');
    const empty = document.getElementById('view-asset-empty');
    const dl = document.getElementById('view-asset-download');
    const nameEl = document.getElementById('view-asset-name');
    if (!modal) return;

    nameEl.textContent = asset.name || 'Preview';
    vid.classList.add('hidden'); img.classList.add('hidden'); empty.classList.add('hidden');
    vid.pause?.(); vid.removeAttribute('src'); img.removeAttribute('src');

    if (url && asset.assetType === 'video') {
        vid.src = url; vid.classList.remove('hidden');
    } else if (url && (asset.assetType === 'image' || isFlyer)) {
        img.src = url; img.classList.remove('hidden');
    } else {
        empty.classList.remove('hidden');
    }

    // The button goes to our own download endpoint rather than to `url`. `url` is a presigned R2
    // or a stock-CDN link — cross-origin, where the anchor's `download` attribute is ignored, so
    // pointing at it directly only ever opened the image in a tab. The endpoint re-signs at click
    // time with an attachment disposition, which also fixes downloads from a page left open longer
    // than the 10-minute TTL on the display URL above.
    //
    // Toggled via style.display, not the `hidden` class: `hidden` and `inline-flex` are both plain
    // display rules of equal specificity and `.inline-flex` is defined later in style.css, so it
    // wins — classList.add('hidden') here left a dead button on screen with a stale href.
    // A flyer: Print (the PDF inline, in its own tab) and the print-shop PDF beside Download.
    const dlBase = `/.netlify/functions/content-asset-download?assetId=${asset.id}`;
    const print = document.getElementById('view-asset-print');
    const shop = document.getElementById('view-asset-download-print-shop');
    const dlLabel = document.getElementById('view-asset-download-label');
    if (print) { print.href = isFlyer ? `${dlBase}&inline=1` : '#'; print.style.display = isFlyer ? '' : 'none'; }
    if (shop) { shop.href = isFlyer ? `${dlBase}&variant=print_shop` : '#'; shop.style.display = isFlyer && asset.renderParams && asset.renderParams.printShopKey ? '' : 'none'; }
    if (dlLabel) dlLabel.textContent = isFlyer ? 'PDF for home printing' : 'Download';
    if (url || isFlyer) {
        dl.href = dlBase;
        dl.style.display = '';
        dl.classList.remove('hidden');
    } else {
        dl.removeAttribute('href');
        dl.style.display = 'none';
        dl.classList.add('hidden');
    }

    // "Animate this picture" (image-to-video, 2026-10-31). style.display, not `hidden` — same
    // inline-flex trap as the download button above.
    const animate = document.getElementById('view-asset-animate');
    if (animate) animate.style.display = url && asset.assetType === 'image' && !isFlyer ? '' : 'none';
    _mcViewedId = asset.id;

    modal.classList.remove('hidden');
};

let _mcViewedId = null;

// Opens the Generate AI Video tab with the viewed picture as the clip's start frame. The capability
// check runs first: with no assistant that can make video, the tab stays hidden and we say so.
window._mcAnimateViewed = async function () {
    const asset = Object.values(_assets).flat().find(a => a.id === _mcViewedId);
    if (!asset) return;
    window._mcCloseViewer();
    _openUploadModal();
    await _mcLoadCapabilities();
    if (!_mcCaps.assistantCanVideo) {
        const err = document.getElementById('upload-error');
        if (err) { err.textContent = 'None of your assistants can create videos yet.'; err.classList.remove('hidden'); }
        return;
    }
    _mcSwitchTab('video');
    _mcVidImageAssetId = asset.id;
    const box = document.getElementById('vid-from-image');
    document.getElementById('vid-from-image-thumb').src = asset.storageUrl || asset.externalUrl || '';
    document.getElementById('vid-from-image-name').textContent = asset.name || 'this picture';
    box.classList.remove('hidden'); box.style.display = 'flex';
    document.getElementById('vid-shape-row').style.display = 'none';
    const prompt = document.getElementById('vid-prompt');
    if (prompt) { prompt.placeholder = 'A slow push-in, steam drifting up from the cup'; prompt.focus(); }
};

window._mcVidClearImage = function () {
    _mcVidImageAssetId = null;
    const box = document.getElementById('vid-from-image');
    if (box) { box.classList.add('hidden'); box.style.display = 'none'; }
    const row = document.getElementById('vid-shape-row');
    if (row) row.style.display = '';
    const prompt = document.getElementById('vid-prompt');
    if (prompt) prompt.placeholder = 'Slow cinematic pan across a sunlit artisan bakery, steam rising from fresh bread';
};

window._mcCloseViewer = function () {
    const modal = document.getElementById('modal-view-asset');
    const vid = document.getElementById('view-asset-video');
    if (vid) { vid.pause?.(); vid.removeAttribute('src'); }
    modal?.classList.add('hidden');
};

// ── Section toggle ────────────────────────────────────────────────
window._mcToggleSection = function (key) {
    const body = document.getElementById(`section-body-${key}`);
    const chevron = document.getElementById(`chevron-${key}`);
    if (!body) return;
    const hidden = body.classList.toggle('hidden');
    if (chevron) chevron.classList.toggle('rotate-180', !hidden);
    // Remembered, because changing a filter re-renders the whole list — without this, opening
    // "Posted" and then narrowing to Video would slam it shut again.
    _sectionOpen[key] = !hidden;
};

// ── Upload Modal ──────────────────────────────────────────────────
function _openUploadModal() {
    _mcResetFileQueue();
    _mcSwitchTab('file');
    document.getElementById('file-input') && (document.getElementById('file-input').value = '');
    document.getElementById('file-preview')?.classList.add('hidden');
    document.getElementById('upload-progress')?.classList.add('hidden');
    document.getElementById('upload-error')?.classList.add('hidden');
    document.getElementById('link-url') && (document.getElementById('link-url').value = '');
    document.getElementById('link-name') && (document.getElementById('link-name').value = '');
    // Reset the Generate AI panel
    _mcAiJobId = null;
    document.getElementById('ai-words')?.remove();
    _mcAiSelected = new Set();
    _mcAiRefreshSaveBtn();
    const aiPrompt = document.getElementById('ai-prompt');
    if (aiPrompt) aiPrompt.value = '';
    document.getElementById('ai-prompt-count') && (document.getElementById('ai-prompt-count').textContent = '0 / 1000');
    document.getElementById('ai-results')?.classList.add('hidden');
    document.getElementById('ai-results-hint')?.classList.add('hidden');
    document.getElementById('ai-loading')?.classList.add('hidden');
    document.getElementById('ai-error')?.classList.add('hidden');
    document.getElementById('ai-insufficient')?.classList.add('hidden');
    // Resolve which AI tabs this org may see (admin-managed per-assistant capabilities).
    // Reset to "none" first so a stale capability never flashes a forbidden tab.
    _mcCaps = { canImage: false, assistantCanVideo: false, tierCanVideo: false };
    _mcApplyTabVisibility();
    _mcLoadCapabilities();
    // Reset the Generate AI Video panel
    if (typeof _mcVidStopPolling === 'function') _mcVidStopPolling();
    _mcVidJobId = null;
    const vidPrompt = document.getElementById('vid-prompt');
    if (vidPrompt) vidPrompt.value = '';
    document.getElementById('vid-prompt-count') && (document.getElementById('vid-prompt-count').textContent = '0 / 1000');
    document.getElementById('vid-generating')?.classList.add('hidden');
    document.getElementById('vid-result')?.classList.add('hidden');
    document.getElementById('vid-error')?.classList.add('hidden');
    document.getElementById('vid-insufficient')?.classList.add('hidden');
    document.getElementById('vid-form')?.classList.remove('hidden');
    if (typeof _mcVidSetDuration === 'function') _mcVidSetDuration(6);
    if (typeof window._mcVidClearImage === 'function') window._mcVidClearImage();
    document.getElementById('modal-upload')?.classList.remove('hidden');
}

window._mcSwitchTab = function (tab) {
    _activeTab = tab;
    const ACTIVE = 'flex-1 py-2 text-sm font-bold rounded-lg transition bg-white shadow text-gray-900 cursor-pointer';
    const IDLE   = 'flex-1 py-2 text-sm font-bold rounded-lg transition text-gray-500 hover:text-gray-700 cursor-pointer';
    const AI_EXTRA = ' flex items-center justify-center gap-1';

    const tabs = {
        file:  { btn: 'tab-file',  panel: 'panel-file' },
        link:  { btn: 'tab-link',  panel: 'panel-link' },
        ai:    { btn: 'tab-ai',    panel: 'panel-ai' },
        video: { btn: 'tab-video', panel: 'panel-video' },
    };
    const ICON_TABS = ['ai', 'video'];
    for (const [key, ids] of Object.entries(tabs)) {
        const btn = document.getElementById(ids.btn);
        const panel = document.getElementById(ids.panel);
        if (btn) btn.className = (key === tab ? ACTIVE : IDLE) + (ICON_TABS.includes(key) ? AI_EXTRA : '');
        if (panel) panel.classList.toggle('hidden', key !== tab);
    }

    // The AI/video panels have their own buttons, so hide the standard footer there.
    document.getElementById('upload-footer')?.classList.toggle('hidden', tab === 'ai' || tab === 'video');
    // switchTab rewrites every tab's className above (dropping `hidden`) — re-apply capability
    // visibility so forbidden tabs stay hidden.
    _mcApplyTabVisibility();
    if (tab === 'ai') _mcRefreshAiBalance();
    if (tab === 'video') _mcVidOnOpen();
};

// ── AI media capabilities (admin-managed, per assistant type) ──────
// Which AI tabs this org may use. Resolved on each modal-open from get-ai-credit-balance:
//   canImage          — an active assistant's type has AI image generation enabled
//   assistantCanVideo — an active assistant's type has AI video generation enabled
//   tierCanVideo      — the plan tier permits video (video needs BOTH this and assistantCanVideo)
let _mcCaps = { canImage: false, assistantCanVideo: false, tierCanVideo: false };

async function _mcLoadCapabilities() {
    try {
        const res = await fetch('/.netlify/functions/get-ai-credit-balance');
        if (!res.ok) return;
        const d = await res.json();
        _mcCaps = {
            canImage: !!d.canImage,
            assistantCanVideo: !!d.assistantCanVideo,
            tierCanVideo: !!d.tierCanVideo,
        };
    } catch { /* leave tabs hidden on failure — server-side gate is the source of truth */ }
    _mcApplyTabVisibility();
}

// Show the AI Image / AI Video tabs only when the org's assistants grant the capability.
function _mcApplyTabVisibility() {
    document.getElementById('tab-ai')?.classList.toggle('hidden', !_mcCaps.canImage);
    document.getElementById('tab-video')?.classList.toggle('hidden', !_mcCaps.assistantCanVideo);
}

function _mcDisableBtn(id, disabled) {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.disabled = disabled;
    // disabled: variants aren't in the prebuilt CSS — toggle present utilities directly.
    btn.classList.toggle('opacity-50', disabled);
    btn.classList.toggle('cursor-not-allowed', disabled);
}

// ── Generate AI Image ─────────────────────────────────────────────
let _mcAiJobId = null;
// Which variations of the current job the user has ticked. A generation costs a credit and
// yields four; keeping more than one of them is free (handleSelect appends to resultAssetIds
// and charges nothing), so the UI has no reason to make them choose just one.
let _mcAiSelected = new Set();

window._mcAiPromptInput = function () {
    const el = document.getElementById('ai-prompt');
    const counter = document.getElementById('ai-prompt-count');
    if (el && counter) counter.textContent = `${el.value.length} / 1000`;
};

async function _mcRefreshAiBalance() {
    const el = document.getElementById('ai-balance');
    if (!el) return;
    try {
        const res = await fetch('/.netlify/functions/get-ai-credit-balance');
        if (!res.ok) return;
        const d = await res.json();
        _mcRemember(d);
        const { balance } = d;
        el.textContent = _mcAmount(balance);
        _mcSetAiAffordable(balance >= 1);
    } catch { /* leave placeholder */ }
}

function _mcSetAiAffordable(canAfford) {
    const btn = document.getElementById('ai-generate-btn');
    const warn = document.getElementById('ai-insufficient');
    if (btn) {
        btn.disabled = !canAfford;
        // disabled: variants aren't in the prebuilt CSS — toggle present utilities directly.
        btn.classList.toggle('opacity-50', !canAfford);
        btn.classList.toggle('cursor-not-allowed', !canAfford);
    }
    warn?.classList.toggle('hidden', canAfford);
}

window._mcGenerateAI = async function () {
    const promptEl = document.getElementById('ai-prompt');
    const aspectEl = document.getElementById('ai-aspect');
    const errorEl  = document.getElementById('ai-error');
    const loadingEl = document.getElementById('ai-loading');
    const resultsEl = document.getElementById('ai-results');
    const hintEl    = document.getElementById('ai-results-hint');
    const btn       = document.getElementById('ai-generate-btn');

    const prompt = (promptEl?.value || '').trim();
    errorEl.classList.add('hidden');
    if (!prompt) { errorEl.textContent = 'Please describe the image you want.'; errorEl.classList.remove('hidden'); return; }

    // Loading state — disable the button to prevent duplicate calls (AC).
    btn.disabled = true;
    loadingEl.classList.remove('hidden');
    resultsEl.classList.add('hidden');
    hintEl.classList.add('hidden');
    resultsEl.innerHTML = '';
    _mcAiSelected = new Set();
    _mcAiRefreshSaveBtn();

    try {
        const res = await fetch('/.netlify/functions/generate-ai-image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, aspectRatio: aspectEl.value, assistantId: window._currentAssistantId || undefined }),
        });

        if (res.status === 403) {
            // Capability was revoked since the modal opened — drop the tab and bail out.
            _mcCaps.canImage = false;
            _mcApplyTabVisibility();
            _mcSwitchTab('file');
            return;
        }
        if (res.status === 402) {
            const { balance } = await res.json().catch(() => ({ balance: 0 }));
            document.getElementById('ai-balance').textContent = _mcAmount(balance);
            _mcSetAiAffordable(false);
            return;
        }
        if (res.status === 422) {
            const { error } = await res.json().catch(() => ({}));
            errorEl.textContent = error || 'Prompt flagged for policy violation. Please adjust your text and try again.';
            errorEl.classList.remove('hidden');
            return;
        }
        if (!res.ok) {
            errorEl.textContent = 'Image generation failed. Please try again.';
            errorEl.classList.remove('hidden');
            return;
        }

        const { jobId, images, balance, words } = await res.json();
        _mcAiJobId = jobId;
        _mcAiShowWords(resultsEl, words);
        if (typeof balance === 'number') {
            document.getElementById('ai-balance').textContent = _mcAmount(balance);
            _mcSetAiAffordable(balance >= 1);
        }
        // An enlarge button on each tile (image-lightbox.js) — choosing from thumbnails alone was guesswork.
        const zoom = window.ImageLightbox ? window.ImageLightbox.ZOOM_BUTTON_STYLE : '';
        resultsEl.innerHTML = (images || []).map((img, i) => `
            <div class="relative">
            <button type="button" data-ai-index="${img.index}" data-ai-url="${img.url}" onclick="window._mcToggleAI(this, ${img.index})"
              class="relative group w-full rounded-xl overflow-hidden border border-gray-200 hover:border-emerald-500 hover:ring-2 hover:ring-emerald-400 transition cursor-pointer aspect-square">
              <img src="${img.url}" alt="" class="w-full h-full object-cover">
              <span class="ai-pick-badge hidden absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shadow">✓</span>
              <span class="absolute inset-0 flex items-center justify-center">
                <span class="ai-pick-label opacity-0 group-hover:opacity-100 bg-white text-emerald-700 text-xs font-bold px-3 py-1 rounded-full shadow transition">Use this</span>
              </span>
            </button>
            ${zoom ? `<button type="button" aria-label="See option ${i + 1} larger" title="See it larger" style="${zoom}" onclick="window._mcZoomAI(${i})">&#128269;</button>` : ''}
            </div>`).join('');
        resultsEl.classList.remove('hidden');
        hintEl.classList.remove('hidden');
    } catch (e) {
        errorEl.textContent = 'Image generation failed. Please try again.';
        errorEl.classList.remove('hidden');
    } finally {
        loadingEl.classList.add('hidden');
        btn.disabled = false;
    }
};

// Picture first, words second (generate-ai-image.ts): words the prompt asked to see on the picture
// are drawn on by us when it's saved, spelt exactly — the AI draws the scene without them. A tick
// lets the person keep them off. No words asked for → no note.
function _mcAiShowWords(resultsEl, words) {
    let box = document.getElementById('ai-words');
    const list = Array.isArray(words) ? words.filter(Boolean) : [];
    if (!list.length) { box?.remove(); return; }
    if (!box) {
        box = document.createElement('label');
        box.id = 'ai-words';
        box.className = 'flex items-start gap-2 mb-3 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-2.5 cursor-pointer';
        resultsEl.parentNode.insertBefore(box, resultsEl);
    }
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    box.innerHTML = `<input type="checkbox" id="ai-words-on" checked class="mt-0.5">
        <span>Add your words to the picture you choose, spelt exactly: ${list.map((w) => `<strong>“${esc(w)}”</strong>`).join(' · ')}.
        The pictures are drawn without words, because AI can't spell them reliably.</span>`;
}

// Enlarge one option; "Use this" in the preview ticks it exactly as clicking its tile does.
window._mcZoomAI = function (i) {
    const tiles = [...document.querySelectorAll('[data-ai-index]')];
    window.ImageLightbox?.open({ urls: tiles.map((t) => t.dataset.aiUrl), index: i,
        actionLabel: 'Use this', onAction: (at) => { const t = tiles[at]; if (t && !_mcAiSelected.has(Number(t.dataset.aiIndex))) t.click(); } });
};

// Tick / untick one variation. Nothing is persisted until "Add … to My Content" — clicking a tile
// used to save it and close the modal outright, which threw away the other three variations the
// same credit had already paid for.
window._mcToggleAI = function (btn, index) {
    const on = !_mcAiSelected.has(index);
    if (on) _mcAiSelected.add(index); else _mcAiSelected.delete(index);
    btn.classList.toggle('border-emerald-500', on);
    btn.classList.toggle('ring-2', on);
    btn.classList.toggle('ring-emerald-400', on);
    btn.querySelector('.ai-pick-badge')?.classList.toggle('hidden', !on);
    const label = btn.querySelector('.ai-pick-label');
    if (label) {
        label.textContent = on ? 'Picked' : 'Use this';
        // The label is hover-only until picked, so a selection stays readable with the mouse away.
        label.classList.toggle('opacity-0', !on);
        label.classList.toggle('group-hover:opacity-100', !on);
    }
    _mcAiRefreshSaveBtn();
};

function _mcAiRefreshSaveBtn() {
    const btn = document.getElementById('ai-save-btn');
    const label = document.getElementById('ai-save-label');
    if (!btn) return;
    const n = _mcAiSelected.size;
    // Both, because `hidden` and an inline-flex display can otherwise fight (see the tab badges).
    btn.classList.toggle('hidden', n === 0);
    btn.style.display = n === 0 ? 'none' : 'flex';
    if (label) label.textContent = n === 1 ? 'Add 1 image to My Content' : `Add ${n} images to My Content`;
}

// Persist every ticked variation. Selection is free and the server appends to the job's
// resultAssetIds, so this is just the same call once per pick.
window._mcSaveAiSelection = async function () {
    const errorEl = document.getElementById('ai-error');
    const btn = document.getElementById('ai-save-btn');
    const label = document.getElementById('ai-save-label');
    errorEl.classList.add('hidden');
    if (_mcAiJobId == null || !_mcAiSelected.size) return;

    const picks = [..._mcAiSelected].sort((a, b) => a - b);
    btn.disabled = true;
    let saved = 0;
    const failed = [];

    for (let i = 0; i < picks.length; i++) {
        if (label) label.textContent = picks.length === 1 ? 'Saving…' : `Saving ${i + 1} of ${picks.length}…`;
        try {
            const res = await fetch('/.netlify/functions/generate-ai-image', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'select', jobId: _mcAiJobId, index: picks[i], words: document.getElementById('ai-words-on')?.checked !== false }),
            });
            if (res.ok) { saved++; } else { failed.push(picks[i]); }
        } catch {
            failed.push(picks[i]);
        }
    }

    btn.disabled = false;
    if (saved) {
        await _loadAssets();
        _mcRefreshHeaderCredits();
    }
    if (!failed.length) {
        document.getElementById('modal-upload')?.classList.add('hidden');
        return;
    }
    // Keep the picks that failed ticked so the button retries exactly those.
    _mcAiSelected = new Set(failed);
    document.querySelectorAll('#ai-results [data-ai-index]').forEach((tile) => {
        const idx = Number(tile.dataset.aiIndex);
        const on = _mcAiSelected.has(idx);
        tile.classList.toggle('border-emerald-500', on);
        tile.classList.toggle('ring-2', on);
        tile.classList.toggle('ring-emerald-400', on);
        tile.querySelector('.ai-pick-badge')?.classList.toggle('hidden', !on);
    });
    _mcAiRefreshSaveBtn();
    errorEl.textContent = saved
        ? `${saved} saved, ${failed.length} could not be saved — press the button to try those again.`
        : 'Could not save that image. Please try again.';
    errorEl.classList.remove('hidden');
};

// ── Generate AI Video ─────────────────────────────────────────────
let _mcVidJobId = null;
let _mcVidDuration = 6;
let _mcVidImageAssetId = null;
let _mcVidPollTimer = null;

window._mcVidPromptInput = function () {
    const el = document.getElementById('vid-prompt');
    const counter = document.getElementById('vid-prompt-count');
    if (el && counter) counter.textContent = `${el.value.length} / 1000`;
};

window._mcVidSetDuration = function (n) {
    _mcVidDuration = n;
    const on  = 'flex-1 py-1.5 text-sm font-bold rounded-md transition bg-white shadow text-gray-900 cursor-pointer';
    const off = 'flex-1 py-1.5 text-sm font-bold rounded-md transition text-gray-500 hover:text-gray-700 cursor-pointer';
    document.getElementById('vid-dur-6').className  = n === 6  ? on : off;
    document.getElementById('vid-dur-10').className = n === 10 ? on : off;
};

async function _mcVidOnOpen() {
    const locked = document.getElementById('vid-locked');
    const form = document.getElementById('vid-form');
    try {
        const res = await fetch('/.netlify/functions/get-ai-credit-balance');
        if (!res.ok) return;
        const d = await res.json();
        _mcRemember(d);
        const { balance, tierCanVideo } = d;
        document.getElementById('vid-balance').textContent = _mcAmount(balance);
        // The tab is only shown when the assistant grants video, so here we only resolve the
        // remaining plan-tier gate: tier-locked → upgrade CTA; otherwise the credit check.
        locked.classList.toggle('hidden', !!tierCanVideo);
        form.classList.toggle('hidden', !tierCanVideo);
        if (tierCanVideo) {
            const warn = document.getElementById('vid-insufficient');
            const canAfford = balance >= _mcVideoCost;
            _mcDisableBtn('vid-generate-btn', !canAfford);
            warn.classList.toggle('hidden', canAfford);
        }
    } catch { /* leave default */ }
}

window._mcGenerateVideo = async function () {
    const prompt = (document.getElementById('vid-prompt')?.value || '').trim();
    const errEl  = document.getElementById('vid-error');
    errEl.classList.add('hidden');
    if (!prompt) { errEl.textContent = 'Please describe the video you want.'; errEl.classList.remove('hidden'); return; }

    document.getElementById('vid-form').classList.add('hidden');
    document.getElementById('vid-result').classList.add('hidden');
    document.getElementById('vid-generating').classList.remove('hidden');

    try {
        const res = await fetch('/.netlify/functions/generate-ai-video', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt, durationSeconds: _mcVidDuration,
                aspectRatio: document.getElementById('vid-shape')?.value || '9:16',
                ...(_mcVidImageAssetId ? { imageAssetId: _mcVidImageAssetId } : {}),
            }),
        });

        if (res.status === 403) {
            const { code } = await res.json().catch(() => ({}));
            document.getElementById('vid-generating').classList.add('hidden');
            if (code === 'feature_unavailable') {
                // Assistant no longer grants video — drop the tab and bail to file upload.
                _mcCaps.assistantCanVideo = false;
                _mcApplyTabVisibility();
                _mcSwitchTab('file');
            } else {
                // Tier-locked → show the upgrade CTA.
                document.getElementById('vid-locked').classList.remove('hidden');
            }
            return;
        }
        if (res.status === 402) {
            document.getElementById('vid-generating').classList.add('hidden');
            document.getElementById('vid-form').classList.remove('hidden');
            document.getElementById('vid-insufficient').classList.remove('hidden');
            return;
        }
        if (res.status === 422) {
            const { error } = await res.json().catch(() => ({}));
            document.getElementById('vid-generating').classList.add('hidden');
            document.getElementById('vid-form').classList.remove('hidden');
            errEl.textContent = error || 'Prompt flagged for policy violation. Please adjust your text and try again.';
            errEl.classList.remove('hidden');
            return;
        }
        if (!res.ok) {
            document.getElementById('vid-generating').classList.add('hidden');
            document.getElementById('vid-form').classList.remove('hidden');
            errEl.textContent = 'Could not start video generation. Please try again.';
            errEl.classList.remove('hidden');
            return;
        }

        const { jobId } = await res.json();
        _mcVidJobId = jobId;
        _mcRefreshHeaderCredits();   // credits were held
        _mcVidStartPolling();
    } catch (e) {
        document.getElementById('vid-generating').classList.add('hidden');
        document.getElementById('vid-form').classList.remove('hidden');
        errEl.textContent = 'Could not start video generation. Please try again.';
        errEl.classList.remove('hidden');
    }
};

function _mcVidStartPolling() {
    _mcVidStopPolling();
    _mcVidPollTimer = setInterval(async () => {
        if (_mcVidJobId == null) return;
        try {
            const res = await fetch(`/.netlify/functions/generate-ai-video?jobId=${_mcVidJobId}`);
            if (!res.ok) return;
            const { status, videoUrl, errorMessage } = await res.json();
            if (status === 'completed') {
                _mcVidStopPolling();
                document.getElementById('vid-generating').classList.add('hidden');
                if (videoUrl) document.getElementById('vid-player').src = videoUrl;
                document.getElementById('vid-result').classList.remove('hidden');
                _loadAssets();
                _mcRefreshHeaderCredits();
            } else if (status === 'failed' || status === 'flagged') {
                _mcVidStopPolling();
                document.getElementById('vid-generating').classList.add('hidden');
                document.getElementById('vid-form').classList.remove('hidden');
                const errEl = document.getElementById('vid-error');
                errEl.textContent = status === 'flagged'
                    ? 'Prompt flagged for policy violation. Please adjust your text and try again.'
                    : (errorMessage || (_mcUnit === 'tasks' ? 'Video generation failed. No tasks were used.' : 'Video generation failed. Your credits were refunded.'));
                errEl.classList.remove('hidden');
                _mcRefreshHeaderCredits();   // refund restored balance
            }
        } catch { /* keep polling */ }
    }, 5000);
}

function _mcVidStopPolling() {
    if (_mcVidPollTimer) { clearInterval(_mcVidPollTimer); _mcVidPollTimer = null; }
}

window._mcVideoDone = function () {
    _mcVidStopPolling();
    _mcVidJobId = null;
    document.getElementById('modal-upload')?.classList.add('hidden');
    _loadAssets();
    _mcRefreshHeaderCredits();
};

// ── File selection ────────────────────────────────────────────────
// The picker and the drop zone both take MANY files. Each entry keeps its own status so a queue
// can report per-file progress, and so a failure in the middle doesn't discard the ones that
// already landed — pressing the button again retries only what isn't done.
const _MC_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;   // mirrors content-upload-url.ts
const _UPLOAD_BTN_HTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg> Add to My Content';

window._mcFileSelected = function (e) {
    _mcAcceptFiles(e.target.files);
    // Re-picking the same file after removing it fires no `change` unless the input is cleared.
    e.target.value = '';
};

window._mcDragOver = function (e) {
    e.preventDefault();
    document.getElementById('drop-zone')?.classList.add('border-emerald-500', 'bg-emerald-50/40');
};

window._mcDragLeave = function () {
    document.getElementById('drop-zone')?.classList.remove('border-emerald-500', 'bg-emerald-50/40');
};

window._mcDrop = function (e) {
    e.preventDefault();
    document.getElementById('drop-zone')?.classList.remove('border-emerald-500', 'bg-emerald-50/40');
    _mcAcceptFiles(e.dataTransfer?.files);
};

function _mcAcceptFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const errorEl = document.getElementById('upload-error');
    const skipped = [];

    for (const file of files) {
        if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
            skipped.push(`${file.name} (not an image or video)`);
            continue;
        }
        if (file.size > _MC_MAX_UPLOAD_BYTES) {
            skipped.push(`${file.name} (over 500 MB)`);
            continue;
        }
        // Dropping the same batch twice shouldn't queue everything again.
        const dupe = _pendingFiles.some(p => p.file.name === file.name
            && p.file.size === file.size && p.file.lastModified === file.lastModified);
        if (dupe) continue;
        _pendingFiles.push({ id: ++_pendingSeq, file, url: null, status: 'queued', pct: 0, error: '' });
    }

    if (errorEl) {
        if (skipped.length) {
            errorEl.textContent = `Skipped ${skipped.length} file${skipped.length === 1 ? '' : 's'}: ${skipped.join(', ')}`;
            errorEl.classList.remove('hidden');
        } else {
            errorEl.classList.add('hidden');
        }
    }
    _renderFileList();
}

function _iconForFile(p) {
    const f = p.file;
    // Object URLs beat FileReader here: a 20-file batch of data URLs would sit in memory as base64.
    if (f.type.startsWith('image/')) {
        if (!p.url) p.url = URL.createObjectURL(f);
        return `<img src="${p.url}" class="w-full h-full object-cover" alt="">`;
    }
    return `<svg class="w-5 h-5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.72v6.56a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
}

function _fileStatusHtml(p) {
    if (p.status === 'uploading') return `<span class="text-xs font-bold text-emerald-600">${p.pct}%</span>`;
    if (p.status === 'done') return `<svg class="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>`;
    if (p.status === 'error') return `<span class="text-xs font-bold text-red-600" title="${_escHtml(p.error)}">Failed</span>`;
    if (_uploadingBatch) return '<span class="text-xs text-gray-400">Queued</span>';
    return `<button type="button" onclick="window._mcRemoveFile(${p.id})" aria-label="Remove ${_escHtml(p.file.name)}"
        class="text-gray-400 hover:text-red-500 transition cursor-pointer shrink-0">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>`;
}

function _renderFileList() {
    const wrap = document.getElementById('file-preview');
    const list = document.getElementById('file-list');
    const summary = document.getElementById('file-list-summary');
    if (!wrap || !list) return;

    if (!_pendingFiles.length) {
        list.innerHTML = '';
        wrap.classList.add('hidden');
        return;
    }

    const totalBytes = _pendingFiles.reduce((n, p) => n + p.file.size, 0);
    const doneCount = _pendingFiles.filter(p => p.status === 'done').length;
    if (summary) {
        summary.textContent = doneCount
            ? `${doneCount} of ${_pendingFiles.length} uploaded · ${_formatBytes(totalBytes)}`
            : `${_pendingFiles.length} file${_pendingFiles.length === 1 ? '' : 's'} selected · ${_formatBytes(totalBytes)}`;
    }
    document.getElementById('file-clear-all')?.classList.toggle('hidden', _uploadingBatch);

    list.innerHTML = _pendingFiles.map(p => `
      <div class="flex items-center gap-3 p-3 bg-gray-50 border border-gray-200 rounded-xl">
        <div class="w-10 h-10 rounded-lg bg-gray-200 flex items-center justify-center shrink-0 overflow-hidden">${_iconForFile(p)}</div>
        <div class="flex-1 min-w-0">
          <p class="text-sm font-bold text-gray-800 truncate">${_escHtml(p.file.name)}</p>
          <p class="text-xs text-gray-500">${_formatBytes(p.file.size)}${p.status === 'error' ? ` · <span class="text-red-600">${_escHtml(p.error)}</span>` : ''}</p>
        </div>
        <div id="file-status-${p.id}" class="shrink-0 flex items-center">${_fileStatusHtml(p)}</div>
      </div>`).join('');
    wrap.classList.remove('hidden');
}

// Progress ticks land several times a second per file — repaint just the one status cell rather
// than the whole list, which would blow away scroll position mid-upload.
function _paintFileStatus(p) {
    const cell = document.getElementById(`file-status-${p.id}`);
    if (cell) cell.innerHTML = _fileStatusHtml(p);
}

window._mcRemoveFile = function (id) {
    if (_uploadingBatch) return;
    const idx = _pendingFiles.findIndex(p => p.id === id);
    if (idx === -1) return;
    if (_pendingFiles[idx].url) URL.revokeObjectURL(_pendingFiles[idx].url);
    _pendingFiles.splice(idx, 1);
    _renderFileList();
};

window._mcClearFile = function () {
    if (_uploadingBatch) return;
    _mcResetFileQueue();
    document.getElementById('file-input') && (document.getElementById('file-input').value = '');
};

function _mcResetFileQueue() {
    for (const p of _pendingFiles) { if (p.url) URL.revokeObjectURL(p.url); }
    _pendingFiles = [];
    _uploadingBatch = false;
    _renderFileList();
}

// ── Submit upload ─────────────────────────────────────────────────
window._mcSubmitUpload = async function () {
    const errorEl = document.getElementById('upload-error');
    const btn = document.getElementById('btn-upload-submit');
    errorEl.classList.add('hidden');

    if (_activeTab === 'link') {
        const url = document.getElementById('link-url').value.trim();
        const label = document.getElementById('link-name').value.trim();
        if (!url) {
            errorEl.textContent = 'Please enter a URL.';
            errorEl.classList.remove('hidden');
            return;
        }
        btn.disabled = true;
        btn.textContent = 'Saving…';
        try {
            const res = await fetch('/.netlify/functions/content-assets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: label || url,
                    assetType: 'link',
                    externalUrl: url,
                }),
            });
            if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
            const linkData = await res.json();
            document.getElementById('modal-upload').classList.add('hidden');
            await _loadAssets();
            // Scroll to rejected if flagged
            if (linkData.rejected) {
                const body = document.getElementById('section-body-rejected');
                if (body?.classList.contains('hidden')) window._mcToggleSection('rejected');
                setTimeout(() => document.querySelector('[data-section="rejected"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
            }
        } catch (e) {
            errorEl.textContent = e.message;
            errorEl.classList.remove('hidden');
        } finally {
            btn.disabled = false;
            btn.innerHTML = _UPLOAD_BTN_HTML;
        }
        return;
    }

    // File upload — one presign + PUT + record per file, run in series so a 20-file batch doesn't
    // open 20 parallel PUTs (and so the progress bar means something). Anything not already
    // uploaded is (re)queued, so pressing the button after a partial failure retries just those.
    const retryable = _pendingFiles.filter(p => p.status !== 'done');
    if (!retryable.length) {
        errorEl.textContent = 'Please select a file to upload.';
        errorEl.classList.remove('hidden');
        return;
    }
    for (const p of retryable) { p.status = 'queued'; p.pct = 0; p.error = ''; }

    _uploadingBatch = true;
    btn.disabled = true;
    _renderFileList();

    const progressEl = document.getElementById('upload-progress');
    const labelEl = document.getElementById('upload-status-label');
    const barEl = document.getElementById('upload-bar');
    const pctEl = document.getElementById('upload-percent');
    progressEl.classList.remove('hidden');

    let sentBytes = 0;
    let processed = 0;
    let anyRejected = false;
    const failures = [];

    // Byte-weighted, so a 400 MB video doesn't tick over at the same rate as a 40 KB logo. Held
    // at 99% until the last file actually lands — in a mixed batch the big file alone rounds the
    // total to 100 while small ones are still queued, and a bar reading 100% mid-batch reads as
    // "done, why is it still going?".
    const stillQueued = () => _pendingFiles.filter(p => p.status === 'queued');
    const paintOverall = (currentLoaded, remainingBytes, complete) => {
        const totalBytes = sentBytes + currentLoaded + remainingBytes;
        const raw = totalBytes ? Math.round(((sentBytes + currentLoaded) / totalBytes) * 100) : 100;
        const pct = complete ? 100 : Math.min(99, raw);
        barEl.style.width = pct + '%';
        pctEl.textContent = pct + '%';
    };

    // Drained rather than iterated over a snapshot: the drop zone stays live during an upload, so
    // a file dropped mid-batch has to join this run instead of being silently reset at the end.
    let p;
    while ((p = _pendingFiles.find(x => x.status === 'queued'))) {
        p.status = 'uploading';
        p.pct = 0;
        p.error = '';
        _paintFileStatus(p);
        const queuedAfter = stillQueued();
        const total = processed + 1 + queuedAfter.length;
        const restBytes = queuedAfter.reduce((n, q) => n + q.file.size, 0);
        if (labelEl) labelEl.textContent = total === 1
            ? 'Uploading…'
            : `Uploading ${processed + 1} of ${total} — ${p.file.name}`;
        btn.textContent = total === 1 ? 'Uploading…' : `Uploading ${processed + 1} of ${total}…`;

        try {
            const created = await _mcUploadOne(p, (loaded) => {
                p.pct = p.file.size ? Math.min(100, Math.round((loaded / p.file.size) * 100)) : 100;
                _paintFileStatus(p);
                paintOverall(loaded, restBytes, false);
            });
            p.status = 'done';
            if (created?.rejected) anyRejected = true;
        } catch (e) {
            p.status = 'error';
            p.error = e.message || 'Upload failed';
            failures.push(p);
        }
        sentBytes += p.file.size;
        processed++;
        paintOverall(0, stillQueued().reduce((n, q) => n + q.file.size, 0), !stillQueued().length);
        _paintFileStatus(p);
    }

    _uploadingBatch = false;
    btn.disabled = false;
    btn.innerHTML = _UPLOAD_BTN_HTML;
    _renderFileList();

    const uploaded = processed - failures.length;
    if (uploaded > 0) await _loadAssets();

    if (!failures.length) {
        document.getElementById('modal-upload').classList.add('hidden');
        progressEl.classList.add('hidden');
        _mcResetFileQueue();
        // If the safety scan flagged anything, scroll the rejected section into view
        if (anyRejected) {
            const rejectedSection = document.querySelector('[data-section="rejected"]');
            if (rejectedSection) {
                const body = document.getElementById('section-body-rejected');
                if (body?.classList.contains('hidden')) window._mcToggleSection('rejected');
                setTimeout(() => rejectedSection.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
            }
        }
        return;
    }

    // Partial failure: keep the modal open with the successes ticked off, so pressing the button
    // again retries only what failed.
    progressEl.classList.add('hidden');
    errorEl.textContent = uploaded > 0
        ? `${uploaded} of ${processed} uploaded. ${failures.length} failed — press Add to My Content to retry, or remove them.`
        : (failures[0].error || 'Upload failed.');
    errorEl.classList.remove('hidden');
};

/** Presign → PUT → create the DB record for a single queued file. Resolves the created record. */
async function _mcUploadOne(p, onProgress) {
    const file = p.file;

    // 1. Get presigned URL
    const urlRes = await fetch('/.netlify/functions/content-upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type,
            fileSize: file.size,
            orgId: _orgId,
        }),
    });
    if (!urlRes.ok) {
        const err = await urlRes.json().catch(() => ({}));
        throw new Error(err.error || 'Could not get upload URL.');
    }
    const { uploadUrl, storageKey, storageUrl, mock } = await urlRes.json();

    if (!mock) {
        // 2a. Real upload via XMLHttpRequest for progress
        await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('PUT', uploadUrl);
            xhr.setRequestHeader('Content-Type', file.type);
            xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
            xhr.onload = () => xhr.status < 400 ? resolve() : reject(new Error('Upload failed'));
            xhr.onerror = () => reject(new Error('Network error during upload'));
            xhr.send(file);
        });
    } else {
        // 2b. Mock mode — simulate progress
        for (let step = 0; step <= 5; step++) {
            onProgress((file.size / 5) * step);
            await new Promise(r => setTimeout(r, 80));
        }
    }

    // 3. Create DB record (server also runs safety scan synchronously)
    const assetType = file.type.startsWith('video/') ? 'video' : 'image';
    // Measure pixel dimensions before we hand the file off. The post preview compares these
    // against the platform's recommended aspect ratio; with no dimensions stored it can only
    // show a generic "verify your asset" reminder on every single post. Best-effort — a failed
    // probe just means NULL, which the preview reads as "unknown" rather than as a mismatch.
    const dims = await _probeDimensions(file, assetType).catch(() => null);
    const createRes = await fetch('/.netlify/functions/content-assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            name: file.name,
            assetType,
            mimeType: file.type,
            fileSize: file.size,
            width: dims?.width ?? null,
            height: dims?.height ?? null,
            storageKey,
            storageUrl,
        }),
    });
    if (!createRes.ok) throw new Error('File uploaded but record save failed. Please contact support.');
    return await createRes.json();
}

// ── Delete ────────────────────────────────────────────────────────
// Issue #55: an asset can be attached to a draft/scheduled post (via attach-draft-media /
// regenerate-post-media) without its own status ever flipping to 'scheduled' — so it can still
// show the plain Delete button here. Warn before deleting if any active post uses it.
window._mcPromptDelete = function (assetId) {
    _assetToDelete = assetId;
    const all = [...(_assets.pending || []), ...(_assets.scheduled || []), ...(_assets.posted || []), ...(_assets.rejected || [])];
    const asset = all.find(a => a.id === assetId);
    const warningEl = document.getElementById('delete-warning');
    const usedIn = asset?.usedInPosts || [];
    if (usedIn.length > 0) {
        const postWord = usedIn.length === 1 ? 'post' : 'posts';
        warningEl.textContent = `This is used in ${usedIn.length} draft/scheduled ${postWord}. Deleting it will flag ${usedIn.length === 1 ? 'that post' : 'those posts'} in Review so the assistant can source new media.`;
        warningEl.classList.remove('hidden');
    } else {
        warningEl.classList.add('hidden');
    }
    document.getElementById('modal-delete-asset').classList.remove('hidden');
};

async function _doDelete() {
    if (!_assetToDelete) return;
    try {
        const res = await fetch(`/.netlify/functions/content-assets?id=${_assetToDelete}`, { method: 'DELETE' });
        if (res.ok) {
            const d = await res.json().catch(() => ({}));
            document.getElementById('modal-delete-asset').classList.add('hidden');
            _assetToDelete = null;
            await _loadAssets();
            // A picture shown on many live blog articles: the delete rebuilt what it could in time, and
            // blog-default-picture finishes the rest in batches (FR#83). Quietly, in the background. It names
            // the picture's own workspace, which may not be the one open now.
            if (d.blogArticlesLeft > 0) {
                (async () => {
                    for (let i = 0; i < 30; i++) {
                        const r = await fetch('/.netlify/functions/blog-default-picture', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshOnly: true, organisationId: d.blogOrganisationId }) }).catch(() => null);
                        const j = r && r.ok ? await r.json().catch(() => null) : null;
                        if (!j || !(j.left > 0)) break;
                    }
                })();
            }
            const affected = d.affectedPosts?.length || 0;
            if (affected > 0) {
                const msg = `Deleted. ${affected} ${affected === 1 ? 'post has' : 'posts have'} been flagged in Review for new media.`;
                window.showToast ? window.showToast(msg, { icon: '⚠️', duration: 6000 }) : window.showToast?.(msg, { icon: '⚠️' });
            }
        }
    } catch { window.showToast?.('Could not delete. Please try again.', { icon: '⚠️' }); }
}

// ── Keep an expiring generated card ──────────────────────────────
// Cancels the 30-day clock on an unused brand card, for good. No confirmation modal on purpose:
// this is the SAFE direction — it prevents a deletion rather than causing one — and putting a
// dialog in front of "don't delete my thing" would be the product arguing with the user.
window._mcKeepAsset = async function (assetId) {
    try {
        const res = await fetch(`/.netlify/functions/content-assets?id=${assetId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'keep' }),
        });
        if (!res.ok) throw new Error('keep failed');
        // Reload rather than patching the row in place: the server owns libraryExpiresAt, and the
        // notice disappearing is the confirmation that the clock is actually gone.
        await _loadAssets();
        const msg = 'Kept. This file will never be deleted.';
        window.showToast ? window.showToast(msg, { icon: '📌' }) : null;
    } catch {
        const msg = 'Could not keep that file. Please try again.';
        window.showToast ? window.showToast(msg, { icon: '⚠️' }) : window.showToast?.(msg, { icon: '⚠️' });
    }
};

// Keep every file shown under "Due to be deleted" (the deletion notice's list) in one go.
window._mcKeepAll = async function () {
    const ids = _allAssets().filter(a => a.libraryExpiresAt && a.canKeep && _passesFilters(a)).map(a => a.id);
    if (!ids.length) return;
    try {
        const res = await fetch('/.netlify/functions/content-assets', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'keep', ids }),
        });
        if (!res.ok) throw new Error('keep failed');
        const data = await res.json().catch(() => ({}));
        _onlyExpiring = false;
        await _loadAssets();
        const n = Number(data.kept) || 0;
        window.showToast?.(`Kept ${n} ${n === 1 ? 'file' : 'files'}. They will never be deleted.`, { icon: '📌' });
    } catch {
        window.showToast?.('Could not keep those files. Please try again.', { icon: '⚠️' });
    }
};

// ── Detach from scheduled post (US3) ─────────────────────────────
window._mcPromptDetach = function (assetId) {
    _assetToDetach = assetId;
    // Find asset
    const all = [...(_assets.scheduled || [])];
    const asset = all.find(a => a.id === assetId);
    const warningEl = document.getElementById('detach-warning');
    if (asset?.scheduledPostId) {
        warningEl.textContent = `Post #${asset.scheduledPostId} will be flagged as "Draft / Requires Attention" if it cannot exist without this asset.`;
        warningEl.classList.remove('hidden');
    } else {
        warningEl.classList.add('hidden');
    }
    document.getElementById('modal-detach').classList.remove('hidden');
};

async function _doDetach() {
    if (!_assetToDetach) return;
    try {
        const res = await fetch(`/.netlify/functions/content-assets?id=${_assetToDetach}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'detach' }),
        });
        if (res.ok) {
            document.getElementById('modal-detach').classList.add('hidden');
            _assetToDetach = null;
            await _loadAssets();
        }
    } catch { window.showToast?.('Could not detach. Please try again.', { icon: '⚠️' }); }
}

// ── Helpers ───────────────────────────────────────────────────────
/**
 * Read a local file's pixel dimensions before upload, so content_assets.width/height are populated
 * and the post preview can do a real aspect-ratio check instead of always showing its "we don't
 * know your asset's shape" reminder.
 *
 * Resolves null rather than rejecting for anything we can't measure (audio, links, a codec the
 * browser won't decode) — NULL dimensions are a legitimate "unknown", and the preview treats them
 * as such. Object URLs are always revoked, including on the error path.
 */
function _probeDimensions(file, assetType) {
    return new Promise((resolve) => {
        if (!file || (assetType !== 'image' && assetType !== 'video')) return resolve(null);
        const url = URL.createObjectURL(file);
        const done = (dims) => { URL.revokeObjectURL(url); resolve(dims); };
        // Don't hang the upload on a file the browser struggles with.
        const timer = setTimeout(() => done(null), 5000);
        const finish = (w, h) => {
            clearTimeout(timer);
            done(w > 0 && h > 0 ? { width: w, height: h } : null);
        };
        if (assetType === 'image') {
            const img = new Image();
            img.onload = () => finish(img.naturalWidth, img.naturalHeight);
            img.onerror = () => finish(0, 0);
            img.src = url;
        } else {
            const vid = document.createElement('video');
            vid.preload = 'metadata';
            vid.onloadedmetadata = () => finish(vid.videoWidth, vid.videoHeight);
            vid.onerror = () => finish(0, 0);
            vid.src = url;
        }
    });
}

function _escHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _formatBytes(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function _typeLabel(type) {
    return { image: 'Image', video: 'Video', link: 'Link' }[type] || type;
}

// Which of {your upload, Canva, AI-sourced, AI-generated} an asset is, for the badges in
// _assetRow. Driven by contentAssets.provider (US3 AC3.2 / Epic 1 AI Media Generation):
// 'fal' = generated, 'canva' = the user's own design, 'pexels' (or any other stock provider)
// = sourced, null = user upload.
// Only shown for visual assets — link assets are always user-provided, so no badge adds value.
function _sourceInfo(asset) {
    if (asset.assetType !== 'image' && asset.assetType !== 'video') return null;
    // Whose work this was. content_assets carries no assistant of its own, so the server resolves
    // it from the posts using the asset (content-assets.ts) — which means it is genuinely unknown
    // for media not on any post. "Sourced by Ava" is worth saying; "Sourced by undefined" is not,
    // so each label keeps the generic wording it had as a fallback.
    // Inside an assistant's own My Content tab, media on no post falls back to that assistant's
    // name — it is the one drawing on this library, and "AI Generated" read as nobody's work.
    const who = (typeof asset.assistantName === 'string' ? asset.assistantName.trim() : '') || _hostAssistantName;
    // Branches on _sourceKey rather than re-reading `provider`, so the badge and the Source filter
    // are answering with one rule. Two copies would let a badge say "Created by Ava" on an asset
    // that filtering by Generated then hid.
    const SVG_CANVA = `<svg class="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M4 6h16v12H4V6z"/></svg>`;
    const SVG_SPARK = `<svg class="w-2.5 h-2.5 text-white" fill="currentColor" viewBox="0 0 20 20"><path d="M10 2l1.6 4.8L16 8.4l-4.4 1.6L10 15l-1.6-5-4.4-1.6 4.4-1.6L10 2z"/></svg>`;
    const SVG_SEARCH = `<svg class="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-4.35-4.35M19 11a8 8 0 11-16 0 8 8 0 0116 0z"/></svg>`;
    const SVG_UPLOAD = `<svg class="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="3"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16"/></svg>`;
    switch (_sourceKey(asset)) {
        case 'canva':
            return { label: 'From Canva', badgeClass: 'bg-teal-100 text-teal-700 border-teal-200', chipClass: 'bg-teal-500', icon: SVG_CANVA };
        case 'generated':
            return { label: who ? `Created by ${who}` : 'Created by your assistant', badgeClass: 'bg-pink-50 text-pink-700 border-pink-200', chipClass: 'bg-pink-500', icon: SVG_SPARK };
        case 'sourced':
            return { label: who ? `Sourced by ${who}` : 'Sourced by your assistant', badgeClass: 'bg-blue-50 text-blue-700 border-blue-200', chipClass: 'bg-blue-500', icon: SVG_SEARCH };
        default:
            return { label: 'Your Upload', badgeClass: 'bg-gray-50 text-gray-600 border-gray-200', chipClass: 'bg-gray-500', icon: SVG_UPLOAD };
    }
}

function _typeIcon(type) {
    if (type === 'image') return `<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>`;
    if (type === 'video') return `<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.72v6.56a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
    return `<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>`;
}

function _daysUntilPurge(retentionDate) {
    if (!retentionDate) return 'unknown time';
    const diff = new Date(retentionDate) - Date.now();
    const days = Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
    return days === 0 ? 'less than 1 day' : `${days} day${days !== 1 ? 's' : ''}`;
}

})(); // end IIFE
