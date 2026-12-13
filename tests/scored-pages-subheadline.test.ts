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
import * as cheerio from 'cheerio';
import { extractSitePage } from '../src/utils/site-extract';
import { DETERMINISTIC_CHECKS } from '../src/utils/site-score';

const PAGES = ['index', 'how-it-works', 'pricing', 'about', 'assistants', 'register', 'faq', 'contact', 'blog'];
const WHO = /start-ups|small business|founders/i;

for (const page of PAGES) {
    test(`${page}: the line Mr Magoo reads under the headline says who it is for`, () => {
        const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
        const sub = extractSitePage(html, `https://bemoreswan.com/${page}`).hero.subheadline ?? '';
        assert.match(sub, WHO, `${page}.html: Mr Magoo would read "${sub}" as the line under the headline`);
    });

    // A who-line that grows past 300 characters is skipped, and Mr Magoo then reads whatever short
    // line comes next — possibly far down the page — while the test above can still pass if that
    // line happens to name start-ups. So the line read must sit in the hero (the H1's own section),
    // and leave some room: a 1-word edit to a 299-character line should not drop the score.
    test(`${page}: the line Mr Magoo reads sits in the hero, with room to spare`, () => {
        const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
        const sub = extractSitePage(html, `https://bemoreswan.com/${page}`).hero.subheadline ?? '';
        const $ = cheerio.load(html);
        const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
        const hero = $('h1').first().closest('section, header, main');
        const heroLines = hero.find('p, h2, h3').toArray().map((el) => norm($(el).text()));
        assert.ok(heroLines.includes(sub), `${page}.html: Mr Magoo reads "${sub.slice(0, 80)}…", which is not in the hero section`);
        assert.ok(sub.length <= 295, `${page}.html: the line under the headline is ${sub.length} characters; past 300 Mr Magoo skips it`);
    });

    test(`${page}: the headline stays within Mr Magoo's 3–14 words`, () => {
        const html = readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
        const p = extractSitePage(html, `https://bemoreswan.com/${page}`);
        const check = DETERMINISTIC_CHECKS.find((c) => c.id === 'h1_length')!;
        assert.equal(check.test({ page: p } as never), 'pass', `${page}.html: "${p.hero.h1[0]}" is outside 3–14 words`);
    });
}
