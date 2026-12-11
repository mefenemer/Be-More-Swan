// tests/page-faq-jsonld.test.ts
// "Questions people ask" on How it works, About and Assistants (Mystery Shopper "Mr Magoo",
// 2026-12-03) and the FAQPage JSON-LD the build makes from each (pageFaqJsonLd in
// scripts/seo/ai-readability.mjs, Job 5d in scripts/build-seo-html.mjs).
// What could drift without anything failing:
//
//   · a page loses its #page-faq section or drops under 3 questions — the Mystery Shopper's
//     faq_present check needs 3, and the build would fail
//   · the JSON-LD stops naming a business type (schema_entity): the publisher must be the home
//     page's Organization node written out, not a bare @id
//   · a typed price creeps into an answer — prices live in master data
//   · the build forgets a page (PAGE_FAQ_PAGES)
//
// Run:  npx tsx tests/page-faq-jsonld.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { organizationNode, pageFaqJsonLd } from '../scripts/seo/ai-readability.mjs';
import { extractSitePage } from '../src/utils/site-extract';
import { runDeterministicChecks } from '../src/utils/site-score';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}`); throw err; }
}

const PAGES = ['how-it-works', 'about', 'assistants', 'register', 'contact', 'blog'];
const org = organizationNode(read('index.html'));
const parse = (s: string) => JSON.parse(s.replace(/^[\s\S]*?<script[^>]*>|<\/script>\s*$/g, ''));

console.log('page-faq-jsonld');

check('the home page Organization node is found and carries the company number', () => {
    assert.ok(org, 'Organization node in index.html');
    assert.strictEqual(org!['@type'], 'Organization');
    assert.strictEqual(org!['@id'], 'https://bemoreswan.com/#organization');
    assert.ok(!('@context' in org!), '@context stripped for nesting');
    assert.ok(JSON.stringify(org).includes('17378263'));
});

for (const page of PAGES) {
    const html = read(`${page}.html`);

    check(`${page}: #page-faq has 3+ visible questions, no typed prices`, () => {
        const start = html.indexOf('id="page-faq"');
        assert.ok(start > -1, '#page-faq present');
        // register.html's block sits in the form card, not a <section>: end at whichever comes first.
        const ends = ['</section>', '</main>'].map((t) => html.indexOf(t, start)).filter((i) => i > -1);
        const section = html.slice(start, Math.min(...ends));
        assert.ok((section.match(/<h3\b/g) || []).length >= 3);
        assert.ok(!section.includes('<details'), 'answers are not collapsed');
        assert.ok(!/£\d/.test(section), 'no typed price');
    });

    check(`${page}: JSON-LD matches the questions and names the business`, () => {
        const ld = parse(pageFaqJsonLd(html, page, org));
        assert.strictEqual(ld['@type'], 'FAQPage');
        assert.strictEqual(ld['@id'], `https://bemoreswan.com/${page}#faq`);
        assert.strictEqual(ld.publisher['@type'], 'Organization');
        const qs = [...html.matchAll(/id="page-faq"[\s\S]*?<\/(section|main)>/g)][0][0]
            .match(/<h3[^>]*>([\s\S]*?)<\/h3>/g)!.length;
        assert.strictEqual(ld.mainEntity.length, qs);
        for (const q of ld.mainEntity) {
            assert.ok(q.name.endsWith('?'), `"${q.name}" is a question`);
            assert.ok(q.acceptedAnswer.text.length > 20);
            assert.ok(!/&[a-z]+;/.test(q.name + q.acceptedAnswer.text), 'entities decoded');
        }
    });

    check(`${page}: Mystery Shopper checks pass once the JSON-LD is baked`, () => {
        const baked = html.replace(/<\/head>/i, `${pageFaqJsonLd(html, page, org)}\n</head>`);
        const outcomes = Object.fromEntries(runDeterministicChecks(extractSitePage(baked, `https://bemoreswan.com/${page}`)).map((o) => [o.id, o.result]));
        for (const id of ['faq_present', 'schema_present', 'schema_entity']) assert.strictEqual(outcomes[id], 'pass', id);
    });
}

check('the build bakes every page', () => {
    const build = read('scripts/build-seo-html.mjs');
    const list = build.match(/const PAGE_FAQ_PAGES = \[([^\]]*)\]/)![1];
    for (const page of PAGES) assert.ok(list.includes(`'${page}.html'`), page);
    assert.ok(build.indexOf('buildPageFaqJsonLd();') > build.indexOf('await bakePlanPrices();'), 'runs after the price bake');
});

console.log(`\n${passed} passed`);
