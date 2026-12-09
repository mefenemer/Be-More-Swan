// tests/admin-workspaces-list.test.ts
// Admin → Workspaces showed only ID / name / created, and Created was always "—" because the
// endpoint it read (resource=organisations, built for the Blueprint Inspector) returns no date.
// Names were also put into the page unescaped. The list now reads resource=workspaces-summary.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceFlags, mapWorkspaceSummaryRow, INACTIVE_DAYS } from '../src/utils/admin-workspaces';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const A = read('admin.html');
const API = read('netlify/functions/admin-api.ts');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const now = new Date('2026-12-09T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
const healthy = {
    billingReviewRequired: false, planStatus: 'active', betaAccess: false, onboardingCompleted: true,
    complianceAcceptedAt: daysAgo(100), ownerUserId: 7, lastSignInAt: daysAgo(2), createdAt: daysAgo(100),
};

check('a healthy workspace has no flags', () => {
    assert.deepStrictEqual(workspaceFlags(healthy, now), []);
});

check('each problem raises its own flag', () => {
    assert.deepStrictEqual(workspaceFlags({ ...healthy, billingReviewRequired: true }, now), ['billing_review']);
    assert.deepStrictEqual(workspaceFlags({ ...healthy, planStatus: 'past_due' }, now), ['past_due']);
    assert.deepStrictEqual(workspaceFlags({ ...healthy, betaAccess: true }, now), ['beta']);
    assert.deepStrictEqual(workspaceFlags({ ...healthy, onboardingCompleted: false }, now), ['setup_unfinished']);
    assert.deepStrictEqual(workspaceFlags({ ...healthy, complianceAcceptedAt: null }, now), ['terms_not_accepted']);
    assert.deepStrictEqual(workspaceFlags({ ...healthy, ownerUserId: null }, now), ['no_owner']);
});

check(`inactive = no sign-in for ${INACTIVE_DAYS}+ days, but never a workspace younger than that`, () => {
    assert.ok(workspaceFlags({ ...healthy, lastSignInAt: daysAgo(INACTIVE_DAYS + 1) }, now).includes('inactive'));
    assert.ok(workspaceFlags({ ...healthy, lastSignInAt: null }, now).includes('inactive'));
    assert.ok(!workspaceFlags({ ...healthy, lastSignInAt: daysAgo(INACTIVE_DAYS - 1) }, now).includes('inactive'));
    assert.ok(!workspaceFlags({ ...healthy, lastSignInAt: null, createdAt: daysAgo(3) }, now).includes('inactive'));
});

check('a raw row maps to the shape the page reads', () => {
    const w = mapWorkspaceSummaryRow({
        id: '12', name: 'Acme', slug: 'acme', website_url: 'https://acme.test', created_at: new Date(daysAgo(50)),
        owner_user_id: 3, owner_first_name: 'Sam', owner_last_name: null, owner_email: 'sam@acme.test',
        plan_name: 'Pro', plan_type: 'subscription', plan_status: 'past_due', members: '4', active_assistants: 2,
        last_sign_in_at: daysAgo(1), billing_review_required: false, beta_access: false,
        onboarding_completed: true, compliance_accepted_at: daysAgo(40),
    }, now);
    assert.strictEqual(w.id, 12);
    assert.strictEqual(w.ownerName, 'Sam');
    assert.strictEqual(w.members, 4);
    assert.strictEqual(w.createdAt, daysAgo(50));
    assert.deepStrictEqual(w.flags, ['past_due']);
});

check('no owner name → null, not an empty string', () => {
    const w = mapWorkspaceSummaryRow({ id: 1, name: 'X', owner_first_name: null, owner_last_name: '' }, now);
    assert.strictEqual(w.ownerName, null);
    assert.strictEqual(w.ownerUserId, null);
});

check('the endpoint is gated on view_workspaces and the Blueprint Inspector endpoint is untouched', () => {
    const i = API.indexOf("resource === 'workspaces-summary'");
    assert.ok(i > 0, 'workspaces-summary resource missing');
    assert.match(API.slice(i, i + 300), /requirePermission\(adminRole, 'view_workspaces'\)/);
    assert.match(API, /select\(\{ id: organisations\.id, name: organisations\.name \}\)/);
});

check('the page reads the new endpoint and escapes every customer-written value', () => {
    const start = A.indexOf('// ── Admin → Workspaces ──');
    const end = A.indexOf('// ── Helpers ──', start);
    assert.ok(start > 0 && end > start);
    const js = A.slice(start, end);
    assert.match(js, /resource=workspaces-summary/);
    assert.doesNotMatch(js, /resource=organisations/);
    for (const field of ['w.name', 'w.ownerName', 'w.ownerEmail', 'w.planName']) {
        assert.match(js, new RegExp(`_wsEsc\\(${field.replace('.', '\\.')}`), `${field} not escaped`);
    }
    // No raw ${w.name} / ${r.name} interpolation left anywhere in the view.
    assert.doesNotMatch(js, /\$\{(w|r)\.(name|ownerName|ownerEmail|planName|websiteUrl|slug)\s*(\}|\|\|)/);
});

check('Paying leaves out free plans by plan_type, not only by name', () => {
    assert.match(A, /const WS_FREE_TYPES = \['beta', 'trial'\];/);
    assert.match(A, /!WS_FREE_TYPES\.includes\(w\.planType\)/);
});

check('last sign-in counts any member, not only sign-ins saved against this workspace', () => {
    const src = read('src/utils/admin-workspaces.ts');
    assert.match(src, /FROM user_organisations uo\s+JOIN login_events le ON le\.user_id = uo\.user_id\s+WHERE uo\.organisation_id = o\.id\) AS last_sign_in_at/);
});

check('the view has search, filters and totals', () => {
    assert.match(A, /<input id="ws-q" type="search"/);
    assert.match(A, /<div id="ws-filters"/);
    assert.match(A, /<div id="ws-totals"/);
});

console.log(`\n${passed} checks passed`);
