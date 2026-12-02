// integrations.js — Connections page controller

// ── Meta app review ──────────────────────────────────────────────
// FALSE since 2026-10-18: Meta verified the app, so any customer can connect Facebook or Instagram
// and the pre-connect modal shows the plain checklist. While it was true (verification pending, all
// 8 permissions at Standard access, so only people holding a role on our Meta app could connect),
// the modal offered to add the customer as a Tester (request-meta-tester.ts) and demoted Continue
// to "already added?". Set it back to true only if Meta ever withdraws Advanced Access.
const META_REVIEW_PENDING = false;

// ── Platform catalogue ───────────────────────────────────────────
const PLATFORMS = [
    {
        id: 'Facebook',
        oauthPlatform: true,
        // platform= tells meta-oauth which product to connect: Facebook stores a standalone
        // 'facebook' Page connection, Instagram stores the linked IG account. Without it the
        // callback can't tell them apart and every Meta connect became an Instagram one.
        oauthUrl: '/.netlify/functions/meta-oauth?action=start&platform=facebook',
        metaApp: true,
        emoji: '📘',
        iconBg: 'bg-blue-600',
        iconText: 'text-white',
        label: 'Facebook',
        tagline: 'Post to your Facebook Page and reach your audience directly.',
        handleLabel: 'Facebook Page URL',
        handlePlaceholder: 'https://facebook.com/yourpagename',
        handleHelp: 'The full URL of the Facebook Page you want this assistant to post to.',
        tokenLabel: 'Page Access Token',
        tokenHelp: 'A token that authorises Be More Swan to post on behalf of your Page. Never expires if generated correctly.',
        steps: [
            { text: 'Open the Meta Graph API Explorer', url: 'https://developers.facebook.com/tools/explorer/' },
            { text: 'Sign in with the Facebook account that has <strong>Admin</strong> access to your Page.' },
            { text: 'Click <strong>"Generate Access Token"</strong> at the top right.' },
            { text: 'From the dropdown, choose your <strong>Page</strong> (not "User Token").' },
            { text: 'Click <strong>"Generate"</strong>, approve all permissions, then copy the token shown.' },
            { text: 'Paste the token into the field below.' },
        ],
        note: 'You must be an Admin of the Facebook Page. If your page does not appear in the dropdown, check your role in Page Settings → Page Roles.',
        // Shown BEFORE redirecting to Meta's OAuth dialog — if this setup is missing,
        // Facebook shows an error page instead of connecting, so we front-load it here.
        preConnect: {
            intro: 'You\'ll be sent to Facebook to approve the connection. Check these first:',
            steps: [
                { text: 'You need a Facebook <strong>Page</strong> for your business — a personal profile can\'t be used. Create one here if you don\'t have one yet.', url: 'https://www.facebook.com/pages/create' },
                { text: 'The Facebook account you sign in with must have <strong>Admin (full control)</strong> access to that Page — check under Page Settings → Page access.' },
                { text: 'When Facebook asks for permissions, <strong>approve everything requested</strong> — declining any permission stops us from posting for you.' },
            ],
            note: 'If any of these steps are incomplete, Facebook will show an error instead of connecting. Finish the checklist, then come back and try again.',
        },
    },
    {
        id: 'Instagram',
        oauthPlatform: true,
        oauthUrl: '/.netlify/functions/meta-oauth?action=start&platform=instagram',
        metaApp: true,
        emoji: '📸',
        iconBg: 'bg-gradient-to-br from-purple-600 via-pink-500 to-orange-400',
        iconText: 'text-white',
        label: 'Instagram',
        tagline: 'Publish posts, Reels, and Stories to your Instagram Business account.',
        handleLabel: 'Instagram Username',
        handlePlaceholder: '@yourbrand',
        handleHelp: 'Your Instagram username. The account must be a Business or Creator account.',
        tokenLabel: 'Instagram Access Token',
        tokenHelp: 'Instagram uses the same Meta API as Facebook. If you have already connected Facebook, the same token works here.',
        steps: [
            { text: 'Make sure your Instagram is a <strong>Business</strong> or <strong>Creator</strong> account — go to Instagram → Settings → Account → Switch to Professional Account if needed.' },
            { text: 'In Instagram Settings, go to <strong>Account → Linked Accounts</strong> and connect it to your Facebook Page.' },
            { text: 'Open the Meta Graph API Explorer', url: 'https://developers.facebook.com/tools/explorer/' },
            { text: 'Sign in and generate a <strong>Page Access Token</strong> for the connected Facebook Page (this token covers Instagram too).' },
            { text: 'Copy the token and paste it below.' },
        ],
        note: 'Personal Instagram accounts cannot be used with third-party tools — the account must be Business or Creator and linked to a Facebook Page.',
        // Shown BEFORE redirecting to Meta's OAuth dialog. Instagram connects THROUGH
        // Facebook, so users who haven't done the Meta-side setup land on a Facebook
        // error page — this checklist catches that before they leave our site.
        preConnect: {
            intro: 'Instagram connects through Facebook, so a little Meta setup is needed first:',
            steps: [
                { text: 'Switch your Instagram to a <strong>Professional</strong> account: Instagram app → Settings → Account type and tools → <strong>Switch to Professional Account</strong> → choose Business or Creator.' },
                { text: 'You need a Facebook <strong>Page</strong> for your business. Create one here if you don\'t have one yet.', url: 'https://www.facebook.com/pages/create' },
                { text: 'Link your Instagram to that Facebook Page: Instagram → <strong>Edit Profile → Page → Connect</strong> (or from the Page: Settings → Linked Accounts → Instagram).' },
                { text: 'The Facebook account you sign in with must have <strong>Admin (full control)</strong> access to that Page.' },
                { text: 'When Facebook asks for permissions, <strong>approve everything requested</strong> — declining any permission stops us from publishing your posts.' },
            ],
            note: 'If any of these steps are incomplete, Facebook will show an error instead of connecting your account. Finish the checklist, then come back and try again.',
        },
    },
    {
        id: 'LinkedIn',
        oauthPlatform: true,
        oauthUrl: '/.netlify/functions/social-oauth-init?platform=linkedin',
        emoji: '💼',
        iconBg: 'bg-blue-700',
        iconText: 'text-white',
        label: 'LinkedIn',
        tagline: 'Share thought leadership and company updates from your own feed.',
        handleLabel: 'LinkedIn Profile URL',
        handlePlaceholder: 'https://linkedin.com/in/yourname',
        handleHelp: 'Your personal LinkedIn profile URL — posts are published to your own feed.',
        tokenLabel: 'LinkedIn Access Token',
        tokenHelp: 'An OAuth 2.0 access token from the LinkedIn Developer Portal.',
        steps: [
            { text: 'Go to LinkedIn Developer Portal', url: 'https://www.linkedin.com/developers/apps/new' },
            { text: 'Click <strong>"Create App"</strong>. Give it a name and associate it with your Company Page.' },
            { text: 'In the App, go to the <strong>"Products"</strong> tab and add <strong>Sign In with LinkedIn using OpenID Connect</strong> and <strong>Share on LinkedIn</strong>. These grant <code>openid</code>, <code>profile</code>, <code>email</code> and <code>w_member_social</code>.' },
            { text: 'Go to the <strong>"OAuth 2.0 Tools"</strong> tab and click <strong>"Create token"</strong> with those scopes.' },
            { text: 'Copy the access token and paste it below.' },
        ],
        // Which note shows depends on whether Company Page posting is switched on (_linkedinPages, from
        // linkedinPageAccessEnabled()). The old single note said Community Management access had "not been
        // granted yet" — untrue since 2026-11 (Development Tier), and wrong wherever page posting is on.
        note: 'Posts are published to your personal LinkedIn feed.',
        notePages: 'Posts go to your personal LinkedIn feed, or to a Company Page you’re an admin of — you choose which when you connect. A Company Page also brings each post’s results and its comments back here, so you can reply as the Page.',
    },
    {
        id: 'X',
        oauthPlatform: true,
        oauthUrl: '/.netlify/functions/social-oauth-init?platform=x',
        emoji: '✕',
        iconBg: 'bg-gray-950',
        iconText: 'text-white',
        label: 'X (Twitter)',
        tagline: 'Post threads, replies, and real-time content to X.',
        handleLabel: 'X Username',
        handlePlaceholder: '@yourbrand',
        handleHelp: 'Your X username with or without the @.',
        tokenLabel: 'Bearer Token',
        tokenHelp: 'A Bearer Token from the X Developer Portal gives read and write access to your account.',
        steps: [
            { text: 'Go to the X Developer Portal', url: 'https://developer.twitter.com/en/portal/dashboard' },
            { text: 'Sign in (or create a free developer account — it takes about 2 minutes).' },
            { text: 'Create a new <strong>Project</strong> and <strong>App</strong> inside it.' },
            { text: 'In your App settings, go to <strong>"User authentication settings"</strong> and enable <strong>Read and Write</strong> permissions.' },
            { text: 'Go to <strong>"Keys and Tokens"</strong> and copy the <strong>Bearer Token</strong>.' },
            { text: 'Paste it into the field below.' },
        ],
        note: 'X requires a free Developer account. The sign-up takes a few minutes and asks what you plan to build — describe it as "scheduling and publishing social media posts".',
    },
    {
        id: 'Threads',
        oauthPlatform: true,
        // Threads connects through the universal integrations router (/api/oauth/:provider/connect),
        // not social-oauth-init like the four platforms above — its token lives in
        // workspace_integrations. See resolveSocialCredentials for how publishing bridges the two.
        oauthUrl: '/api/oauth/threads/connect',
        emoji: '@',
        iconBg: 'bg-gray-950',
        iconText: 'text-white',
        label: 'Threads',
        tagline: 'Join the conversation with short, text-first posts on Threads.',
        handleLabel: 'Threads Username',
        handlePlaceholder: '@yourbrand',
        handleHelp: 'Your Threads username. It matches the Instagram account the profile was created from.',
        tokenLabel: 'Threads Access Token',
        tokenHelp: 'Issued automatically when you connect — no manual token needed.',
        steps: [
            { text: 'Click <strong>Connect</strong> and sign in with the Instagram account your Threads profile belongs to.' },
            { text: 'Approve the permissions Threads asks for so posts can be published on your behalf.' },
        ],
        note: 'Threads posts are limited to 500 characters — the composer will warn you before you go over.',
        // Threads profiles are created from an Instagram account, so the common failure is a user
        // trying to connect with a Facebook/Threads-less login and landing on a Meta error page.
        preConnect: {
            intro: 'You\'ll be sent to Meta to approve the connection. Check these first:',
            steps: [
                { text: 'You need an existing <strong>Threads profile</strong>. Create one from the Instagram app or at threads.net if you don\'t have one yet.', url: 'https://www.threads.net/' },
                { text: 'Sign in with the <strong>Instagram account that owns the Threads profile</strong> — not a Facebook Page login.' },
                { text: 'When Meta asks for permissions, <strong>approve everything requested</strong> — declining any permission stops us from publishing your posts.' },
            ],
            note: 'If any of these steps are incomplete, Meta will show an error instead of connecting. Finish the checklist, then come back and try again.',
        },
    },
    {
        id: 'YouTube',
        oauthPlatform: true,
        // Like Threads, YouTube's token lives in workspace_integrations via the universal router.
        oauthUrl: '/api/oauth/youtube/connect',
        emoji: '▶',
        iconBg: 'bg-red-600',
        iconText: 'text-white',
        label: 'YouTube',
        tagline: 'Upload videos and Shorts to your channel.',
        handleLabel: 'YouTube Channel URL',
        handlePlaceholder: 'https://youtube.com/@yourchannel',
        handleHelp: 'The URL of the channel you want this assistant to upload to.',
        tokenLabel: 'YouTube Access Token',
        tokenHelp: 'Issued automatically when you connect — no manual token needed.',
        steps: [
            { text: 'Click <strong>Connect</strong> and sign in with the Google account that owns the channel.' },
            { text: 'Approve the upload permission so videos can be published on your behalf.' },
        ],
        // Set expectations up front: YouTube is the one platform the assistant cannot draft for,
        // because every drafter produces still images rather than video.
        note: 'YouTube posts need a video file — attach one in the composer. Your assistant will not draft YouTube posts on its own.',
        preConnect: {
            // The modal's heading defaults to "Set this up in Meta first" — right for the three Meta
            // platforms, wrong here (SWAN-5). Every non-Meta checklist names its own.
            heading: 'Check these before you go to Google',
            intro: 'You\'ll be sent to Google to approve the connection. Check these first:',
            steps: [
                { text: 'Sign in with the Google account that <strong>owns the channel</strong> — an account with only viewing access cannot upload.' },
                { text: 'Your channel must be <strong>verified</strong> to upload videos longer than 15 minutes.', url: 'https://www.youtube.com/verify' },
                { text: 'When Google asks for permission to <strong>manage your YouTube videos</strong>, approve it — declining stops us from uploading.' },
            ],
            note: 'Google may warn that the app is not verified while our review is pending. Choose "Advanced" → "Go to Be More Swan" to continue.',
        },
    },
];

// ── Inbound source catalogue ─────────────────────────────────────
// Sources are connectors assistants read FROM, never write to — the opposite direction to
// PLATFORMS above. They differ in three ways that _sourceCard() encodes: no social handle is
// required to connect (the handle gate is a publishing concern), there is no "Use for this
// assistant" toggle (connecting is workspace-wide — an inbound library isn't per-assistant
// state), and the CTA leads to browsing rather than publishing.
//
// serviceName here must match the CONNECTOR_CATEGORY key in src/utils/connection-map.ts
// (lowercased), which is what the server returns in `allowedServices`.
const SOURCES = [
    {
        id: 'canva',
        label: 'Canva',
        emoji: '🎨',
        // bg-teal-100 is in the compiled style.css; bg-cyan-100 is NOT, and an uncompiled
        // Tailwind class renders as no background at all.
        iconBg: 'bg-teal-100',
        iconText: 'text-teal-700',
        oauthUrl: '/api/oauth/canva/connect',
        tagline: 'Bring your Canva designs into your Content Library, so this assistant can use them in posts and articles.',
        headline: 'Import designs from Canva',
    },
];

// When this grid is rendered inside the Assistant Settings slide-over (assistant-detail.html),
// every connector popup opens on top of a drawer that is still covering the right half of the
// screen — and the modals are z-50 against the drawer's z-9001, so they render behind it.
// Close the drawer first: the popup becomes the one thing on screen, and the drawer's own
// close path flushes any pending profile save. No-op on the standalone Connections page.
function _closeDrawerForModal() {
    if (!document.body.classList.contains('brief-drawer-open')) return;
    window._closeBriefDrawer?.();
}

// Sources connect straight through the OAuth router — no pre-connect checklist and no handle
// gate, so unlike _intStartOAuth there is nothing to interstitial.
window._intConnectSource = function (sourceId) {
    const source = SOURCES.find(s => s.id === sourceId);
    if (source) window.location.href = _withAssistantId(source.oauthUrl);
};

// Canva is the only source with a picker, so this is deliberately Canva-specific rather than
// dispatching on sourceId — a second source would need its own browser anyway.
// Imports land in My Content, not on this tab, so there is nothing here to re-render: confirm
// what arrived and name where it went, otherwise the modal just closes and looks like a no-op.
// CanvaBrowser is loaded by workspace.html, which hosts this tab as a fragment.
window._intBrowseCanvaDesigns = function () {
    if (!window.CanvaBrowser) return;
    _closeDrawerForModal();
    window.CanvaBrowser.open({
        // Count items, not designs: the importer writes one asset per PAGE, so a 2-page
        // presentation lands as 2 items and "2 designs" would contradict what the user picked.
        onImported: (assetIds) => {
            const n = assetIds.length;
            window.showToast?.(`${n} item${n > 1 ? 's' : ''} imported to My Content.`, { icon: '✅' });
        },
    });
};

let _connToDelete = null;
let _userConnections = [];
// Services this person disconnected on purpose whose row is GONE (Threads, YouTube — their
// disconnect deletes the row). Server: src/utils/deliberate-disconnects.ts. Read only by the
// "Connect <platform>?" pop-up.
let _disconnectedServices = new Set();
// Monthly X posting usage { used, allowance, remaining } (Phase 1) — drives the X-card gauge.
let _xCredits = null;
// True when LinkedIn Company Page posting is switched on server-side (linkedinPageAccessEnabled()).
// Off, LinkedIn connects to the member's personal feed only, exactly as before.
let _linkedinPages = false;
const _LINKEDIN_PAGE_OAUTH_URL = '/.netlify/functions/social-oauth-init?platform=linkedin_page';

// A platform's setup note: its Company Page wording where page posting is switched on, else the plain one.
function _platformNote(platform) {
    return (_linkedinPages && platform && platform.notePages) || (platform && platform.note) || '';
}

// A slim usage gauge for the X card: "X posts this month — used / total", where total = monthly
// allowance + any purchased (non-expiring) bonus. Bar turns amber near the cap, red when spent.
// Includes a "Buy credits" affordance (Phase 2 booster packs).
function _xUsageGauge(platform) {
    if (platform.id !== 'X' || !_xCredits || _xCredits.allowance <= 0) return '';
    const used = Math.max(0, _xCredits.used);
    const bonus = Math.max(0, _xCredits.bonus || 0);
    const total = _xCredits.allowance + bonus;
    const remaining = Math.max(0, _xCredits.remaining != null ? _xCredits.remaining : (total - used));
    const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 100;
    const spent = remaining <= 0;
    const near = !spent && pct >= 80;
    const barColor = spent ? 'bg-red-500' : near ? 'bg-amber-500' : 'bg-emerald-600';
    const textColor = spent ? 'text-red-700' : near ? 'text-amber-700' : 'text-gray-500';
    const note = spent
        ? 'Monthly limit reached — new X posts pause until you add credits or it resets next month.'
        : `${remaining} left${bonus ? ` (incl. ${bonus} purchased)` : ''} · links cost 13×.`;
    return `
        <div class="mt-1">
            <div class="flex items-center justify-between text-[11px] font-semibold ${textColor} mb-1">
                <span>X posts this month</span><span>${used} / ${total}</span>
            </div>
            <div class="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden"><div class="h-full ${barColor} rounded-full" style="width:${pct}%"></div></div>
            <div class="flex items-center justify-between mt-1 gap-2">
                <p class="text-[11px] ${textColor} min-w-0 truncate">${_esc(note)}</p>
                <button type="button" onclick="window._xOpenBuyCredits()" class="shrink-0 text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer">Buy credits</button>
            </div>
        </div>`;
}

