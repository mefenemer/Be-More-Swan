// tests/support-acknowledgement.test.ts
// A customer who reports a bug or sends an idea, or whose support request an admin moves to the Fix
// pipeline or Feature requests, gets an email saying so (owner 2026-12-03). What goes wrong silently:
//   · a template missing from the catalog: sendTemplatedEmail logs and sends nothing
//   · a merge tag the sender never fills, so the customer reads "{{support.ref}}"
//   · the button opening the wrong place
//   · a call site losing its send, so the customer hears nothing again
// No network, no database.
//
// Run:  npx tsx tests/support-acknowledgement.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_DEFAULTS } from '../src/utils/email-templates-catalog';
import { mergeTemplateParts, EMAIL_VARIABLES } from '../src/utils/email-template';
import { SUPPORT_ACK_TRIGGER, supportAckLink, supportAckVars, type SupportAckKind } from '../src/utils/support-acknowledgement';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}`); throw e; }
}

const BASE = 'https://example.test';
const SAMPLE: Record<SupportAckKind, Parameters<typeof supportAckVars>[0]> = {
    bug_received: { userId: 1, kind: 'bug_received', refId: 42 },
    idea_received: { userId: 1, kind: 'idea_received', refId: 7, title: 'Bulk post scheduling' },
    bug_moved: { userId: 1, kind: 'bug_moved', refId: 43, ticketId: 300 },
    idea_moved: { userId: 1, kind: 'idea_moved', refId: 8, ticketId: 301 },
};

console.log('support acknowledgement emails');

for (const kind of Object.keys(SUPPORT_ACK_TRIGGER) as SupportAckKind[]) {
    const key = SUPPORT_ACK_TRIGGER[kind];
    check(`${kind}: template ${key} exists and every merge tag is filled`, () => {
        const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === key);
        assert.ok(t, `${key} missing from TEMPLATE_DEFAULTS`);
        const out = mergeTemplateParts(t!, supportAckVars(SAMPLE[kind], 'Jane', BASE));
        for (const part of [out.subject, out.body, out.preheader]) assert.doesNotMatch(part, /\{\{/, `unfilled tag in ${key}: ${part}`);
        assert.match(out.body, /Hi Jane/);
        assert.ok(out.subject.includes(String(SAMPLE[kind].refId)) || out.subject.includes('Bulk post scheduling'), out.subject);
        if (SAMPLE[kind].ticketId) assert.match(out.body, new RegExp(`#TK-${SAMPLE[kind].ticketId}`));
        assert.ok(out.body.includes(supportAckLink(BASE, kind, SAMPLE[kind].refId)), 'button link missing');
    });
}

check('every support.* tag is on the Manage Emails allow-list, so admins can edit these emails', () => {
    const allowed = new Set(EMAIL_VARIABLES.map((v) => v.key));
    for (const key of Object.values(SUPPORT_ACK_TRIGGER)) {
        const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === key)!;
        for (const m of `${t.subject} ${t.bodyHtml} ${t.preheader || ''}`.matchAll(/\{\{\s*([a-z_]+\.[a-z_]+)/g)) {
            assert.ok(allowed.has(m[1]), `${key} uses ${m[1]}, which Manage Emails would refuse`);
        }
    }
});

check('no first name falls back to "there"', () => {
    const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === 'issue_report_received')!;
    assert.match(mergeTemplateParts(t, supportAckVars(SAMPLE.bug_received, null, BASE)).body, /Hi there/);
});

check('a customer-typed idea title is escaped in the body', () => {
    const t = TEMPLATE_DEFAULTS.find((x) => x.triggerKey === 'feature_request_received')!;
    const body = mergeTemplateParts(t, supportAckVars({ ...SAMPLE.idea_received, title: '<b>x</b>' }, 'Jane', BASE)).body;
    assert.ok(!body.includes('<b>x</b>') && body.includes('&lt;b&gt;'), body);
});

check('bug emails open the report card, idea emails open Feature Requests', () => {
    assert.strictEqual(supportAckLink(BASE, 'bug_received', 5), `${BASE}/workspace.html?issue=5`);
    assert.strictEqual(supportAckLink(BASE, 'bug_moved', 5), `${BASE}/workspace.html?issue=5`);
    assert.strictEqual(supportAckLink(BASE, 'idea_received', 5), `${BASE}/workspace.html?help=features`);
    assert.strictEqual(supportAckLink(BASE, 'idea_moved', 5), `${BASE}/workspace.html?help=features`);
    // help.js must still route both links.
    const help = read('help.js');
    assert.ok(help.includes("qs.get('issue')") && help.includes("qs.get('help')"));
});

check('every call site still sends', () => {
    const api = read('netlify/functions/admin-api.ts');
    const reroute = api.slice(api.indexOf("resource === 'inbox-reroute'"));
    assert.ok(api.indexOf("resource === 'inbox-reroute'") > 0);
    const send = reroute.indexOf('sendSupportAcknowledgement(');
    assert.ok(send > 0 && send < reroute.indexOf("action: 'support_request_reroute'"), 'reroute lost its email');
    assert.match(reroute.slice(send - 300, send + 300), /'bug_moved'.*'idea_moved'/s);
    assert.match(read('netlify/functions/issue-reports.ts'), /sendSupportAcknowledgement\(db, \{ userId, kind: 'bug_received'/);
    assert.match(read('netlify/functions/feature-requests.ts'), /sendSupportAcknowledgement\(db, \{ userId, kind: 'idea_received'/);
});

console.log(`\n${passed} passed`);
