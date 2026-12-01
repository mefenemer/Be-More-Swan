// tests/repro-issue-116.test.ts
// Prod #116: on post 5775 every destination change — removing LinkedIn, or adding it back as a feed
// post — answered "LinkedIn Document carousel is already scheduled, so it stays. Reschedule it first
// if you want it gone." The LinkedIn Document row had been PUBLISHED on 18 Nov; the editor never saw
// it (it loads a group by status family), so it was always missing from the request, and the endpoint
// read that as a removal it had to refuse. The rows below are the real group, as read from prod.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { destinationKey } from '../src/utils/post-destinations';

let passed = 0, total = 0;
async function check(name: string, fn: () => unknown | Promise<unknown>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

// Prod, crosspost group 84c31911…, 2026-12-01.
const group = [
    { id: 5775, platform: 'instagram', formatKey: 'ig_carousel', status: 'scheduled' },
    { id: 5776, platform: 'facebook', formatKey: null, status: 'scheduled' },
    { id: 5777, platform: 'linkedin', formatKey: 'li_document', status: 'published' },
];
// What the editor can see of it, and so what it sends back.
const visible = group.filter(r => r.status !== 'published').map(r => ({ platform: r.platform, formatKey: r.formatKey }));
const keys = (ds: { platform: string; formatKey: string | null }[]) => new Set(ds.map(destinationKey));

console.log('\nrepro #116 — a published sibling must not block destination changes\n');

(async () => {
let mod: typeof import('../src/utils/platform-change');
await check('the shared removal rule exists', async () => {
    mod = await import('../src/utils/platform-change');
});

await check('adding LinkedIn as a feed post does not report the published LinkedIn Document as locked', () => {
    const { locked, deletable } = mod.planRemovals(group, keys([...visible, { platform: 'linkedin', formatKey: 'li_feed' }]), destinationKey);
    assert.deepStrictEqual(locked.map(r => r.id), [], 'the published row was never in the request — its absence is not a removal');
    assert.deepStrictEqual(deletable.map(r => r.id), [], 'and nothing is deleted');
});

await check('a published row is never deleted, even if asked', () => {
    const { deletable } = mod.planRemovals(group, keys([{ platform: 'instagram', formatKey: 'ig_carousel' }]), destinationKey);
    assert.ok(!deletable.some(r => r.id === 5777), 'a post that has gone out is a matter of record');
});

await check('a scheduled sibling is still kept, and the message says what is true', () => {
    const { locked, deletable } = mod.planRemovals(group, keys([{ platform: 'instagram', formatKey: 'ig_carousel' }]), destinationKey);
    assert.deepStrictEqual(deletable.map(r => r.id), [], 'scheduled rows are not deleted by this endpoint');
    assert.deepStrictEqual(locked.map(r => r.id), [5776]);
    const note = mod.lockedNote([{ label: 'Facebook', status: 'scheduled' }])!;
    assert.match(note, /Facebook is already scheduled/);
    assert.ok(!/Reschedule it first/.test(note), 'rescheduling keeps a row scheduled — that advice was false');
    assert.match(mod.lockedNote([{ label: 'LinkedIn', status: 'publishing' }])!, /publishing right now/);
    assert.strictEqual(mod.lockedNote([]), null);
});

await check('a draft sibling the request leaves out is still deleted', () => {
    const drafts = group.map(r => r.id === 5777 ? r : { ...r, status: 'pending_approval' });
    const { deletable } = mod.planRemovals(drafts, keys([{ platform: 'instagram', formatKey: 'ig_carousel' }]), destinationKey);
    assert.deepStrictEqual(deletable.map(r => r.id), [5776]);
});

await check('published still counts as existing (no identical re-post); cancelled does not', () => {
    assert.strictEqual(mod.countsAsExisting({ id: 1, platform: 'linkedin', formatKey: 'li_document', status: 'published' }), true);
    assert.strictEqual(mod.countsAsExisting({ id: 2, platform: 'linkedin', formatKey: 'li_feed', status: 'cancelled' }), false);
    assert.strictEqual(mod.countsAsExisting({ id: 3, platform: 'linkedin', formatKey: 'li_feed', status: 'scheduled' }), true);
});

await check('set-post-platforms uses the shared rule and deletes only rows still mutable at delete time', () => {
    const src = read('netlify/functions/set-post-platforms.ts');
    assert.ok(/planRemovals\(siblings, wantedKeys, destinationKey\)/.test(src));
    assert.ok(/countsAsExisting\(s\)/.test(src), 'the add side must ignore cancelled rows and keep published ones');
    // Re-checked IN the delete, so a row approved between the read and the delete is not destroyed.
    assert.ok(/inArray\(scheduledPosts\.status, MUTABLE\)/.test(src));
    assert.ok(/lockedNote: lockedNote\(/.test(src));
});

await check('the editor shows the server\'s sentence, not the old "Reschedule it first" one', () => {
    const ws = read('workspace.html');
    assert.ok(!ws.includes('Reschedule it first if you want it gone'), 'the false advice must be gone');
    const uses = ws.match(/d\.lockedNote/g) || [];
    assert.ok(uses.length >= 3, `all three surfaces should show d.lockedNote, found ${uses.length}`);
});

console.log(`\n${passed}/${total} passed\n`);
})();
