// tests/fr78-overlay-sibling-mirror.test.ts
// FR#78 — "text added on one platform's version doesn't carry over to the others".
//
// The server already fanned the design out (save-post-overlays + crosspost-media.ts, tested in
// crosspost-media-fanout.test.ts). What was broken is the editor: _rqPersistOverlays ignored the
// `postIds` the server returned, and switching platform tabs redraws from _rqPostCache with no
// refetch — so the other tabs kept showing their OLD text, and the next save from such a stale tab
// sent its set to every platform, wiping what the reviewer had just placed.
//
// These checks RUN the shipped functions, lifted verbatim out of workspace.html, against a fake fetch.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { landmark } from './landmark';

const ROOT = path.resolve(import.meta.dirname, '..');
const ws = readFileSync(path.join(ROOT, 'workspace.html'), 'utf8');

/** The source of one top-level declaration, from its first line to its balancing brace. */
function lift(start: string): string {
    const at = landmark(ws, start);
    const open = ws.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < ws.length; i++) {
        if (ws[i] === '{') depth++;
        else if (ws[i] === '}' && --depth === 0) return ws.slice(at, i + 1);
    }
    throw new Error(`unbalanced: ${start}`);
}

type Overlay = { id: string; text: string; x: number; y: number };
type Reply = { ok: boolean; postIds?: number[] };

function harness() {
    const cache: Record<number, { overlays?: Overlay[] }> = {
        1: { overlays: [] },  // Instagram — the tab the reviewer is on
        2: { overlays: [] },  // Facebook
        3: { overlays: [] },  // LinkedIn
    };
    const counts: Record<number, number> = {};
    const pending: Array<{ body: string; resolve: (r: Reply) => void }> = [];
    let tickBox = true;
    const fetchFake = (_url: string, init: { body: string }) => new Promise((resolve) => {
        pending.push({
            body: init.body,
            resolve: (r: Reply) => resolve({ ok: r.ok, json: async () => r }),
        });
    });
    const src = `
        let _rqOverlaySeqCounter = 0;
        const _rqOverlaySaveSeqs = {};
        ${lift('function _rqBumpOverlaySeq(postId, extraIds) {')}
        ${lift('async function _rqPersistOverlays(postId) {')}
        ${lift('function _rqMirrorOverlaysToSiblings(postId, postIds, body) {')}
        return { persist: _rqPersistOverlays, bump: _rqBumpOverlaySeq };
    `;
    const api = new Function('_rqPostCache', '_gpOverlayCountByPost', 'fetch', '_pceOverlayApplyToGroup', '_rqReviewGroupIds', src)(
        cache, counts, fetchFake, () => tickBox, [1, 2, 3],
    ) as { persist: (id: number) => Promise<boolean>; bump: (id: number, extra?: number[]) => number };
    return { cache, counts, pending, api, untick: () => { tickBox = false; } };
}

let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
    try { await fn(); console.log(`✓ ${name}`); }
    catch (err) { failed++; console.error(`✗ ${name}\n  ${(err as Error).message}`); }
}

(async () => {
await check('text saved on one platform shows on the other platform tabs at once', async () => {
    const h = harness();
    h.cache[1].overlays = [{ id: 'a', text: 'Open today', x: 0.5, y: 0.2 }];
    const done = h.api.persist(1);
    assert.match(h.pending[0].body, /"applyToGroup":true/);
    h.pending[0].resolve({ ok: true, postIds: [1, 2, 3] });
    assert.strictEqual(await done, true);
    assert.deepStrictEqual(h.cache[2].overlays, h.cache[1].overlays, 'Facebook tab still shows its old text');
    assert.deepStrictEqual(h.cache[3].overlays, h.cache[1].overlays, 'LinkedIn tab still shows its old text');
    assert.strictEqual(h.counts[2], 1);
    // Copies, not one shared array: moving a box on one tab must not move it on another before saving.
    h.cache[2].overlays![0].x = 0.9;
    assert.strictEqual(h.cache[3].overlays![0].x, 0.5, 'two tabs share one overlay array');
    assert.strictEqual(h.cache[1].overlays![0].x, 0.5, 'the source tab shares its array with a sibling');
});

await check('"just this platform" leaves the other tabs alone', async () => {
    const h = harness();
    h.untick();
    h.cache[2].overlays = [{ id: 'fb', text: 'Facebook only', x: 0.5, y: 0.5 }];
    h.cache[1].overlays = [{ id: 'a', text: 'Instagram only', x: 0.5, y: 0.2 }];
    const done = h.api.persist(1);
    assert.match(h.pending[0].body, /"applyToGroup":false/);
    h.pending[0].resolve({ ok: true, postIds: [1] });
    await done;
    assert.strictEqual(h.cache[2].overlays![0].text, 'Facebook only');
});

await check('a failed save copies nothing', async () => {
    const h = harness();
    h.cache[1].overlays = [{ id: 'a', text: 'x', x: 0.5, y: 0.5 }];
    const done = h.api.persist(1);
    h.pending[0].resolve({ ok: false, postIds: [1, 2, 3] });
    assert.strictEqual(await done, false);
    assert.deepStrictEqual(h.cache[2].overlays, []);
});

await check('an older reply landing late never overwrites the newer design in other tabs', async () => {
    const h = harness();
    h.cache[1].overlays = [{ id: 'a', text: 'first', x: 0.1, y: 0.1 }];
    const first = h.api.persist(1);
    h.cache[1].overlays = [{ id: 'a', text: 'second', x: 0.6, y: 0.6 }];
    const second = h.api.persist(1);
    // The body sent is a snapshot, not whatever the cache holds when the reply comes back.
    assert.match(h.pending[0].body, /"first"/);
    h.pending[1].resolve({ ok: true, postIds: [1, 2, 3] });
    await second;
    h.pending[0].resolve({ ok: true, postIds: [1, 2, 3] });
    await first;
    assert.strictEqual(h.cache[2].overlays![0].text, 'second', 'a stale reply put the old design back');
});

await check('a save on an unrelated post does not stop this group\'s tabs being updated', async () => {
    const h = harness();
    h.cache[9] = { overlays: [] };   // another post, not in the group
    h.cache[1].overlays = [{ id: 'a', text: 'group text', x: 0.5, y: 0.5 }];
    const mine = h.api.persist(1);
    const other = h.api.persist(9);
    h.pending[1].resolve({ ok: true, postIds: [9] });
    await other;
    h.pending[0].resolve({ ok: true, postIds: [1, 2, 3] });
    await mine;
    assert.strictEqual(h.cache[2].overlays![0]?.text, 'group text', 'the unrelated save blocked the mirror');
});

await check('"Remove all text" outranks a save still in flight', async () => {
    const h = harness();
    h.cache[1].overlays = [{ id: 'a', text: 'old', x: 0.5, y: 0.5 }];
    const pendingSave = h.api.persist(1);
    h.api.bump(1);   // what _pceClearOverlays does before its own request
    h.cache[2].overlays = [];
    h.pending[0].resolve({ ok: true, postIds: [1, 2, 3] });
    await pendingSave;
    assert.deepStrictEqual(h.cache[2].overlays, [], 'the late reply put the removed text back');
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
})();
