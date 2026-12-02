// tests/lead-detail-edit.test.ts
// Editing a lead's details from chat (lead_action_proposal "edit_details").
//
// The chat card's click runs src/config/lead-detail-edit.ts on the server; Edit lead runs the same
// rules in the browser (assistant-data-hub.js). The parity checks below run BOTH on the same edits
// and fail if they ever disagree — the two copies must not drift apart.
//
// Run:  npx tsx tests/lead-detail-edit.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyLeadDetailEdit, leadDetailBasis, leadDetailChangesFrom, shownWebsite, typedWebsite } from '../src/config/lead-detail-edit';
import { classifyEmailKind } from '../src/config/lead-email-kind';
import { leadActionFromUiElement, LEAD_ACTIONS } from '../src/utils/chat-lead-action';
import { pendingCardReply } from '../src/utils/confirm-card-reply';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}\n    ${(e as Error).message}`); }
}
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const hub = read('src/components/assistant-data-hub.js');

// ── Edit lead's browser rules, pulled out of the IIFE by name and run for real ──
function grab(name: string): string {
    const i = hub.indexOf(`function ${name}(`);
    if (i < 0) throw new Error(`${name} not found`);
    let depth = 0;
    for (let k = hub.indexOf('{', i); k < hub.length; k++) {
        if (hub[k] === '{') depth++;
        if (hub[k] === '}' && --depth === 0) return hub.slice(i, k + 1);
    }
    throw new Error(`${name} not closed`);
}
const fakeWindow = { LeadEmailKind: { classify: (e: string) => classifyEmailKind(e) } };
// eslint-disable-next-line no-new-func
const browser = new Function('window', `${grab('websiteOf')}${grab('typedWebsite')}${grab('stampContactProvenance')}${grab('stampPhoneWebsite')}
    return { websiteOf, typedWebsite, stampContactProvenance, stampPhoneWebsite };`)(fakeWindow) as {
    websiteOf: (r: { data: Record<string, unknown> }) => string | null;
    typedWebsite: (r: string) => string | null;
    stampContactProvenance: (p: Record<string, unknown>, n: Record<string, unknown>) => void;
    stampPhoneWebsite: (p: Record<string, unknown>, n: Record<string, unknown>) => void;
};

/** Edit lead's submit, for the data fields: the form opens prefilled, the user changes some boxes. */
function browserEdit(data: Record<string, unknown>, changes: Record<string, string>): Record<string, unknown> | string {
    const storedSite = typeof data.website === 'string' ? data.website.trim() : '';
    const siteBox = storedSite && !browser.typedWebsite(storedSite) ? storedSite : (browser.websiteOf({ data }) ?? '');
    const prefill = (k: string) => (k === 'website' ? siteBox : (typeof data[k] === 'string' ? data[k] as string : ''));
    const next: Record<string, unknown> = { ...data };
    for (const k of ['contactName', 'contactEmail', 'phone', 'website', 'notes']) {
        const v = (k in changes ? changes[k] : prefill(k)).trim();
        if (v) next[k] = v; else delete next[k];
    }
    if (next.website && !browser.typedWebsite(next.website as string)) return 'invalid website';
    browser.stampContactProvenance(data, next);
    browser.stampPhoneWebsite(data, next);
    return next;
}

/** What both must agree on: the stored fields, with the website compared as the panel shows it. */
function comparable(d: Record<string, unknown>): Record<string, unknown> {
    const { emailEnteredAt: _t, website: _w, ...rest } = d;
    return { ...rest, shownWebsite: shownWebsite(d) };
}

const BASE = {
    score: 70, domain: 'acme.com', website: 'https://acme.com', contactEmail: 'info@acme.com',
    emailKind: 'role', emailSource: 'scrape', emailFoundOn: 'https://acme.com/contact',
    phone: '01603 123456', phoneSource: 'website', phoneFoundOn: 'https://acme.com/contact',
    outreachDraft: { to: 'info@acme.com', subject: 'Hello', body: 'Hi there' },
};
const SAMPLES: Array<[string, Record<string, unknown>, Record<string, string>]> = [
    ['change the email to a named person', BASE, { contactEmail: 'jane@acme.com' }],
    ['change the email to a role inbox', BASE, { contactEmail: 'sales@acme.com' }],
    ['remove the email', BASE, { contactEmail: '' }],
    ['change the phone', BASE, { phone: '0800 123 4567' }],
    ['remove the phone', BASE, { phone: '' }],
    ['correct the website', BASE, { website: 'acme-shop.com' }],
    ['remove the website', BASE, { website: '' }],
    ['remove a website that is only the found domain', { ...BASE, website: undefined }, { website: '' }],
    ['remove an unreadable stored website', { ...BASE, website: 'acme' }, { website: '' }],
    ['add a contact name and notes', BASE, { contactName: 'Jane Doe', notes: 'Met at the fair' }],
    ['the same email in other case changes nothing', BASE, { contactEmail: 'INFO@acme.com' }],
    // Older leads whose site lives only in `domain` or `lead.website`: an edit to another field must
    // leave the website alone (review on #1004 — it was being marked removed).
    ['change the phone on a lead with only a found domain', { score: 50, domain: 'acme.com', phone: '01603 123456' }, { phone: '0800 123 4567' }],
    ['add notes on a lead with only an older lead.website', { score: 50, lead: { website: 'acme.co.uk' } }, { notes: 'Called them' }],
    ['change the email on a lead with only a found domain', { score: 50, domain: 'acme.com' }, { contactEmail: 'jane@acme.com' }],
];

console.log('Same rules as Edit lead (browser) — run side by side');
for (const [name, data, changes] of SAMPLES) {
    check(name, () => {
        const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
        const b = browserEdit(clean, changes);
        const s = applyLeadDetailEdit({ title: 'Acme', status: 'warm', data: clean }, changes);
        assert.ok(typeof b !== 'string', `browser refused: ${b}`);
        assert.ok(s.ok, `server refused: ${!s.ok && s.error}`);
        if (typeof b !== 'string' && s.ok) assert.deepStrictEqual(comparable(s.data), comparable(b));
    });
}
check('an edit to another field never marks the website removed', () => {
    for (const data of [{ domain: 'acme.com' }, { lead: { website: 'acme.co.uk' } }, { website: 'https://acme.com' }]) {
        const r = applyLeadDetailEdit({ title: 'Acme', status: null, data }, { phone: '0800 123 4567', notes: 'x' });
        assert.ok(r.ok && r.data.websiteCleared === undefined, `websiteCleared set on ${JSON.stringify(data)}`);
        assert.ok(r.ok && shownWebsite(r.data) === shownWebsite(data), 'the shown website changed');
    }
});
check('typedWebsite agrees with the browser on every sample', () => {
    for (const raw of ['facebook.com/acmebakery', 'acme.com', 'https://acme.com/', 'http://acme.com/shop', 'acme', 'acme .com', 'javascript:alert(1)', '']) {
        assert.strictEqual(typedWebsite(raw), browser.typedWebsite(raw), `disagree on "${raw}"`);
    }
});

console.log('What the card offers');
check('the changes list says each field from → to, and only real changes', () => {
    const r = applyLeadDetailEdit({ title: 'Acme', status: 'warm', data: BASE }, { phone: '0800 123 4567', contactName: '', notes: 'x' });
    assert.ok(r.ok);
    if (r.ok) {
        assert.deepStrictEqual(r.changes.map((c) => [c.field, c.from, c.to]), [['phone', '01603 123456', '0800 123 4567'], ['notes', '', 'x']]);
        assert.strictEqual(r.data.phoneSource, 'manual');
        assert.strictEqual(r.data.phoneFoundOn, undefined);
    }
});
check('the basis changes when a field the card names changes, not when another does', () => {
    const fields = { phone: '0800 111 1111' };
    const a = leadDetailBasis({ title: 'Acme', status: 'warm', data: BASE }, fields);
    assert.strictEqual(leadDetailBasis({ title: 'Acme', status: 'warm', data: { ...BASE, notes: 'new note' } }, fields), a, 'an unrelated field must not close the card');
    assert.notStrictEqual(leadDetailBasis({ title: 'Acme', status: 'warm', data: { ...BASE, phone: '01603 222222' } }, fields), a, 'a changed phone must close the card');
});
check('a used card never comes back: a chat save closes it even if a value is set back later', () => {
    const fields = { phone: '0800 111 1111' };
    const before = leadDetailBasis({ title: 'Acme', status: 'warm', data: BASE }, fields);
    // Saved from chat (stamped), then the phone set back to its old value in Edit lead.
    const after = leadDetailBasis({ title: 'Acme', status: 'warm', data: { ...BASE, detailsEditedAt: '2026-12-02T10:00:00.000Z' } }, fields);
    assert.notStrictEqual(after, before);
});
check('a refused save keeps the card\'s button off', () => {
    const cs = read('src/components/chat-session.js');
    assert.ok(cs.includes('respond({ ok: false, final: !r.retry && [400, 404, 409].includes(res.status),'), 'refusals are final except the retryable one');
    const lg = read('netlify/functions/lead-generation.ts');
    assert.ok(lg.includes("'The lead kept changing while this was being saved. Try again in a moment.', retry: true"), '"kept changing" must be marked retryable');
});
check('a new email moves the unsent draft with it', () => {
    const r = applyLeadDetailEdit({ title: 'Acme', status: 'warm', data: BASE }, { contactEmail: 'jane@acme.com' });
    assert.ok(r.ok && (r.data.outreachDraft as Record<string, unknown>).to === 'jane@acme.com');
    assert.ok(r.ok && r.data.emailSource === 'manual' && r.data.emailKind === 'personal');
});
check('bad values are refused with a plain reason', () => {
    const bad = (c: Record<string, string>) => { const r = applyLeadDetailEdit({ title: 'Acme', status: null, data: BASE }, c); return r.ok ? '' : r.error; };
    assert.match(bad({ contactEmail: 'jane at acme' }), /doesn’t look like an email/);
    assert.match(bad({ website: 'acme' }), /doesn’t look like a web address/);
    assert.match(bad({ title: '' }), /needs a company name/);
    assert.match(bad({ rating: 'amazing' }), /hot, warm or cold/);
});
check('company name and rating change the lead itself', () => {
    const r = applyLeadDetailEdit({ title: 'Acme', status: 'warm', data: BASE }, { title: 'Acme Ltd', rating: 'HOT' });
    assert.ok(r.ok && r.title === 'Acme Ltd' && r.status === 'hot');
});
check('the model\'s fields are shape-checked: unknown keys dropped, only "" removes', () => {
    assert.deepStrictEqual(leadDetailChangesFrom({ phone: ' 0800 1 ', website: '', evil: 'x', score: 100 }), { phone: '0800 1', website: '' });
    // null is skipped, never a removal: "" is the only way to remove a field.
    assert.deepStrictEqual(leadDetailChangesFrom({ phone: '0800 1', website: null, notes: null, contactEmail: null }), { phone: '0800 1' });
    assert.strictEqual(leadDetailChangesFrom({ evil: 'x' }), null);
    assert.deepStrictEqual(leadDetailChangesFrom({ phone: 1603123456 }), { phone: '1603123456' }, 'an unquoted number is kept as its digits');
    assert.strictEqual(leadDetailChangesFrom('phone'), null);
});
check('edit_details is a lead action, named by "#" and carrying fields', () => {
    assert.ok((LEAD_ACTIONS as readonly string[]).includes('edit_details'));
    const req = leadActionFromUiElement({ type: 'lead_action_proposal', action: 'edit_details', recordId: '#12', fields: { phone: '0800 123 4567' } });
    assert.deepStrictEqual(req?.fields, { phone: '0800 123 4567' });
    assert.strictEqual(req?.recordId, 12);
    assert.strictEqual(leadActionFromUiElement({ type: 'lead_action_proposal', action: 'edit_details', recordId: 12 }), null);
});

check('a reply beside the card may not say the details are already changed', () => {
    const card = { type: 'lead_action_proposal', action: 'edit_details', recordId: 12 };
    for (const claim of ['I\'ve updated Acme\'s phone number.', 'The phone number is now 0800 123 4567.', 'Their website has been updated.', 'The email address is now jane@acme.com.']) {
        assert.notStrictEqual(pendingCardReply(claim, card), claim, `claim let through: ${claim}`);
    }
    const honest = 'Here are the new details for Acme — press Save changes on the card to apply them.';
    assert.strictEqual(pendingCardReply(honest, card), honest);
    assert.strictEqual(pendingCardReply('The new address is now shown on the card for you to check.', card), 'The new address is now shown on the card for you to check.');
});
check('other assistants\' cards: describing the proposal with "is now" is not a claim', () => {
    const card = { type: 'site_changes' };
    for (const line of ['This is now much shorter and punchier.', 'The headline is now clearer and leads with the offer.']) {
        assert.strictEqual(pendingCardReply(line, card), line, `rewritten: ${line}`);
    }
});

console.log('Wiring');
check('a lead card the server cannot read is never shown with a button', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    const i = o.indexOf("(uiElement as { type?: unknown }).type === 'lead_action_proposal') {");
    assert.ok(i >= 0, 'unreadable lead cards are not handled');
    assert.ok(o.slice(i, i + 600).includes('uiElement = null;'), 'an unreadable lead card must be dropped');
});
check('the server action is org- and assistant-scoped, refuses erased leads, and writes only an unchanged lead', () => {
    const lg = read('netlify/functions/lead-generation.ts');
    const start = lg.indexOf("if (action === 'update_lead_details') {");
    assert.ok(start >= 0, 'update_lead_details not found');
    const body = lg.slice(start, lg.indexOf("if (action === 'set_outcome') {", start));
    assert.ok(body.includes('eq(assistantRecords.organisationId, orgId),') && body.includes('eq(assistantRecords.aiAssistantId, assistant.id),'));
    assert.ok(body.includes("if (isErasedLead(current)) return json(409, { error: 'This lead was erased at the request of the person it named, so its details can’t be added back."));
    assert.ok(body.includes('applyLeadDetailEdit('));
    assert.ok(body.includes('body.expectBasis !== leadDetailBasis('), 'a click on a card drawn against an older lead must be refused');
    assert.ok(!body.includes("attempt === 1 && typeof body.expectBasis"), 'the basis must be checked on every attempt');
    assert.ok(body.includes('const saved = { ...r.data, detailsEditedAt: new Date().toISOString() };'), 'a chat save must stamp detailsEditedAt');
    assert.ok(body.includes('? sql`${assistantRecords.data} IS NULL`') && body.includes(': sql`${assistantRecords.data} = ${JSON.stringify(rec.data)}::jsonb`'), 'the unchanged check must handle a lead with no stored details');
    assert.ok(body.includes('${assistantRecords.title} IS NOT DISTINCT FROM ${rec.title}') && body.includes('${assistantRecords.status} IS NOT DISTINCT FROM ${rec.status}'), 'title and rating must be part of the unchanged check');
});
check('the set_outcome comment sits directly above set_outcome', () => {
    const lg = read('netlify/functions/lead-generation.ts');
    const c = lg.indexOf('// ── Record the deal outcome for a lead (Phase 4.5)');
    const between = lg.slice(c, lg.indexOf("if (action === 'set_outcome') {", c));
    assert.ok(c >= 0 && !between.includes('if (action ==='), 'another action sits between the comment and set_outcome');
});
check('the card is built from the row by the same rules, and settles once applied', () => {
    const cla = read('src/utils/chat-lead-action.ts');
    assert.ok(cla.includes("if (req.action === 'edit_details') {") && cla.includes('const r = applyLeadDetailEdit({ title: rec.title, status: rec.status, data }, req.fields ?? {});'));
    assert.ok(cla.includes("'Already done — the lead says this now.'"));
    // A card not yet settled is rebuilt from the lead as it is now, so "Now:" is never stale.
    // A card is never re-offered against a lead that changed since it was made: it closes.
    assert.ok(cla.includes('card.basis = leadDetailBasis({ title: rec.title, status: rec.status, data }, req.fields ?? {});'));
    assert.ok(cla.includes("if (typeof ui.basis === 'string' && ui.basis !== basis) {"));
    assert.ok(cla.includes("'This lead has changed since this card was made. Ask me again to see it as it is now.'"));
    assert.ok(!cla.includes('changes: r.changes, blocked: null'), 'a used card must not be rebuilt into a live one');
    const br = cla.slice(cla.indexOf("if (req.action === 'edit_details') {\n                // An edit card is NEVER re-offered"));
    assert.ok(br.indexOf('d.erasedAt') < br.indexOf("'Already done — the lead says this now.'"), 'erased must be checked first');
});
check('the panel\'s score line shows the lead\'s own rating, so a changed rating is not contradicted', () => {
    assert.ok(hub.includes("const rawRating = ['hot', 'warm', 'cold'].includes(envRating) ? envRating : (typeof d.rating === 'string' ? d.rating : '');"));
});
check('the click calls update_lead_details; the card shows the changes and sends the fields', () => {
    const cs = read('src/components/chat-session.js');
    assert.ok(cs.includes("body: JSON.stringify({ action: 'update_lead_details', assistantId: aid, recordId: d.recordId, fields: d.fields || {}, ...(d.basis ? { expectBasis: d.basis } : {}) }),"));
    const branch = cs.slice(cs.indexOf("} else if (d.action === 'edit_details') {"), cs.indexOf("} else if (d.action === 'set_outcome') {"));
    assert.ok(branch.length > 0 && !branch.includes('postActionCall('), 'the edit must not go through postActionCall (it adds post wording to a 409)');
    const reg = read('src/components/disruptive-ui-registry.js');
    assert.ok(reg.includes("edit_details: { head: 'Change this lead’s details'"));
    assert.ok(reg.includes("fields: ui.action === 'edit_details' && ui.fields && typeof ui.fields === 'object' ? ui.fields : null,"));
    assert.ok(reg.includes("basis: ui.action === 'edit_details' && typeof ui.basis === 'string' ? ui.basis : null,"), 'the card must send its basis');
});
check('the prompt offers edit_details and no longer says it cannot change an email address', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(o.includes('- "edit_details" — change a lead\'s details'));
    assert.ok(o.includes('Eight actions:'));
    assert.ok(o.includes('| "edit_details",'));
    assert.ok(!o.includes('add or change an email address'), 'the old "cannot change an email address" line is still there');
});

console.log(`\n${passed}/${total} passed`);
if (passed !== total) process.exit(1);
