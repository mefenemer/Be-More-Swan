// tests/scored-pages-subheadline.test.ts
// The line under the headline on the 9 pages Mr Magoo (Be More Swan's own Mystery Shopper) scores.
// Mr Magoo reads the FIRST <p>/<h2>/<h3> of 15–300 characters after the H1 as "the line under the
// headline" (extractSitePage in src/utils/site-extract.ts), and asks whether it says who the page
// is for. On 2026-12-11 a sentence added to /pricing pushed its paragraph to 441 characters, the
// paragraph was skipped, and the shopper read "Annual plans billed as a single upfront payment"
// instead (-8 points). /how-it-works and /assistants had the same problem from earlier edits.
// Keep the who-it's-for sentence as its own short paragraph straight under the H1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractSitePage } from '../src/utils/site-extract';

const PAGES = ['index', 'how-it-works', 'pricing', 'about', 'assistants', 'register', 'faq', 'contact', 'blog'];
const WHO = /start-ups|small business|founders/i;

for (const page of PAGES) {
    test(`${page}: the line Mr Magoo reads under the headline says who it is for`, () => {
        const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
        const sub = extractSitePage(html, `https://bemoreswan.com/${page}`).hero.subheadline ?? '';
        assert.match(sub, WHO, `${page}.html: Mr Magoo would read "${sub}" as the line under the headline`);
    });
}
