// tests/site-audit-suggest.test.ts — "Suggest pages" / "Suggest competitors" on the Mystery Shopper's Settings, and the
// "How to fix it" line beside every score check (owner, 2026-12-04). Runs the pure rules in site-audit-suggest.ts and
// site-audit-advice.ts.
//
// Run:  npx tsx tests/site-audit-suggest.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { competitorSearchPrompt, groundCompetitors, suggestPagesFrom } from '../src/utils/site-audit-suggest';
import { CHECK_ADVICE, checkAdvice } from '../src/utils/site-audit-advice';
import { DETERMINISTIC_CHECKS, RUBRIC } from '../src/utils/site-score';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

console.log('site-audit-suggest');

const MAIN = 'https://www.shop.example/';
const link = (href: string, text = '') => ({ href, text });

check('pages: their own site only, buyer pages first, never the main page, a listed page, a legal page or a file', () => {
    const links = [
        link('https://www.shop.example/'), link('https://shop.example/about-us', 'About'), link('https://shop.example/privacy', 'Privacy'),
        link('https://shop.example/pricing/', 'Pricing'), link('https://other.example/pricing', 'Pricing'), link('https://shop.example/brochure.pdf', 'Brochure'),
        link('https://shop.example/contact', 'Contact us'), link('https://shop.example/blog/2026/11/a-long-post', 'Read more'),
        link('https://shop.example/services', 'Services'), link('https://shop.example/login', 'Log in'), link('mailto:hi@shop.example', 'Email'),
        link('https://shop.example/random-thing', 'Random'),
    ];
    assert.deepStrictEqual(suggestPagesFrom(links, MAIN, [], 8), [
        'https://shop.example/pricing', 'https://shop.example/services', 'https://shop.example/about-us', 'https://shop.example/contact',
    ]);
    assert.deepStrictEqual(suggestPagesFrom(links, MAIN, ['shop.example/pricing'], 2), ['https://shop.example/services', 'https://shop.example/about-us']);
    assert.deepStrictEqual(suggestPagesFrom(links, MAIN, [], 0), []);
});

check('pages: a stray % in a link never breaks the suggestion (review of #1061)', () => {
    const links = [link('https://shop.example/sale-50%-off', 'Sale'), link('https://shop.example/pricing', 'Pricing')];
    assert.deepStrictEqual(suggestPagesFrom(links, MAIN, [], 8), ['https://shop.example/pricing']);
});

check('suggest pages reads the main page typed on the form, and gives up in words within the request cap', () => {
    const fn = read('netlify/functions/site-audits.ts');
    assert.match(fn, /const mainPage = normaliseSiteUrl\(body\.url\) \?\? audit\.url;/);
    assert.match(fn, /setTimeout\(\(\) => r\(\{ ok: false, message: 'it took too long to load' \}\), 15_000\)/);
    assert.match(read('src/components/assistant-site-audit.js'), /action: 'suggest_pages', assistantId: state\.assistantId, listed: typed, url: String\(fd\.get\('url'\) \|\| ''\)/);
});

check('pages: one link per page, however many times it is linked', () => {
    const links = [link('https://shop.example/pricing', 'Pricing'), link('https://shop.example/pricing/', 'See prices'), link('https://shop.example/Pricing', 'Plans')];
    assert.strictEqual(suggestPagesFrom(links, MAIN, [], 8).length, 1);
});

check('competitors: kept only when the search returned that site — never invented, a directory, theirs or one listed', () => {
    const raw = { competitors: [
        { name: 'Real Rival', url: 'https://www.rival.example/services', why: 'Same service, same town' },
        { name: 'Made Up', url: 'https://invented.example', why: 'x' },
        { name: 'Yelp', url: 'https://www.yelp.co.uk/biz/x', why: 'x' },
        { name: 'Us', url: 'https://shop.example', why: 'x' },
        { name: 'Listed', url: 'listed.example', why: 'x' },
        { name: 'Second', url: 'second.example', why: '' },
    ] };
    const searched = ['https://rival.example/', 'https://www.yelp.co.uk/biz/x', 'https://shop.example/', 'https://listed.example/a', 'https://second.example/x'];
    const got = groundCompetitors(raw, searched, MAIN, ['https://www.listed.example'], 5);
    assert.deepStrictEqual(got.map((c) => c.url), ['https://rival.example', 'https://second.example']);
    assert.strictEqual(got[1].name, 'Second');
    assert.strictEqual(groundCompetitors(raw, searched, MAIN, [], 1).length, 1);
    assert.deepStrictEqual(groundCompetitors(null, searched, MAIN, [], 5), []);
    assert.deepStrictEqual(groundCompetitors(raw, [], MAIN, [], 5), [], 'no search, no suggestion');
});

check('competitor search prompt names the business and the ones already listed', () => {
    const p = competitorSearchPrompt({ url: MAIN, icp: 'Cafés in Leeds', title: 'Shop', h1: 'Coffee kit', description: null, existing: ['a.example'], want: 5 });
    assert.match(p.user, /Website: https:\/\/www\.shop\.example\//);
    assert.match(p.user, /Cafés in Leeds/);
    assert.match(p.user, /do not repeat\): a\.example/);
    assert.match(p.system, /Never a directory, marketplace/);
});

check('every score check has a "How to fix it" line, and nothing else does', () => {
    const ids = [...DETERMINISTIC_CHECKS.map((c) => c.id), ...RUBRIC.map((q) => q.id)];
    for (const id of ids) assert.ok(checkAdvice(id), `advice for ${id}`);
    assert.deepStrictEqual(Object.keys(CHECK_ADVICE).sort(), [...ids].sort());
    assert.strictEqual(checkAdvice('nope'), null);
    assert.strictEqual(checkAdvice('constructor'), null);
});

check('the server sends the advice and offers both suggestions, free, saving nothing', () => {
    const fn = read('netlify/functions/site-audits.ts');
    assert.match(fn, /maxExtraPages: MAX_EXTRA_PAGES, checkAdvice: CHECK_ADVICE \}/);
    assert.match(fn, /if \(action === 'suggest_pages'\)/);
    assert.match(fn, /if \(action === 'suggest_competitors'\)/);
    assert.match(fn, /groundCompetitors\(parseModelJson\(gw\.text\), gw\.searchedUrls, url, listed, want\)/);
    assert.match(fn, /deadlineMs: 20_000/);
    // Review of #1061: rate-limited per assistant, and the site typed on the form wins over the saved one.
    assert.match(fn, /checkRateLimit\(db, 'site_audit_suggest_competitors', `assistant:\$\{shopper\.id\}`, \{ maxAttempts: 3, windowSecs: 60 \}\)/);
    assert.match(fn, /const url = normaliseSiteUrl\(body\.url\) \?\? audit\?\.url \?\? null;/);
    assert.match(fn, /checkRateLimit\(db, 'site_audit_suggest_pages', `assistant:\$\{shopper\.id\}`, \{ maxAttempts: 6, windowSecs: 60 \}\)/);
    // A suggestion answered after an assistant switch is dropped, never filled into the other assistant's form.
    const ui = read('src/components/assistant-site-audit.js');
    assert.match(ui, /if \(seq !== state\.suggestSeq\) return;/);
    assert.match(ui, /state\.suggestSeq \+= 1;\n\s*state\.suggesting = null;\n\s*state\.suggestNote = \{\};/);
    assert.match(read('src/utils/site-audit.ts'), /export const MAX_COMPETITORS = 5;/);
});

console.log(`\n${passed}/${total} passed`);
