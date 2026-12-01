// tests/repro-issue-111.test.ts
// Fix pipeline #111 (prod, org 37, 2026-12-01): "Kick Off Meeting card appearing in Social Media Assistant".
// Marvin (Social Media Manager, kicked off months ago) is system_paused; the owner disconnected X, so there is no
// broken connection and get-assistant-readiness returns attention: null — and _renderKickOff (assistants.js) fell
// through to the first-run card, headed "🚀 Kick Off Meeting". That card is the ONLY way back to work for a paused
// assistant (Pause/Resume button → Kick-Off card, US4 AC4.4; US5 recovery), so it must still show; it must just
// not claim to be a kick-off.
//
// Runs the REAL _renderKickOff out of assistants.js against stub elements and a readiness reply.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const src = readFileSync(join(__dirname, '..', 'assistants.js'), 'utf8');
const start = src.indexOf('async function _renderKickOff(');
assert.ok(start !== -1);
let i = src.indexOf('{', start), depth = 0;
for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
const fnSrc = src.slice(start, i + 1);

function el(id: string) {
    const classes = new Set<string>(['hidden']);
    return {
        id, textContent: id === 'kickoff-icon' ? '🚀' : id === 'kickoff-title' ? 'Kick Off Meeting' : '',
        innerHTML: '', dataset: {} as Record<string, string>, style: {} as Record<string, string>, disabled: false,
        classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)), remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
            toggle: (c: string, on?: boolean) => { (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c); }, contains: (c: string) => classes.has(c) },
        setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, removeAttribute() {},
        querySelector: () => null, querySelectorAll: () => [], appendChild() {}, insertAdjacentHTML() {},
    };
}

async function render(readiness: Record<string, unknown>) {
    const els: Record<string, any> = {};
    const ctx: any = {
        document: { getElementById: (id: string) => (els[id] ||= el(id)), querySelector: () => null, querySelectorAll: () => [], createElement: () => el('x') },
        _detailTicket: () => () => false,
        _fetchPrefetched: async () => ({ ok: true, json: async () => readiness }),
        window: {}, console,
    };
    vm.createContext(ctx);
    vm.runInContext(`${fnSrc}\nthis.__run = _renderKickOff;`, ctx);
    try { await ctx.__run(1); } catch { /* the rest of the card needs more page than this stub has; the heading is set first */ }
    return { icon: els['kickoff-icon']?.textContent, title: els['kickoff-title']?.textContent, hidden: els['kickoff-card']?.classList.contains('hidden'), button: els['btn-kick-off']?.textContent };
}

(async () => {
    // Marvin on prod 2026-12-01: lifecycle system_paused, X disconnected by the owner (so no broken connection and
    // no attention panel). The card is his way back to work, so it shows — but not as a first Kick Off Meeting.
    const stopped = await render({ working: false, lifecycleStatus: 'system_paused', items: [], allRequiredDone: true, summary: {} });
    assert.strictEqual(stopped.hidden, false, 'the restart path must stay on the page for a stopped assistant');
    assert.notStrictEqual(stopped.title, 'Kick Off Meeting', 'a stopped, already-kicked-off assistant is not headed "Kick Off Meeting"');
    assert.notStrictEqual(stopped.icon, '🚀');
    assert.strictEqual(stopped.button, 'Restart working');

    // Paused by the user: same.
    const paused = await render({ working: false, lifecycleStatus: 'paused', items: [], allRequiredDone: true, summary: {} });
    assert.notStrictEqual(paused.title, 'Kick Off Meeting');

    // A genuine first kick-off is unchanged.
    const fresh = await render({ working: false, lifecycleStatus: 'ready_for_work', items: [], allRequiredDone: true, summary: {} });
    assert.strictEqual(fresh.title, 'Kick Off Meeting');
    assert.strictEqual(fresh.button, 'Confirm & Start Working');

    // A working assistant still has no card at all.
    const working = await render({ working: true, lifecycleStatus: 'working', items: [], summary: {} });
    assert.strictEqual(working.hidden, true);

    console.log('repro-issue-111: a stopped assistant gets a Restart card, not a Kick Off Meeting ✓');
})().catch((e) => { console.error(e); process.exit(1); });
