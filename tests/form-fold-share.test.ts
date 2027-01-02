// tests/form-fold-share.test.ts
// Folded optional questions, "share this" after signing up, the phone button, the shared-link picture (owner, 2027-01-02).
//
// What would hurt: a required question hidden where nobody sees it; an answer hidden after an error; a phone
// button over the form itself; a deleted or moving picture offered to WhatsApp.
//
// Run:  npx tsx tests/form-fold-share.test.ts

import assert from 'node:assert';
import { normaliseFormDefinition, publicDefinition } from '../src/utils/form-definition';
import { applySiteOperationBatch, assetIdsIn, markVideos, normaliseSiteDefinition, withoutAssets } from '../src/utils/site-definition';
import { renderSiteNotice, renderSitePage, renderSiteSecondStep, type SiteSignupForm } from '../src/utils/site-render';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const q = (id: string, over: object = {}) => ({ id, type: 'text', label: id, target: { kind: 'custom', key: id.slice(2) }, ...over });
const raw = (over: object = {}) => ({ fields: [
    { id: 'f_email', type: 'email', label: 'Email', fold: true }, q('f_aa'), q('f_bb', { fold: true }), q('f_cc', { required: true, fold: true }), q('f_dd', { fold: true }), q('f_ee'),
], content: { buttonLabel: 'Join <us>' }, secondStep: { heading: 'More' }, foldLabel: 'Better <matches>', ...over });
const pub = (r: object) => publicDefinition(normaliseFormDefinition(r).definition, { logoUrl: null, senderName: '' }) as unknown as SiteSignupForm;
const form = pub(raw());
const ctx = { origin: 'https://x.test', preview: false, reportUrl: '#', creditUrl: null };
const signup = (id: string, props: object = {}, look?: object) => ({ id, type: 'signup', look, props: { heading: 'Join', formId: 1, ...props } });
const text = (id: string) => ({ id, type: 'text', props: { body: id } });
const site = (sections: object[], settings: object = {}) => normaliseSiteDefinition({ settings: { siteName: 'X', ...settings }, pages: [{ title: 'Home', slug: '', sections }] }).definition;
const page = (sections: object[], settings: object = {}, extra: object = {}) => renderSitePage(site(sections, settings), '/', { ...ctx, forms: { 1: form }, ...extra }).html;

check('only optional questions fold, and the setting survives a second save', () => {
    const d = normaliseFormDefinition(raw()).definition;
    assert.deepStrictEqual(d.fields.filter((f) => f.fold).map((f) => f.id), ['f_bb', 'f_dd']);
    assert.deepStrictEqual(normaliseFormDefinition(d).definition, d);
    const none = normaliseFormDefinition(raw({ fields: [q('f_aa')] })).definition;
    assert.ok(!('foldLabel' in none), 'a form with nothing folded is unchanged');
});

check('folded questions sit in one place, and open when one is answered', () => {
    const at = (posted: URLSearchParams | null) => renderSiteSecondStep(site([signup('s1')]), ctx, { form, sectionId: 's1', backPath: '/', token: 't', error: null, posted });
    const html = at(null);
    assert.strictEqual(html.split('<details class="fo">').length, 2);
    const inside = html.slice(html.indexOf('<details class="fo">'), html.indexOf('</details>'));
    assert.ok(inside.includes('Better &lt;matches&gt;') && inside.includes('a_f_bb') && inside.includes('a_f_dd') && !inside.includes('a_f_cc') && !inside.includes('a_f_ee'));
    assert.ok(html.indexOf('a_f_aa') < html.indexOf('<details class="fo"') && html.indexOf('a_f_ee') > html.indexOf('</details>'));
    assert.ok(at(new URLSearchParams({ a_f_dd: 'hi' })).includes('<details class="fo" open>'));
});

check('the phone button sits after the form and stops before the closing call to action', () => {
    const cta = { id: 's9', type: 'cta', props: { heading: 'Go', button: { label: 'Go', href: '#s1' } } };
    const html = page([text('s0'), signup('s1', { stickyButton: true }), text('s2'), text('s3'), cta]);
    const order = ['id="s1"', '<div class="stw">', 'id="s2"', 'id="s3"', '<div class="stk">', 'id="s9"'].map((x) => html.indexOf(x));
    assert.ok(order.every((n, i) => n > 0 && (!i || n > order[i - 1])), order.join());
    assert.ok(html.includes('<a class="btn" href="#s1">Join &lt;us&gt;</a>'));
    for (const none of [[signup('s1'), text('s2')], [text('s0'), signup('s1', { stickyButton: true })], [signup('s1', { stickyButton: true }), cta]]) assert.ok(!page(none).includes('class="stk"'));
});

check('each switch choice gets its own phone button', () => {
    const sw = { id: 's0', type: 'switch', props: { label: 'I am', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } };
    const html = page([sw, signup('s1', { stickyButton: true }, { audiences: ['a'] }), signup('s2', { stickyButton: true }, { audiences: ['b'] }), text('s3')]);
    assert.ok(/<div class="stk"><div data-for="a"><a class="btn" href="#s1">.*<div data-for="b"><a class="btn" href="#s2">/.test(html));
});

check('sharing: escaped, encoded, and only when asked for', () => {
    const d = site([signup('s1', { share: 'Know someone?' })]);
    assert.strictEqual((d.pages[0].sections[0].props as { share?: string }).share, 'Know someone?');
    const html = renderSiteNotice(d, ctx, 'Thanks', 'ok', { label: 'Back', path: '/' }, null, { question: 'Know <b>?', url: 'https://x.test/?for=a', text: 'A & B' });
    assert.ok(html.includes('Know &lt;b&gt;?') && html.includes('https://wa.me/?text=A%20%26%20B%20https%3A%2F%2Fx.test%2F%3Ffor%3Da'));
    assert.ok(html.includes('href="sms:') && html.includes('href="mailto:?subject='));
    assert.ok(!renderSiteNotice(d, ctx, 'Thanks', 'ok', { label: 'Back', path: '/' }).includes('wa.me'));
});

check('the shared-link picture: in the page head, kept in use, never a video, and removable', () => {
    const d = site([text('s1')], { shareImage: { assetId: 7, alt: 'Our <card>' } });
    const html = renderSitePage(d, '/', { ...ctx, assetUrl: () => 'https://x.test/p.png' }).html;
    assert.ok(/property="og:image" content="https:\/\/[^"]+"/.test(html) && html.includes('og:image:alt" content="Our &lt;card&gt;"') && html.includes('summary_large_image'), html.slice(0, 900));
    assert.ok([...assetIdsIn(d)].includes(7));
    assert.ok(!withoutAssets(d, new Set([7])).settings.shareImage);
    assert.ok(!markVideos(d, new Set([7])).definition.settings.shareImage);
    const other = applySiteOperationBatch(d, [{ op: 'set_settings', settings: { siteName: 'Y' } }] as never) as { definition: typeof d };
    assert.strictEqual(other.definition.settings.shareImage?.assetId, 7);
    const gone = applySiteOperationBatch(d, [{ op: 'set_settings', settings: { shareImage: null } }] as never) as { definition: typeof d };
    assert.ok(!('shareImage' in gone.definition.settings));
});

console.log(`\n${passed} passed\n`);
