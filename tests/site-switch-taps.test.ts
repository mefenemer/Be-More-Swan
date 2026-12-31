// tests/site-switch-taps.test.ts
// The switch and the tappable examples on customer websites (owner, 2026-12-31).
//
// What would hurt: a section no visitor can reach (its choice is gone); two pages' worth of headings for a
// screen reader; a script on a page that may carry none; an example that posts something; another workspace's picture.
//
// Run:  npx tsx tests/site-switch-taps.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applySiteOperation, assetIdsIn, FONTS, normaliseSiteDefinition } from '../src/utils/site-definition';
import { FONT_PAIRS, renderSitePage } from '../src/utils/site-render';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const sw = { type: 'switch', props: { label: 'Who are you?', options: [{ id: 'maker', label: 'A maker' }, { id: 'shop', label: 'A shop', color: '#2a20e8' }] } };
const cards = { type: 'tap_cards', props: { besideHero: true, items: [{ title: '£150', body: 'One Reel', image: { assetId: 9, alt: 'Sauce' } }, { title: '£90', body: 'Two' }], noLabel: 'No', yesLabel: 'Yes', yesTitle: 'Yes!', noTitle: 'Why?', reasons: [{ label: 'Too <low', reply: 'Noted low' }], replyTitle: 'Noted', nextLabel: 'Next', caption: 'Examples' }, look: { audiences: ['maker'] } };
const results = { type: 'tap_results', props: { count: 7, countAfter: 10, countLabel: 'said yes', items: [{ label: 'Low', before: 5, after: 2 }], buttonLabel: 'Raise it', caption: 'Example' }, look: { audiences: ['shop'] } };
const hero = (h: string, a: string) => ({ type: 'hero', props: { layout: 'split', headline: h }, look: { audiences: [a] } });
const make = (sections: unknown[]) => normaliseSiteDefinition({ settings: { siteName: 'X' }, pages: [{ title: 'Home', slug: '', sections }] }).definition;
const ctx = { origin: 'https://x.bemoreswan.site', preview: false, reportUrl: '#', creditUrl: null, assetUrl: (id: number) => `https://b.test/m?a=${id}` };
const page = make([sw, hero('For makers', 'maker'), hero('For shops', 'shop'), cards, results]);

check('sections belong to choices; a choice that does not exist, and a second switch, are dropped', () => {
    assert.deepStrictEqual(page.pages[0].sections[1].look?.audiences, ['maker']);
    const d = make([sw, hero('A', 'nobody'), sw]);
    assert.ok(!d.pages[0].sections[1].look?.audiences, 'shown to everyone, never to no one');
    assert.strictEqual(d.pages[0].sections.filter((s) => s.type === 'switch').length, 1);
    assert.ok(!make([hero('A', 'maker')]).pages[0].sections[0].look?.audiences, 'no switch, no choices');
});

check('an id too long to aim a section at is replaced by one that works (review of #1180)', () => {
    const d = make([{ type: 'switch', props: { options: [{ id: 'a'.repeat(30), label: 'Long one' }, { id: 'b', label: 'B' }] } }]);
    assert.strictEqual((d.pages[0].sections[0].props as { options: { id: string }[] }).options[0].id, 'long-one');
});

check('a section added above others leaves their ids, and the links to them, alone', () => {
    const d = make([{ type: 'hero', props: { headline: 'A', primaryCta: { label: 'Go', href: '#s4' } } }, { type: 'text', props: { body: 'b' } }, { type: 'text', props: { body: 'c' } }, { type: 'text', props: { body: 'last' } }]);
    d.pages[0].sections.splice(1, 1);   // s2 is free again, s3 and s4 are not
    for (const n of [1, 2]) {
        const r = applySiteOperation(d, { op: 'add_section', pageId: d.pages[0].id, index: 0, section: { type: 'text', props: { body: `new ${n}` } } }, { maxPages: 5 });
        assert.ok(r.ok);
        Object.assign(d, r.definition);
    }
    assert.deepStrictEqual(d.pages[0].sections.slice(2).map((s) => s.id), ['s1', 's3', 's4']);
});

check('no script, and nothing an example can send', () => {
    const html = renderSitePage(page, '/', ctx).html;
    assert.ok(!/<script(?! type="application\/ld\+json")|onclick=/i.test(html));
    for (const f of html.match(/<form class="tap"[\s\S]*?<\/form>/g) ?? []) {
        assert.ok(!/ action=| name=/.test(f) && f.includes('<button type="submit" disabled hidden>'));
    }
    assert.ok(html.includes('Too &lt;low'));
    assert.ok(html.includes('data-for="maker"') && html.includes('data-for="shop"'));
});

check('?for= opens a choice; anything else opens the first', () => {
    const picked = (q?: string) => /value="([^"]+)" id="for-[^"]+" checked/.exec(renderSitePage(page, '/', { ...ctx, query: q }).html)?.[1];
    assert.deepStrictEqual([picked(), picked('for=shop'), picked('for="><b>')], ['maker', 'shop', 'maker']);
});

check('each choice has one main heading, and a page without the widgets carries none of their CSS', () => {
    assert.strictEqual((renderSitePage(page, '/', ctx).html.match(/<h1/g) ?? []).length, 2);
    assert.ok(!renderSitePage(make([{ type: 'hero', props: { headline: 'A' } }]), '/', ctx).html.includes('.swf'));
});

check('a card\'s picture is ownership-checked like any other', () => assert.deepStrictEqual(assetIdsIn(page), [9]));

check('every lettering style has its files on both hosts', () => {
    for (const k of FONTS) for (const f of FONT_PAIRS[k].faces ?? []) for (const dir of ['site-fonts', 'sites-host/public/site-fonts']) {
        assert.ok(readFileSync(join(__dirname, '..', dir, `${f}.woff2`)).length > 5000, `${dir}/${f}`);
    }
});

check('the editor and the chat can make them; an AI draft never invents one', () => {
    const ed = read('src/components/assistant-site-editor.js'), chat = read('netlify/functions/chat-orchestrator.ts');
    for (const t of ['switch', 'tap_cards', 'tap_results', 'comparison', 'choice_buttons']) {
        assert.ok(ed.includes(`${t}:`) && chat.includes(`${t} {`), t);
        assert.ok(new RegExp(`DRAFT_NEVER[\\s\\S]{0,400}'${t}'`).test(read('src/utils/site-draft.ts')), t);
    }
});

console.log(`\n${passed} checks passed.`);
