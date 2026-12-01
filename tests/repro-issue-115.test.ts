// tests/repro-issue-115.test.ts
// Issue #115 (prod, 2026-12-01): "Assistant stopped after X was deliberately disconnected".
//
// What the prod data showed (org 37, assistant 1 "Marvin", X = connection 1):
//   • 2026-11-11 07:07 X's token refresh failed → 4 X posts set 'paused' and Marvin put into
//     system_paused (audit reason "token_refresh_failed:x") — the "Attention Required" state.
//   • 2026-12-01 05:22 the owner disconnected X on purpose (integrations.ts DELETE → 'disconnected').
//     That path cancelled only 'scheduled' posts and never undid the credential-failure pause. Only a
//     RECONNECT ran restoreConnectionDependents, so removing the broken platform left Marvin stopped
//     and the X posts "paused waiting for a reconnection" for good.
//   • The chat's "This assistant drafts for: …" line listed X because the switch was still ticked.
//
// Run:  npx tsx tests/repro-issue-115.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { getTableName } from 'drizzle-orm';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

/**
 * A database that answers every SELECT on a table with that table's rows (WHERE is not evaluated, so
 * each scenario only stores the rows the real query would return) and records every write.
 */
function fakeDb(rows: Record<string, unknown[]>) {
    const writes: Array<{ op: 'update' | 'insert'; table: string; values: any }> = [];
    let sysReads = 0;
    const thenable = (value: () => unknown, extra: Record<string, unknown> = {}) => {
        const chain: any = {
            ...extra,
            from: (t: any) => { chain._table = getTableName(t); return chain; },
            where: () => chain, limit: () => chain, orderBy: () => chain, leftJoin: () => chain, innerJoin: () => chain,
            then: (res: any, rej: any) => Promise.resolve().then(value).then(res, rej),
        };
        return chain;
    };
    const db: any = {
        // The clean-up asks system_connections twice: "anything else dead?" then "anything still live?".
        select: () => {
            const c: any = thenable(() => {
                if (c._table === 'system_connections' && ++sysReads === 2) return rows.system_connections_live ?? [];
                return rows[c._table] ?? [];
            });
            return c;
        },
        update: (t: any) => ({
            set: (values: any) => {
                const table = getTableName(t);
                writes.push({ op: 'update', table, values });
                const affected = table === 'scheduled_posts' && values.status === 'cancelled'
                    ? (rows.paused_posts ?? []) : [];
                return thenable(() => Object.assign([...affected], { count: affected.length }), {
                    returning: () => thenable(() => affected),
                });
            },
        }),
        insert: (t: any) => ({
            values: (values: any) => { writes.push({ op: 'insert', table: getTableName(t), values }); return thenable(() => []); },
        }),
    };
    return { db, writes };
}

// The prod rows after the disconnect, as each query in the clean-up would see them.
const prodAfterDisconnect = () => ({
    // "is anything ELSE still dead?" → no (X is now 'disconnected'); "is anything still live?" → yes.
    system_connections: [] as unknown[],
    system_connections_live: [{ id: 2, serviceName: 'linkedin', vaultRefKey: 'vault/li' }],
    ai_assistants: [{ id: 1, userId: 38, lifecycleStatus: 'system_paused', organisationId: 37 }],
    audit_logs: [{ newState: { reason: 'token_refresh_failed:x' } }],
    paused_posts: [{ id: 5672 }, { id: 5691 }, { id: 5715 }, { id: 5736 }],
    workspace_integrations: [],
    plans: [],
});