// Booster-pack picker (Phase 2). Prices/currencies MIRROR X_CREDIT_PACKS + xPackPrice in
// src/utils/ai-credits.ts — keep in sync. The server re-prices authoritatively, so any drift fails
// safe (display-only). Currency follows the user's pricing-page choice (localStorage 'aura_currency').
const _X_PACK_PRICES = {
    x_small:  { credits: 500,  prices: { GBP: 1200, USD: 1500,  EUR: 1300, AUD: 2200,  CAD: 1900 } },
    x_medium: { credits: 1500, prices: { GBP: 3000, USD: 3800,  EUR: 3300, AUD: 5500,  CAD: 4800 } },
    x_large:  { credits: 5000, prices: { GBP: 9000, USD: 11500, EUR: 9900, AUD: 16500, CAD: 14500 } },
};
const _X_CUR_SYMBOL = { GBP: '£', USD: '$', EUR: '€', AUD: 'A$', CAD: 'C$' };
function _xCurrency() {
    let c = 'GBP';
    try { c = (localStorage.getItem('aura_currency') || 'GBP').toUpperCase(); } catch { /* ignore */ }
    return _X_CUR_SYMBOL[c] ? c : 'GBP';
}
function _xFmtPrice(packId, currency) {
    const p = _X_PACK_PRICES[packId];
    const minor = p && p.prices[currency] != null ? p.prices[currency] : p.prices.GBP;
    return `${_X_CUR_SYMBOL[currency] || '£'}${(minor / 100).toLocaleString()}`;
}
window._xOpenBuyCredits = function () {
    const existing = document.getElementById('x-buy-credits-modal');
    if (existing) existing.remove();
    const currency = _xCurrency();
    const modal = document.createElement('div');
    modal.id = 'x-buy-credits-modal';
    modal.className = 'fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 p-4';
    modal.innerHTML = `
      <div class="bg-white rounded-2xl shadow-xl max-w-sm w-full p-5" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between mb-1">
          <h3 class="text-base font-bold text-gray-900">Buy X posting credits</h3>
          <button type="button" onclick="document.getElementById('x-buy-credits-modal').remove()" class="text-gray-400 hover:text-gray-600 cursor-pointer text-lg leading-none">&times;</button>
        </div>
        <p class="text-xs text-gray-500 mb-4">Top up your X allowance. Purchased credits don’t expire and are used after your monthly allowance. A link post costs 13 credits; a text post costs 1.</p>
        <div class="flex flex-col gap-2">
          ${Object.keys(_X_PACK_PRICES).map(id => `
            <button type="button" onclick="window._xBuyCredits('${id}', this)" class="btn-secondary flex items-center justify-between w-full px-4 py-3 border rounded-xl transition cursor-pointer text-left">
              <span class="text-sm font-bold text-gray-800">${_X_PACK_PRICES[id].credits.toLocaleString()} X credits</span>
              <span class="text-sm font-bold text-emerald-700">${_xFmtPrice(id, currency)}</span>
            </button>`).join('')}
        </div>
        <p id="x-buy-credits-err" class="hidden text-xs font-semibold text-red-600 mt-3"></p>
      </div>`;
    modal.onclick = () => modal.remove();
    document.body.appendChild(modal);
};
window._xBuyCredits = async function (packId, btn) {
    const err = document.getElementById('x-buy-credits-err');
    if (err) { err.classList.add('hidden'); err.textContent = ''; }
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }
    try {
        const res = await fetch('/.netlify/functions/create-x-credit-checkout', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ packId, currency: _xCurrency() }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.url) { window.location.href = data.url; return; }
        throw new Error(data.error || 'Could not start checkout.');
    } catch (e) {
        if (err) { err.textContent = e.message || 'Could not start checkout.'; err.classList.remove('hidden'); }
        if (btn) { btn.disabled = false; btn.style.opacity = ''; }
    }
};

// ── Per-assistant relevance ──────────────────────────────────────
// The relevance policy is owned and ENFORCED server-side (src/utils/connection-map.ts).
// The page passes the selected assistantId to the integrations GET and renders only the
// connectors the server returns in `allowedServices` — no policy is duplicated here.
const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let _assistants = [];
let _selectedAssistantId = null;
let _allowedServices = null; // null = no assistant scope → show all
// Supported external tools for the scoped assistant (from the server's connection-map).
// Includes categories with no live connector yet (available:false → "coming soon").
let _supportedTools = [];
// Read by the assistant detail page to fold supported tools into "Your Onboarding Answers".
window._intGetSupportedTools = () => _supportedTools;
// Display names of connectors the workspace has actively connected (for the summary).
window._intGetConnectedServices = () =>
    _userConnections.filter(c => c.status === 'active').map(c => c.serviceName);

// Per-assistant "Use for this assistant" toggle state (set when rendered inside the
// assistant detail Connections tab via initAssistantConnections). Connections are a
// shared org pool; this set is which connection IDs THIS assistant actually uses.
let _assistantScoped = false;
let _assistantSelectedIds = new Set();

// Blog syndication destinations (Ghost, WordPress, Dev.to, Hashnode, WordPress.com) — the `cms`
// category. These are NOT OAuth connectors: they live in their own subsystem (connect-blog-destination
// + src/utils/blog-destinations) and are connected by a paste form (or OAuth for WordPress.com), so
// they get their own loader/cards/handlers rather than riding the _userConnections path above.
let _blogDestinations = [];
// The Swan Index entry, kept apart from _blogDestinations: it is not a connector the workspace
// controls any more, but the author still owns their byline (see _swanBylineCard).
let _swanDest = null;
// The `cms` category is live for this assistant (blog writer) — the server marks it available.
function _cmsIsLive() {
    return _supportedTools.some(t => t && t.key === 'cms' && t.available === true);
}
// Outreach mailboxes (Gmail, Outlook) — the `email` category, for the roles that send from the
// user's own inbox. Like blog destinations these are NOT system_connections: the grant lives in
// workspace_integrations, so the server sends their state separately as `mailboxProviders` and
// they get their own card renderer rather than riding the _userConnections path.
let _mailboxProviders = [];
// Google Search Console (the `search_console` category). Like the mailboxes, the grant lives in
// workspace_integrations, so the server sends its state separately as `searchConsole` — null when
// the assistant's policy does not include the category. It is a READ connector: nothing is ever
// published to it, which is why its card speaks of what it pulls IN, not what it sends out.
let _searchConsole = null;
// The Note Taker's meeting apps (Google Meet), sent only while the meeting_pickup flag is on for the workspace.
let _meetingApps = null;
const MAILBOX_CATALOG = {
    gmail: {
        label: 'Gmail',
        emoji: '✉️',
        iconBg: 'bg-red-100',
        iconText: 'text-red-700',
        account: 'Gmail or Google Workspace',
        tagline: 'Emails you approve go out from your own inbox.',
        // Google's consent screen reads "Be More Swan wants access to your Google Account", which
        // users setting a client up have read as being asked to sign into US. Say what the screen
        // is before they meet it, and which account to pick — the grant decides the send-from
        // mailbox, and it has to be a Google-hosted one.
        note: 'Sign in with the Google account your emails should come from. Google’s screen names Be More Swan as the app asking for access — it is not a Be More Swan login.',
    },
    outlook: {
        label: 'Outlook',
        emoji: '📨',
        iconBg: 'bg-blue-100',
        iconText: 'text-blue-700',
        account: 'Outlook, Microsoft 365 or a personal Microsoft account',
        tagline: 'Emails you approve go out from your own mailbox.',
        // Microsoft publisher verification is still pending, so a work/school tenant may refuse
        // consent until an administrator approves it. Personal and own-tenant accounts connect fine.
        note: 'Sign in with the Microsoft account your emails should come from. On a work or school account, your IT administrator may need to approve the connection first.',
    },
};

// serviceName slug → short platform key stored in context.primary_platforms
const PLATFORM_KEY_MAP = { facebook: 'fb', instagram: 'ig', linkedin: 'li', x: 'x', twitter: 'x', tiktok: 'tt', youtube: 'yt', threads: 'th', pinterest: 'pin' };

// Match a stored connection serviceName (e.g. 'x', 'linkedin' — lowercase from the OAuth
// callback) against a PLATFORMS id (e.g. 'X', 'LinkedIn' — capitalised). Case-insensitive,
// and treats x/twitter as the same platform via PLATFORM_KEY_MAP.
function _serviceMatchesPlatform(serviceName, platformId) {
    const s = String(serviceName || '').toLowerCase();
    const p = String(platformId || '').toLowerCase();
    if (s === p) return true;
    return !!PLATFORM_KEY_MAP[s] && PLATFORM_KEY_MAP[s] === PLATFORM_KEY_MAP[p];
}
// Social handles captured on Business Information (lowercase platform slug → handle).
// A platform can only be connected once a handle has been entered there.
let _socialHandles = {};

async function _loadSocialHandles() {
    try {
        const res = await fetch('/.netlify/functions/organisation-profile');
        if (res.ok) {
            const { profile } = await res.json();
            _socialHandles = (profile && profile.socialHandles) || {};
        }
    } catch { /* non-fatal — gating falls back to "add handle first" */ }
}

function _handleFor(platform) {
    const key = (platform.id || '').toLowerCase();
    const v = _socialHandles[key];
    if (!(typeof v === 'string' && v.trim())) return '';
    // Business Information saves a full profile URL; the Connect form asks for "@name" on some
    // platforms and a link on others, so hand it the shape its label asks for.
    return window.SocialProfileUrl ? (window.SocialProfileUrl.handleForConnect(key, v) || v.trim()) : v.trim();
}

function _relevantPlatforms() {
    if (!_allowedServices) return PLATFORMS;
    // Server returns lowercase serviceNames ('facebook'); PLATFORMS ids are capitalised
    // ('Facebook'). Compare case-insensitively so the allow-list actually matches.
    const allow = new Set(_allowedServices.map(s => String(s).toLowerCase()));
    return PLATFORMS.filter(p => allow.has(String(p.id).toLowerCase()));
}

function _relevantSources() {
    if (!_allowedServices) return SOURCES;
    const allow = new Set(_allowedServices.map(s => String(s).toLowerCase()));
    return SOURCES.filter(s => allow.has(String(s.id).toLowerCase()));
}

