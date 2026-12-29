// tests/engagement-tab.test.ts
// The Social Media assistant's Engagement tab (owner, 2026-12-21): one tab replacing Comments, Engage and
// Messages, in two sections — Replies (comments + messages, one queue, messages first) and Join
// conversations (Engage). Wiring checks on the source, plus the shell run in a tiny fake DOM.
// No network, no database.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let failed = 0;
function check(name: string, fn: () => void) {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}

check('one tab button and one panel; the three old tabs are gone', () => {
    const html = read('assistant-detail.html');
    assert.ok(html.includes('id="maintab-btn-engagement" data-maintab="engagement"'));
    assert.ok(html.includes('id="maintab-engagement" role="tabpanel"'));
    for (const old of ['id="maintab-btn-comments"', 'id="maintab-btn-engage"', 'id="maintab-btn-messages"', 'id="maintab-comments"', 'id="maintab-engage"', 'id="maintab-messages"']) {
        assert.ok(!html.includes(old), `${old} is still on the page`);
    }
    // Messages sit above comments in Replies: they close after 24 hours.
    assert.ok(html.indexOf('<div id="messages-host"></div>') < html.indexOf('<div id="comments-host"></div>'));
    // The weekly report is above both sections.
    assert.ok(html.indexOf('id="engage-report-host"') < html.indexOf('id="engagement-replies"'));
    assert.match(read('src/components/assistant-dashboard-registry.js'), /engagementTab: \{ label: 'Engagement' \}/);
    assert.ok(read('workspace.html').indexOf('assistant-engagement.js') < read('workspace.html').indexOf('assistant-comments.js'));
});

check('old tab names open the right section', () => {
    const js = read('assistants.js');
    assert.ok(js.includes("if (name === 'engagement') window.AssistantEngagement?.activate(engagementSection);"));
    assert.ok(js.includes("if (engagementSection) name = 'engagement';"));
    // Deep links (notifications open 'messages') pass the visibility check through the Engagement button.
    assert.ok(js.includes("_ENGAGEMENT_OLD_TABS.includes(wanted) && !document.getElementById('maintab-btn-engagement')"));
    const shell = read('src/components/assistant-engagement.js');
    assert.ok(shell.includes("const SECTION_OF = { comments: 'replies', messages: 'replies', engage: 'join', engagement: null };"));
});

check('no component still writes to a retired badge or tab button', () => {
    for (const f of ['assistant-comments.js', 'assistant-messages.js', 'assistant-engage.js']) {
        const src = read(`src/components/${f}`);
        for (const gone of ['comments-badge', 'messages-badge', 'engage-badge', 'maintab-btn-']) assert.ok(!src.includes(gone), `${f} still names ${gone}`);
        assert.ok(src.includes('window.AssistantEngagement?.update?.()'), `${f} does not tell the shell`);
    }
});

check('the chat and the cards name the new place', () => {
    for (const [f, words] of [
        ['src/utils/page-comments.ts', 'the Replies section of the Engagement tab'],
        ['src/utils/social-messages.ts', 'the Replies section of the Engagement tab'],
        ['src/utils/engage.ts', 'Join conversations on the Engagement tab'],
        ['src/components/disruptive-ui-registry.js', 'in Replies, on the Engagement tab'],
    ] as const) assert.ok(read(f).includes(words), `${f} doesn't say "${words}"`);
});

// ── The shell, in a fake DOM ────────────────────────────────────────────────────────────────────
type El = { id: string; innerHTML: string; textContent: string; hidden: Set<string>; style: Record<string, string>; classList: { toggle: (c: string, on?: boolean) => void; contains: (c: string) => boolean } };
function el(id: string): El {
    const hidden = new Set<string>();
    return {
        id, innerHTML: '', textContent: '', hidden, style: {},
        classList: { toggle: (c, on) => { if (on ?? !hidden.has(c)) hidden.add(c); else hidden.delete(c); }, contains: (c) => hidden.has(c) },
    };
}
function shell(sources: { cmt?: object | null; msg?: object | null; eng?: object | null }) {
    const ids = ['engagement-badge', 'engagement-switch', 'engagement-replies', 'engagement-join', 'engagement-replies-head', 'engagement-replies-empty', 'maintab-engagement'];
    const els: Record<string, El> = Object.fromEntries(ids.map((i) => [i, el(i)]));
    const calls: string[] = [];
    const win: Record<string, unknown> = {
        AssistantComments: sources.cmt === undefined ? undefined : { summary: () => sources.cmt, activate: () => calls.push('cmt'), setFilter: (f: string) => calls.push(`cmt:${f}`) },
        AssistantMessages: sources.msg === undefined ? undefined : { summary: () => sources.msg, activate: () => calls.push('msg'), setFilter: (f: string) => calls.push(`msg:${f}`) },
        AssistantEngage: sources.eng === undefined ? undefined : { summary: () => sources.eng, activate: () => calls.push('eng'), renderReport: () => calls.push('report') },
    };
    const document = {
        getElementById: (id: string) => els[id] || null,
        // The Engagement tab is the open one (assistants.js marks it before activate()).
        querySelector: (sel: string) => (sel === '.main-tab-btn.active-tab' ? { dataset: { maintab: 'engagement' } } : null),
        addEventListener: () => {},
    };
    vm.runInNewContext(read('src/components/assistant-engagement.js'), { window: win, document });
    const api = win.AssistantEngagement as { init: (o: object) => void; activate: (n?: string) => void; update: () => void };
    api.init({ assistantId: 1, assistantName: 'Felix' });
    return { api, els, calls };
}
const counts = (n: number, r = 0, d = 0) => ({ new: n, replied: r, dismissed: d });

