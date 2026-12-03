// tests/lead-company-name.test.ts
// Leads are named after the company, not the page that found them — and lead research searches for
// the company, not for a page title.
//
// smythson.com was saved as "All Stationery | Smythson United Kingdom" (prod, 2026-10-27). Lead
// research quoted that phrase in every news search, nothing matched it, and the "evidence" handed to
// the re-scorer was a PR Newswire index, a Disney World calendar, Britannica and NerdWallet.
//
// Run:  npx tsx tests/lead-company-name.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { cleanCompanyName, matchesDomain } from '../src/lib/company-name';
import { isAboutCompany, signalQuery } from '../src/lib/lead-intel';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

console.log('\n──── cleanCompanyName ────');

check('the Smythson page title becomes "Smythson"', () => {
    assert.deepEqual(cleanCompanyName('All Stationery | Smythson United Kingdom', 'smythson.com'), { name: 'Smythson', confident: true });
});

check('brand-first and brand-last titles both resolve', () => {
    assert.equal(cleanCompanyName('Bramble & Co – Handmade Candles', 'brambleandco.co.uk').name, 'Bramble & Co');
    assert.equal(cleanCompanyName('Shop Candles - Bramble & Co', 'www.brambleandco.co.uk').name, 'Bramble & Co');
    assert.equal(cleanCompanyName('Home — Wild Oak Bakery Official Site', 'wildoakbakery.com').name, 'Wild Oak Bakery');
});

check('a plain company name is kept and trusted', () => {
    assert.deepEqual(cleanCompanyName('Wild Oak Bakery', 'wildoakbakery.com'), { name: 'Wild Oak Bakery', confident: true });
});

check('a trailing word that is part of the brand is NOT stripped', () => {
    assert.equal(cleanCompanyName('The Paper Shop | Cards & Gifts', 'thepapershop.com').name, 'The Paper Shop');
    assert.equal(cleanCompanyName('Shop UK', 'shopuk.com').name, 'Shop UK');
});

check('a colon title splits, and no name ends on punctuation', () => {
    assert.deepEqual(cleanCompanyName('Sevenoaks School: Home', 'sevenoaksschool.org'), { name: 'Sevenoaks School', confident: true });
    assert.equal(cleanCompanyName('Cheam School: Welcome', 'cheamschool.com').name, 'Cheam School');
    assert.equal(cleanCompanyName('Open 10:30 daily | Wild Oak Bakery', 'wildoakbakery.com').name, 'Wild Oak Bakery');
});

check('a sub-address is matched on its brand, and a fragment never on its first label', () => {
    // "Podcast" is a fragment of "podcasts", the first label — not the brand (apple).
    assert.equal(cleanCompanyName('DTC POD: How The Best Brands Are Built — Podcast', 'podcasts.apple.com').confident, false);
    assert.equal(cleanCompanyName('District Building Administrators - Enfield High School', 'enfieldhigh.sharpschool.com').name, 'Enfield High School');
    assert.equal(cleanCompanyName('Borden Grammar School - Home', 'bordengrammar.kent.sch.uk').name, 'Borden Grammar School');
});

check('a shop on a hosting platform is matched on its own name, not the platform', () => {
    const name = 'Shop | Candles | Gifts';
    // A different shop on the same platform is not about this lead…
    assert.equal(isAboutCompany({ title: 'Othershop sale', snippet: '', url: 'https://othershop.myshopify.com/', domain: 'othershop.myshopify.com' }, name, 'bramble.myshopify.com'), false);
    // …and an article naming the business is.
    assert.equal(isAboutCompany({ title: 'Bramble opens second shop', snippet: '', url: 'https://news.example/b', domain: 'news.example' }, name, 'bramble.myshopify.com'), true);
    assert.equal(cleanCompanyName('Powered by Shopify', 'bramble.myshopify.com').confident, false);
});

check('hyphenated names are not split', () => {
    assert.equal(cleanCompanyName('Marks-and-Spencer', 'marks-and-spencer.com').name, 'Marks-and-Spencer');
});

check('a title that names nothing is kept as it was, but marked unsure', () => {
    assert.deepEqual(cleanCompanyName('All Stationery', 'smythson.com'), { name: 'All Stationery', confident: false });
    assert.deepEqual(
        cleanCompanyName('Best Diaries 2027 | Top Picks', 'smythson.com'),
        { name: 'Best Diaries 2027 | Top Picks', confident: false },
    );
});

check('a short fragment does not count as naming the domain', () => {
    assert.equal(matchesDomain('Son', 'smythson.com'), false);
    assert.equal(matchesDomain('Mountain Warehouse', 'mountainwarehouseuk.com'), true);
});