// Append the selected assistant so the OAuth flow binds the connection to it (and the server
// can enforce relevance). The separator is computed rather than assumed: the older platforms
// route through social-oauth-init/meta-oauth and already carry a query string, but the
// /api/oauth/:provider/connect routes (Threads, and any future workspace-integration platform)
// do not — a hardcoded '&' produced '…/connect&assistantId=3', which the rewrite never matches.
// Every connect link on this grid goes through here, not just the social platforms: the id is
// what oauth-integrations.ts reads back out of the signed state to return the user to the
// assistant's Connections tab (/workspace.html?oauth_success=…&assistantId=…). A connect URL
// built without it falls through to the standalone integrations page, which is nowhere near
// where the user started.
function _withAssistantId(url) {
    if (!_selectedAssistantId) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}assistantId=${encodeURIComponent(_selectedAssistantId)}`;
}

function _oauthUrl(platform) {
    return _withAssistantId(platform.oauthUrl);
}

// The connect URL for a lowercase platform key ('facebook', 'instagram', 'linkedin', 'x'), for
// callers outside this page's own cards: the tenant-collision "Move it here" button (workspace.html)
// re-runs the connect once the account has been freed. Skips the pre-connect checklist on purpose:
// the person has just been through it.
window._intOAuthUrlFor = function (platformKey) {
    // Only a Company Page can collide (a personal profile is exempt), so "Move it here" for LinkedIn
    // re-runs the Page connect.
    if (_linkedinPages && String(platformKey || '').toLowerCase() === 'linkedin') return _withAssistantId(_LINKEDIN_PAGE_OAUTH_URL);
    const platform = PLATFORMS.find(p => p.oauthPlatform && p.id.toLowerCase() === String(platformKey || '').toLowerCase());
    return platform ? _oauthUrl(platform) : null;
};

// Instagram Business accounts authenticate via Meta's Facebook Login (there is no
// separate Instagram-only OAuth dialog), so "Connect with Instagram" lands on a
// facebook.com screen asking the user to log into Facebook and pick the linked Page.
// Without warning, that reads as a bug ("I clicked Instagram and it opened Facebook").
// Surface the existing platform note first so the redirect is expected, not surprising.
window._intStartOAuth = function (platformId) {
    const platform = PLATFORMS.find(p => p.id === platformId);
    if (!platform) return;
    // Platforms with a preConnect checklist (Meta) go via the setup modal first —
    // skipping it lands unprepared users on a raw Facebook error page. The Instagram
    // checklist also covers the "connects through Facebook" warning below.
    if (platform.preConnect) { window._intOpenPreConnect(platformId); return; }
    // LinkedIn with Company Pages on: ask where posts go. Every Connect / Reconnect button on the
    // card and the assistant row comes through here, so this is the one place the choice is made.
    if (platform.id === 'LinkedIn' && _linkedinPages && typeof window.choiceModal === 'function') {
        _closeDrawerForModal();
        const current = _userConnections.find(c => String(c.serviceName).toLowerCase() === 'linkedin');
        const options = [
            { value: 'page', label: 'A Company Page', description: 'Posts appear on your business’s LinkedIn Page. You must be an admin of the Page.' },
            { value: 'member', label: 'My personal profile', description: 'Posts appear on your own LinkedIn feed.' },
        ];
        // Reconnecting a personal-feed connection: keep that the first answer.
        if (current && !_isLinkedInPage(current)) options.reverse();
        window.choiceModal('Where should your LinkedIn posts go?', options, { title: 'Connecting LinkedIn' }).then(choice => {
            if (choice === 'page') window.location.href = _withAssistantId(_LINKEDIN_PAGE_OAUTH_URL);
            else if (choice === 'member') window.location.href = _oauthUrl(platform);
        });
        return;
    }
    if (platform.id === 'Instagram' && typeof window.showConfirmModal === 'function') {
        _closeDrawerForModal();
        window.showConfirmModal(
            `Instagram connects through Meta's Facebook Login — you'll be asked to log into Facebook and choose the Facebook Page linked to your Instagram account. ${platform.note}`,
            () => { window.location.href = _oauthUrl(platform); },
            { title: 'Connecting Instagram', confirmLabel: 'Continue to Facebook', cancelLabel: 'Cancel', confirmColor: '#059669' }
        );
        return;
    }
    window.location.href = _oauthUrl(platform);
};

async function _loadAssistantsForFilter() {
    const bar = document.getElementById('conn-assistant-bar');
    const sel = document.getElementById('conn-assistant-select');
    try {
        const res = await (window.bmsCachedFetch ? window.bmsCachedFetch.assistants() : fetch('/.netlify/functions/get-assistants'));
        if (res.ok) {
            const data = await res.json();
            _assistants = (data.assistants || []).filter(a => a.isActive !== false);
        }
    } catch { /* non-fatal */ }
    if (!sel) return;
    if (!_assistants.length) { if (bar) bar.classList.add('hidden'); return; }
    sel.innerHTML = _assistants.map(a =>
        `<option value="${a.id}">${_esc(a.name)}${a.role ? ' — ' + _esc(a.role) : ''}</option>`).join('');
    const urlId = new URLSearchParams(location.search).get('assistantId');
    _selectedAssistantId = (urlId && _assistants.some(a => String(a.id) === urlId)) ? urlId : String(_assistants[0].id);
    sel.value = _selectedAssistantId;
    if (bar) bar.classList.remove('hidden');
    if (!sel.dataset.bound) {
        sel.dataset.bound = '1';
        sel.addEventListener('change', () => { _selectedAssistantId = sel.value; _loadConnections(); });
    }
}

// ── Init ─────────────────────────────────────────────────────────
window.initIntegrations = async function () {
    await _loadSocialHandles();
    await _loadAssistantsForFilter();
    await _loadConnections();

};

// ── Init inside the assistant detail Connections tab ─────────────
// Drives the same grid/modals as the standalone page, but scoped to ONE assistant
// (no dropdown) and with a per-assistant "Use for this assistant" toggle on each
// connected card. Connections remain a shared org pool.
window.initAssistantConnections = async function (assistantId, currentData) {
    _selectedAssistantId = String(assistantId);
    _assistantScoped = true;
    window._intLoadConnections = _loadConnections; // let the revoke-all flow refresh the grid
    window._intRenderConnections = _renderConnectionsGrid; // redraw only — see _renderConnectionsGrid
    _assistantSelectedIds = new Set([
        ...((currentData?.configuration?.appliedDefaults?.platforms) || []).map(Number),
        ...((window.cachedContext?.linked_integrations) || []).map(Number),
    ]);

    // The assistant page's ticket (assistants.js _detailTicket): a slow load for the assistant the
    // user just left must not draw its connections into the next one's card.
    const stale = typeof window._detailTicket === 'function' ? window._detailTicket() : () => false;
    await _loadSocialHandles();
    if (stale()) return;
    await _loadConnections(stale);

};

// Save feedback for the Connections drawer header.
const _SAVE_STATUS_IDS = ['platforms-save-status'];
function _setPlatformSaveStatus(text) {
    _SAVE_STATUS_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    });
}

// Persist the per-assistant "Use for this assistant" toggle. Mirrors the old
// _renderPlatformsTab save: recompute primary_platforms slugs + linked_integrations
// + appliedDefaults.platforms, then PUT update-assistant-context.
window._intToggleUseForAssistant = async function (connId, checked) {
    connId = Number(connId);
    // An EMPTY selection means "draft for every connected platform" (assistant-platform-selection.ts),
    // so switching the last live platform off would widen drafting, not stop it. Refuse it, put the
    // switch back, and say what does stop posting. The chat's platforms card refuses the same thing.
    if (!checked) {
        const liveOn = _userConnections.filter(c => c.status === 'active' && c.userId && _assistantSelectedIds.has(c.id));
        if (liveOn.length === 1 && liveOn[0].id === connId) {
            _renderConnectionsGrid();
            const msg = 'This assistant needs at least one platform switched on. With none on, it would draft for every connected platform, not none. To stop posting, pause the assistant instead.';
            if (typeof window.alertModal === 'function') window.alertModal(msg, { title: 'Keep one platform on' });
            else _setPlatformSaveStatus(msg);
            return;
        }
    }
    if (checked) _assistantSelectedIds.add(connId); else _assistantSelectedIds.delete(connId);
    const checkedIds = Array.from(_assistantSelectedIds);
    const activeConns = _userConnections.filter(c => c.status === 'active' && c.userId);
    const checkedKeys = activeConns
        .filter(c => checkedIds.includes(c.id))
        .map(c => PLATFORM_KEY_MAP[c.serviceName.toLowerCase()] || c.serviceName.toLowerCase());

    _setPlatformSaveStatus('Saving…');
    try {
        const updatedContext = { ...(window.cachedContext || {}), primary_platforms: checkedKeys, linked_integrations: checkedIds };
        const r = await fetch('/.netlify/functions/update-assistant-context', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assistantId: parseInt(_selectedAssistantId), newContext: updatedContext, appliedDefaults: { platforms: checkedIds } }),
        });
        if (r.ok) {
            window.cachedContext = updatedContext;
            // The detail page keeps its own copy for its autosave — tell it, or the next autosave
            // there writes the old switches back (assistants.js, assistant:platformsChanged).
            document.dispatchEvent(new CustomEvent('assistant:platformsChanged', { detail: { assistantId: Number(_selectedAssistantId), primary_platforms: checkedKeys, linked_integrations: checkedIds } }));
            _setPlatformSaveStatus('✓ Saved');
            setTimeout(() => {
                const el = document.getElementById('platforms-save-status');
                if (el && el.textContent === '✓ Saved') _setPlatformSaveStatus('');
            }, 2500);
        } else {
            _setPlatformSaveStatus('Error saving');
        }
    } catch {
        _setPlatformSaveStatus('Error saving');
    }
};

// The switches changed from the assistant's chat (platforms card → update-assistant-context.ts).
// Repaint them if this is that assistant's Connections card. Bound once at load on document; also
// fired by the switch itself above, where the state is already current and this is a no-op redraw.
document.addEventListener('assistant:platformsChanged', (e) => {
    const d = e.detail || {};
    if (!_assistantScoped || Number(_selectedAssistantId) !== Number(d.assistantId) || !Array.isArray(d.linked_integrations)) return;
    _assistantSelectedIds = new Set(d.linked_integrations.map(Number));
    window.cachedContext = { ...(window.cachedContext || {}), primary_platforms: d.primary_platforms || [], linked_integrations: d.linked_integrations };
    _renderConnectionsGrid();
});

// ── Load & render platform cards ─────────────────────────────────
// isStale: only from initAssistantConnections. Other callers pass nothing (or an Event, as a listener).
async function _loadConnections(isStale) {
    const stale = () => typeof isStale === 'function' && isStale();
    const grid = document.getElementById('connections-grid');
    if (!grid) return;

    try {
        const url = _selectedAssistantId
            ? `/.netlify/functions/integrations?assistantId=${encodeURIComponent(_selectedAssistantId)}`
            : '/.netlify/functions/integrations';
        const res = await fetch(url);
        if (!res.ok) throw new Error('fetch failed');
        const data = await res.json();
        if (stale()) return;
        _userConnections = (data.connections || []).filter(c => c.userId !== null);
        _disconnectedServices = new Set((Array.isArray(data.disconnectedServices) ? data.disconnectedServices : []).map(v => String(v).toLowerCase()));
        // Server-authoritative relevance allow-list (undefined when no assistant scope).
        _allowedServices = Array.isArray(data.allowedServices) ? data.allowedServices : null;
        // Supported external tools for this assistant's role, incl. "coming soon" ones.
        _supportedTools = Array.isArray(data.supportedTools) ? data.supportedTools : [];
        // Outreach mailboxes — only sent for roles that actually send through one, so an empty
        // array means "not a mailbox role", not "nothing connected".
        _mailboxProviders = Array.isArray(data.mailboxProviders) ? data.mailboxProviders : [];
        _searchConsole = data.searchConsole && typeof data.searchConsole === 'object' ? data.searchConsole : null;
        _meetingApps = Array.isArray(data.meetingApps) ? data.meetingApps : null;
        // Monthly X posting usage { used, allowance, remaining } for the X-card gauge (Phase 1).
        _xCredits = (data.xCredits && typeof data.xCredits.allowance === 'number') ? data.xCredits : null;
        _linkedinPages = data.linkedinPages === true;
    } catch (e) {
        console.warn('Could not load connections:', e);
    }

    // Blog destinations (cms category) — a separate subsystem, loaded only when it's live for
    // this assistant so the OAuth-only pages never call it.
    await _loadBlogDestinations();
    if (stale()) return;

    _renderConnectionsGrid();
}

/**
 * Draw the connections grid (and the Overview status card) from what _loadConnections last
 * fetched — no network. Split out so something that only changes how the grid is DRAWN can redraw
 * it without re-downloading it: the Synced actions list (assistant-integrations.js) publishes the
 * categories its recipes cover and asks for a redraw so their "coming soon" twins drop out. It used
 * to call _loadConnections for that, refetching integrations (~1.3 s) and the blog destinations on
 * every assistant page, a second time, for data it already had.
 */
function _renderConnectionsGrid() {
    const grid = document.getElementById('connections-grid');
    if (!grid) return;

    grid.innerHTML = '';
    const platforms = _relevantPlatforms();
    // Inbound sources (Canva). Their category is marked available:true by the server's
    // connection-map, which is what keeps them out of the coming-soon list below — so this
    // renderer is the ONLY thing standing between a tagged source connector and a silently
    // empty grid.
    const sources = _relevantSources();
    // Categories the role supports that have no live connector yet — rendered as
    // "coming soon" cards so every assistant shows the tools it's built to use.
    // Exclude any category already covered by an enable-able "Synced actions" recipe
    // (published by assistant-integrations.js) so a capability never appears as both an
    // enable-able recipe and a "coming soon" card.
    const covered = window._syncedActionCategories || new Set();
    // Meeting apps are live only where pick-up is switched on; then their real rows replace the coming-soon one.
    const comingSoon = _supportedTools.filter(t => t && t.available === false && !covered.has(t.key) && !(t.key === 'meeting_apps' && _meetingApps));

    // Assistant panel: collapsible SECTIONS by purpose (owner, 2026-11-17) — each holds its tools'
    // rows and, under each tool, what this assistant does with it (its actions, drawn by
    // assistant-integrations.js as window._syncedActionGroups). The standalone page keeps its tiles.
    if (_assistantScoped) {
        const groups = window._syncedActionGroups || {};
        const rows = [];
        for (const platform of platforms) {
            const conn = _userConnections.find(c => _serviceMatchesPlatform(c.serviceName, platform.id));
            rows.push({ cat: 'social', html: _platformCard(platform, conn), on: !!conn });
        }
        for (const source of sources) {
            const conn = _userConnections.find(c => String(c.serviceName).toLowerCase() === source.id);
            rows.push({ cat: 'design', html: _sourceCard(source, conn), on: !!conn });
        }
        for (const d of _blogDestinations) rows.push({ cat: 'cms', html: _blogDestCard(d), on: !!d.connected });
        for (const m of _mailboxProviders) rows.push({ cat: 'email', html: _mailboxCard(m), on: !!m.connected });
        if (_searchConsole) rows.push({ cat: 'search_console', html: _searchConsoleCard(_searchConsole), on: !!_searchConsole.connected });
        if (_meetingApps) {
            for (const m of _meetingApps) rows.push({ cat: 'meeting_apps', html: _meetingAppCard(m), on: !!m.connected });
            for (const [key, label] of [['teams_pickup', 'Microsoft Teams'], ['zoom_pickup', 'Zoom']]) rows.push({ cat: 'meeting_apps', html: _comingSoonCard({ key, label, description: 'Picks up the meeting when it has a transcript.' }), on: false, soon: true, title: label });
        }
        for (const t of comingSoon) rows.push({ cat: t.key, html: _comingSoonCard(t), on: false, soon: true, title: t.label });
        const sectionsHtml = _connSections(rows, groups);
        grid.innerHTML = sectionsHtml || '<div class="col-span-full bg-white border border-gray-200 rounded-2xl p-10 text-center text-sm text-gray-500">This assistant doesn&#39;t connect to any outside tools — everything it does happens inside Be More Swan. If that changes, the connections it can use will appear here.</div>';
        grid.insertAdjacentHTML('beforeend', _swanBylineCard(_swanDest));
        _queueConnectPermissionPrompts(platforms);
        return;
    }

    if (!platforms.length && !sources.length && !comingSoon.length && !_blogDestinations.length && !_mailboxProviders.length && !_searchConsole) {
        // Nothing to connect and nothing "coming soon" here — but the assistant may still
        // have enable-able recipes rendered by the Synced actions list below, so only show
        // the empty state when there are no recipes either.
        grid.innerHTML = covered.size ? '' : '<div class="col-span-full bg-white border border-gray-200 rounded-2xl p-10 text-center text-sm text-gray-500">This assistant doesn&#39;t connect to any outside tools — everything it does happens inside Be More Swan. If that changes, the connections it can use will appear here.</div>';
        return;
    }
    const platformHtml = platforms.map(platform => {
        const conn = _userConnections.find(c => _serviceMatchesPlatform(c.serviceName, platform.id));
        return _platformCard(platform, conn);
    }).join('');
    const sourceHtml = sources.map(source => {
        const conn = _userConnections.find(c => String(c.serviceName).toLowerCase() === source.id);
        return _sourceCard(source, conn);
    }).join('');
    const otherHtml = _blogDestinations.map(_blogDestCard).join('')
        + _mailboxProviders.map(_mailboxCard).join('')
        + (_searchConsole ? _searchConsoleCard(_searchConsole) : '')
        + comingSoon.map(_comingSoonCard).join('');
    // In the assistant panel EVERY connector is a ROW (see _connRow) — social platforms, sources,
    // blog destinations, mailboxes, Search Console and coming-soon alike — in one list spanning the
    // grid, so every assistant's Connections section reads the same. The standalone page keeps tiles.
    const allHtml = platformHtml + sourceHtml + otherHtml;
    if (_assistantScoped && allHtml) {
        grid.insertAdjacentHTML('beforeend', `<div data-conn-list class="col-span-full bg-white rounded-2xl border border-gray-200 shadow-sm divide-y divide-gray-100">${allHtml}</div>`);
    } else {
        grid.insertAdjacentHTML('beforeend', allHtml);
    }
    if (_assistantScoped) grid.insertAdjacentHTML('beforeend', _swanBylineCard(_swanDest));

    _queueConnectPermissionPrompts(platforms);
}

// ── Connections sections (assistant panel) ─────────────────────────────────
// One per PURPOSE, in this order. `short` sits under the title while closed; `long` is the "read more
// before deciding" text inside. A section opens by itself when something in it is already set up.
const CONN_SECTIONS = [
    { cat: 'social', title: 'Social accounts', short: 'The accounts this assistant posts to.',
      long: 'Connect the social accounts this assistant publishes to. Each one can be switched on or off for this assistant without disconnecting it.' },
    { cat: 'email', title: 'Send emails', short: 'Emails go from your own inbox.',
      long: 'Connect Gmail or Outlook and emails go from your own inbox — Gmail first, then Outlook — so replies come straight to you. Nothing is emailed until one of them is connected.' },
    { cat: 'project_mgmt', title: 'Create tasks', short: 'Action items become tasks in Jira or Asana.',
      long: 'Choose ONE task tool — Jira or Asana. When you approve a meeting, each action item becomes a task there, with its owner and due date. Switching one on switches the other off.' },
    { cat: 'chat', title: 'Post to team chat', short: 'Share summaries in Slack.',
      long: 'Connect Slack and approved meeting summaries, with every action item and its owner, are posted to the channel you choose — your main channel unless you pick another.' },
    { cat: 'knowledge', title: 'Save notes and documents', short: 'Keep notes as pages in Notion.',
      long: 'Connect Notion and each approved meeting is saved as a page under the Notion page you share with Be More Swan when you connect.' },
    { cat: 'crm', title: 'Update your CRM', short: 'Keep contacts and deals in step.',
      long: 'Connect your CRM and approved records are pushed to it, so contacts and deals stay in step without copying anything across.' },
    { cat: 'cms', title: 'Publish your blog', short: 'Where your articles go live.',
      long: 'Connect the places your articles are published or shared. Each one publishes when you approve an article.' },
    { cat: 'meeting_apps', title: 'Pick up meetings', short: 'Minutes appear after your calls, no pasting.',
      long: 'Connect the Google account that hosts your calls. After a Google Meet call with a transcript ends, the minutes are written from Google’s own transcript and wait in the Inbox for you to approve — nothing joins or records your call. It needs Google Workspace Business Standard or higher, with transcription turned on in the call. Each meeting written up counts against your task allowance; calls without a transcript don’t.' },
    { cat: 'search_console', title: 'See how people find you', short: 'Searches that bring people to your site.',
      long: 'Connect Google Search Console and this assistant can read which searches bring people to your site. It never changes anything there.' },
    { cat: 'design', title: 'Bring in designs', short: 'Use designs you made elsewhere.',
      long: 'Connect a design tool and you can pick designs from it to use in this assistant’s work.' },
    // The universal webhook (custom_webhook, provider category 'generic'): it fell back to "More tools".
    { cat: 'generic', title: 'Send to another app', short: 'Send each approved item to a web address.',
      long: 'Give a web address (a webhook) and each approved meeting is sent there as data — for Zapier, Make, or your own system. Nothing is sent until you approve.' },
];

function _connSections(rows, groups) {
    const cats = [...new Set([...rows.map(r => r.cat), ...Object.keys(groups || {})])];
    const known = CONN_SECTIONS.map(x => x.cat);
    const ordered = [...CONN_SECTIONS.filter(x => cats.includes(x.cat)), ...cats.filter(c => !known.includes(c)).map(c => ({ cat: c }))];
    const sections = ordered.map((sec) => {
        const mine = rows.filter(r => r.cat === sec.cat);
        const g = (groups || {})[sec.cat];
        const soonOnly = !g && mine.length > 0 && mine.every(r => r.soon);
        const onCount = mine.filter(r => r.on).length + (g ? g.on : 0);
        const connected = mine.filter(r => r.on).length + (g ? g.connected : 0);
        const title = sec.title || (mine.find(r => r.title) || {}).title || 'More tools';
        const pill = soonOnly
            ? _rowPill('Coming soon', 'none')
            : onCount > 0 ? `<span class="shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ ${onCount} on</span>`
            : connected > 0 ? '<span class="shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-600 border-gray-200">Connected</span>'
            : '<span class="shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-500 border-gray-200">Not set up</span>';
        const body = mine.map(r => r.html).join('') + (g ? g.html : '');
        return { soonOnly, html: `
        <details data-conn-section="${_esc(sec.cat)}" class="col-span-full group bg-white rounded-2xl border border-gray-200 shadow-sm"${onCount > 0 || connected > 0 ? ' open' : ''}>
            <summary class="list-none cursor-pointer select-none px-4 py-3.5 flex items-center gap-3 rounded-2xl hover:bg-gray-50">
                <div class="flex-1 min-w-0">
                    <p class="text-sm font-bold text-gray-900">${_esc(title)}</p>
                    ${sec.short ? `<p class="text-xs text-gray-500">${_esc(sec.short)}</p>` : ''}
                </div>
                ${pill}
                <svg class="w-4 h-4 text-gray-400 shrink-0 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
            </summary>
            <div class="border-t border-gray-100">
                ${sec.long ? `<p class="px-4 pt-3 pb-1 text-sm text-gray-600">${_esc(sec.long)}</p>` : ''}
                <div data-conn-list class="divide-y divide-gray-100">${body}</div>
            </div>
        </details>` };
    });
    // Sections with nothing to set up yet ("Coming soon" only) go last.
    return [...sections.filter(x => !x.soonOnly), ...sections.filter(x => x.soonOnly)].map(x => x.html).join('');
}

// Card for a supported tool category that has no live connector yet. Mirrors the
// _platformCard shell (same grid cell size/rounding) but is non-interactive and
// badged "Coming soon" — it advertises what the assistant is built to use.
function _comingSoonCard(tool) {
    if (_assistantScoped) {
        return _connRow({
            key: tool.key, iconBg: 'bg-gray-100', iconText: 'text-gray-400', emoji: '🔌',
            label: tool.label, sub: _esc(tool.description || 'Not yet available'),
            control: _rowPill('Coming soon', 'none'), manageHtml: '',
        });
    }
    return `
      <div class="bg-white border border-gray-200 border-dashed rounded-2xl p-5 flex flex-col gap-3 opacity-90">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-gray-100 text-gray-400 flex items-center justify-center text-lg shrink-0">🔌</div>
          <div class="min-w-0">
            <p class="text-sm font-bold text-gray-900">${_esc(tool.label)}</p>
            <span class="inline-flex items-center gap-1.5 text-xs font-bold text-gray-500 mt-0.5"><span class="w-1.5 h-1.5 rounded-full bg-gray-400"></span> Coming soon</span>
          </div>
        </div>
        <p class="text-xs text-gray-500">${_esc(tool.description || '')}</p>
        <button type="button" disabled class="btn-secondary mt-auto w-full text-sm font-bold border rounded-xl py-2.5 cursor-not-allowed">Not yet available</button>
      </div>`;
}