check('the badge adds up comments, messages and Engage posts', () => {
    const { els } = shell({
        cmt: { available: true, loaded: true, counts: counts(2), shown: 2, canSync: true },
        msg: { available: true, loaded: true, counts: counts(1), shown: 1 },
        eng: { available: true, loaded: true, counts: { new: 4, commented: 0, dismissed: 0 } },
    });
    assert.equal(els['engagement-badge'].textContent, '7');
});

check('Engage off: Replies only, no switch, nothing of Engage counted', () => {
    const { els } = shell({
        cmt: { available: true, loaded: true, counts: counts(0), shown: 0, canSync: true },
        msg: { available: false, loaded: true, counts: counts(0), shown: 0 },
        eng: { available: false, loaded: true, counts: { new: 9, commented: 0, dismissed: 0 } },
    });
    assert.equal(els['engagement-badge'].textContent, '0');
    assert.ok(els['engagement-switch'].classList.contains('hidden'));
    assert.ok(!els['engagement-replies'].classList.contains('hidden'));
    assert.ok(els['engagement-join'].classList.contains('hidden'));
    // Comments only: the heading doesn't promise messages.
    assert.match(els['engagement-replies-head'].innerHTML, /Comments on your posts/);
    assert.ok(!/24 hours/.test(els['engagement-replies-head'].innerHTML));
    assert.match(els['engagement-replies-empty'].innerHTML, /No new comments/);
});

check('lands on Replies when someone is waiting, else on Join conversations when posts are', () => {
    const waiting = shell({
        cmt: { available: true, loaded: true, counts: counts(1), shown: 1, canSync: true },
        eng: { available: true, loaded: true, counts: { new: 5, commented: 0, dismissed: 0 } },
    });
    assert.ok(!waiting.els['engagement-replies'].classList.contains('hidden'));
    const quiet = shell({
        cmt: { available: true, loaded: true, counts: counts(0), shown: 0, canSync: true },
        eng: { available: true, loaded: true, counts: { new: 5, commented: 0, dismissed: 0 } },
    });
    assert.ok(quiet.els['engagement-replies'].classList.contains('hidden'));
    assert.ok(!quiet.els['engagement-join'].classList.contains('hidden'));
});

check("an old 'engage' link opens Join conversations; 'messages' opens Replies", () => {
    const s = shell({
        cmt: { available: true, loaded: true, counts: counts(1), shown: 1, canSync: true },
        msg: { available: true, loaded: true, counts: counts(1), shown: 1 },
        eng: { available: true, loaded: true, counts: { new: 0, commented: 0, dismissed: 0 } },
    });
    s.api.activate('engage');
    assert.ok(!s.els['engagement-join'].classList.contains('hidden'));
    assert.ok(s.calls.includes('eng') && s.calls.includes('report'));
    s.api.activate('messages');
    assert.ok(!s.els['engagement-replies'].classList.contains('hidden'));
    assert.ok(s.calls.includes('msg') && s.calls.includes('cmt'));
});

check('clearing the last card does not jump to the other section', () => {
    const cmt = { available: true, loaded: true, counts: counts(1), shown: 1, canSync: true };
    const eng = { available: true, loaded: true, counts: { new: 5, commented: 0, dismissed: 0 } };
    const s = shell({ cmt, eng });
    s.api.activate();
    assert.ok(!s.els['engagement-replies'].classList.contains('hidden'));
    cmt.counts = counts(0, 1); cmt.shown = 0;   // the user replied to the last comment
    s.api.update();
    assert.ok(!s.els['engagement-replies'].classList.contains('hidden'), 'stayed on Replies');
    assert.ok(s.els['engagement-join'].classList.contains('hidden'));
});

check('the landing pick waits for Engage to answer', () => {
    const eng = { available: false, loaded: false, counts: { new: 0, commented: 0, dismissed: 0 } };
    const s = shell({ cmt: { available: true, loaded: true, counts: counts(0), shown: 0, canSync: true }, eng });
    s.api.activate();
    Object.assign(eng, { available: true, loaded: true, counts: { new: 3, commented: 0, dismissed: 0 } });
    s.api.update();
    assert.ok(!s.els['engagement-join'].classList.contains('hidden'), 'lands on Join once Engage has posts');
    eng.counts = { new: 0, commented: 3, dismissed: 0 };
    s.api.update();
    assert.ok(!s.els['engagement-join'].classList.contains('hidden'), 'and stays there');
});

check('with messages on, Replies says they come first', () => {
    const { els } = shell({
        cmt: { available: true, loaded: true, counts: counts(0), shown: 0, canSync: false },
        msg: { available: true, loaded: true, counts: counts(1), shown: 1 },
    });
    assert.match(els['engagement-replies-head'].innerHTML, /Comments and messages/);
    assert.match(els['engagement-replies-head'].innerHTML, /messages come first/);
    assert.match(els['engagement-replies-head'].innerHTML, /data-engm-sync[^>]*disabled/);
    assert.equal(els['engagement-replies-empty'].innerHTML, '');
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exitCode = 1; }
