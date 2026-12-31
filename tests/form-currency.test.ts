// tests/form-currency.test.ts
// Amounts that follow the country (owner, 2026-12-31), and the choice buttons that fill in a form.
//
// What would hurt: an American's "$100 to $250" saved as pounds; the wrong one of two hidden twins read; a hidden
// required question that silently stops the form; an address putting its own words on the page.
//
// Run:  npx tsx tests/form-currency.test.ts

import assert from 'node:assert';
import { normaliseFormDefinition, publicDefinition, validateAnswers } from '../src/utils/form-definition';
import { currencySymbolFor, swapSymbols } from '../src/utils/form-currency';
import { answersFromForm } from '../src/utils/site-forms';
import { normaliseSiteDefinition } from '../src/utils/site-definition';
import { pickedAnswer, renderSitePage, renderSiteSecondStep, type SiteSignupForm } from '../src/utils/site-render';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const opts = (...l: string[]) => l.map((x) => ({ value: x, label: x }));
const raw = (over: object = {}) => ({ fields: [
    { id: 'f_email', type: 'email', label: 'Email' },
    { id: 'f_budget', type: 'select', label: 'Budget', required: true, options: opts('Under £100', '£100 to £500'), target: { kind: 'custom', key: 'budget' }, currencyFrom: 'f_country' },
    { id: 'f_fee', type: 'number', label: 'Lowest fee (£)', target: { kind: 'custom', key: 'fee' }, currencyFrom: 'f_country' },
    { id: 'f_country', type: 'select', label: 'Country', options: opts('United Kingdom', 'United States', 'Another country'), target: { kind: 'custom', key: 'country' } },
    { id: 'f_niche', type: 'select', label: 'Niche', options: opts('Beauty', 'Fit <b>'), target: { kind: 'custom', key: 'niche' } },
], secondStep: { heading: 'More' }, ...over });
const def = normaliseFormDefinition(raw()).definition;
const form = publicDefinition(def, { logoUrl: null, senderName: '' }) as unknown as SiteSignupForm;
const one = publicDefinition(normaliseFormDefinition(raw({ secondStep: null })).definition, { logoUrl: null, senderName: '' }) as unknown as SiteSignupForm;
const ctx = { origin: 'https://x.test', preview: false, reportUrl: '#', creditUrl: null };
const site = (...s: object[]) => normaliseSiteDefinition({ settings: { siteName: 'X' }, pages: [{ title: 'Home', slug: '', sections: s }] }).definition;
const buttons = { type: 'choice_buttons', props: { heading: 'Niche', items: [{ label: 'Beauty' }, { label: 'Fit <b>' }] } };

check('symbols: known countries only, and only the symbol changes', () => {
    assert.deepStrictEqual(['United States', ' usa ', 'Canada', 'France', 'Another country'].map(currencySymbolFor), ['$', '$', 'C$', '€', null]);
    assert.strictEqual(swapSymbols('£100 to £500, A$5', '$'), '$100 to $500, $5');
    assert.strictEqual(swapSymbols('£5', null), '£5');
});

check('a question can only follow one that lists countries', () => {
    for (const bad of ['f_niche', 'f_fee', 'f_budget', 'nope']) {
        const fields = raw().fields.map((f) => (f.id === 'f_budget' ? { ...f, currencyFrom: bad } : f));
        const r = normaliseFormDefinition({ fields });
        assert.ok(!r.definition.fields.find((f) => f.id === 'f_budget')!.currencyFrom && r.warnings.some((w) => w.includes('Budget')), bad);
    }
});

check('the answer is saved in the currency they saw', () => {
    const ans = (country?: string) => { const r = validateAnswers(def, { f_email: 'a@b.co', f_budget: '£100 to £500', f_country: country }); assert.ok(r.ok); return r.answers.custom.budget; };
    assert.deepStrictEqual(['United States', 'United Kingdom', 'Another country', undefined].map(ans), ['$100 to $500', '£100 to £500', '£100 to £500', '£100 to £500']);
});

check('a tag keeps the words the owner typed, so one segment holds everyone', () => {
    const fields = raw().fields.map((f) => (f.id === 'f_budget' ? { ...f, target: { kind: 'tag' } } : f));
    const r = validateAnswers(normaliseFormDefinition({ fields }).definition, { f_email: 'a@b.co', f_budget: 'Under £100', f_country: 'United States' });
    assert.ok(r.ok);
    assert.deepStrictEqual(r.answers.tags, ['Under £100']);
});