// ── Outreach mailboxes (email category) ──────────────────────────
// One card per mailbox provider the server reported for this assistant. Only rendered inside the
// assistant Connections tab (the server sends `mailboxProviders` only when scoped to a mailbox
// role), so it speaks the capability-pill language of the assistant-scoped cards beside it rather
// than the standalone page's layout. Connect is a plain OAuth redirect — same link the Overview's
// connect CTA uses — because these grants live in workspace_integrations, not system_connections.
function _mailboxCard(m) {
    const meta = MAILBOX_CATALOG[m.provider];
    if (!meta) return '';
    const connected = !!m.connected;
    // One sending mailbox at a time (Fix pipeline #72): with the other one connected, this one cannot be connected —
    // senders always try Gmail first, so a second would never send. The server refuses it too (oauth-integrations.ts).
    const other = !connected ? _mailboxProviders.find((o) => o && o.provider !== m.provider && o.connected) : null;
    const otherLabel = other ? (MAILBOX_CATALOG[other.provider]?.label || 'the other mailbox') : '';
    const connectUrl = _withAssistantId(`/api/oauth/${encodeURIComponent(m.provider)}/connect`);
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer';

    const capPill = connected
        ? '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ Connected</span>'
        : `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">⚠ Connect ${_esc(meta.label)}</span>`;

    // A row that exists but isn't 'active' is a real, different state from never connecting —
    // surface the status rather than showing a plain "Connect" that hides a broken grant.
    const brokenPill = (!connected && m.status)
        ? '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200">Needs reconnecting</span>'
        : '';

    const accountChip = (connected && m.accountName)
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2">
               <svg class="w-3.5 h-3.5 shrink-0 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 12a4 4 0 10-8 0 4 4 0 008 0zM3 8l9 6 9-6"/></svg>
               <span class="truncate">Sending as ${_esc(m.accountName)}</span>
           </div>`
        : '';

    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const manage = connected
        ? `<details class="mt-1">
               <summary class="text-xs font-semibold text-gray-500 cursor-pointer hover:text-gray-700 select-none">Manage connection</summary>
               <div class="mt-auto pt-4 border-t border-gray-100 flex items-center gap-2 flex-wrap">
                   <a href="${connectUrl}" class="${ghostPill} btn-secondary">Reconnect</a>
                   <span class="ml-auto"><button type="button" onclick="window._intDisconnectMailbox('${_esc(m.provider)}', '${_esc(meta.label)}')" class="${ghostPill} btn-destructive">Disconnect</button></span>
               </div>
           </details>`
        : '';

    // Assistant panel: a row, like the social platforms above it — see _connRow.
    if (_assistantScoped) {
        const broken = !connected && !!m.status;
        return _connRow({
            key: `mailbox-${m.provider}`, iconBg: meta.iconBg, iconText: meta.iconText, emoji: meta.emoji,
            label: meta.label,
            sub: connected ? (m.accountName ? `Sending as ${_esc(m.accountName)}` : 'Connected')
                : other ? `One mailbox at a time — disconnect ${_esc(otherLabel)} to use ${_esc(meta.label)}`
                : broken ? 'Needs reconnecting' : `Send email from ${_esc(meta.account)}`,
            subTone: broken && !other ? 'warn' : '',
            control: connected
                ? _rowPill('Connected')
                : other
                    ? `<button type="button" disabled aria-disabled="true" title="Disconnect ${_esc(otherLabel)} first" class="${_ROW_BTN} btn-secondary border opacity-60 cursor-not-allowed">Connect</button>`
                    : `<a href="${connectUrl}" class="${_ROW_BTN} btn-primary border-transparent">${broken ? 'Reconnect' : 'Connect'}</a>`,
            manageHtml: connected
                ? `<div class="flex items-center gap-2 flex-wrap">
                       <a href="${connectUrl}" class="${ghostPill} btn-secondary">Reconnect</a>
                       <button type="button" onclick="window._intDisconnectMailbox('${_esc(m.provider)}', '${_esc(meta.label)}')" class="${ghostPill} btn-destructive">Disconnect</button>
                   </div>`
                : '',
        });
    }

    return `
      <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5 flex flex-col gap-3">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">${capPill}${brokenPill}<span class="text-xs font-semibold text-gray-400">→ out</span></div>
          <span class="text-xs font-semibold text-gray-400">${_esc(meta.label)}</span>
        </div>
        <div class="grow">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl ${meta.iconBg} ${meta.iconText} flex items-center justify-center text-lg shrink-0">${meta.emoji}</div>
            <p class="font-bold text-gray-900">Send email from ${_esc(meta.account)}</p>
          </div>
          <p class="text-sm text-gray-500 mt-2">${_esc(meta.tagline)}</p>
          ${meta.note && !connected ? `<p class="text-xs text-gray-400 mt-1.5">${_esc(meta.note)}</p>` : ''}
          ${accountChip}
        </div>
        ${connected ? '' : other
            ? `<p class="text-xs font-semibold text-gray-500">One mailbox at a time — disconnect ${_esc(otherLabel)} to use ${_esc(meta.label)}.</p>`
            : `<a href="${connectUrl}" class="${primaryBtn}">Connect ${_esc(meta.label)}</a>`}
        ${manage}
      </div>`;
}

window._intDisconnectMailbox = async function (provider, label) {
    if (!(await window.confirmModal('Your assistants will stop sending email from this mailbox until you reconnect. This applies across your whole workspace.', { title: `Disconnect ${_esc(label)}?`, confirmLabel: 'Disconnect' }))) return;
    try {
        const res = await fetch(`/api/oauth/${encodeURIComponent(provider)}/disconnect`, { method: 'POST' });
        if (!res.ok) {
            const d = await res.json().catch(() => ({}));
            throw new Error(d.error || `Could not disconnect ${label}.`);
        }
        window.showToast?.(`${label} disconnected.`, { icon: '🔌' });
        await _loadConnections();
    } catch (e) {
        window.showToast?.(e.message || `Could not disconnect ${label}.`, { icon: '⚠️' });
    }
};

// ── Meeting apps (meeting_apps category, the Note Taker) ──────────────
// Google Meet today (src/utils/meeting-sources/google-meet.ts). READ-ONLY like Search Console: it reads the transcript
// Google made and never joins, records or posts anything. The line under it says when meetings were last checked, so
// "connected but nothing appeared" (transcription off, another account hosted the call) has an answer.
function _meetingAppCard(m) {
    const connected = !!m.connected;
    const broken = !connected && !!m.status;
    const connectUrl = _withAssistantId('/api/oauth/google_meet/connect');
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const when = m.lastCheckedAt ? new Date(m.lastCheckedAt) : null;
    const ago = when ? _meetingAgo(when) : '';
    const checked = !connected ? ''
        : m.lastError ? 'Couldn’t read your calls at the last check — reconnect if this keeps happening'
        : when ? `Last checked ${ago}${m.writtenRecently ? ` · ${m.writtenRecently} meeting${m.writtenRecently === 1 ? '' : 's'} written up in the last 30 days` : ' · no calls with a transcript yet'}`
        : 'Checks every 15 minutes for calls with a transcript';
    return _connRow({
        key: 'google_meet', iconBg: 'bg-emerald-50', iconText: 'text-emerald-700', emoji: '🎥',
        label: 'Google Meet',
        sub: connected ? `${m.accountName ? `Calls hosted by ${_esc(m.accountName)}. ` : ''}${_esc(checked)}`
            : broken ? 'Needs reconnecting'
            : 'Writes up calls that have a transcript. Business Standard or higher; start calls from the account you connect.',
        subTone: broken || (connected && m.lastError) ? 'warn' : '',
        control: connected
            ? _rowPill('Connected')
            : `<a href="${connectUrl}" class="${_ROW_BTN} btn-primary border-transparent">${broken ? 'Reconnect' : 'Connect'}</a>`,
        manageHtml: connected
            ? `<div class="flex items-center gap-2 flex-wrap">
                   <a href="${connectUrl}" class="${ghostPill} btn-secondary">Reconnect</a>
                   <button type="button" onclick="window._intDisconnectMeetingApp('google_meet')" class="${ghostPill} btn-destructive">Disconnect</button>
               </div>`
            : '',
    });
}

function _meetingAgo(d) {
    const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const h = Math.round(mins / 60);
    return h < 24 ? `${h} hour${h === 1 ? '' : 's'} ago` : d.toLocaleDateString();
}

window._intDisconnectMeetingApp = async function (provider) {
    if (provider !== 'google_meet') return;
    if (!(await window.confirmModal(
        'Calls stop being picked up from Google Meet. Meetings already written up stay in the Inbox, and you can still paste notes or attach a transcript.',
        { title: 'Disconnect Google Meet?', confirmLabel: 'Yes, disconnect', cancelLabel: 'Keep it connected' },
    ))) return;
    try {
        const res = await fetch('/api/oauth/google_meet/disconnect', { method: 'POST' });
        if (!res.ok) {
            const d = await res.json().catch(() => ({}));
            throw new Error(d.error || 'Could not disconnect Google Meet.');
        }
        window.showToast?.('Google Meet disconnected.', { icon: '🔌' });
        await _loadConnections();
    } catch (e) {
        window.showToast?.(e.message || 'Could not disconnect Google Meet.', { icon: '⚠️' });
    }
};

// ── Google Search Console (search_console category) ──────────────
// The one connector on this grid that is READ-ONLY. Everything else here is somewhere the assistant
// SENDS work; Search Console is where it reads how the work performed, so the card says "→ in" and
// never speaks of publishing.
//
// It had no card at all until 2026-08-31, and the absence was worse than it sounds: the category
// was not marked live either, so the grid drew a disabled "Search Console — Coming soon" card while
// Blog Studio's Search performance panel offered a working Connect button for the same integration,
// the 06:00 UTC cron ingested from it, two KPI cards were computed from it and a goal metric needed
// it. One assistant, two contradictory answers.
function _searchConsoleCard(sc) {
    const connected = !!sc.connected;
    const connectUrl = _withAssistantId('/api/oauth/searchconsole/connect');
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer';
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';

    const capPill = connected
        ? '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ Connected</span>'
        : '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-500 border-gray-200">Not connected</span>';

    // A row that exists but is not 'active' is a different state from never connecting — say so,
    // rather than showing a plain "Connect" over a grant Google has already revoked.
    const brokenPill = (!connected && sc.status)
        ? '<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200">Needs reconnecting</span>'
        : '';

    const account = (connected && sc.accountName)
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2"><span class="truncate">Reading ${_esc(sc.accountName)}</span></div>`
        : '';

    const manage = connected
        ? `<details class="mt-1">
               <summary class="text-xs font-semibold text-gray-500 cursor-pointer hover:text-gray-700 select-none">Manage connection</summary>
               <div class="mt-2 pt-3 border-t border-gray-100 flex items-center gap-2 flex-wrap">
                   <a href="${connectUrl}" class="${ghostPill} btn-secondary">Reconnect</a>
                   <span class="ml-auto"><button type="button" onclick="window._intDisconnectSearchConsole()" class="${ghostPill} btn-destructive">Disconnect</button></span>
               </div>
           </details>`
        : '';

    if (_assistantScoped) {
        const broken = !connected && !!sc.status;
        return _connRow({
            key: 'searchconsole', iconBg: 'bg-blue-50', iconText: 'text-blue-700', emoji: '🔍',
            label: 'Google Search Console',
            sub: connected ? (sc.accountName ? `Reading ${_esc(sc.accountName)}` : 'Connected — read-only')
                : broken ? 'Needs reconnecting' : 'Read-only: search impressions and clicks for your posts',
            subTone: broken ? 'warn' : '',
            control: connected
                ? _rowPill('Connected')
                : `<a href="${connectUrl}" class="${_ROW_BTN} btn-primary border-transparent">${broken ? 'Reconnect' : 'Connect'}</a>`,
            manageHtml: connected
                ? `<div class="flex items-center gap-2 flex-wrap">
                       <a href="${connectUrl}" class="${ghostPill} btn-secondary">Reconnect</a>
                       <button type="button" onclick="window._intDisconnectSearchConsole()" class="${ghostPill} btn-destructive">Disconnect</button>
                   </div>`
                : '',
        });
    }

    return `
      <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-5 flex flex-col gap-3">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">${capPill}${brokenPill}<span class="text-xs font-semibold text-gray-400">→ in</span></div>
          <span class="text-xs font-semibold text-gray-400">Google Search Console</span>
        </div>
        <div class="grow">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center text-lg shrink-0">🔍</div>
            <p class="font-bold text-gray-900">See how your posts perform in search</p>
          </div>
          <p class="text-sm text-gray-500 mt-2">Read-only. Your assistant pulls search impressions and clicks for published posts, and flags one for a refresh when its traffic starts sliding.</p>
          ${connected ? '' : '<p class="text-xs text-gray-400 mt-1.5">Sign in with the Google account that owns the Search Console property for your site. Nothing is ever published to Google — this connection only reads.</p>'}
          ${account}
        </div>
        ${connected ? '' : `<a href="${connectUrl}" class="${primaryBtn}">Connect Search Console</a>`}
        ${manage}
      </div>`;
}

window._intDisconnectSearchConsole = async function () {
    if (!(await window.confirmModal(
        'Your assistant stops seeing search impressions and clicks, and will not flag posts that are losing traffic. '
        + 'Nothing is published or deleted either way — this connection only ever reads.',
        { title: 'Disconnect Search Console?', confirmLabel: 'Yes, disconnect', cancelLabel: 'Keep it connected' },
    ))) return;
    try {
        const res = await fetch('/api/oauth/searchconsole/disconnect', { method: 'POST' });
        if (!res.ok) {
            const d = await res.json().catch(() => ({}));
            throw new Error(d.error || 'Could not disconnect Search Console.');
        }
        window.showToast?.('Search Console disconnected.', { icon: '🔌' });
        await _loadConnections();
    } catch (e) {
        window.showToast?.(e.message || 'Could not disconnect Search Console.', { icon: '⚠️' });
    }
};

// ── Blog destinations (cms category) ─────────────────────────────
// Load the org's blog-connector status (Ghost/WordPress/Dev.to/Hashnode/WordPress.com) only when
// the category is live for this assistant. Populates _blogDestinations for the grid + status card.
async function _loadBlogDestinations() {
    _blogDestinations = [];
    _swanDest = null;
    if (!_cmsIsLive()) return;
    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination');
        if (!res.ok) return;
        const data = await res.json();
        // The Swan Index (firstParty) is not shown or configurable here any more (2026-10-06): every
        // workspace syndicates to it by default and opts out by emailing us — an admin withdraws the
        // profile on Admin ▸ The Swan Index ▸ Opt-outs. _firstPartyDestCard stays for the record.
        const all = Array.isArray(data.destinations) ? data.destinations : [];
        _blogDestinations = all.filter(d => !d.firstParty);
        _swanDest = all.find(d => d.firstParty) || null;
    } catch (e) {
        console.warn('Could not load blog destinations:', e);
    }
}

// A connector card for one blog destination. Connect is a paste form (Ghost/WordPress/Dev.to/
// Hashnode) or an OAuth redirect (WordPress.com). Once connected it shows the account, a
// draft/live control (how auto-syndication publishes on this blog), and Disconnect. Blog
// connections are org-wide (shared across assistants), like inbound sources.
// The FIRST-PARTY destination (The Swan Index) is not a connector in the sense the others are:
// there are no credentials to paste, and "connecting" provisions a public publication profile with
// an allocated handle on a masthead we run. Routing it through _blogDestCard's paste path produced
// the worst of both — a "Connect The Swan Index" button that opened an EMPTY form (credFields is
// []) containing a second "Connect" button, with nothing on screen saying what connecting would do.
//
// It gets its own card: one click, and copy that names the editorial step, because "your post is
// queued for a human editor" is the single most surprising thing about this destination and it was
// stated nowhere in the product.
// ── The Swan Index author profile ────────────────────────────────
// The byline every syndicated piece carries. It had no editor at all: the profile was created from
// the organisation record on connect and nothing in the product could change it afterwards, so a
// workspace called "Acme" published as "Acme, Acme" and had to ask us to fix it in the database.
//
// It lives on the connection card rather than in Blog Studio because it is workspace-level identity
// — the same byline for every post — and Blog Studio is per-post. Same reason the draft/live control
// is here and not there.
const _SWAN_SOCIALS = [
    ['linkedin',  'LinkedIn',  'linkedin.com/in/you'],
    ['x',         'X',         '@you'],
    ['instagram', 'Instagram', '@you'],
    ['facebook',  'Facebook',  'facebook.com/you'],
    ['threads',   'Threads',   '@you'],
    ['youtube',   'YouTube',   '@yourchannel'],
];

function _swanProfileField(label, key, value, opts) {
    const o = opts || {};
    return `<label class="block">
        <span class="text-[11px] font-bold uppercase tracking-wide text-gray-500">${_esc(label)}</span>
        <input id="swanprof-${_esc(key)}" type="text" value="${_esc(value || '')}" maxlength="${o.max || 80}"
            placeholder="${_esc(o.placeholder || '')}"
            class="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none">
        ${o.help ? `<span class="block mt-1 text-[11px] text-gray-400">${_esc(o.help)}</span>` : ''}
    </label>`;
}

// The author's byline on The Swan Index — the one part of it the workspace still controls
// (2026-10-06). No connect / disconnect / mode: syndication is Be More Swan-managed and opting out
// is by email (Terms 11.9). Shown only while the workspace is sending (an opted-out profile is
// `withdrawn`, which the server reports as not connected), and only where a profile exists yet.
function _swanBylineCard(d) {
    if (!d || !d.connected || !d.profile) return '';
    const p = d.profile;
    const byline = [p.roleTitle, p.companyName].filter(Boolean).join(' at ');
    return `
      <div class="col-span-full bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
        <div class="flex items-start gap-3">
          <span class="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center text-base shrink-0">🦢</span>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-bold text-gray-900">Your author byline</p>
            <p class="text-xs text-gray-500 mt-0.5">Your published blog posts are submitted to The Swan Index, our editorial magazine, under this name — with a link back to your site as the original. Currently: <span class="font-semibold text-gray-700">${_esc(p.displayName || '')}${byline ? ', ' + _esc(byline) : ''}</span>.</p>
            <div class="mt-2">${_swanProfileForm(d)}</div>
          </div>
        </div>
      </div>`;
}

function _swanProfileForm(d) {
    const p = d.profile;
    if (!p) return '';
    const socials = p.socials || {};
    return `<details class="mt-1"><summary class="link text-xs font-semibold select-none">Edit your name and byline</summary>
      <div class="mt-3 pt-3 border-t border-gray-100 grid gap-3">
        <p class="text-xs text-gray-500">This is the byline on every piece you syndicate. Your handle
          <span class="font-bold text-gray-700">@${_esc(p.handle)}</span> is fixed — it is the address your published pieces already live at.</p>
        ${_swanProfileField('Display name', 'displayName', p.displayName, { placeholder: 'Jane Smith' })}
        ${_swanProfileField('Role', 'roleTitle', p.roleTitle, { placeholder: 'Founder' })}
        ${_swanProfileField('Company', 'companyName', p.companyName, { placeholder: 'Acme', help: 'Leave blank if it is the same as your display name.' })}
        ${_swanProfileField('Your website', 'siteUrl', p.siteUrl, { max: 300, placeholder: 'acme.com' })}
        <label class="block">
          <span class="text-[11px] font-bold uppercase tracking-wide text-gray-500">Short bio</span>
          <textarea id="swanprof-bio" rows="3" maxlength="600" placeholder="One or two lines about you."
            class="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none">${_esc(p.bio || '')}</textarea>
        </label>
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wide text-gray-500">Social links</span>
          <p class="text-[11px] text-gray-400 mb-2">Shown as icons on your byline and profile page. A username or a full link — both work.</p>
          <div class="grid gap-2 sm:grid-cols-2">
            ${_SWAN_SOCIALS.map(([key, label, ph]) => `<label class="block">
              <span class="text-[11px] font-semibold text-gray-500">${_esc(label)}</span>
              <input id="swanprof-social-${key}" type="text" value="${_esc(socials[key] || '')}" maxlength="300" placeholder="${_esc(ph)}"
                class="mt-0.5 w-full text-xs border border-gray-200 rounded-lg px-2 py-1.5 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none">
            </label>`).join('')}
          </div>
        </div>
        <div id="swanprof-err" class="hidden text-xs font-semibold text-red-600"></div>
        <div class="flex items-center gap-2">
          <button onclick="window._swanSaveProfile('${d.id}')" type="button"
            class="btn-primary px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer">Save profile</button>
          <span class="text-[11px] text-gray-400">Changes show on your published pieces straight away.</span>
        </div>
      </div>
    </details>`;
}

window._swanSaveProfile = async function (id) {
    const errEl = document.getElementById('swanprof-err');
    const val = (key) => (document.getElementById(`swanprof-${key}`) || {}).value || '';
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }

    const socials = {};
    _SWAN_SOCIALS.forEach(([key]) => { socials[key] = val(`social-${key}`).trim(); });
    const profile = {
        displayName: val('displayName').trim(),
        roleTitle: val('roleTitle').trim(),
        companyName: val('companyName').trim(),
        siteUrl: val('siteUrl').trim(),
        bio: val('bio').trim(),
        socials,
    };

    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'save-profile', provider: id, profile }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (errEl) { errEl.textContent = data.error || 'Could not save your profile.'; errEl.classList.remove('hidden'); }
            return;
        }
        window.showToast?.('Author profile saved.', { icon: '🦢' });
        await _loadConnections();
    } catch {
        if (errEl) { errEl.textContent = 'Could not reach the server. Try again.'; errEl.classList.remove('hidden'); }
    }
};

