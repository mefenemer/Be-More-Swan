// tests/admin-workspace-detail.test.ts
// Admin → Workspaces → one workspace (admin-api?resource=workspace-detail&id=N). The menu had a
// "Workspace detail" title with no page behind it; rows in the list opened nothing.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { loadWorkspaceDetail, stripeCustomerUrl, cleanHandles, snippet } from '../src/utils/admin-workspace-detail';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const A = read('admin.html');
const API = read('netlify/functions/admin-api.ts');
let passed = 0;
const pending: Promise<void>[] = [];
function check(name: string, fn: () => void | Promise<void>) {
    pending.push((async () => {
        try { await fn(); passed++; console.log(`  ✓ ${name}`); }
        catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
    })());
}

const dialect = new PgDialect();
const text = (q: SQL) => dialect.sqlToQuery(q).sql.replace(/\s+/g, ' ');

/** Answers each query by which table it reads; records every query and its parameters. */
function fakeDb(byTable: Record<string, Record<string, unknown>[]>) {
    const seen: { sql: string; params: unknown[] }[] = [];
    const exec = async (q: SQL) => {
        const { sql, params } = dialect.sqlToQuery(q);
        seen.push({ sql: sql.replace(/\s+/g, ' '), params });
        const key = Object.keys(byTable).find((t) => new RegExp(`FROM ${t}\\b`).test(sql));
        return key ? byTable[key] : [];
    };
    return { exec, seen };
}

check('stripe links only for real customer ids, in the right mode', () => {
    assert.strictEqual(stripeCustomerUrl('cus_ABC123', true), 'https://dashboard.stripe.com/customers/cus_ABC123');
    assert.strictEqual(stripeCustomerUrl('cus_ABC123', false), 'https://dashboard.stripe.com/test/customers/cus_ABC123');
    assert.strictEqual(stripeCustomerUrl('cus_x/../../evil', true), null);
    assert.strictEqual(stripeCustomerUrl(null, true), null);
});

check('social handles keep only non-empty strings, from an object or JSON text', () => {
    assert.deepStrictEqual(cleanHandles({ instagram: '@a', x: '', tiktok: 3 }), { instagram: '@a' });
    assert.deepStrictEqual(cleanHandles('{"linkedin":" acme "}'), { linkedin: 'acme' });
    assert.deepStrictEqual(cleanHandles('not json'), {});
    assert.deepStrictEqual(cleanHandles(['a']), {});
});

check('snippet shortens long text on one line', () => {
    assert.strictEqual(snippet('a\n\nb'), 'a b');
    const s = snippet('x'.repeat(300), 20);
    assert.strictEqual(s.length, 20);
    assert.ok(s.endsWith('…'));
});

check('unknown workspace → null, and nothing else is queried', async () => {
    const { exec, seen } = fakeDb({});
    assert.strictEqual(await loadWorkspaceDetail(exec, 999, { stripeLive: true }), null);
    assert.strictEqual(seen.length, 1);
});

check('every query is scoped to the one workspace asked for', async () => {
    const { exec, seen } = fakeDb({ organisations: [{ id: 42, name: 'Acme' }] });
    await loadWorkspaceDetail(exec, 42, { stripeLive: false });
    assert.ok(seen.length >= 13, `expected all sections, saw ${seen.length}`);
    for (const q of seen) {
        assert.ok(q.params.includes(42), `query not scoped to the workspace: ${q.sql.slice(0, 80)}`);
        assert.match(q.sql, /(organisation_id|workspace_id|WHERE id) = \$/);
    }
});