check('step two draws a twin per currency, neither natively required, and shows one by country', () => {
    const html = renderSiteSecondStep(site(), ctx, { sectionId: 's1', form, token: 't', error: null, backPath: '/' });
    assert.ok(html.includes('name="a_f_budget"') && html.includes('name="a_f_budget-1"') && html.includes('$100 to $500') && html.includes('Lowest fee ($)'));
    assert.ok(!/name="a_f_budget(-1)?" required/.test(html));
    assert.ok(html.includes('.fm:has(.q-f_country option:nth-of-type(3):checked) .m0-f_budget{display:none}'));
});

check('the twin for their country is the one read; an empty one falls back', () => {
    const read = (o: Record<string, string>) => answersFromForm(new URLSearchParams(o), form.fields).f_budget;
    const both = { a_f_budget: 'Under £100', 'a_f_budget-1': '£100 to £500' };
    assert.strictEqual(read({ ...both, a_f_country: 'United States' }), '£100 to £500');
    assert.strictEqual(read({ ...both, a_f_country: 'United Kingdom' }), 'Under £100');
    assert.strictEqual(read({ a_f_budget: '', 'a_f_budget-1': '£100 to £500', a_f_country: '' }), '£100 to £500');
    assert.strictEqual(read({ a_f_country: 'United States' }), undefined);
});

check('a rejected step two comes back with their answers in it', () => {
    const posted = new URLSearchParams({ a_f_country: 'United States', 'a_f_fee-1': '1"><i>' });
    const html = renderSiteSecondStep(site(), ctx, { sectionId: 's1', form, token: 't', error: 'Please answer "Budget".', backPath: '/', posted });
    assert.ok(html.includes('value="United States" selected') && html.includes('value="1&quot;&gt;&lt;i&gt;"'));
});

check('a choice button leads to the form this visitor sees, and carries only an answer it offers', () => {
    const d = site({ type: 'switch', props: { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }, buttons,
        { id: 'sa', type: 'signup', props: { formId: 1 }, look: { audiences: ['a'] } }, { id: 'sb', type: 'signup', props: { formId: 2 }, look: { audiences: ['b'] } });
    const draw = (query?: string) => renderSitePage(d, '/', { ...ctx, query, forms: { 1: form, 2: one } }).html;
    const ids = d.pages[0].sections.map((s) => s.id);
    const html = draw('for=b&pick=beauty');
    assert.ok(html.includes(`href="/?for=a&amp;pick=Beauty#${ids[2]}"`) && html.includes(`href="/?for=b&amp;pick=Beauty#${ids[3]}"`));
    assert.ok(html.includes('name="_pick" value="Beauty"') && html.includes('Niche: <strong>Beauty</strong>') && html.includes('value="Beauty" selected'));
    assert.ok(html.includes('aria-current="true">Beauty') && !html.includes('Fit <b>'));
    for (const q of [undefined, 'pick=Nope', 'pick=<script>x']) assert.ok(!draw(q).includes('name="_pick"') && !draw(q).includes('<script>x'));
    assert.strictEqual(pickedAnswer(form.fields, 'beauty')?.id, 'f_niche');
    assert.ok(renderSiteSecondStep(site(), ctx, { sectionId: 's1', form, token: 't', error: null, backPath: '/', pick: 'Beauty' }).includes('value="Beauty" selected'));
});

check('with no form to lead to, the choices are words, not dead links', () => {
    const html = renderSitePage(site(buttons), '/', ctx).html;
    assert.ok(html.includes('<span>Beauty</span>') && !html.includes('pick='));
});

check('a comparison is a real table, with its words escaped; dark bands and dark words on the main colour', () => {
    const cmp = { type: 'comparison', props: { heading: 'Straight offers.', headingAccent: 'Straight answers.', leftLabel: 'Before', rightLabel: 'With us', items: [{ left: 'a<b', right: 'c' }, {}] }, look: { background: 'dark' } };
    const base = { settings: { siteName: 'X' }, pages: [{ title: 'Home', slug: '', sections: [cmp] }] };
    const html = (theme: object) => renderSitePage(normaliseSiteDefinition({ ...base, theme }).definition, '/', ctx).html;
    const red = html({ primaryColor: '#ff4b2b', textColor: '#260511', primaryInk: 'text' });
    assert.ok(red.includes('<section class="inv"') && red.includes('<th scope="col">With us</th>') && red.includes('<td>a&lt;b</td><td>c</td></tr></tbody>'));
    assert.ok(red.includes('--ink:#260511'));
    assert.ok(html({ primaryColor: '#ff4b2b', textColor: '#260511' }).includes('--ink:#ffffff'), 'automatic stays as it was');
    assert.ok(html({ primaryColor: '#2a20e8', textColor: '#260511', primaryInk: 'text' }).includes('--ink:#ffffff'), 'never unreadable');
    assert.ok(!renderSitePage(site({ type: 'text', props: { body: 'x' } }), '/', ctx).html.includes('.inv{'));
});

console.log(`\n${passed} checks passed.`);
