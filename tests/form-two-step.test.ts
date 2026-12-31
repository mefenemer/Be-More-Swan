// tests/form-two-step.test.ts
// Two-step sign-up forms (owner, 2026-12-31): step one saves the email address, step two asks the rest.
//
// What would hurt:
//   1. SOMEONE ELSE'S ANSWERS — step two names no address; it carries a sealed token made at step one.
//   2. AN ADDRESS LEAKING — the token must not be readable, and must be on every step-one answer.
//   3. ONE-STEP FORMS CHANGING — same public view, same definition hash.
//   4. A QUIZ SPLIT IN TWO — its result needs every answer at once.
//
// Run:  npx tsx tests/form-two-step.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTINUE_TTL_MS, mintContinueToken, readContinueToken } from '../src/utils/form-continue';
import { definitionHash, firstStepOf, hasSecondStep, normaliseFormDefinition, publicDefinition } from '../src/utils/form-definition';
import { normaliseSiteDefinition } from '../src/utils/site-definition';
import { renderSitePage, renderSiteSecondStep, type SiteSignupForm } from '../src/utils/site-render';
import { backAt } from '../src/utils/site-forms';
import { landmark } from './landmark';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const raw = { fields: [
    { id: 'f_email', type: 'email', label: 'Email', required: true, target: { kind: 'contact', column: 'email' } },
    { id: 'f_name', type: 'text', label: 'Your name', required: true, target: { kind: 'contact', column: 'first_name' } },
] };
const step = { heading: 'Nearly there', intro: 'Two minutes.', buttonLabel: 'Finish my profile' };
const pub = { logoUrl: null, senderName: 'Nod' };

check('the token opens only for its form, its secret and its week, and hides the address', () => {
    const now = 1_000_000, t = mintContinueToken(7, 'sam@example.com', 42, now, 's')!;
    assert.deepStrictEqual(readContinueToken(7, t, now, 's'), { email: 'sam@example.com', submissionId: 42 });
    const none = mintContinueToken(7, 'sam@example.com', null, now, 's')!;
    assert.strictEqual(readContinueToken(7, none, now, 's')!.submissionId, null);
    assert.strictEqual(none.length, t.length, 'its length must not say whether anything was stored');
    assert.strictEqual(readContinueToken(8, t, now, 's'), null, 'another form');
    assert.strictEqual(readContinueToken(7, t, now, 'other'), null, 'another secret');
    assert.strictEqual(readContinueToken(7, t, now + CONTINUE_TTL_MS + 1, 's'), null, 'too old');
    const flipped = (t[20] === 'A' ? 'B' : 'A');
    assert.strictEqual(readContinueToken(7, t.slice(0, 20) + flipped + t.slice(21), now, 's'), null, 'altered');
    for (const bad of [null, '', 'x', {}, 'a'.repeat(3000)]) assert.strictEqual(readContinueToken(7, bad, now, 's'), null);
    assert.ok(!Buffer.from(t, 'base64url').toString('latin1').includes('sam@'));
    assert.strictEqual(mintContinueToken(7, 'sam@example.com', 42, now, ''), null, 'no secret, no token');
});

check('a one-step form keeps its public view and its hash', () => {
    const one = normaliseFormDefinition(raw).definition;
    assert.ok(!('secondStep' in one) && !('secondStep' in publicDefinition(one, pub)));
    const two = normaliseFormDefinition({ ...raw, secondStep: step }).definition;
    assert.deepStrictEqual(two.secondStep, step);
    assert.deepStrictEqual(publicDefinition(two, pub).secondStep, step);
    assert.notStrictEqual(definitionHash(one), definitionHash(two));
    assert.deepStrictEqual(firstStepOf(two).fields.map((f) => f.id), ['f_email']);
});

check('an email-only form has nothing to split; a quiz or calculator is kept as one step, and says so', () => {
    assert.strictEqual(hasSecondStep(normaliseFormDefinition({ fields: [raw.fields[0]], secondStep: step }).definition), false);
    const quiz = normaliseFormDefinition({ purpose: 'quiz', ...raw, secondStep: step, quiz: { results: [{ id: 'r_a', title: 'A' }, { id: 'r_b', title: 'B' }] } });
    assert.ok(quiz.definition.quiz && !quiz.definition.secondStep);
    assert.ok(quiz.warnings.some((w) => /one step/.test(w)));
});

const form: SiteSignupForm = {
    content: { headline: 'Join', intro: '', buttonLabel: 'Join the list' },
    fields: [
        { id: 'f_email', type: 'email', label: 'Email', placeholder: '', help: '', required: true, options: [] },
        { id: 'f_name', type: 'text', label: 'Your name', placeholder: '', help: '', required: true, options: [] },
    ],
    consent: { text: 'Leave any time.', requireCheckbox: true }, secondStep: step, confirmByEmail: true,
};
const ctx = { origin: 'https://x.bemoreswan.site', preview: false, reportUrl: '#', creditUrl: null, renderedAt: 1, forms: { 5: form } };
const def = normaliseSiteDefinition({ settings: { siteName: 'Nod' }, pages: [{ title: 'Home', slug: '', sections: [
    { type: 'switch', props: { label: 'Who are you?', options: [{ id: 'person', label: 'A person' }, { id: 'business', label: 'A business', color: '#2a20e8' }] } },
    { type: 'signup', props: { formId: 5 }, look: { audiences: ['business'] } },
] }] }).definition;
const sid = def.pages[0].sections[1].id;

check('a site page asks for the email and consent only; the next page asks the rest, sealed', () => {
    const one = renderSitePage(def, '/', ctx).html;
    assert.ok(one.includes('f_email') && one.includes('name="_consent"') && !one.includes('f_name') && !one.includes('name="_c"'));
    const two = renderSiteSecondStep(def, ctx, { sectionId: sid, form, token: 'a"b', error: '<b>No</b>', backPath: '/?for=business' });
    assert.ok(two.includes('name="_c" value="a&quot;b"') && two.includes('f_name') && !two.includes('f_email') && !two.includes('_consent'));
    assert.ok(two.includes('Nearly there') && two.includes('Finish my profile') && two.includes('link to confirm it') && two.includes('&lt;b&gt;No'));
    assert.ok(two.includes('--p:#2a20e8'), 'in the choice\'s colour');
    assert.ok(two.includes('name="_p" value="/"') && !two.includes('<script'));
});

check('going back lands on the switch choice the form belongs to', () => {
    assert.strictEqual(backAt(def, '/', sid), '/?for=business');
    assert.strictEqual(backAt(def, '/', 'nope'), '/');
});

check('the token goes out before anything can tell addresses apart; step two never signs anyone up', () => {
    const src = read('netlify/functions/audience-public.ts');
    assert.ok(landmark(src, 'continue: token') < landmark(src, "String(body.hp || '').trim()"));
    const two = src.slice(landmark(src, 'export async function saveSecondStep'), landmark(src, 'export default withLambda'));
    for (const no of ['recordConsentEvent(', 'upsertContact(', 'enrolAfterSignup(', 'sendConfirmationEmail(', 'deliverFormReward(', '.insert(', 'status:  ']) assert.ok(!two.includes(no), no);
});

check('the embed and the builder know both steps', () => {
    const w = read('subscribe.js');
    assert.ok(w.includes("payload['continue'] = token") && w.includes('payload.partial = true'));
    const b = read('src/components/form-builder.js');
    assert.ok(b.includes('data-fb-two-step') && b.includes('secondStep: d.secondStep || null'));
});

console.log(`\n${passed} checks passed.`);