check('a product page title resolves to the brand, not the product', () => {
    assert.deepEqual(cleanCompanyName('Smythson Panama Diary 2027 | Smythson', 'smythson.com'), { name: 'Smythson', confident: true });
    // With no brand-only piece, the product name is kept but NOT trusted — it gets looked up.
    assert.equal(cleanCompanyName('Smythson Panama Diary 2027', 'smythson.com').confident, false);
});

console.log('\n──── research searches ────');

check('the Smythson search quotes "Smythson", not the page title', () => {
    const q = signalQuery('All Stationery | Smythson United Kingdom', 'smythson.com', '(expansion)');
    assert.equal(q, '"Smythson" smythson.com (expansion)');
});

check('an untrusted page title searches by the quoted domain instead', () => {
    assert.equal(signalQuery('Best Diaries 2027 | Top Picks', 'smythson.com', '(hiring)'), '"smythson.com" (hiring)');
});

check('a product name that contains the brand is not quoted in searches', () => {
    assert.equal(signalQuery('Smythson Panama Diary 2027', 'smythson.com', '(hiring)'), '"smythson.com" (hiring)');
});

check('a real one-piece name that is not its domain is still searched for', () => {
    assert.equal(signalQuery('Bramble & Co', 'bramble-candles.co.uk', '(hiring)'), '"Bramble & Co" bramble-candles.co.uk (hiring)');
});

check('results about other companies are dropped', () => {
    const junk = [
        { title: 'News Releases | PR Newswire', snippet: 'Browse the latest press releases', url: 'https://www.prnewswire.com/news-releases/', domain: 'prnewswire.com' },
        { title: 'Walt Disney World calendar 2027', snippet: 'Events and dates', url: 'https://disneyworld.disney.go.com/calendar', domain: 'disney.go.com' },
        { title: 'Stationery | Britannica', snippet: 'writing materials', url: 'https://www.britannica.com/topic/stationery', domain: 'britannica.com' },
    ];
    for (const r of junk) assert.equal(isAboutCompany(r, 'All Stationery | Smythson United Kingdom', 'smythson.com'), false, r.title);
});

check('results about the company are kept', () => {
    const name = 'All Stationery | Smythson United Kingdom';
    assert.equal(isAboutCompany({ title: 'Smythson opens Paris store', snippet: '', url: 'https://www.drapersonline.com/x', domain: 'drapersonline.com' }, name, 'smythson.com'), true);
    assert.equal(isAboutCompany({ title: 'Diaries', snippet: '', url: 'https://www.smythson.com/uk/diaries', domain: 'www.smythson.com' }, name, 'smythson.com'), true);
    assert.equal(isAboutCompany({ title: 'Gift guide', snippet: 'from smythson.com and others', url: 'https://example.com/g', domain: 'example.com' }, name, 'smythson.com'), true);
    // A company whose name does not match its domain is still found by name.
    assert.equal(isAboutCompany({ title: 'Bramble & Co raises £2m', snippet: '', url: 'https://news.example/b', domain: 'news.example' }, 'Bramble & Co', 'bramble-candles.co.uk'), true);
    // …but an unresolved page title is never matched on.
    assert.equal(isAboutCompany({ title: 'Best Diaries 2027 | Top Picks', snippet: '', url: 'https://x.example/', domain: 'x.example' }, 'Best Diaries 2027 | Top Picks', 'smythson.com'), false);
});

console.log('\n──── wiring ────');

check('discovery cleans every hit title, not just rewritten ones', () => {
    const src = read('netlify/functions/process-discovery-jobs.ts');
    assert.ok(src.includes("import { cleanCompanyName } from '../../src/lib/company-name'"));
    const fn = src.slice(src.indexOf('async function resolveIdentities('), src.indexOf('async function loadGuardrails('));
    assert.ok(fn.includes('cleanCompanyName(hit.title, hit.domain)'), 'ordinary hits must be cleaned');
    assert.ok(fn.includes('unsure.has(h)'), 'unsure ordinary hits must be looked up');
    assert.ok(fn.includes('fromHome?.confident'), 'an ordinary hit must only take a home-page title that names the domain');
    assert.ok(fn.includes('!known.has(h.domain)'), 'domains the campaign already has must not be looked up');
});

check('lead research filters every search result through isAboutCompany', () => {
    const src = read('src/lib/lead-intel.ts');
    assert.ok(src.includes('!isAboutCompany(r, companyName, domain)'));
    assert.ok(src.includes('signalQuery(companyName, domain, q.terms)'));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
