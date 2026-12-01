// tests/repro-issue-114.test.ts
// Fix pipeline #114 (prod, 2026-12-01): "Assistant chat pane inconsistent across assistants and tabs". Expected: on
// every assistant's page the chat is docked on the right whatever tab is open, with the same buttons everywhere.
// Before: the docked chat came only from a per-role list (`tabChat: { tabs: [...] }`), so seven roles docked it on
// one to three tabs, eight roles on none, and every other tab fell back to the centred pop-up. The Website
// Assistant's own pane had no ✕ while every other docked chat had one.
// Now: one default (AssistantDashboardRegistry.chatDocksOn) docks the shared chat on every main tab of every role,
// except the tabs that dock their own (Briefs, Videos, Campaigns, Mentor's two, Website) — each of which is a
// ChatPane too, with the same header.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const ctx: any = { window: {}, document: { addEventListener() {}, querySelectorAll: () => [], getElementById: () => null }, console };
vm.createContext(ctx);
vm.runInContext(read('src/components/assistant-dashboard-registry.js'), ctx);
const reg = ctx.window.AssistantDashboardRegistry;

// Every main tab panel on the assistant page.
const html = read('assistant-detail.html');
const tabs = [...html.matchAll(/id="maintab-([a-z-]+)" role="tabpanel"/g)].map((m) => m[1]);
assert.ok(tabs.length >= 20 && tabs.includes('calendar') && tabs.includes('goals'), 'found the main tab panels');

assert.strictEqual(typeof reg.chatDocksOn, 'function', 'one place decides where the chat docks (registry chatDocksOn)');
const own: string[] = [...(reg.OWN_CHAT_TABS || [])];

// 1. Every role (and the fallback for an unknown one) docks a chat on every tab: the shared one, or the tab's own.
const roles = [...Object.keys(reg.REGISTRY), 'some_future_role'];
for (const role of roles) {
    const cfg = reg.get(role);
    for (const tab of tabs) {
        const shared = reg.chatDocksOn(cfg, tab);
        assert.ok(shared || own.includes(tab), `${role}: the chat is docked on the ${tab} tab`);
        assert.ok(!(shared && own.includes(tab)), `${role}: never two docked chats on the ${tab} tab`);
    }
}
// No per-role tab lists left to drift apart.
for (const role of Object.keys(reg.REGISTRY)) {
    assert.strictEqual(reg.REGISTRY[role].tabChat?.tabs, undefined, `${role}: no per-role tabChat.tabs list`);
}

// 2. The page uses that one rule, not a list.
const page = read('assistants.js');
const setup = page.slice(page.indexOf('function _setupTabChat('), page.indexOf('window._activateMainTab = function'));
assert.ok(setup.includes('chatDocksOn('), '_setupTabChat docks by the registry rule');
assert.ok(!/conf\?*\.tabs/.test(setup) && !/_tabChat\.tabs/.test(page), 'no per-role tab list is read');

// 3. Each tab that docks its own chat does it with the shared pane (ChatPane.dock → the same header with its ✕).
const ownDock: Record<string, string> = {
    briefs: 'src/components/assistant-briefs.js', videos: 'src/components/assistant-videos.js',
    campaigns: 'src/components/assistant-campaigns.js', mentor: 'src/components/assistant-mentor-overview.js',
    mentorplan: 'src/components/assistant-mentor-plan.js',
};
for (const tab of own) {
    if (tab === 'sitebuilder') continue;
    assert.ok(ownDock[tab], `${tab}: a known tab with its own dock`);
    assert.ok(read(ownDock[tab]).includes('window.ChatPane.dock('), `${tab}: its chat is a ChatPane dock`);
}
const pane = read('src/components/chat-pane.js');
assert.ok(/mount\(document\.getElementById\(`\$\{opts\.prefix\}-chat-host`\), \{ \.\.\.opts\.pane\(\), onClose:/.test(pane), 'every dock gets the ✕');

// 4. The Website tab's own pane has the same buttons: ✕ too (it folds the pane out of the way there).
const editor = read('src/components/assistant-site-editor.js');
const mount = editor.slice(editor.indexOf('chatPane.session = window.ChatPane.mount(host, {'));
assert.ok(/^[\s\S]{0,1500}?onClose:/.test(mount), 'the Website tab’s chat has the ✕ like every other');

console.log('repro-issue-114: the chat docks on every tab of every assistant, with the same header ✓');
