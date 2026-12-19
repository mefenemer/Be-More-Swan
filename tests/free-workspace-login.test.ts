// tests/free-workspace-login.test.ts
// Where a login sends somebody with a free workspace invite (netlify/functions/verify.ts), by running
// the real handler. Only the database is a stand-in: rows per table, no network.
// Run:  npx tsx tests/free-workspace-login.test.ts

import assert from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { aiAssistants, freeWorkspaceInvites, plans, userOrganisations, users } from '../db/schema';

process.env.JWT_SECRET = 'test-only';
process.env.STRIPE_SECRET_KEY = 'sk_test_not_a_key';
process.env.BASE_URL = 'https://app.example.test';

const OWN = 3, OTHER = 8;
interface World { activeOrg: number; invite: boolean; realPlan: boolean }
let world: World;

function rowsFor(table: unknown, fields: Record<string, unknown> | undefined): unknown[] {
    if (table === users) return [{ id: 7, email: 'sam@acme.test', firstName: 'Sam', status: 'active', role: null, organisationId: OWN }];
    if (table === userOrganisations) return [{ organisationId: world.activeOrg, role: 'owner', assistantIds: null }];
    if (table === freeWorkspaceInvites) return world.invite ? [{ id: 1, tierKey: 'saver', companyName: 'Acme', registeredUserId: 7, code: 'FREE-ACME-AB12' }] : [];
    // verify.ts asks for the plan that decides where they land (id + status: the automatic trial, or
    // the real plan); findUnfinishedFreeInvite asks only whether a real plan exists (id).
    if (table === plans) return fields && 'status' in fields ? [{ id: 5, status: 'active' }] : (world.realPlan ? [{ id: 6 }] : []);
    if (table === aiAssistants) return [];
    return [];
}
function query(fields?: Record<string, unknown>) {
    let rows: unknown[] = [];
    const q: any = new Proxy({}, { get: (_t, key) => {
        if (key === 'then') return (ok: any, no: any) => Promise.resolve(rows).then(ok, no);
        return (arg: unknown) => { if (key === 'from') rows = rowsFor(arg, fields); return q; };
    } });
    return q;
}
const db = { select: (f?: Record<string, unknown>) => query(f), insert: () => query(), update: () => query(), delete: () => query() };

// Swap in the stand-in before the handler loads db/client.
const req = createRequire(join(process.cwd(), 'tests/free-workspace-login.test.ts'));
const clientPath = req.resolve('../db/client.ts');
req.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: { getDb: () => db } } as any;
const loaded = req('../netlify/functions/verify.ts');
const handler = loaded.default?.default ?? loaded.default;

async function login(w: World, redirect?: string): Promise<string> {
    world = w;
    const res: Response = await handler(new Request('https://app.example.test/.netlify/functions/verify', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-host': 'app.example.test', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ token: 'abc', redirect }),
    }), {});
    const body = await res.json();
    assert.strictEqual(res.status, 200, JSON.stringify(body));
    const url = new URL(body.redirect);
    return url.pathname + url.search;
}

let passed = 0;
async function check(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const CHECKOUT = '/checkout.html?tier=saver&promo=FREE-ACME-AB12';

(async () => {
    await check('on the automatic trial with an open invite: back to the £0 checkout', async () => {
        assert.strictEqual(await login({ activeOrg: OWN, invite: true, realPlan: false }), CHECKOUT);
    });
    await check('once they have had a real plan: the workspace', async () => {
        assert.strictEqual(await login({ activeOrg: OWN, invite: true, realPlan: true }), '/workspace.html');
    });
    await check('logging in to somebody else\'s workspace: never the checkout, which would act on that one', async () => {
        assert.strictEqual(await login({ activeOrg: OTHER, invite: true, realPlan: false }), '/workspace.html');
    });
    await check('no invite: the workspace, as before', async () => {
        assert.strictEqual(await login({ activeOrg: OWN, invite: false, realPlan: false }), '/workspace.html');
    });
    await check('a link that asked for a page still goes to that page', async () => {
        assert.strictEqual(await login({ activeOrg: OWN, invite: true, realPlan: false }, '/workspace.html?view=review'), '/workspace.html?view=review');
    });
    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
    process.exit(process.exitCode ?? 0);
})();