function _firstPartyDestCard(d) {
    const connected = !!d.connected;
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl shadow-sm hover:shadow transition cursor-pointer';
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const profileUrl = d.handle && d.siteUrl ? `${d.siteUrl}/@${d.handle}` : null;

    const capPill = connected
        ? `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ Connected</span>`
        : `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-500 border-gray-200">Not connected</span>`;

    // Draft/live means something different here than on Dev.to: 'draft' is OUR editorial queue, not
    // a private draft the author can see and release themselves. Say which, in those words.
    const modeControl = `<label class="flex items-center justify-between gap-2 mt-2 text-xs font-semibold text-gray-600">
               <span>On publish, submit as</span>
               <select onchange="window._blogDestSetMode('${d.id}', this.value)" class="text-xs font-bold border border-gray-200 rounded-lg px-2 py-1 bg-white cursor-pointer">
                   <option value="draft"${d.publishMode !== 'live' ? ' selected' : ''}>For editorial review</option>
                   <option value="live"${d.publishMode === 'live' ? ' selected' : ''}>Straight to your profile</option>
               </select>
           </label>
           <p class="mt-1 text-xs text-gray-500">${d.publishMode === 'live'
                ? 'Posts appear on your profile page as soon as you publish them. Editors can still feature them on the front page.'
                : 'Posts wait in the editors’ queue and go live once approved. Nothing appears publicly until then.'}</p>`;

    const body = connected
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2">
               <span class="truncate">Publishing as ${_esc(d.accountLabel || '')}</span>
           </div>
           ${profileUrl ? `<a href="${_esc(profileUrl)}" target="_blank" rel="noopener" class="text-xs font-bold text-emerald-700 hover:text-emerald-800 underline w-fit">View your profile page</a>` : ''}
           ${modeControl}
           ${_swanProfileForm(d)}
           <details class="mt-1"><summary class="text-xs font-semibold text-gray-500 cursor-pointer hover:text-gray-700 select-none">Manage connection</summary>
               <div class="mt-2 pt-3 border-t border-gray-100 flex items-center gap-2 flex-wrap">
                   <button onclick="window._blogDestDisconnect('${d.id}', true)" class="${ghostPill} btn-destructive" type="button">Disconnect</button>
               </div>
               <p class="mt-2 text-xs text-gray-500">Disconnecting withdraws your published pieces from the magazine. Your own blog is untouched.</p>
           </details>`
        : `<div class="mt-auto pt-4 border-t border-gray-100">
               <button onclick="window._blogDestConnectFirstParty('${d.id}')" class="${primaryBtn}" type="button">Connect ${_esc(d.label)}</button>
               <div id="blogdest-err-${d.id}" class="hidden text-xs font-semibold text-red-600 mt-2"></div>
               <p class="mt-2 text-xs text-gray-500">No login needed — we’ll create your author profile and pick a handle from your workspace name.</p>
           </div>`;

    if (_assistantScoped) {
        return _connRow({
            key: `blog-${d.id}`, iconBg: 'bg-emerald-50', iconText: 'text-emerald-700', emoji: '🦢',
            label: d.label,
            sub: connected ? `Publishing as ${_esc(d.accountLabel || '')}` : 'Our own magazine — your byline, a link back to your site',
            control: connected
                ? _rowPill('Connected')
                : `<button onclick="window._blogDestConnectFirstParty('${d.id}')" class="${_ROW_BTN} btn-primary border-transparent" type="button">Connect</button>`,
            manageHtml: connected
                ? `${profileUrl ? `<a href="${_esc(profileUrl)}" target="_blank" rel="noopener" class="text-xs font-bold text-emerald-700 hover:text-emerald-800 underline w-fit">View your profile page</a>` : ''}
                   ${modeControl}
                   ${_swanProfileForm(d)}
                   <div class="mt-2 flex items-center gap-2 flex-wrap">
                       <button onclick="window._blogDestDisconnect('${d.id}', true)" class="${ghostPill} btn-destructive" type="button">Disconnect</button>
                   </div>
                   <p class="mt-2 text-xs text-gray-500">Disconnecting withdraws your published pieces from the magazine. Your own blog is untouched.</p>`
                : '',
            extraHtml: connected ? '' : `<div id="blogdest-err-${d.id}" class="hidden text-xs font-semibold text-red-600"></div>`,
        });
    }

    return `
      <div class="bg-white border border-gray-200 rounded-2xl p-5 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center text-lg shrink-0">🦢</span>
            <p class="text-sm font-bold text-gray-900 truncate">${_esc(d.label)}</p>
          </div>
          ${capPill}
        </div>
        <p class="text-xs text-gray-500">Our own magazine. Published posts are submitted under your byline, with a link back to
          your site as the original — so the piece works for your search ranking, not ours.</p>
        ${body}
      </div>`;
}

// ── Social blog destination (LinkedIn) ───────────────────────────
// A blog destination backed by the workspace's EXISTING social connection rather than a credential
// of its own, so it has three states, not two — and collapsing the middle one is the whole reason
// this card exists separately. A workspace that connected LinkedIn for its Social Media Manager is
// connected but has NOT asked for its blog posts to go there; "Connected" on this card would be a
// lie about what happens on the next publish. See setSocialBlogDestinationEnabled in store.ts.
function _socialDestCard(d) {
    const enabled = !!d.connected;
    const linked = !!d.socialConnected;
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl shadow-sm hover:shadow transition cursor-pointer';
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';

    const capPill = enabled
        ? `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ Enabled</span>`
        : linked
            ? `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">Not enabled</span>`
            : `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-500 border-gray-200">Not connected</span>`;

    const account = d.accountLabel
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2"><span class="truncate">Posting as ${_esc(d.accountLabel)}</span></div>`
        : '';

    let body;
    if (enabled) {
        body = `${account}
           <p class="mt-2 text-xs font-semibold text-gray-400">On publish, posted to your feed with a link back to the full post</p>
           <details class="mt-1"><summary class="text-xs font-semibold text-gray-500 cursor-pointer hover:text-gray-700 select-none">Manage connection</summary>
               <div class="mt-2 pt-3 border-t border-gray-100 flex items-center gap-2 flex-wrap">
                   <button onclick="window._blogDestDisconnect('${d.id}', false, true)" class="${ghostPill} btn-destructive" type="button">Turn off</button>
               </div>
           </details>`;
    } else if (linked) {
        body = `<div class="mt-auto pt-4 border-t border-gray-100">
               <button onclick="window._blogDestConnectSocial('${d.id}')" class="${primaryBtn}" type="button">Publish blog posts to ${_esc(d.label)}</button>
               <div id="blogdest-err-${d.id}" class="hidden mt-2 text-xs font-semibold text-red-600"></div>
           </div>`;
    } else {
        body = `<div class="mt-auto pt-4 border-t border-gray-100">
               <button onclick="window.location.href='${_esc(_withAssistantId(d.connectUrl || '#'))}'" class="${primaryBtn}" type="button">Connect ${_esc(d.label)}</button>
               <div id="blogdest-err-${d.id}" class="hidden mt-2 text-xs font-semibold text-red-600"></div>
           </div>`;
    }

    if (_assistantScoped) {
        const btn = (call, text) => `<button onclick="${call}" class="${_ROW_BTN} btn-primary border-transparent" type="button">${text}</button>`;
        return _connRow({
            key: `blog-${d.id}`, iconBg: 'bg-blue-700', iconText: 'text-white', emoji: '💼',
            label: `${d.label} (blog posts)`,
            sub: enabled ? (d.accountLabel ? `Posting as ${_esc(d.accountLabel)}` : 'Enabled')
                : linked ? `Connected — blog posts are not shared to ${_esc(d.label)} yet` : 'Not connected',
            control: enabled ? _rowPill('Enabled')
                : linked ? btn(`window._blogDestConnectSocial('${d.id}')`, 'Enable')
                : btn(`window.location.href='${_esc(_withAssistantId(d.connectUrl || '#'))}'`, 'Connect'),
            manageHtml: enabled
                ? `<p class="text-xs text-gray-500">On publish, posted to your feed with a link back to the full post.</p>
                   <div class="mt-2"><button onclick="window._blogDestDisconnect('${d.id}', false, true)" class="${ghostPill} btn-destructive" type="button">Turn off</button></div>`
                : '',
            extraHtml: enabled ? '' : `<div id="blogdest-err-${d.id}" class="hidden text-xs font-semibold text-red-600"></div>`,
        });
    }

    return `
      <div class="bg-white border border-gray-200 rounded-2xl p-5 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-10 h-10 rounded-xl bg-blue-700 text-white flex items-center justify-center text-lg shrink-0">💼</span>
            <p class="text-sm font-bold text-gray-900 truncate">${_esc(d.label)}</p>
          </div>
          ${capPill}
        </div>
        <p class="text-xs text-gray-500">Each published post is shared to your ${_esc(d.label)} feed as a short lead-in linking back to
          the full article — so the reading, and the search ranking, stay on your own page.${
            linked && !enabled ? ' Your ' + _esc(d.label) + ' is already connected; this only decides whether blog posts go there.' : ''
          }</p>
        ${body}
      </div>`;
}

function _blogDestCard(d) {
    if (d.firstParty) return _firstPartyDestCard(d);
    if (d.social) return _socialDestCard(d);
    const connected = !!d.connected;
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl shadow-sm hover:shadow transition cursor-pointer';
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const disconnectBtn = `<button onclick="window._blogDestDisconnect('${d.id}', false)" class="${ghostPill} btn-destructive" type="button">Disconnect</button>`;

    // Connect control: OAuth destinations redirect; paste destinations reveal an inline form.
    const connectBtn = d.oauth
        ? `<button onclick="window.location.href='${_esc(d.connectUrl || '#')}'" class="${primaryBtn}" type="button">Connect ${_esc(d.label)}</button>`
        : `<button onclick="window._blogDestToggleForm('${d.id}')" class="${primaryBtn}" type="button">Connect ${_esc(d.label)}</button>`;

    const account = d.accountLabel
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2"><span class="truncate">Connected as ${_esc(d.accountLabel)}</span></div>`
        : '';

    // Draft/live control — how auto-syndication publishes here on publish. Hashnode is live-only.
    const modeControl = d.supportsDraft
        ? `<label class="flex items-center justify-between gap-2 mt-2 text-xs font-semibold text-gray-600">
               <span>On publish, push as</span>
               <select onchange="window._blogDestSetMode('${d.id}', this.value)" class="text-xs font-bold border border-gray-200 rounded-lg px-2 py-1 bg-white cursor-pointer">
                   <option value="draft"${d.publishMode !== 'live' ? ' selected' : ''}>Draft</option>
                   <option value="live"${d.publishMode === 'live' ? ' selected' : ''}>Live</option>
               </select>
           </label>`
        : `<p class="mt-2 text-xs font-semibold text-gray-400">On publish, pushed live (no draft API)</p>`;

    const capPill = connected
        ? `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">✓ Connected</span>`
        : `<span class="text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-50 text-gray-500 border-gray-200">Not connected</span>`;

    const body = connected
        ? `${account}${modeControl}
           <details class="mt-1"><summary class="text-xs font-semibold text-gray-500 cursor-pointer hover:text-gray-700 select-none">Manage connection</summary>
               <div class="mt-2 pt-3 border-t border-gray-100 flex items-center gap-2 flex-wrap">${disconnectBtn}</div>
           </details>`
        : `<div class="mt-auto pt-4 border-t border-gray-100">${connectBtn}</div>
           <div id="blogdest-form-${d.id}" class="hidden mt-3"></div>`;

    if (_assistantScoped) {
        return _connRow({
            key: `blog-${d.id}`, iconBg: 'bg-emerald-50', iconText: 'text-emerald-700', emoji: '✍️',
            label: d.label,
            sub: connected ? (d.accountLabel ? `Connected as ${_esc(d.accountLabel)}` : 'Connected') : 'Not connected',
            control: connected
                ? _rowPill('Connected')
                : `<button onclick="${d.oauth ? `window.location.href='${_esc(d.connectUrl || '#')}'` : `window._blogDestToggleForm('${d.id}')`}" class="${_ROW_BTN} btn-primary border-transparent" type="button">Connect</button>`,
            manageHtml: connected ? `${modeControl}<div class="mt-2">${disconnectBtn}</div>` : '',
            extraHtml: connected ? '' : `<div id="blogdest-form-${d.id}" class="hidden"></div>`,
        });
    }

    return `
      <div class="bg-white border border-gray-200 rounded-2xl p-5 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center text-lg shrink-0">✍️</span>
            <p class="text-sm font-bold text-gray-900 truncate">${_esc(d.label)}</p>
          </div>
          ${capPill}
        </div>
        <p class="text-xs text-gray-500">Publish your posts to ${_esc(d.label)} automatically. Blog connections are shared across your workspace.</p>
        ${body}
      </div>`;
}

// Reveal / hide the inline paste form for a blog destination, built from its credFields.
window._blogDestToggleForm = function (id) {
    const host = document.getElementById(`blogdest-form-${id}`);
    if (!host) return;
    if (!host.classList.contains('hidden')) { host.classList.add('hidden'); host.innerHTML = ''; return; }
    const d = _blogDestinations.find(x => x.id === id);
    if (!d) return;
    const fields = (d.credFields || []).map(f => `
        <label class="block mb-2">
            <span class="text-xs font-semibold text-gray-600">${_esc(f.label)}</span>
            <input data-key="${_esc(f.key)}" type="${f.secret ? 'password' : 'text'}" placeholder="${_esc(f.help || '')}"
                class="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-emerald-300">
        </label>`).join('');
    host.innerHTML = `
        ${fields}
        <div id="blogdest-err-${id}" class="hidden text-xs font-semibold text-red-600 mb-2"></div>
        <button onclick="window._blogDestConnect('${id}')" type="button"
            class="btn-primary w-full px-4 py-2 text-sm font-bold rounded-lg transition cursor-pointer">Connect</button>`;
    host.classList.remove('hidden');
};

// Validate + store a paste-destination's credentials, then refresh the grid.
window._blogDestConnect = async function (id) {
    const host = document.getElementById(`blogdest-form-${id}`);
    const errEl = document.getElementById(`blogdest-err-${id}`);
    if (!host) return;
    const creds = {};
    host.querySelectorAll('input[data-key]').forEach(inp => { creds[inp.getAttribute('data-key')] = inp.value.trim(); });
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'connect', provider: id, creds }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (errEl) { errEl.textContent = data.error || 'Could not connect — check your details.'; errEl.classList.remove('hidden'); }
            return;
        }
        await _loadConnections();
    } catch {
        if (errEl) { errEl.textContent = 'Could not reach the server. Try again.'; errEl.classList.remove('hidden'); }
    }
};

// One-click connect for the first-party destination: no creds to collect, so there is no form step.
// connect-blog-destination routes `firstparty` adapters to connectSwanIndex, which provisions the
// profile and allocates the handle server-side.
window._blogDestConnectFirstParty = async function (id) {
    const errEl = document.getElementById(`blogdest-err-${id}`);
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'connect', provider: id, creds: {} }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (errEl) { errEl.textContent = data.error || 'Could not connect — please try again.'; errEl.classList.remove('hidden'); }
            return;
        }
        // Say the handle out loud: it is the author's public URL from here on, and the grid redraw
        // below is the only other place it would ever have appeared.
        window.showToast?.(`Connected as ${data.accountLabel || 'your new profile'}.`, { icon: '🦢' });
        await _loadConnections();
    } catch {
        if (errEl) { errEl.textContent = 'Could not reach the server. Try again.'; errEl.classList.remove('hidden'); }
    }
};

// Opt a SOCIAL destination in: no creds to collect, so the server validates the connection the
// workspace already holds and stores the opt-in. A 409 means there is no live connection yet —
// that is not an error to show, it is the OAuth redirect the user needs.
window._blogDestConnectSocial = async function (id) {
    const errEl = document.getElementById(`blogdest-err-${id}`);
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    try {
        const res = await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'connect', provider: id, creds: {} }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (res.status === 409 && data.connectUrl) { window.location.href = _withAssistantId(data.connectUrl); return; }
            if (errEl) { errEl.textContent = data.error || 'Could not turn that on — please try again.'; errEl.classList.remove('hidden'); }
            return;
        }
        const d = _blogDestinations.find(x => x.id === id);
        window.showToast?.(`Published posts will now be shared to ${d ? d.label : 'LinkedIn'}.`, { icon: '💼' });
        await _loadConnections();
    } catch {
        if (errEl) { errEl.textContent = 'Could not reach the server. Try again.'; errEl.classList.remove('hidden'); }
    }
};

// Disconnect a blog destination (org-wide), then refresh the grid.
window._blogDestDisconnect = async function (id, firstParty, social) {
    const d = _blogDestinations.find(x => x.id === id);
    const label = d ? d.label : 'this blog';
    // Social destinations share the workspace's connection with the social assistants, so this
    // control turns SYNDICATION off and revokes nothing. Saying "disconnect" without saying that
    // would read as "this will unplug our LinkedIn", which is the thing it must never do.
    const isSocial = social != null ? !!social : !!(d && d.social);
    if (isSocial) {
        if (!(await window.confirmModal(
            `New blog posts stop being shared to ${label}. Your ${label} connection stays exactly as it is — `
            + `your other assistants keep using it — and posts already shared there stay up.`,
            { title: `Stop sharing posts to ${label}?`, confirmLabel: 'Yes, stop sharing', cancelLabel: 'Keep sharing' },
        ))) return;
        try {
            await fetch('/.netlify/functions/connect-blog-destination', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'disconnect', provider: id }),
            });
        } catch { /* best-effort; refresh reflects true state */ }
        await _loadConnections();
        return;
    }
    // The card passes `firstParty` explicitly. Falling back to the list lookup alone was wrong in
    // the direction that matters: a miss (the grid redrawn from a list that has since reloaded)
    // would show the mild "future posts stop going there" sentence for the ONE destination where
    // confirming retracts the author's published back catalogue.
    const isFirstParty = firstParty != null ? !!firstParty : !!(d && d.firstParty);
    // ⚠️ The first-party disconnect is NOT "future posts stop going there" — deleteBlogDestination
    // withdraws every pending, live and featured piece and withdraws the profile with them. Saying
    // the generic sentence here would have someone retract their own back catalogue by accident.
    // window.confirm is also the browser's grey box; every other dialog goes through /dialogs.js.
    if (!(await window.confirmModal(
        isFirstParty
            ? 'Your published pieces are withdrawn from the magazine and your profile page comes down. '
              + 'Your own blog is untouched, and reconnecting restores the profile.'
            : 'New posts stop syndicating there. Copies already published on that platform stay live — '
              + 'remove those over there if you want them gone.',
        { title: `Disconnect ${label}?`, confirmLabel: 'Yes, disconnect', cancelLabel: 'Keep it connected' },
    ))) return;
    try {
        await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'disconnect', provider: id }),
        });
    } catch { /* best-effort; refresh reflects true state */ }
    await _loadConnections();
};

// Set how a destination receives auto-syndicated posts (draft vs live).
window._blogDestSetMode = async function (id, mode) {
    try {
        await fetch('/.netlify/functions/connect-blog-destination', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'setmode', provider: id, publishMode: mode }),
        });
        const d = _blogDestinations.find(x => x.id === id);
        if (d) d.publishMode = mode;
    } catch { /* best-effort; selection stays as chosen */ }
};

// ── US-97: Proactively ask permission to connect platforms the user already ──
// gave a handle for on Business Information, one at a time, "in turn". Only
// BMS-supported platforms (PLATFORMS, further narrowed by _relevantPlatforms)
// are ever prompted for. Each platform is asked at most once per browser
// session so revisiting this tab doesn't re-nag after a "Not now".
function _connectPromptKey(platform) {
    return `bms-connect-asked:${_selectedAssistantId || 'org'}:${platform.id.toLowerCase()}`;
}

function _queueConnectPermissionPrompts(platforms) {
    const queue = platforms.filter(platform => {
        if (!_handleFor(platform)) return false;
        const conn = _userConnections.find(c => _serviceMatchesPlatform(c.serviceName, platform.id));
        if (conn && conn.status === 'active') return false;
        // 'disconnected' is written only when someone chose it: the Disconnect button
        // (integrations.ts DELETE) or moving the account to another workspace (connection-move.ts).
        // The handle stays in Business Information, so without this the pop-up came back on every
        // new tab and on every assistant, asking them to undo what they had just done (prod, 2026-12-02).
        // A dead token reads 'needs_reconnect' / 'token_refresh_failed', so it still asks. The card's
        // own Connect button is untouched.
        if (conn && conn.status === 'disconnected') return false;
        // Threads / YouTube: their disconnect deletes the row, so there is no 'disconnected' status
        // to read; the server remembers the choice instead.
        if (!conn && _disconnectedServices.has(platform.id.toLowerCase())) return false;
        try { if (sessionStorage.getItem(_connectPromptKey(platform))) return false; } catch { /* ignore */ }
        return true;
    });
    if (!queue.length || typeof window.showConfirmModal !== 'function') return;

    // "Not now" means not now for all of them this session: it used to open the next platform's
    // pop-up straight away, so a page with two handles asked twice in a row (staging, 2026-11-11).
    const notNowForAll = () => {
        for (const p of queue) { try { sessionStorage.setItem(_connectPromptKey(p), '1'); } catch { /* ignore */ } }
        queue.length = 0;
    };
    const askNext = () => {
        const platform = queue.shift();
        if (!platform) return;
        try { sessionStorage.setItem(_connectPromptKey(platform), '1'); } catch { /* ignore */ }
        const article = /^[aeiou]/i.test(platform.label) ? 'an' : 'a';
        window.showConfirmModal(
            `You added ${article} ${platform.label} handle in Business Information. Be More Swan needs your permission to connect to ${platform.label} so it can post on your behalf. Connect now?`,
            async () => {
                if (platform.oauthPlatform) window._intStartOAuth(platform.id);
                else window._intOpenModal(platform.id);
            },
            {
                title: `Connect ${platform.label}?`,
                confirmLabel: `Connect ${platform.label}`,
                cancelLabel: 'Not now',
                confirmColor: '#059669',
                onCancel: notNowForAll,
            }
        );
    };
    askNext();
}

// ── Overview ▸ Connections status card ───────────────────────────
// Sits beside the Autopilot card and answers two questions at a glance: is each channel
// connected and healthy, and is THIS assistant switched on for it. The switch writes the
// same per-assistant state as "Use for this assistant" in the Connections drawer
// (_intToggleUseForAssistant → primary_platforms + linked_integrations). Connecting,
// reconnecting and disconnecting stay in the drawer, where the handle gate and the
// troubleshooting flow live — a row that isn't connected links there instead of
// re-implementing that gate.
function _connSwitch(conn, label, on) {
    return `
        <label class="relative shrink-0 cursor-pointer">
            <input type="checkbox" class="sr-only peer" ${on ? 'checked' : ''}
                aria-label="Use ${_esc(label)} for this assistant"
                onchange="window._intToggleUseForAssistant(${conn.id}, this.checked)">
            <span class="block w-11 h-6 bg-gray-200 rounded-full peer-checked:bg-emerald-700 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-200 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:shadow-sm after:transition-all peer-checked:after:translate-x-full peer-checked:after:border-white"></span>
        </label>`;
}