check('members and invites are split; the result shape is what the page reads', async () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const { exec } = fakeDb({
        organisations: [{ id: 42, name: 'Acme', social_handles: { instagram: '@acme' }, billing_review_required: true, compliance_accepted_at: now }],
        user_organisations: [
            { user_id: 1, role: 'owner', first_name: 'Sam', last_name: 'Lee', email: 'sam@acme.test', joined_at: now, last_sign_in_at: now },
            { user_id: 2, role: 'invited', first_name: null, last_name: null, email: 'new@acme.test', joined_at: now },
        ],
        plans: [{ plan_name: 'Pro', plan_type: 'subscription', status: 'active', stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1' }],
        payments: [{ id: 5, amount: '79.00', currency: 'GBP', status: 'paid', created_at: now }],
        storage_usage: [{ used_bytes: 1048576 }],
        ai_usage_log: [{ cost_usd: '1.234', calls: 7 }],
    });
    const d = await loadWorkspaceDetail(exec, 42, { stripeLive: true });
    assert.ok(d);
    assert.deepStrictEqual(d.members.map((m) => m.userId), [1]);
    assert.deepStrictEqual(d.invites.map((m) => m.email), ['new@acme.test']);
    assert.strictEqual(d.members[0].name, 'Sam Lee');
    assert.strictEqual(d.invites[0].name, null);
    assert.strictEqual(d.plan?.stripeCustomerUrl, 'https://dashboard.stripe.com/customers/cus_1');
    assert.strictEqual(d.plan?.hasSubscription, true);
    assert.strictEqual(d.payments[0].amount, 79);
    assert.strictEqual(d.usage.storageBytes, 1048576);
    assert.strictEqual(d.usage.aiCostUsd30d, 1.23);
    assert.strictEqual(d.compliance.billingReviewRequired, true);
    assert.deepStrictEqual(d.workspace.socialHandles, { instagram: '@acme' });
});

check('social accounts come from system_connections (not only workspace_integrations)', async () => {
    const { exec, seen } = fakeDb({
        organisations: [{ id: 42, name: 'Acme' }],
        system_connections: [
            { service_name: 'instagram', external_user_id: '1789', status: 'active', is_active: true, token_expires_at: '2027-01-01T00:00:00Z', assistant_name: 'Marvin' },
            { service_name: 'linkedin', external_user_id: 'abc', status: 'active', is_active: false, assistant_name: null },
        ],
    });
    const d = await loadWorkspaceDetail(exec, 42, { stripeLive: true });
    assert.ok(seen.some((q) => /FROM system_connections sc/.test(q.sql)));
    assert.deepStrictEqual(d?.socialAccounts.map((x) => [x.service, x.status, x.assistantName]), [
        ['instagram', 'active', 'Marvin'], ['linkedin', 'disconnected', null],
    ]);
    assert.match(A, /'No social accounts connected\.'/);
});

check('no secrets leave the loader: no tokens, vault keys, scopes or card fingerprint', () => {
    const src = read('src/utils/admin-workspace-detail.ts');
    for (const col of ['vault_ref_key', 'scopes', 'card_fingerprint', 'access_token', 'refresh_token', 'metadata']) {
        assert.ok(!new RegExp(`\\b${col}\\b`).test(src.replace(/^\s*\/\/.*$/gm, '')), `${col} is read`);
    }
});

check('the endpoint is gated on view_workspaces and needs an id', () => {
    const i = API.indexOf("resource === 'workspace-detail'");
    assert.ok(i > 0);
    // Up to the next resource handler, not a fixed character window (which breaks as the block grows).
    const next = API.indexOf('resource ===', i + 30);
    assert.ok(next > i);
    const block = API.slice(i, next);
    assert.match(block, /requirePermission\(adminRole, 'view_workspaces'\)/);
    assert.match(block, /'id required\.'/);
    assert.match(block, /statusCode: 404/);
});

check('rows open the detail; the URL keeps ?workspace=N and other views drop it', () => {
    assert.match(A, /onclick="wsOpen\(\$\{Number\(w\.id\)\}\)"/);
    assert.match(A, /u\.searchParams\.set\('workspace', String\(id\)\)/);
    assert.match(A, /if \(view !== 'workspaces' \|\| !_adminNavFromHistory\) newUrl\.searchParams\.delete\('workspace'\);/);
    // Only a load or Back / Forward keeps it, and those replace the history entry so Forward still works.
    assert.match(A, /_adminNavFromHistory = true;\n  try \{ adminGoTo\(view\); \} finally \{ _adminNavFromHistory = false; \}/);
    assert.match(A, /if \(_adminNavFromHistory\) history\.replaceState\(\{ view \}, '', newUrl\.toString\(\)\);/);
    assert.match(A, /<div id="ws-detail" class="hidden"><\/div>/);
    assert.match(A, /resource=workspace-detail&id=\$\{Number\(id\)\}/);
});

check('tasks count this calendar month and posts use the Review page status families', () => {
    const src = read('src/utils/admin-workspace-detail.ts');
    assert.match(src, /period_start = \$\{periodIso\}/);
    assert.doesNotMatch(src, /MAX\(period_start\)/);
    for (const c of ['BOOKED_STATUSES', 'AWAITING_REVIEW_STATUSES', 'NEEDS_ATTENTION_STATUSES']) assert.match(src, new RegExp(`inList\\(${c}\\)`));
});

check('the open detail is redrawn when the list (with its flags) arrives', () => {
    assert.match(A, /if \(_wsDetail && host && !host\.classList\.contains\('hidden'\)\) host\.innerHTML = _wsDetailHtml\(_wsDetail\);/);
    assert.match(A, /_wsRedrawDetail\(\);\n    \}\)/);
    assert.match(A, /_adminPermissions = Array\.isArray\(data\.permissions\) \? data\.permissions : \[\];\n    window\._wsRedrawDetail\?\.\(\);/);
});

check('the detail view escapes every customer-written value', () => {
    const start = A.indexOf('// ── Admin → Workspaces → one workspace');
    const end = A.indexOf('// ── Helpers ──', start);
    assert.ok(start > 0 && end > start);
    const js = A.slice(start, end);
    // Raw ${x.field} output of a text field (not inside _wsEsc / Number / a helper) is a bug.
    const raw = js.match(/\$\{(?:w|m|a|x|t|h|p|s|plan|owner|k)\.(name|email|title|subject|description|accountName|provider|industry|websiteUrl|businessDomain|businessDescription|jobRole|slug|stripeCustomerId|kind)\}/g);
    assert.strictEqual(raw, null, `unescaped: ${raw}`);
});

check('ai_usage_log (workspace_id, created_at) is indexed for the 30-day AI cost, built without locking the table', () => {
    const f = read('db/z-ai-usage-log-workspace-created-index.sql');
    const statements = f.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
    assert.match(statements, /^CREATE INDEX CONCURRENTLY IF NOT EXISTS ai_usage_log_workspace_created_idx ON ai_usage_log \(workspace_id, created_at\) WHERE workspace_id IS NOT NULL;?$/,
        'one statement only: CONCURRENTLY cannot run in a transaction, and db-migrate.mjs sends the file as one query');
    assert.ok(/index\("ai_usage_log_workspace_created_idx"\)\.on\(t\.workspaceId, t\.createdAt\)\.where\(sql`workspace_id IS NOT NULL`\)/.test(read('db/schema.ts')), 'schema.ts and the SQL file disagree');
    assert.match(read('src/utils/admin-workspace-detail.ts'), /FROM ai_usage_log WHERE workspace_id = \$\{orgId\} AND created_at >= /, 'the detail query no longer reads by workspace + date (the index would be unused)');
});

Promise.all(pending).then(() => console.log(`\n${passed} checks passed`));
