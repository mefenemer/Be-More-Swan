// tests/feature-status-email.test.ts
// When an admin moves a feature request's card, the person who suggested it and everyone who voted for it
// get an email (owner 2026-12-03). What goes wrong silently:
//   · a status with no template: sendTemplatedEmail logs and sends nothing
//   · a merge tag never filled, or one Manage Emails would refuse (422 on every edit)
//   · the submitter told "you voted for", or someone emailed twice
//   · the board move losing its trigger, or the background job sending for a status the card has left
// No network, no database.
//
// Run:  npx tsx tests/feature-status-email.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_DEFAULTS } from '../src/utils/email-templates-catalog';
import { mergeTemplateParts, EMAIL_VARIABLES } from '../src/utils/email-template';
import { EMAIL_TRIGGER, SETTLE_MS, emailsForStatus, featureStatusVars, mergeRecipients, prefTypeFor } from '../src/utils/feature-status-email';
import { FR_STATUS_LABEL, type FeatureStatus } from '../src/utils/feature-requests';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}`); throw e; }
}
const BASE = 'https://example.test';
const allowed = new Set(EMAIL_VARIABLES.map((v) => v.key));

console.log('feature status emails');

for (const [status, key] of Object.entries(EMAIL_TRIGGER) as Array<[FeatureStatus, string]>) {
    check(`${status}: ${key} exists, fills every tag, and Manage Emails accepts its tags`, () => {
        const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === key);
        assert.ok(t, `${key} missing from TEMPLATE_DEFAULTS`);
        for (const m of `${t!.subject} ${t!.bodyHtml} ${t!.preheader || ''}`.matchAll(/\{\{\s*([a-z_]+\.[a-z_]+)/g)) {
            assert.ok(allowed.has(m[1]), `${key} uses ${m[1]}, which Manage Emails would refuse`);
        }
        for (const suggested of [true, false]) {
            const out = mergeTemplateParts(t!, featureStatusVars({ title: 'Bulk post scheduling' }, { firstName: 'Jane', suggested }, BASE));
            for (const part of [out.subject, out.body, out.preheader]) assert.doesNotMatch(part, /\{\{/, `unfilled tag in ${key}`);
            assert.match(out.subject, /Bulk post scheduling/);
            assert.match(out.body, suggested ? /you suggested/ : /you voted for/);
            assert.ok(out.body.includes(`${BASE}/workspace.html?help=features`));
        }
    });
}

check('only the moves a customer cares about email; internal steps stay in the bell', () => {
    assert.deepStrictEqual(Object.keys(EMAIL_TRIGGER).sort(), ['declined', 'in_progress', 'on_hold', 'planned', 'released']);
    // Duplicate: the dropdown combines nothing, so no email may claim it did (review on #1048).
    assert.ok(!TEMPLATE_DEFAULTS.some((t) => t.triggerKey === 'feature_status_duplicate'));
    for (const s of ['pending_review', 'under_review', 'open', 'brief_ready', 'duplicate']) assert.strictEqual(emailsForStatus(s), false, s);
    for (const s of Object.keys(EMAIL_TRIGGER)) assert.ok(s in FR_STATUS_LABEL, `${s} is not a real status`);
});

check('the release uses its own email setting; other moves share one', () => {
    assert.strictEqual(prefTypeFor('released'), 'feature_released');
    assert.strictEqual(prefTypeFor('planned'), 'feature_status_change');
    const prefs = read('src/utils/notification-prefs.ts');
    assert.match(prefs, /types: \['issue_update', 'feature_status_change', 'feature_released'\]/);
});

check('submitter first and marked; a submitter who also voted is emailed once; no email, no send', () => {
    const r = mergeRecipients(1, [2, 1, 3, 2], [
        { id: 1, email: 'a@x.test', firstName: 'A' }, { id: 2, email: 'b@x.test', firstName: null }, { id: 3, email: null, firstName: 'C' },
    ]);
    assert.deepStrictEqual(r.map((x) => [x.id, x.suggested]), [[1, true], [2, false]]);
    assert.deepStrictEqual(mergeRecipients(null, [5], [{ id: 5, email: 'e@x.test', firstName: null }]).map((x) => x.suggested), [false]);
});

check('a template switched off in Manage Emails counts everyone as skipped, not failed', () => {
    const src = read('src/utils/feature-status-email.ts');
    assert.match(src, /if \(!tpl \|\| !tpl\.isActive\) \{ result\.skipped = recipients\.length; return result; \}/);
});

check('a customer-typed title is escaped in the body', () => {
    const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === 'feature_status_released')!;
    const body = mergeTemplateParts(t, featureStatusVars({ title: '<b>x</b>' }, { firstName: 'J', suggested: true }, BASE)).body;
    assert.ok(!body.includes('<b>x</b>') && body.includes('&lt;b&gt;'));
});

check('the board move starts the emails after the bell, and the job re-checks the status', () => {
    const admin = read('netlify/functions/admin-feature-requests.ts');
    const bell = admin.indexOf('await broadcastFeatureStatusChange(');
    const start = admin.indexOf('await startFeatureStatusEmails(');
    assert.ok(bell > 0 && start > bell, 'trigger missing or before the bell');
    assert.match(admin.slice(start - 200, start), /emailsForStatus\(newStatus\)/);
    assert.match(admin, /feature-status-email-background/);
    const bg = read('netlify/functions/feature-status-email-background.ts');
    assert.match(bg, /CRON_TRIGGER_SECRET/);
    assert.match(bg, /feature\.status !== body\.status/);
    // A slip on the board gets SETTLE_MS to be undone before anyone is emailed, and the wait comes before the re-read.
    assert.ok(SETTLE_MS >= 60_000);
    const wait = bg.indexOf('setTimeout(r, SETTLE_MS)');
    assert.ok(wait > 0 && wait < bg.indexOf('feature.status !== body.status'));
});

console.log(`\n${passed} passed`);