function _connStatusRow(platform, conn) {
    const health = _connHealth(conn);
    const isActive = !!conn && conn.status === 'active';
    const on = isActive && _assistantSelectedIds.has(conn.id);
    // Subtext carries the health when it needs attention, otherwise whether this
    // assistant is switched on — the toggle beside it already shows on/off state.
    const sub = !conn ? 'Connect it to publish here'
        : health.problem ? health.label
        : on ? 'Publishing enabled' : 'Connected, not in use';
    const subTone = !conn ? 'text-gray-400' : health.problem ? 'text-amber-700' : on ? 'text-emerald-700' : 'text-gray-400';
    const control = isActive
        ? _connSwitch(conn, platform.label, on)
        : `<button type="button" onclick="window._openBriefDrawer && window._openBriefDrawer('platforms')" class="btn-secondary shrink-0 px-2.5 py-1 text-xs font-bold rounded-lg border transition cursor-pointer">${conn ? 'Reconnect' : 'Connect'}</button>`;
    return `
        <div class="flex items-center justify-between gap-3 py-2">
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-8 h-8 rounded-lg ${platform.iconBg} ${platform.iconText} flex items-center justify-center text-base shrink-0">${platform.emoji}</span>
                <div class="min-w-0">
                    <p class="text-sm font-bold text-gray-900 truncate">${_esc(platform.label)}</p>
                    <p class="text-xs font-semibold ${subTone} truncate">${_esc(sub)}</p>
                </div>
            </div>
            ${control}
        </div>`;
}

// Status row for an inbound source (SOURCES). Same shell as _connStatusRow, minus the
// switch: connecting a source is workspace-wide, so there is no per-assistant on/off to
// show. A connected source is simply available to the assistant.
function _sourceStatusRow(source, conn) {
    const health = _connHealth(conn);
    const isActive = !!conn && conn.status === 'active';
    const sub = !conn ? 'Connect it to import designs'
        : health.problem ? health.label
        : 'Designs available';
    const subTone = !conn ? 'text-gray-400' : health.problem ? 'text-amber-700' : 'text-emerald-700';
    const control = isActive
        ? ''
        : `<button type="button" onclick="window._openBriefDrawer && window._openBriefDrawer('platforms')" class="btn-secondary shrink-0 px-2.5 py-1 text-xs font-bold rounded-lg border transition cursor-pointer">${conn ? 'Reconnect' : 'Connect'}</button>`;
    return `
        <div class="flex items-center justify-between gap-3 py-2">
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-8 h-8 rounded-lg ${source.iconBg} ${source.iconText} flex items-center justify-center text-base shrink-0">${source.emoji}</span>
                <div class="min-w-0">
                    <p class="text-sm font-bold text-gray-900 truncate">${_esc(source.label)}</p>
                    <p class="text-xs font-semibold ${subTone} truncate">${_esc(sub)}</p>
                </div>
            </div>
            ${control}
        </div>`;
}

// Status row for a blog destination in the Overview card. Same shell as _sourceStatusRow, no switch
// (org-wide): a connected blog is simply on. Connect opens the Connections tab where the card lives.
function _blogDestStatusRow(d) {
    const connected = !!d.connected;
    const sub = !connected ? 'Connect it to publish here'
        : d.publishMode === 'live' ? 'Auto-publishing live' : 'Auto-publishing as draft';
    const subTone = connected ? 'text-emerald-700' : 'text-gray-400';
    const control = connected
        ? ''
        : `<button type="button" onclick="window._openBriefDrawer && window._openBriefDrawer('platforms')" class="btn-primary shrink-0 px-2.5 py-1 text-xs font-bold rounded-lg border transition cursor-pointer">Connect</button>`;
    return `
        <div class="flex items-center justify-between gap-3 py-2">
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center text-base shrink-0">✍️</span>
                <div class="min-w-0">
                    <p class="text-sm font-bold text-gray-900 truncate">${_esc(d.label)}</p>
                    <p class="text-xs font-semibold ${subTone} truncate">${_esc(sub)}</p>
                </div>
            </div>
            ${control}
        </div>`;
}

// _listPhrase ("Facebook, X and LinkedIn") lived here. Its only caller was the Connections
// headline it built the platform list for; nothing else ever needed the phrasing.

// US-GAP-10.1.1 SC4: token health of a stored connection — Connected / Expiring soon /
// Disconnected / Needs attention. Shared by the platform card badge and the Overview
// Connections card, so the two can never disagree about a connection's state.
// `problem`: the connection exists but needs the user's attention.
function _connHealth(conn) {
    if (!conn) return { key: 'none', label: 'Not connected', problem: false };
    // The dead-status list is GENERATED (window.PlatformConstants ← src/config/connection-status.ts).
    // It used to be written out here, and the hand copy omitted 'token_expired' — the status the
    // Meta publish/insights paths write — so a disconnected Facebook account kept rendering as
    // "Connected" while the assistant had already stopped drafting for it.
    if (window.PlatformConstants && window.PlatformConstants.isConnectionDead(conn.status)) {
        return { key: 'bad', label: 'Disconnected', problem: true };
    }
    // Connections that carry an offline refresh token are renewed silently (the
    // refresh-social-tokens cron for X/LinkedIn, getFreshAccessToken at action time for the
    // rest), so their short-lived access-token expiry shouldn't alarm the user. The server
    // flags these via `autoRefresh`; otherwise a 1-hour Google token (YouTube, Gmail, Search
    // Console) would forever render as "Expiring in 1d" the moment it's connected.
    // (Legacy `offline.access` scope kept as a fallback for rows predating the flag.)
    if (conn.autoRefresh || (typeof conn.scopes === 'string' && conn.scopes.includes('offline.access'))) {
        return { key: 'ok', label: 'Connected', problem: false };
    }
    if (conn.tokenExpiresAt) {
        const daysLeft = Math.ceil((new Date(conn.tokenExpiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
        if (daysLeft <= 0) return { key: 'bad', label: 'Disconnected', problem: true };
        if (daysLeft <= 7) return { key: 'warn', label: `Expiring in ${daysLeft}d`, problem: true };
        return { key: 'ok', label: 'Connected', problem: false };
    }
    return conn.status === 'active'
        ? { key: 'ok', label: 'Connected', problem: false }
        : { key: 'warn', label: 'Needs attention', problem: true };
}

// Healthy, connected platforms show a pink "Connected" pill. (Pink Tailwind bg
// utilities aren't in the prebuilt CSS, so the fills are set inline.)
function _healthBadge(health) {
    const pill = 'inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full border';
    const dot = 'w-1.5 h-1.5 rounded-full';
    if (health.key === 'ok')   return `<span class="${pill} text-pink-700 border-pink-200" style="background-color:#fce7f3"><span class="${dot}" style="background-color:#ec4899"></span> ${health.label}</span>`;
    if (health.key === 'bad')  return `<span class="${pill} text-red-700 bg-red-50 border-red-200"><span class="${dot} bg-red-500"></span> ${health.label}</span>`;
    if (health.key === 'warn') return `<span class="${pill} text-amber-700 bg-amber-50 border-amber-200"><span class="${dot} bg-amber-500 animate-pulse"></span> ${health.label}</span>`;
    return `<span class="${pill} text-gray-500 bg-gray-100 border-gray-200"><span class="${dot} bg-gray-400"></span> ${health.label}</span>`;
}

// ── Assistant panel: connections as a LIST, not tiles ─────────────────────────────────────────
// The assistant profile's Connections drawer is narrow, and the tile ("Publish approved posts to
// Facebook" + tagline + a greyed-out Connect button + a boxed toggle) showed about two and a half
// platforms per screen. Each connection is now one row: icon, name, account, and the ONE control
// that matters in its state — the "Use for this assistant" switch when live, Reconnect when it
// needs attention, Connect when absent. Everything else (reconnect, disconnect, sync, bio,
// auto-responder, troubleshooting, the X usage gauge) moved behind the row's ⋮, unchanged.
// The standalone Integrations page keeps its tiles.
const _ROW_BTN = 'shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
/** A row's status pill, for connections with no per-assistant switch (mailbox, Search Console, blog). */
function _rowPill(label, tone) {
    return `<span class="shrink-0">${_healthBadge({ key: tone || 'ok', label })}</span>`;
}

/** The row's switch. Same input + handler the tile used, minus the box around it. */
function _useSwitch(connId, checked, label) {
    return `<label class="relative shrink-0 cursor-pointer" title="Use for this assistant">
               <input type="checkbox" class="sr-only peer" aria-label="Use ${_esc(label)} for this assistant" ${checked ? 'checked' : ''} onchange="window._intToggleUseForAssistant(${connId}, this.checked)">
               <span class="block w-11 h-6 bg-gray-200 rounded-full peer-checked:bg-emerald-700 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-200 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:shadow-sm after:transition-all peer-checked:after:translate-x-full peer-checked:after:border-white"></span>
           </label>`;
}

/**
 * One connection row. `manageHtml` (may be '') sits behind the ⋮ button, which toggles it with an
 * inline handler — nothing to bind, so a re-render can never leave a dead button.
 */
function _connRow({ key, iconBg, iconText, emoji, label, sub, subTone, control, manageHtml, extraHtml }) {
    const subCls = subTone === 'warn' ? 'text-amber-700' : 'text-gray-500';
    const kebab = manageHtml
        ? `<button type="button" aria-label="Manage ${_esc(label)} connection" aria-expanded="false"
               onclick="var p=this.closest('[data-conn-row]').querySelector('[data-conn-manage]');var o=p.classList.toggle('hidden');this.setAttribute('aria-expanded',String(!o))"
               class="shrink-0 w-8 h-8 inline-flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition cursor-pointer">
               <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path d="M10 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4zm0 6a2 2 0 110-4 2 2 0 010 4z"/></svg>
           </button>`
        : '<span class="shrink-0 w-8"></span>';
    return `
        <div data-conn-row="${_esc(key)}" class="px-4 py-3">
            <div class="flex items-center gap-3">
                <div class="w-8 h-8 rounded-lg ${iconBg} ${iconText} flex items-center justify-center text-base shrink-0">${emoji}</div>
                <div class="flex-1 min-w-0">
                    <p class="text-sm font-bold text-gray-900 truncate">${_esc(label)}</p>
                    <p class="text-xs ${subCls} truncate">${sub}</p>
                </div>
                ${control}
                ${kebab}
            </div>
            ${manageHtml ? `<div data-conn-manage class="hidden mt-2 pl-11">${manageHtml}</div>` : ''}
            ${extraHtml ? `<div class="mt-2 pl-11">${extraHtml}</div>` : ''}
        </div>`;
}

// Card for an inbound source (SOURCES). Mirrors _platformCard's shell — same grid cell size,
// rounding and pill language — but drops the two things that only make sense for an outbound
// publishing target: the Business-Information handle gate and the "Use for this assistant"
// toggle. The direction marker reads "in" rather than "out".
function _sourceCard(source, conn) {
    const isConnected = !!conn;
    const isActive = isConnected && conn.status === 'active';
    const health = _connHealth(conn);
    const account = conn?.externalAccountName || conn?.externalUserId || '';

    const connectIcon = `<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 010 5.657l-3 3a4 4 0 01-5.657-5.657l1.5-1.5m6.828-6.829l3-3a4 4 0 015.657 5.657l-1.5 1.5"/></svg>`;
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl shadow-sm hover:shadow transition cursor-pointer';
    const connectBtn = `<button onclick="window._intConnectSource('${source.id}')" class="${primaryBtn}" type="button">${connectIcon} Connect ${_esc(source.label)}</button>`;

    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const neutralPill = `${ghostPill} btn-secondary`;
    const reconnectBtn = `<button onclick="window._intConnectSource('${source.id}')" class="${neutralPill}" type="button">Reconnect</button>`;
    const disconnectBtn = `<button onclick="window._intPromptDisconnect(${conn?.id})" class="${ghostPill} btn-destructive" type="button">Disconnect</button>`;

    const accountChip = (isConnected && account)
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5 mt-2">
               <svg class="w-3.5 h-3.5 shrink-0 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
               <span class="truncate">Connected as ${_esc(account)}</span>
           </div>`
        : '';

    const action = isConnected
        ? `<div class="mt-auto pt-4 border-t border-gray-100 flex items-center gap-2 flex-wrap">
               ${reconnectBtn}
               <span class="ml-auto">${disconnectBtn}</span>
           </div>`
        : `<div class="mt-auto pt-4 border-t border-gray-100">${connectBtn}</div>`;

    // Assistant panel: a row, not a tile — see _connRow. There is no Enable step for an inbound
    // source (it is connected or not), so the live row's one control opens the picker.
    if (_assistantScoped) {
        const control = !isConnected
            ? `<button onclick="window._intConnectSource('${source.id}')" class="${_ROW_BTN} btn-primary border-transparent" type="button">Connect</button>`
            : health.problem
            ? `<button onclick="window._intConnectSource('${source.id}')" class="${_ROW_BTN} btn-primary border-transparent" type="button">Reconnect</button>`
            : `<button type="button" onclick="window._intBrowseCanvaDesigns()" class="${_ROW_BTN} btn-secondary">Browse designs</button>`;
        const sub = !isConnected ? 'Not connected'
            : health.problem ? _esc(health.label)
            : (account ? `Connected as ${_esc(account)}` : 'Connected');
        return _connRow({
            key: source.id, iconBg: source.iconBg, iconText: source.iconText, emoji: source.emoji,
            label: source.label, sub, subTone: isConnected && health.problem ? 'warn' : '',
            control, manageHtml: isConnected ? action : '',
        });
    }

    return `
        <div class="relative bg-white rounded-2xl border ${isConnected ? 'border-emerald-200 shadow-md ring-1 ring-emerald-100' : 'border-gray-200 shadow-sm hover:border-gray-300 hover:shadow-md'} p-5 flex flex-col gap-3 transition">
            <div class="flex items-start gap-3.5">
                <div class="w-11 h-11 rounded-xl ${source.iconBg} ${source.iconText} flex items-center justify-center font-bold text-xl shadow-sm shrink-0">
                    ${source.emoji}
                </div>
                <div class="flex-1 min-w-0">
                    <h3 class="font-extrabold text-gray-900 leading-tight truncate">${_esc(source.label)}</h3>
                    <p class="text-[13px] text-gray-500 mt-1 leading-snug line-clamp-2">${_esc(source.tagline)}</p>
                </div>
                <div class="shrink-0">${_healthBadge(health)}</div>
            </div>
            ${accountChip}
            ${action}
        </div>`;
}

// A LinkedIn Company Page connection stores its organisation URN as externalUserId.
function _isLinkedInPage(conn) {
    return !!conn && String(conn.externalUserId || '').startsWith('urn:li:organization:');
}

function _platformCard(platform, conn) {
    const isConnected = !!conn;
    // A Company Page shows its name, never the raw urn:li:organization:… id.
    const handle = _isLinkedInPage(conn)
        ? `${conn.metadata?.linkedinPageName || 'Company Page'} (Company Page)`
        : (conn?.externalUserId || '');

    const health = _connHealth(conn);
    const statusBadge = _healthBadge(health);
    // connProblem: the connection exists but its token needs attention (expiring/disconnected).
    // Used by the assistant-scoped capability card to surface a secondary health pill.
    const connProblem = health.problem;

    // A platform can only be connected once its handle has been entered on Business
    // Information (single source of truth). Without one, show a disabled prompt that
    // points the user there instead of letting them start a connection.
    const hasHandle = !!_handleFor(platform);

    // US-SMM-4.1.1 / 4.1.2: OAuth platforms use redirect; manual token entry kept for non-OAuth
    // Full-width primary CTA in the brand pink (emerald-700 is remapped to Neon Pink).
    const connectIcon = `<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 010 5.657l-3 3a4 4 0 01-5.657-5.657l1.5-1.5m6.828-6.829l3-3a4 4 0 015.657 5.657l-1.5 1.5"/></svg>`;
    const primaryBtn = 'btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl shadow-sm hover:shadow transition cursor-pointer';
    const connectBtn = !hasHandle
        ? `<div class="flex flex-col gap-2">
               <button disabled class="btn-primary w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl cursor-not-allowed" type="button">${connectIcon} Connect ${platform.label}</button>
               <button onclick="window.loadView && window.loadView('assets')" class="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer text-center" type="button">Add your ${platform.label} handle in Business Information first →</button>
           </div>`
        : platform.oauthPlatform
        // _intStartOAuth routes platforms with a preConnect checklist (Meta) via the
        // setup modal before redirecting to OAuth.
        ? `<button onclick="window._intStartOAuth('${platform.id}')" class="${primaryBtn}" type="button">${connectIcon} Connect ${platform.label}</button>`
        : `<button onclick="window._intOpenModal('${platform.id}')" class="${primaryBtn}" type="button">${connectIcon} Connect ${platform.label}</button>`;

    // Ghost-pill styles keep the connected-card footer calm and consistent.
    const ghostPill = 'inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer';
    const neutralPill = `${ghostPill} btn-secondary`;
    const brandPill = `${ghostPill} btn-secondary`;
    // The assistant writes these — they take the assistant colour (button system, 2026-10-03).
    const aiPill = `${ghostPill} btn-assistant border-transparent`;
    const reconnectBtn = platform.oauthPlatform
        ? `<button onclick="window._intStartOAuth('${platform.id}')" class="${neutralPill}" type="button">Reconnect</button>`
        : `<button onclick="window._intOpenModal('${platform.id}')" class="${neutralPill}" type="button">Update token</button>`;
    const disconnectBtn = `<button onclick="window._intPromptDisconnect(${conn?.id})" class="${ghostPill} btn-destructive" type="button">Disconnect</button>`;

    // US-SMM-4.3.2: preflight audit status badge
    const meta = conn?.metadata ?? {};
    const preflightStatus = meta.preflightStatus;
    const preflightChecks = meta.preflightAuditResults ?? [];
    let preflightBadge = '';
    if (isConnected && preflightStatus) {
        const colour = preflightStatus === 'passed' ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : preflightStatus === 'partial' ? 'text-amber-700 bg-amber-50 border-amber-200' : 'text-red-700 bg-red-50 border-red-200';
        const dot    = preflightStatus === 'passed' ? 'bg-emerald-500' : preflightStatus === 'partial' ? 'bg-amber-500 animate-pulse' : 'bg-red-500 animate-pulse';
        const label  = preflightStatus === 'passed' ? 'Audit passed' : preflightStatus === 'partial' ? 'Needs attention' : 'Audit failed';
        preflightBadge = `<span class="inline-flex items-center gap-1 text-xs font-bold ${colour} border px-2 py-0.5 rounded-full"><span class="w-1.5 h-1.5 rounded-full ${dot}"></span>${label}</span>`;
    }

    // US-SMM-4.3.2: failed check cards with deep links + "I've done this" verification button
    const failedChecks = preflightChecks.filter(c => c.status === 'fail');
    let troubleshootingHtml = '';
    if (isConnected && failedChecks.length > 0) {
        // AC3.2.1: grouped LLM message shown above all failed cards (loaded async after render)
        const groupedMsgId = `trouble-grouped-${conn?.id}`;
        const cards = failedChecks.map(chk => `
            <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 flex flex-col gap-2" id="trouble-card-${conn?.id}-${chk.id}">
                <p class="text-xs font-bold text-amber-800">${chk.id}: ${chk.label}</p>
                <p class="text-xs text-amber-700">${chk.detail ?? ''}</p>
                <p class="text-xs text-amber-600 italic hidden" id="trouble-chat-${conn?.id}-${chk.id}"></p>
                <div class="flex items-center gap-2 flex-wrap">
                    ${chk.deepLink ? `<a href="${chk.deepLink}" target="_blank" rel="noopener noreferrer" class="text-xs font-bold text-amber-700 underline">Open Settings ↗</a>` : ''}
                    <button onclick="window._intVerifyCheck('${conn?.id ?? ''}','${platform.id.toLowerCase()}','${chk.id}','${(chk.label || '').replace(/'/g, "\\'")}','${(chk.detail || '').replace(/'/g, "\\'")}',this)" class="btn-primary text-xs font-bold border rounded-lg px-2 py-0.5 cursor-pointer transition" type="button" id="verify-btn-${conn?.id}-${chk.id}">I've done this</button>
                    <span id="verify-spin-${conn?.id}-${chk.id}" class="hidden text-xs text-gray-400">Checking…</span>
                </div>
            </div>`).join('');
        troubleshootingHtml = `<div class="flex flex-col gap-2 pt-3 border-t border-amber-100">
            <p class="text-xs text-amber-700 italic" id="${groupedMsgId}">Reviewing configuration issues…</p>
            ${cards}
        </div>`;
        // AC3.2.1: fetch one grouped LLM message covering all failed checks (async, after DOM renders)
        setTimeout(() => window._intLoadGroupedTroubleshoot(conn?.id, platform.id.toLowerCase(), failedChecks), 50);
    }

    // US-SMM-4.2.2 / 4.2.1: Sync Profile and Generate Auto-Responder for Meta/LinkedIn
    // Meta (Instagram/Facebook) removed: Page profile sync is disabled server-side, see social-profile-sync.ts.
    const syncBtn = (isConnected && platform.id === 'LinkedIn')
        ? `<button onclick="window._intSyncProfile('${platform.id.toLowerCase()}')" class="${brandPill}" type="button">Sync Profile</button>`
        : '';
    const autoRespBtn = (isConnected && (platform.id === 'Instagram' || platform.id === 'Facebook'))
        ? `<button onclick="window._intGenerateAutoResponder()" class="${aiPill}" type="button">Auto-Responder</button>`
        : '';
    // AC1: Generate Bio for the social profile platforms.
    const bioBtn = (isConnected && (platform.id === 'Instagram' || platform.id === 'Facebook' || platform.id === 'LinkedIn'))
        ? `<button onclick="window._intGenerateBio()" class="${aiPill}" type="button">Generate Bio</button>`
        : '';

    // Connected → footer of ghost-pill actions (value actions first, Disconnect pushed right).
    // Disconnected → full-width primary CTA.
    const action = isConnected
        ? `<div class="mt-auto pt-4 border-t border-gray-100 flex items-center gap-2 flex-wrap">
               ${syncBtn}
               ${bioBtn}
               ${autoRespBtn}
               ${reconnectBtn}
               <span class="ml-auto">${disconnectBtn}</span>
           </div>`
        : `<div class="mt-auto pt-4 border-t border-gray-100">${connectBtn}</div>`;

    // Per-assistant "Use for this assistant" toggle — only inside the assistant detail tab,
    // for live connections. Connections are a shared org pool; this controls whether THIS
    // assistant actually posts to it.
    const useToggle = (_assistantScoped && isConnected && conn.status === 'active')
        ? `<label class="flex items-center justify-between gap-3 rounded-xl bg-emerald-50 border border-emerald-100 px-3.5 py-3 cursor-pointer">
               <span class="min-w-0">
                   <span class="block text-sm font-bold text-gray-800">Use for this assistant</span>
                   <span class="block text-xs text-gray-500 mt-0.5 leading-snug">Let this assistant post to ${platform.label}.</span>
               </span>
               <span class="relative shrink-0">
                   <input type="checkbox" class="sr-only peer" ${_assistantSelectedIds.has(conn.id) ? 'checked' : ''} onchange="window._intToggleUseForAssistant(${conn.id}, this.checked)">
                   <span class="block w-11 h-6 bg-gray-200 rounded-full peer-checked:bg-emerald-700 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-200 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:shadow-sm after:transition-all peer-checked:after:translate-x-full peer-checked:after:border-white"></span>
               </span>
           </label>`
        : '';

    // Connected handle shown as a subtle chip so the tagline (what the tool does) stays visible too.
    const handleChip = (isConnected && handle)
        ? `<div class="flex items-center gap-1.5 w-fit max-w-full text-xs font-semibold text-gray-600 bg-gray-50 border border-gray-100 rounded-lg px-2.5 py-1.5">
               <svg class="w-3.5 h-3.5 shrink-0 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
               <span class="truncate">${_esc(handle)}</span>
           </div>`
        : '';

    // ── Assistant-scoped capability card ─────────────────────────────
    // Inside an assistant's Connections tab, render social platforms in the SAME recipe-card
    // language as the "Synced actions" list (assistant-integrations.js) so the area reads as
    // one consistent set of enable-able actions. This drives the real Connect + per-assistant
    // "Use for this assistant" flow — publishing itself is handled by the existing social
    // pipeline (approve-post → publish-*), not the scenario engine, so there's nothing new to
    // fire here. Rich management (reconnect/disconnect/sync/bio/auto-responder/troubleshooting)
    // is preserved behind a "Manage connection" disclosure. The standalone hub keeps the full
    // card below.
    // Assistant panel: one row per platform — see _connRow for why it is not a tile. The control is
    // whichever single action this connection needs; reconnect/disconnect/sync/bio/auto-responder,
    // the troubleshooting checks and the X usage gauge sit behind ⋮, unchanged.
    if (_assistantScoped) {
        const isActive = isConnected && conn.status === 'active';
        const inUse = isActive && _assistantSelectedIds.has(conn.id);
        const reconnectCall = platform.oauthPlatform ? `window._intStartOAuth('${platform.id}')` : `window._intOpenModal('${platform.id}')`;
        let control, sub, subTone = '';
        if (!isConnected && !hasHandle) {
            // Same gate as the tile: a platform can only connect once its handle is on Business Information.
            control = `<button onclick="window.loadView && window.loadView('assets')" class="${_ROW_BTN} btn-secondary" type="button">Add handle</button>`;
            sub = 'Add your handle in Business Information first';
        } else if (!isConnected) {
            control = `<button onclick="${reconnectCall}" class="${_ROW_BTN} btn-primary border-transparent" type="button">Connect</button>`;
            sub = 'Not connected';
        } else if (!isActive || connProblem) {
            control = `<button onclick="${reconnectCall}" class="${_ROW_BTN} btn-primary border-transparent" type="button">Reconnect</button>`;
            sub = _esc(health.label || 'Needs attention');
            subTone = 'warn';
        } else {
            control = _useSwitch(conn.id, inUse, platform.label);
            // The X allowance is the one number worth seeing without opening ⋮ — when it has run out.
            const xSpent = platform.id === 'X' && _xCredits && _xCredits.allowance > 0 && (_xCredits.remaining ?? 1) <= 0;
            sub = xSpent ? 'Monthly X limit reached — posts paused' : (handle ? _esc(handle) : 'Connected');
            if (xSpent) subTone = 'warn';
        }
        return _connRow({
            key: platform.id, iconBg: platform.iconBg, iconText: platform.iconText, emoji: platform.emoji,
            label: platform.label, sub, subTone, control,
            manageHtml: isConnected ? `${_xUsageGauge(platform)}${action}${troubleshootingHtml}` : '',
        });
    }

    return `
        <div class="relative bg-white rounded-2xl border ${isConnected ? 'border-emerald-200 shadow-md ring-1 ring-emerald-100' : 'border-gray-200 shadow-sm hover:border-gray-300 hover:shadow-md'} p-5 flex flex-col gap-3 transition">
            <div class="flex items-start gap-3.5">
                <div class="w-11 h-11 rounded-xl ${platform.iconBg} ${platform.iconText} flex items-center justify-center font-bold text-xl shadow-sm shrink-0">
                    ${platform.emoji}
                </div>
                <div class="flex-1 min-w-0">
                    <h3 class="font-extrabold text-gray-900 leading-tight truncate">${platform.label}</h3>
                    <p class="text-[13px] text-gray-500 mt-1 leading-snug line-clamp-2">${platform.tagline}</p>
                </div>
                <div class="shrink-0">${statusBadge}</div>
            </div>
            ${handleChip}
            ${_xUsageGauge(platform)}
            ${preflightBadge ? `<div>${preflightBadge}</div>` : ''}
            ${action}
            ${useToggle}
            ${troubleshootingHtml}
        </div>`;
}

// ── US-SMM-4.3.2: Load grouped LLM message for all failed checks (AC3.2.1) ──
// Called once per connection when failed checks are present — generates a single combined message.
//
// ⚠️ It is called from the card RENDERER, and the grid is drawn on every assistant-page visit (twice:
// once when it loads, once when the Synced actions list redraws it). Each call was a Claude Haiku
// request (social-troubleshoot-chat), 1.6–3.2 s and billed, for the same unchanged checks — measured
// on prod 2026-10-08. So the answer is kept for the session, keyed by the failing checks themselves:
// a different set of failures (one fixed, a new one) is a different key and is asked afresh. Only a
// real message is kept; a failure or a rate-limit answer is dropped so the next draw tries again.
const _groupedTroubleshoot = new Map(); // key → Promise<{ message?, rateLimited? } | null>
window._intLoadGroupedTroubleshoot = async function (connId, platform, failedChecks) {
    if (!document.getElementById(`trouble-grouped-${connId}`) || !failedChecks?.length) return;
    const key = [platform, connId, ...failedChecks.map(c => `${c.id}:${c.detail ?? ''}`).sort()].join('|');
    let pending = _groupedTroubleshoot.get(key);
    if (!pending) {
        pending = fetch('/.netlify/functions/social-troubleshoot-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                platform,
                checks: failedChecks.map(c => ({ checkId: c.id, checkLabel: c.label, checkDetail: c.detail })),
            }),
        }).then(res => (res.ok ? res.json() : null)).catch(() => null);
        _groupedTroubleshoot.set(key, pending);
        pending.then(d => { if (!d || !d.message) _groupedTroubleshoot.delete(key); });
    }
    const data = await pending;
    // Looked up AFTER the wait: a redraw in the meantime replaces the element with a new one.
    const msgEl = document.getElementById(`trouble-grouped-${connId}`);
    if (!msgEl) return;
    if (!data) msgEl.classList.add('hidden');
    else if (data.message) msgEl.textContent = data.message;
    else if (data.rateLimited) msgEl.textContent = 'Daily check limit reached — try again tomorrow.';
};

