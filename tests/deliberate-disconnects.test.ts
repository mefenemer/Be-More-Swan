// tests/deliberate-disconnects.test.ts
// Threads and YouTube disconnects DELETE their workspace_integrations row, so the "Connect
// <platform>?" pop-up had nothing to read and kept asking (prod, 2026-12-02). The choice is now
// kept in user_profiles.preferences.disconnectedServices, per workspace.
//
// Run:  npx tsx tests/deliberate-disconnects.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deliberatelyDisconnected, withDisconnectMark, setDeliberateDisconnect, loadDeliberateDisconnects } from '../src/utils/deliberate-disconnects';

let passed = 0, total = 0;
async function test(name: string, fn: () => void | Promise<void>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = path.resolve(__dirname, '..');

/** A tiny fake of the two drizzle chains the helper uses on user_profiles. */
function fakeDb(initial: unknown, exists = true) {
    const state = { exists, prefs: initial as unknown, writes: 0 };
    const db: any = {
        select: () => ({ from: () => ({ where: () => ({ limit: async () => (state.exists ? [{ preferences: state.prefs }] : []) }) }) }),
        update: () => ({ set: (v: { preferences: unknown }) => ({ where: async () => { state.prefs = v.preferences; state.writes++; } }) }),
        insert: () => ({ values: async (v: { preferences: unknown }) => { state.prefs = v.preferences; state.exists = true; state.writes++; } }),
    };
    return { db, state };
}

(async () => {
    console.log('pure helpers');
    await test('marks are per workspace and keep other preferences', () => {
        const p1 = withDisconnectMark({ dashboardLayout: [1] }, 37, 'Threads', true);
        assert.deepStrictEqual(deliberatelyDisconnected(p1, 37), ['threads']);
        assert.deepStrictEqual(deliberatelyDisconnected(p1, 38), []);
        assert.deepStrictEqual((p1 as any).dashboardLayout, [1]);
        const p2 = withDisconnectMark(p1, 37, 'threads', false);
        assert.deepStrictEqual(deliberatelyDisconnected(p2, 37), []);
    });
    await test('no duplicates; junk preferences read as none', () => {
        const p = withDisconnectMark(withDisconnectMark(null, 1, 'youtube', true), 1, 'youtube', true);
        assert.deepStrictEqual(deliberatelyDisconnected(p, 1), ['youtube']);
        assert.deepStrictEqual(deliberatelyDisconnected({ disconnectedServices: 'x' }, 1), []);
        assert.deepStrictEqual(deliberatelyDisconnected(undefined, 1), []);
    });

    console.log('\nstore');
    await test('disconnect records the mark (inserts a profile when there is none)', async () => {
        const { db, state } = fakeDb(null, false);
        await setDeliberateDisconnect(db, 5, 37, 'threads', true);
        assert.deepStrictEqual(deliberatelyDisconnected(state.prefs, 37), ['threads']);
    });
    await test('GET returns marks with no row, and clears a mark once reconnected', async () => {
        const { db, state } = fakeDb({ disconnectedServices: { 37: ['threads', 'youtube'] } });
        const out = await loadDeliberateDisconnects(db, 5, 37, new Set(['youtube']));
        assert.deepStrictEqual(out, ['threads']);
        assert.deepStrictEqual(deliberatelyDisconnected(state.prefs, 37), ['threads']);
    });
    await test('nothing to change → no write', async () => {
        const { db, state } = fakeDb({ disconnectedServices: { 37: ['threads'] } });
        await loadDeliberateDisconnects(db, 5, 37, new Set());
        await setDeliberateDisconnect(db, 5, 37, 'threads', true);
        assert.strictEqual(state.writes, 0);
    });
    await test('a failing DB never throws (the disconnect still succeeds)', async () => {
        const db: any = { select: () => { throw new Error('down'); } };
        await setDeliberateDisconnect(db, 5, 37, 'threads', true);
        assert.deepStrictEqual(await loadDeliberateDisconnects(db, 5, 37, new Set()), []);
    });

    console.log('\nwiring (integrations.ts)');
    const src = readFileSync(path.join(root, 'netlify/functions/integrations.ts'), 'utf8');
    await test('workspace-row disconnect records the choice right after deleteIntegration', () => {
        const del = src.indexOf('await deleteIntegration(db, currentOrgId, row.provider);');
        assert.ok(del >= 0, 'deleteIntegration call not found');
        const mark = src.indexOf('await setDeliberateDisconnect(db, currentUserId, currentOrgId, row.provider, true);');
        assert.ok(mark > del && mark - del < 300, 'mark must follow the delete');
    });
    await test('both GET responses carry disconnectedServices', () => {
        assert.strictEqual((src.match(/linkedinPages: linkedinPageAccessEnabled\(\), disconnectedServices \}/g) || []).length, 2);
    });

    console.log(`\n${passed}/${total} passed`);
})();
