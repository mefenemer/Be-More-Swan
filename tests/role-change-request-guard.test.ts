// tests/role-change-request-guard.test.ts
// A pending super_admin promotion is a platform_config row `pending_role_change:<uuid>` that
// approve-role-change applies. Before this guard, Master Data's platform-config editor (any admin role,
// no permission check) and the kill-switch editor (platform_config, rank 3) could write one by hand:
// any initiator, any target, any role — a forged 4-eyes request. What must not drift back:
//
//   · the generic editors accepting a key with the prefix (write OR delete)
//   · approval trusting the stored row: role other than super_admin, an initiator who is not (or no
//     longer) a super_admin, a target that does not exist
//   · admin-api typing the prefix by hand instead of using the shared constant
//
// Run:  npx tsx tests/role-change-request-guard.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRoleChangeRequestKey, isRuntimeStateKey, ROLE_CHANGE_REQUEST_PREFIX, readRoleChangeRequest } from '../src/utils/platform-config';
import { platformConfig } from '../db/schema';
import { landmark } from './landmark';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');

test('the key test catches the prefix however it is typed, and nothing else', () => {
    assert.equal(ROLE_CHANGE_REQUEST_PREFIX, 'pending_role_change:');
    for (const k of ['pending_role_change:abc', ' pending_role_change:abc', 'Pending_Role_Change:abc']) {
        assert.equal(isRoleChangeRequestKey(k), true, k);
    }
    for (const k of ['pending_role_changes', 'maintenance_message', '', null, 42]) {
        assert.equal(isRoleChangeRequestKey(k), false, String(k));
    }
    assert.equal(isRuntimeStateKey('pending_role_change:abc'), true, 'and seeds never copy one');
});

test('Master Data refuses to write or delete a role change request', () => {
    const md = read('netlify/functions/master-data-api.ts');
    const handler = md.slice(landmark(md, 'async function handlePlatformConfig('));
    const post = handler.slice(landmark(handler, "if (method === 'POST')"), landmark(handler, "if (method === 'DELETE')"));
    const del = handler.slice(landmark(handler, "if (method === 'DELETE')"));
    for (const [name, part] of [['POST', post], ['DELETE', del]] as const) {
        const guard = part.indexOf('isRoleChangeRequestKey(');
        assert.ok(guard > -1, `${name} guard present`);
        assert.ok(guard < part.indexOf('platformConfig'), `${name}: guard runs before any DB access`);
    }
});

test('the kill-switch editor refuses a role change request before it writes', () => {
    const admin = read('netlify/functions/admin-api.ts');
    const cfg = admin.slice(landmark(admin, "if (resource === 'platform-config')"));
    const guard = cfg.indexOf('if (isRoleChangeRequestKey(cfgKey))');
    assert.ok(guard > -1);
    assert.ok(guard < cfg.indexOf('await db.insert(platformConfig)'));
});

test('approval re-checks role, initiator and target before changing anyone', () => {
    const admin = read('netlify/functions/admin-api.ts');
    const approve = admin.slice(landmark(admin, "resource === 'approve-role-change'"));
    const check = approve.indexOf("pendingReq.newRole !== 'super_admin' || initiator?.role !== 'super_admin' || !target");
    const apply = approve.indexOf('await db.update(users)');
    assert.ok(check > -1, 'the three checks');
    assert.ok(check < apply, 'checked before the role is changed');
    assert.match(approve, /\.where\(eq\(users\.id, targetId\)\)/, 'applies to the verified target id');
    // A refused request is dropped, so it cannot be retried.
    const refused = approve.slice(check, apply);
    assert.match(refused, /db\.delete\(platformConfig\)/);
    assert.match(refused, /statusCode: 409/);
});

test('admin-api builds every request key from the shared prefix', () => {
    const admin = read('netlify/functions/admin-api.ts');
    assert.ok(!admin.includes('`pending_role_change:'));
    assert.equal((admin.match(/`\$\{ROLE_CHANGE_REQUEST_PREFIX\}\$\{requestId\}`/g) || []).length, 5);
});

test('⚠️ approval reads the request in the shape drizzle actually returns (every approval 500\'d before)', () => {
    const req = { requestId: 'r1', targetUserId: 812, newRole: 'super_admin', initiatorId: 37, expiresAt: '2026-12-01T00:00:00Z' };
    // What request-role-change stores: JSON TEXT in a jsonb column. postgres-js hands back the jsonb string,
    // and drizzle's jsonb reader parses it once more — an object, which JSON.parse(value as string) threw on.
    // (Seen on staging 2026-11-30: "Could not parse pending request." for a correctly stored row.)
    const stored = JSON.stringify(req);
    const fromDb = platformConfig.value.mapFromDriverValue(stored as never);
    assert.equal(typeof fromDb, 'object', 'drizzle returns the row as an object');
    assert.throws(() => JSON.parse(fromDb as unknown as string), 'the old read fails on it');
    assert.deepEqual(readRoleChangeRequest(fromDb), req);
    assert.deepEqual(readRoleChangeRequest(stored), req, 'the text shape still reads');
    for (const bad of ['not json', '[1,2]', '"just a string"', null, 7, [req]]) {
        assert.equal(readRoleChangeRequest(bad), null, String(bad));
    }
    const admin = read('netlify/functions/admin-api.ts');
    const approve = admin.slice(landmark(admin, "resource === 'approve-role-change'"));
    assert.match(approve, /const pendingReq: any = readRoleChangeRequest\(configRow\.value\);/);
    assert.doesNotMatch(approve.slice(0, approve.indexOf('await db.update(users)')), /JSON\.parse\(configRow\.value/);
});