// ── US-SMM-4.3.2: Verify a single pre-flight check ───────────────
// AC3.2.3: 10 re-check attempts per USER per CHECK per 24h (not per-platform)
window._intVerifyCheck = async function (connId, platform, checkId, checkLabel, checkDetail) {
    const spinEl = document.getElementById(`verify-spin-${connId}-${checkId}`);
    const btnEl  = document.getElementById(`verify-btn-${connId}-${checkId}`);
    const chatEl = document.getElementById(`trouble-chat-${connId}-${checkId}`);
    if (!btnEl) return;

    // AC3.2.3: Client-side rate limit is per-check (mirrors server-side key `userId:checkId`)
    const rlKey = `smc_rl_${checkId}`;
    const now = Date.now();
    let rlData = JSON.parse(localStorage.getItem(rlKey) || '{"count":0,"windowStart":0}');
    if (now - rlData.windowStart > 86400000) rlData = { count: 0, windowStart: now };
    if (rlData.count >= 10) {
        if (chatEl) { chatEl.textContent = 'You\'ve reached the daily re-check limit for this issue (10 per 24h). Please try again tomorrow.'; chatEl.classList.remove('hidden'); }
        return;
    }
    rlData.count++;
    localStorage.setItem(rlKey, JSON.stringify(rlData));

    btnEl.disabled = true;
    if (spinEl) spinEl.classList.remove('hidden');

    try {
        // Fetch LLM-generated contextual troubleshooting message for this specific check
        const chatRes = await fetch('/.netlify/functions/social-troubleshoot-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform, checkId, checkLabel, checkDetail }),
        });
        if (chatRes.ok) {
            const chatData = await chatRes.json();
            if (chatEl && chatData.message) {
                chatEl.textContent = chatData.message;
                chatEl.classList.remove('hidden');
            }
            if (chatData.rateLimited) {
                if (chatEl) { chatEl.textContent = chatData.error; chatEl.classList.remove('hidden'); }
                return;
            }
        }

        // Run the actual pre-flight audit to recheck
        const auditRes = await fetch('/.netlify/functions/social-preflight-audit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform }),
        });
        if (auditRes.ok) {
            await _loadConnections(); // Refresh to show updated check results
        }
    } catch { /* ignore */ } finally {
        if (spinEl) spinEl.classList.add('hidden');
        if (btnEl) btnEl.disabled = false;
    }
};

// ── Pre-connect setup checklist (Meta platforms) ─────────────────
// Instagram/Facebook OAuth fails on Facebook's side (with an unhelpful Meta error
// page) when the user hasn't done the Business-account/Page setup. Show the
// required steps BEFORE redirecting, with an explicit "Continue" to start OAuth.
window._intOpenPreConnect = function (platformId) {
    const platform = PLATFORMS.find(p => p.id === platformId);
    if (!platform || !platform.preConnect) return;
    const pc = platform.preConnect;

    const iconEl = document.getElementById('preconnect-icon');
    if (iconEl) {
        iconEl.className = `w-12 h-12 rounded-xl flex items-center justify-center text-xl font-bold shadow-sm shrink-0 ${platform.iconBg} ${platform.iconText}`;
        iconEl.textContent = platform.emoji;
    }
    const titleEl = document.getElementById('preconnect-title');
    if (titleEl) titleEl.textContent = `Connect ${platform.label}`;
    const introEl = document.getElementById('preconnect-intro');
    if (introEl) introEl.textContent = pc.intro || '';
    const headingEl = document.getElementById('preconnect-heading');
    if (headingEl) headingEl.textContent = pc.heading || 'Set this up in Meta first';

    const stepsEl = document.getElementById('preconnect-steps');
    if (stepsEl) {
        stepsEl.innerHTML = pc.steps.map((s, i) => `<li class="flex items-start gap-3">
            <span class="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-extrabold flex items-center justify-center shrink-0 mt-0.5">${i + 1}</span>
            <p class="text-sm text-gray-700 leading-relaxed">${s.text}${s.url ? ` <a href="${s.url}" target="_blank" rel="noopener" class="text-emerald-600 hover:underline font-semibold">Open ↗</a>` : ''}</p>
        </li>`).join('');
    }

    const noteEl = document.getElementById('preconnect-note');
    if (noteEl) {
        if (pc.note) {
            noteEl.classList.remove('hidden');
            noteEl.innerHTML = `<svg class="w-4 h-4 shrink-0 text-amber-600 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span>${pc.note}</span>`;
        } else {
            noteEl.classList.add('hidden');
        }
    }

    // While Meta review is pending, a customer who is not yet a Tester cannot get through Meta's
    // dialog at all, so the main action becomes "request access" and Continue is for people we have
    // already added.
    const testerMode = META_REVIEW_PENDING && !!platform.metaApp;
    const testerEl = document.getElementById('preconnect-tester');
    if (testerEl) {
        testerEl.classList.toggle('hidden', !testerMode);
        testerEl.style.display = testerMode ? '' : 'none';
        testerEl.dataset.platform = platform.id.toLowerCase();
        const input = document.getElementById('preconnect-tester-url');
        if (input) input.value = '';
        const status = document.getElementById('preconnect-tester-status');
        if (status) { status.textContent = ''; status.className = 'text-sm mt-2'; }
        const sendBtn = document.getElementById('btn-preconnect-tester');
        if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'Request access'; }
    }

    const continueBtn = document.getElementById('btn-preconnect-continue');
    if (continueBtn) {
        continueBtn.setAttribute('href', _oauthUrl(platform));
        continueBtn.textContent = testerMode
            ? `Already added as a tester? Continue to ${platform.label}`
            : `I've done all this — continue to ${platform.label}`;
        continueBtn.classList.toggle('btn-primary', !testerMode);
        continueBtn.classList.toggle('btn-secondary', testerMode);
    }

    _closeDrawerForModal();
    document.getElementById('modal-preconnect')?.classList.remove('hidden');
};

// Sends the customer's Facebook login link so we can add them as a Meta Tester.
window._intRequestMetaTester = async function () {
    const box = document.getElementById('preconnect-tester');
    const input = document.getElementById('preconnect-tester-url');
    const status = document.getElementById('preconnect-tester-status');
    const btn = document.getElementById('btn-preconnect-tester');
    if (!box || !input || !status || !btn) return;
    const say = (text, ok) => { status.textContent = text; status.className = `text-sm mt-2 ${ok ? 'text-gray-700' : 'text-red-600'}`; };
    if (!input.value.trim()) { say('Paste the link from facebook.com/me first.', false); input.focus(); return; }

    btn.disabled = true; btn.textContent = 'Sending…';
    try {
        const res = await fetch('/.netlify/functions/request-meta-tester', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: box.dataset.platform || 'facebook', profileUrl: input.value.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not send your request. Please try again.');
        say("Request sent. We'll email you once you've been added. Then accept the invite in your Facebook notifications and come back here to connect.", true);
        btn.textContent = 'Request sent';
    } catch (err) {
        say(err.message, false);
        btn.disabled = false; btn.textContent = 'Request access';
    }
};

// ── Open connect modal ────────────────────────────────────────────
window._intOpenModal = function (platformId) {
    const platform = PLATFORMS.find(p => p.id === platformId);
    if (!platform) return;

    // US-SMM-4.1.1: OAuth platforms redirect instead of showing the token modal
    // (via the pre-connect setup checklist when the platform defines one).
    if (platform.oauthPlatform) {
        // One OAuth entry point, so the pre-connect checklist and the LinkedIn Page/profile
        // choice apply whichever button started it.
        window._intStartOAuth(platformId);
        return;
    }

    const existing = _userConnections.find(c => _serviceMatchesPlatform(c.serviceName, platformId));

    // Header
    document.getElementById('modal-platform-icon').className = `w-12 h-12 rounded-xl flex items-center justify-center text-xl font-bold shadow-sm shrink-0 ${platform.iconBg} ${platform.iconText}`;
    document.getElementById('modal-platform-icon').textContent = platform.emoji;
    document.getElementById('modal-platform-name').textContent = platform.label;
    document.getElementById('modal-platform-desc').textContent = platform.tagline;

    // Steps
    const stepsEl = document.getElementById('modal-steps');
    stepsEl.innerHTML = platform.steps.map((s, i) => {
        const link = s.url ? ` <a href="${s.url}" target="_blank" rel="noopener" class="text-emerald-600 hover:underline font-semibold inline-flex items-center gap-1">${s.text} <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg></a>` : `<span>${s.text}</span>`;
        return `<li class="flex items-start gap-3">
            <span class="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-extrabold flex items-center justify-center shrink-0 mt-0.5">${i + 1}</span>
            <p class="text-sm text-gray-700 leading-relaxed">${s.url ? link : s.text}</p>
        </li>`;
    }).join('');

    // Note
    const noteEl = document.getElementById('modal-note');
    const note = _platformNote(platform);
    if (note) {
        noteEl.classList.remove('hidden');
        noteEl.innerHTML = `<svg class="w-4 h-4 shrink-0 text-amber-600 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span>${note}</span>`;
    } else {
        noteEl.classList.add('hidden');
    }

    // Form labels
    document.getElementById('handle-label').textContent = platform.handleLabel;
    document.getElementById('handle-help').textContent = platform.handleHelp;
    document.getElementById('conn-handle').placeholder = platform.handlePlaceholder;
    // Prefill the handle from Business Information (source of truth) so it's never asked twice.
    document.getElementById('conn-handle').value = existing?.externalUserId || _handleFor(platform) || '';
    document.getElementById('token-label').textContent = platform.tokenLabel;
    document.getElementById('token-help').textContent = platform.tokenHelp;
    document.getElementById('conn-token').value = '';
    document.getElementById('conn-token').type = 'password';
    document.getElementById('conn-service-name').value = platformId;
    document.getElementById('conn-type').value = 'api_key';
    document.getElementById('conn-error').classList.add('hidden');

    // Update submit button label
    document.getElementById('btn-connect-submit').innerHTML = `
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
        ${existing ? 'Update Connection' : 'Encrypt &amp; Connect'}`;

    _closeDrawerForModal();
    document.getElementById('modal-connect').classList.remove('hidden');
};

// ── Toggle token visibility ───────────────────────────────────────
window._intToggleToken = function () {
    const input = document.getElementById('conn-token');
    input.type = input.type === 'password' ? 'text' : 'password';
};

// ── Submit credentials ────────────────────────────────────────────
window._intSubmit = async function (e) {
    if (e) e.preventDefault();

    const btn = document.getElementById('btn-connect-submit');
    const errorEl = document.getElementById('conn-error');
    const token = document.getElementById('conn-token').value.trim();
    const handle = document.getElementById('conn-handle').value.trim();
    const serviceName = document.getElementById('conn-service-name').value;

    if (!token) {
        errorEl.textContent = 'Please enter your access token.';
        errorEl.classList.remove('hidden');
        return;
    }

    errorEl.classList.add('hidden');
    btn.innerHTML = '<svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" class="opacity-25"/><path fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" class="opacity-75"/></svg> Encrypting…';
    btn.disabled = true;

    try {
        const res = await fetch('/.netlify/functions/integrations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serviceName, connectionType: 'api_key', apiKey: token, handle, assistantId: _selectedAssistantId || undefined }),
        });

        if (res.ok) {
            document.getElementById('modal-connect').classList.add('hidden');
            await _loadConnections(); // Refresh cards
        } else {
            const body = await res.json().catch(() => ({}));
            errorEl.textContent = body.error || 'Connection failed. Please check your token and try again.';
            errorEl.classList.remove('hidden');
        }
    } catch {
        errorEl.textContent = 'Network error — please check your connection and try again.';
        errorEl.classList.remove('hidden');
    } finally {
        btn.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg> Encrypt &amp; Connect';
        btn.disabled = false;
    }
};