(async () => {
    console.log('\nIssue #115 — a deliberate disconnect releases what a dead connection left behind\n');

    const recovery = await import('../src/utils/connection-recovery') as Record<string, any>;
    const release = recovery.releaseDisconnectedConnectionDependents as undefined | ((db: any, o: any) => Promise<any>);

    await check('the disconnect clean-up exists', () => {
        assert.strictEqual(typeof release, 'function',
            'connection-recovery.ts has no releaseDisconnectedConnectionDependents — only a reconnect undoes a credential-failure pause');
    });

    await check('disconnecting X resumes Marvin and cancels its 4 paused X posts', async () => {
        assert.ok(release, 'no clean-up to call');
        const rows = prodAfterDisconnect();
        const { db, writes } = fakeDb(prodAfterDisconnect());
        const res = await release!(db, { connectionId: 1, organisationId: 37, assistantId: null, serviceName: 'x', userId: 38 });

        assert.strictEqual(res.postsCancelled, 4, 'the paused X posts should be cancelled');
        const cancel = writes.find((w) => w.table === 'scheduled_posts');
        assert.strictEqual(cancel?.values.status, 'cancelled');
        assert.strictEqual(res.assistantsResumed, 1, 'Marvin should be back to working');
        const lifted = writes.find((w) => w.table === 'ai_assistants');
        assert.strictEqual(lifted?.values.lifecycleStatus, 'working');
        const audit = writes.find((w) => w.op === 'insert' && w.table === 'audit_logs');
        assert.strictEqual(audit?.values.newState.reason, 'connection_removed:x');
    });

    await check('an assistant paused for ANOTHER reason stays paused', async () => {
        assert.ok(release, 'no clean-up to call');
        const rows = { ...prodAfterDisconnect(), audit_logs: [{ newState: { reason: 'token_refresh_failed:linkedin' } }] };
        const { db, writes } = fakeDb(rows);
        const res = await release!(db, { connectionId: 1, organisationId: 37, serviceName: 'x', userId: 38 });
        assert.strictEqual(res.assistantsResumed, 0);
        assert.ok(!writes.some((w) => w.table === 'ai_assistants'), 'must not touch an assistant X did not pause');
    });

    await check('nothing left connected → the assistant stays paused (nowhere to post)', async () => {
        assert.ok(release, 'no clean-up to call');
        const { db, writes } = fakeDb({ ...prodAfterDisconnect(), system_connections_live: [] });
        const res = await release!(db, { connectionId: 1, organisationId: 37, serviceName: 'x', userId: 38 });
        assert.strictEqual(res.assistantsResumed, 0);
        assert.ok(!writes.some((w) => w.table === 'ai_assistants'));
        assert.strictEqual(res.postsCancelled, 4, 'the paused posts still go — the platform is gone');
    });

    await check('review #975: switched on only for X → stays paused even though LinkedIn is live', async () => {
        assert.ok(release, 'no clean-up to call');
        const rows = prodAfterDisconnect();
        rows.ai_assistants = [{ ...rows.ai_assistants[0], onboardingContext: { primary_platforms: ['x'] }, configuration: null } as any];
        const { db, writes } = fakeDb(rows);
        const res = await release!(db, { connectionId: 1, organisationId: 37, serviceName: 'x', userId: 38 });
        assert.strictEqual(res.assistantsResumed, 0);
        assert.ok(!writes.some((w) => w.table === 'ai_assistants'), 'would show Working while drafting for nothing');
    });

    await check('both disconnect paths call the clean-up', () => {
        for (const path of ['netlify/functions/integrations.ts', 'src/utils/connection-move.ts']) {
            const text = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
            assert.ok(text.includes('releaseDisconnectedConnectionDependents('), `${path} disconnects without the clean-up`);
        }
    });

    await check('review #975: only a SOCIAL account counts as "still live", and only this platform\'s prompt closes', () => {
        const text = readFileSync(new URL('../src/utils/connection-recovery.ts', import.meta.url), 'utf8');
        const body = text.slice(text.indexOf('export async function releaseDisconnectedConnectionDependents'));
        assert.ok(/resolveLiveSocialPlatforms\(db, organisationId\)/.test(text),
            'the "still live" check must use the live-social resolver (no ads rows, API keys or token-less shadow rows)');
        assert.ok(!body.includes('CONNECTION_RESTORED_TYPES'),
            'a disconnect of X would close a still-broken Instagram\'s reconnect card');
    });

    await check('the chat no longer says it drafts for a disconnected platform', async () => {
        const mod = await import('../src/utils/chat-platforms') as Record<string, any>;
        assert.strictEqual(typeof mod.draftingLine, 'function', 'no draftingLine — the sentence listed every ticked platform');
        const ticked = new Set(['facebook', 'instagram', 'x', 'linkedin']);
        const live = [{ id: 4, platform: 'facebook' }, { id: 3, platform: 'instagram' }, { id: 2, platform: 'linkedin' }];
        const line: string = mod.draftingLine(ticked, live);
        assert.ok(!/\bX\b/.test(line), `still lists X: ${line}`);
        assert.ok(/Facebook/.test(line) && /LinkedIn/.test(line), line);
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}.`);
})();