// ── Disconnect ────────────────────────────────────────────────────
// The shared /dialogs.js confirm (focus held, Escape cancels, focus returned) — it used to be a
// hand-built modal in assistant-detail.html with none of that.
window._intPromptDisconnect = async function (connId) {
    _closeDrawerForModal();
    const ok = await window.confirmModal(
        'This permanently deletes the stored credentials and <strong>pauses any assistants</strong> currently posting to this platform. You can reconnect at any time.',
        { title: 'Disconnect this platform?', confirmLabel: 'Yes, disconnect', cancelLabel: 'Keep it' },
    );
    if (!ok) return;
    _connToDelete = connId;
    await _doDisconnect();
};

// ── US-SMM-4.2.2: Sync Profile ───────────────────────────────────
window._intSyncProfile = async function (platform) {
    const feedback = document.getElementById('revoke-all-feedback');
    if (feedback) { feedback.textContent = 'Syncing profile…'; feedback.classList.remove('hidden', 'text-red-700'); feedback.classList.add('text-blue-700'); }
    try {
        const res = await fetch('/.netlify/functions/social-profile-sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        const data = await res.json();
        if (feedback) {
            const ok = Object.values(data.results ?? {}).some(r => r.status === 'ok');
            feedback.textContent = ok ? 'Profile synced successfully.' : 'Profile sync completed (some platforms skipped).';
            feedback.classList.remove('text-blue-700');
            feedback.classList.add(ok ? 'text-emerald-700' : 'text-amber-700');
            setTimeout(() => feedback.classList.add('hidden'), 4000);
        }
    } catch {
        if (feedback) { feedback.textContent = 'Profile sync failed. Please try again.'; feedback.classList.add('text-red-700'); }
    }
};

// ── US-SMM-4.2.1: Generate Auto-Responder ────────────────────────
window._intGenerateAutoResponder = async function () {
    const panel = document.getElementById('auto-responder-chat-panel');
    if (panel) {
        panel.classList.remove('hidden');
        panel.innerHTML = `<div class="flex items-center gap-3 p-5 border-b border-emerald-100">
            <div class="w-9 h-9 rounded-full bg-emerald-100 flex items-center justify-center shrink-0 text-emerald-700 font-bold text-sm">AI</div>
            <p class="text-sm text-gray-500 italic">Generating your auto-responder messages…</p>
        </div>`;
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    try {
        const res = await fetch('/.netlify/functions/social-auto-responder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        const data = await res.json();
        if (data.ok && data.draft) {
            _intRenderAutoResponderChatPanel(data.draft, data.metaPushStatus);
        } else {
            if (panel) {
                panel.innerHTML = `<div class="p-5 flex items-start gap-3">
                    <div class="w-9 h-9 rounded-full bg-red-100 flex items-center justify-center shrink-0 text-red-600 font-bold text-sm">AI</div>
                    <p class="text-sm text-red-700 mt-1">${data.error ?? 'Auto-responder generation failed. Please try again.'}</p>
                </div>`;
            }
        }
    } catch {
        if (panel) {
            panel.innerHTML = `<div class="p-5 flex items-start gap-3">
                <div class="w-9 h-9 rounded-full bg-red-100 flex items-center justify-center shrink-0 text-red-600 font-bold text-sm">AI</div>
                <p class="text-sm text-red-700 mt-1">Auto-responder generation failed. Please try again.</p>
            </div>`;
        }
    }
};

// AC2.1.3: Render the workspace chat panel with generated scripts + Edit/Undo controls
function _intRenderAutoResponderChatPanel(draft, metaPushStatus) {
    const panel = document.getElementById('auto-responder-chat-panel');
    if (!panel) return;
    const statusMsg = (metaPushStatus === 'ok' || metaPushStatus === 'partial')
        ? `I've successfully configured your Facebook Messenger auto-responder and Instagram welcome message. Here's the copy I used:`
        : `I generated your auto-responder copy but wasn't able to push it to Meta automatically. Here's the copy I created — you can apply it manually from Meta Business Suite:`;
    const statusColor = (metaPushStatus === 'ok') ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : (metaPushStatus === 'partial') ? 'text-amber-700 bg-amber-50 border-amber-200' : 'text-gray-600 bg-gray-50 border-gray-200';
    const statusLabel = { ok: '✓ Pushed to Meta', partial: '⚠ Partially pushed', failed: '— Push failed', skipped: '— Not connected' }[metaPushStatus] ?? '';
    const undoDeadline = Date.now() + 15 * 60 * 1000;

    function scriptBlock(key, label, value) {
        const esc = v => v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        return `<div class="border border-gray-200 rounded-xl p-4 flex flex-col gap-2" id="ar-block-${key}">
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">${label}</p>
            <p class="text-sm text-gray-800" id="ar-text-${key}">${esc(value)}</p>
            <textarea class="hidden w-full text-sm border border-emerald-300 rounded-lg p-2 resize-none focus:outline-none focus:ring-2 focus:ring-emerald-300" id="ar-editor-${key}" rows="3">${esc(value)}</textarea>
            <div class="flex gap-2 mt-1">
                <button onclick="_intEditScript('${key}')" id="ar-edit-btn-${key}" class="text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer">Edit copy</button>
                <button onclick="_intSaveScript('${key}')" id="ar-save-btn-${key}" class="hidden btn-primary text-xs font-bold px-2 py-0.5 rounded cursor-pointer">Save &amp; push</button>
                <button onclick="_intCancelEdit('${key}')" id="ar-cancel-btn-${key}" class="hidden text-xs font-bold text-gray-500 hover:text-gray-700 cursor-pointer">Cancel</button>
            </div>
        </div>`;
    }

    // AC7: objection replies are review-only drafts (not pushed to Meta) — the user copies
    // them into a DM/comment when a matching sales enquiry comes in.
    function objectionBlock(responses) {
        if (!Array.isArray(responses) || !responses.length) return '';
        const esc = v => String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        const rows = responses.map(r => `
            <div class="border border-gray-200 rounded-lg p-3 bg-gray-50">
                <p class="text-xs font-bold text-gray-700">“${esc(r.objection)}”</p>
                <p class="text-sm text-gray-800 mt-1">${esc(r.reply)}</p>
            </div>`).join('');
        return `<div class="border border-emerald-200 rounded-xl p-4 flex flex-col gap-2">
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">Sales Objection Replies — staged for your review</p>
            <p class="text-xs text-gray-500">Copy these into a DM or comment reply when a matching enquiry comes in. They are not sent automatically.</p>
            <div class="flex flex-col gap-2 mt-1">${rows}</div>
        </div>`;
    }

    panel.innerHTML = `
        <div class="flex items-start gap-3 p-5 border-b border-emerald-100">
            <div class="w-9 h-9 rounded-full bg-emerald-100 flex items-center justify-center shrink-0 text-emerald-700 font-bold text-sm">AI</div>
            <div class="flex-1 min-w-0">
                <p class="text-sm font-semibold text-gray-900">${statusMsg}</p>
                ${statusLabel ? `<span class="inline-block mt-1 text-xs font-bold px-2 py-0.5 rounded-full border ${statusColor}">${statusLabel}</span>` : ''}
            </div>
        </div>
        <div class="p-5 flex flex-col gap-3">
            ${scriptBlock('messengerGreeting', 'Messenger Greeting (max 160 chars)', draft.messengerGreeting)}
            ${scriptBlock('messengerAutoReply', 'Messenger Auto-Reply', draft.messengerAutoReply)}
            ${scriptBlock('instagramDmAutoReply', 'Instagram DM Auto-Reply', draft.instagramDmAutoReply)}
            ${objectionBlock(draft.objectionResponses)}
        </div>
        <div class="px-5 pb-5 flex items-center justify-between gap-3">
            <button onclick="_intUndoAutoResponder(${undoDeadline})" id="ar-undo-btn" class="text-xs font-bold text-gray-400 hover:text-red-600 cursor-pointer transition">Undo (revert within 15 min)</button>
            <button onclick="document.getElementById('auto-responder-chat-panel').classList.add('hidden')" class="text-xs text-gray-400 hover:text-gray-600 cursor-pointer">Dismiss</button>
        </div>`;

    // Store current draft on panel for edit/save operations
    panel._arDraft = draft;
}

window._intEditScript = function (key) {
    document.getElementById(`ar-text-${key}`)?.classList.add('hidden');
    document.getElementById(`ar-editor-${key}`)?.classList.remove('hidden');
    document.getElementById(`ar-edit-btn-${key}`)?.classList.add('hidden');
    document.getElementById(`ar-save-btn-${key}`)?.classList.remove('hidden');
    document.getElementById(`ar-cancel-btn-${key}`)?.classList.remove('hidden');
};

window._intCancelEdit = function (key) {
    document.getElementById(`ar-text-${key}`)?.classList.remove('hidden');
    document.getElementById(`ar-editor-${key}`)?.classList.add('hidden');
    document.getElementById(`ar-edit-btn-${key}`)?.classList.remove('hidden');
    document.getElementById(`ar-save-btn-${key}`)?.classList.add('hidden');
    document.getElementById(`ar-cancel-btn-${key}`)?.classList.add('hidden');
};

window._intSaveScript = async function (key) {
    const panel = document.getElementById('auto-responder-chat-panel');
    const editor = document.getElementById(`ar-editor-${key}`);
    const textEl = document.getElementById(`ar-text-${key}`);
    const saveBtn = document.getElementById(`ar-save-btn-${key}`);
    if (!editor || !textEl || !panel?._arDraft) return;
    const newVal = editor.value.trim();
    if (!newVal) return;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
    // Update draft and re-push only the edited script
    const updatedDraft = { ...panel._arDraft, [key]: newVal };
    try {
        const res = await fetch('/.netlify/functions/social-auto-responder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ editedDraft: updatedDraft }),
        });
        const data = await res.json();
        if (data.ok) {
            panel._arDraft = updatedDraft;
            textEl.textContent = newVal;
            window._intCancelEdit(key);
        } else {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save & push'; }
            window.showToast?.(data.error ?? 'Failed to save. Please try again.', { icon: '⚠️' });
        }
    } catch {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save & push'; }
        window.showToast?.('Network error. Please try again.', { icon: '⚠️' });
    }
};

window._intUndoAutoResponder = async function (deadline) {
    if (Date.now() > deadline) { window.showToast?.('The 15-minute undo window has passed.', { icon: '⚠️' }); return; }
    if (!(await window.confirmModal('Your Messenger greeting and auto-reply are cleared from Meta.', {
        title: 'Undo the auto-responder?', confirmLabel: 'Yes, clear them', cancelLabel: 'Leave them',
    }))) return;
    const undoBtn = document.getElementById('ar-undo-btn');
    if (undoBtn) { undoBtn.disabled = true; undoBtn.textContent = 'Reverting…'; }
    try {
        await fetch('/.netlify/functions/social-auto-responder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ undo: true }),
        });
        document.getElementById('auto-responder-chat-panel')?.classList.add('hidden');
    } catch {
        if (undoBtn) { undoBtn.disabled = false; undoBtn.textContent = 'Undo (revert within 15 min)'; }
        window.showToast?.('Undo failed. Please clear the messages manually in Meta Business Suite.', { icon: '⚠️' });
    }
};

// ── AC1: Generate profile bios ───────────────────────────────────
window._intGenerateBio = async function () {
    const panel = document.getElementById('profile-bio-chat-panel');
    if (panel) {
        panel.classList.remove('hidden');
        panel.innerHTML = `<div class="flex items-center gap-3 p-5 border-b border-emerald-100">
            <div class="w-9 h-9 rounded-full bg-emerald-100 flex items-center justify-center shrink-0 text-emerald-700 font-bold text-sm">AI</div>
            <p class="text-sm text-gray-500 italic">Writing your profile bios…</p>
        </div>`;
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    try {
        const res = await fetch('/.netlify/functions/generate-profile-bio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        const data = await res.json();
        if (data.ok && data.draft) {
            _intRenderBioChatPanel(data.draft);
        } else if (panel) {
            panel.innerHTML = `<div class="p-5 flex items-start gap-3">
                <div class="w-9 h-9 rounded-full bg-red-100 flex items-center justify-center shrink-0 text-red-600 font-bold text-sm">AI</div>
                <p class="text-sm text-red-700 mt-1">${data.error ?? 'Bio generation failed. Please try again.'}</p>
            </div>`;
        }
    } catch {
        if (panel) {
            panel.innerHTML = `<div class="p-5 flex items-start gap-3">
                <div class="w-9 h-9 rounded-full bg-red-100 flex items-center justify-center shrink-0 text-red-600 font-bold text-sm">AI</div>
                <p class="text-sm text-red-700 mt-1">Bio generation failed. Please try again.</p>
            </div>`;
        }
    }
};

// Render generated bios with per-platform Edit/Save + a hint to push via Sync Profile.
function _intRenderBioChatPanel(draft) {
    const panel = document.getElementById('profile-bio-chat-panel');
    if (!panel) return;
    const limits = { instagram: 150, facebook: 255, linkedin: 700 };
    const labels = { instagram: 'Instagram Bio', facebook: 'Facebook Page About', linkedin: 'LinkedIn About' };

    function bioBlock(key, value) {
        const esc = v => String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        return `<div class="border border-gray-200 rounded-xl p-4 flex flex-col gap-2" id="bio-block-${key}">
            <p class="text-xs font-bold text-gray-500 uppercase tracking-wide">${labels[key]} (max ${limits[key]} chars)</p>
            <p class="text-sm text-gray-800 whitespace-pre-line" id="bio-text-${key}">${esc(value)}</p>
            <textarea class="hidden w-full text-sm border border-emerald-300 rounded-lg p-2 resize-none focus:outline-none focus:ring-2 focus:ring-emerald-300" id="bio-editor-${key}" rows="4" maxlength="${limits[key]}">${esc(value)}</textarea>
            <div class="flex gap-2 mt-1">
                <button onclick="_intEditBio('${key}')" id="bio-edit-btn-${key}" class="text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer">Edit</button>
                <button onclick="_intSaveBio('${key}')" id="bio-save-btn-${key}" class="hidden btn-primary text-xs font-bold px-2 py-0.5 rounded cursor-pointer">Save</button>
                <button onclick="_intCancelBioEdit('${key}')" id="bio-cancel-btn-${key}" class="hidden text-xs font-bold text-gray-500 hover:text-gray-700 cursor-pointer">Cancel</button>
                <button onclick="_intCopyBio('${key}')" class="text-xs font-bold text-gray-500 hover:text-gray-700 cursor-pointer ml-auto">Copy</button>
            </div>
        </div>`;
    }

    panel.innerHTML = `
        <div class="flex items-start gap-3 p-5 border-b border-emerald-100">
            <div class="w-9 h-9 rounded-full bg-emerald-100 flex items-center justify-center shrink-0 text-emerald-700 font-bold text-sm">AI</div>
            <div class="flex-1 min-w-0">
                <p class="text-sm font-semibold text-gray-900">Here are profile bios tailored to each platform. Edit any you like, then use <span class="font-bold">Sync Profile</span> to push the Facebook version to your connected Page.</p>
                <p class="text-xs text-gray-500 mt-1">Instagram and LinkedIn bios must be pasted in manually — use Copy.</p>
            </div>
        </div>
        <div class="p-5 flex flex-col gap-3">
            ${bioBlock('instagram', draft.instagram)}
            ${bioBlock('facebook', draft.facebook)}
            ${bioBlock('linkedin', draft.linkedin)}
        </div>
        <div class="px-5 pb-5 flex items-center justify-end">
            <button onclick="document.getElementById('profile-bio-chat-panel').classList.add('hidden')" class="text-xs text-gray-400 hover:text-gray-600 cursor-pointer">Dismiss</button>
        </div>`;

    panel._bioDraft = draft;
}

window._intEditBio = function (key) {
    document.getElementById(`bio-text-${key}`)?.classList.add('hidden');
    document.getElementById(`bio-editor-${key}`)?.classList.remove('hidden');
    document.getElementById(`bio-edit-btn-${key}`)?.classList.add('hidden');
    document.getElementById(`bio-save-btn-${key}`)?.classList.remove('hidden');
    document.getElementById(`bio-cancel-btn-${key}`)?.classList.remove('hidden');
};

window._intCancelBioEdit = function (key) {
    document.getElementById(`bio-text-${key}`)?.classList.remove('hidden');
    document.getElementById(`bio-editor-${key}`)?.classList.add('hidden');
    document.getElementById(`bio-edit-btn-${key}`)?.classList.remove('hidden');
    document.getElementById(`bio-save-btn-${key}`)?.classList.add('hidden');
    document.getElementById(`bio-cancel-btn-${key}`)?.classList.add('hidden');
};

window._intCopyBio = function (key) {
    const panel = document.getElementById('profile-bio-chat-panel');
    const value = panel?._bioDraft?.[key];
    if (value) navigator.clipboard?.writeText(value).catch(() => {});
};

window._intSaveBio = async function (key) {
    const panel = document.getElementById('profile-bio-chat-panel');
    const editor = document.getElementById(`bio-editor-${key}`);
    const textEl = document.getElementById(`bio-text-${key}`);
    const saveBtn = document.getElementById(`bio-save-btn-${key}`);
    if (!editor || !textEl || !panel?._bioDraft) return;
    const newVal = editor.value.trim();
    if (!newVal) return;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
    const updatedDraft = { ...panel._bioDraft, [key]: newVal };
    try {
        const res = await fetch('/.netlify/functions/generate-profile-bio', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ editedDraft: updatedDraft }),
        });
        const data = await res.json();
        if (data.ok) {
            panel._bioDraft = data.draft ?? updatedDraft;
            textEl.textContent = newVal;
            window._intCancelBioEdit(key);
        } else {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save'; }
            window.showToast?.(data.error ?? 'Failed to save. Please try again.', { icon: '⚠️' });
        }
    } catch {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save'; }
        window.showToast?.('Network error. Please try again.', { icon: '⚠️' });
    }
};

async function _doDisconnect() {
    if (!_connToDelete) return;
    try {
        const res = await fetch(`/.netlify/functions/integrations?id=${_connToDelete}`, { method: 'DELETE' });
        if (res.ok) {
            _connToDelete = null;
            await _loadConnections();
        } else {
            // Used to do nothing at all on a refusal, so the click looked ignored.
            const d = await res.json().catch(() => ({}));
            window.showToast?.(d.error || 'Could not disconnect. Please try again.', { icon: '⚠️' });
        }
    } catch {
        window.showToast?.('Could not disconnect. Please try again.', { icon: '⚠️' });
    }
}
