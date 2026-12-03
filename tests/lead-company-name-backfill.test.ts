// tests/lead-company-name-backfill.test.ts
// The second lead-name backfill: titles where no piece spells the domain.
//
// After the first backfill (PR #1030) ~672 prod leads were still named like
// "Term Dates | Felixstowe School and Sixth Form" (fxs.org.uk) or
// "Welcome to Abbeygate Sixth Form College | Bury St Edmunds" (abbeygatesfc.ac.uk): cleanCompanyName
// only trusts a segment that names the domain, so it left them alone. betterLeadName reads the domain
// as initials and then the company's own home page (the same fetchSiteIdentity discovery uses), and
// every rename says which rule made it.
//
// Run:  npx tsx tests/lead-company-name-backfill.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { betterLeadName, isDirectoryDomain, looksLikePageTitle, namesDomainByInitials } from '../src/lib/company-name';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

console.log('\n──── namesDomainByInitials ────');

check('a domain made of word-starts names the business', () => {
    assert.ok(namesDomainByInitials('Abbeygate Sixth Form College', 'abbeygatesfc.ac.uk'));
    assert.ok(namesDomainByInitials('Tonbridge Grammar School', 'tgs.kent.sch.uk'));
    assert.ok(namesDomainByInitials('The Orders of St John Care Trust', 'osjct.co.uk'));
    assert.ok(namesDomainByInitials('Kent Youth & Family Services', 'kyfs.org'));
});

check('a letter from the middle of a word is not proof', () => {
    assert.ok(!namesDomainByInitials('Felixstowe School and Sixth Form', 'fxs.org.uk'));
});

check('a single word, or a label left over, never matches', () => {
    assert.ok(!namesDomainByInitials('Smythson', 'smy.com'));
    assert.ok(!namesDomainByInitials('Tonbridge Grammar', 'tgs.kent.sch.uk'));
    assert.ok(!namesDomainByInitials('Term Dates', 'fxs.org.uk'));
});

console.log('\n──── betterLeadName ────');

check('Abbeygate: initials in the saved title, no home page needed', () => {
    assert.deepEqual(
        betterLeadName('Welcome to Abbeygate Sixth Form College | Bury St Edmunds', 'abbeygatesfc.ac.uk', null),
        { name: 'Abbeygate Sixth Form College', reason: 'title-initials' },
    );
});

check('Felixstowe: the segment the home page repeats is the name', () => {
    assert.deepEqual(
        betterLeadName('Term Dates | Felixstowe School and Sixth Form', 'fxs.org.uk',
            { siteName: '', pageTitle: 'Home | Felixstowe School and Sixth Form', title: 'Home | Felixstowe School and Sixth Form' }),
        { name: 'Felixstowe School and Sixth Form', reason: 'repeats-on-home-page' },
    );
});

check('Equalitas: a home page that names the domain wins', () => {
    assert.deepEqual(
        betterLeadName('Teacher Training Bedfordshire | Luton & Bedford', 'equalitas.co.uk',
            { siteName: 'Equalitas', pageTitle: 'Teacher Training | Equalitas', title: 'Equalitas' }),
        { name: 'Equalitas', reason: 'home-names-domain' },
    );
});

check('a home page segment the domain abbreviates', () => {
    assert.deepEqual(
        betterLeadName('Community Schools - Our Work', 'kentssn.org',
            { pageTitle: 'Kent School Services Network – Home', title: 'Kent School Services Network – Home' }),
        { name: 'Kent School Services Network', reason: 'home-initials' },
    );
});

check('og:site_name counts only when it agrees with the saved title', () => {
    assert.deepEqual(
        betterLeadName('Construction firm based in NYC | Vanguard Construction & Co', 'vanguardcon.com',
            { siteName: 'Vanguard Construction & Co.', pageTitle: 'Builders NYC', title: 'Vanguard Construction & Co.' }),
        { name: 'Vanguard Construction & Co.', reason: 'site-name' },
    );
    // "Careers - CHS": the title abbreviates the site's name (the domain does not spell it).
    assert.deepEqual(
        betterLeadName('Careers - CHS', 'chshome.org', { siteName: "Children's Home Society of California", pageTitle: 'Welcome', title: '' }),
        { name: "Children's Home Society of California", reason: 'site-name' },
    );
    // A hacked school site: og:site_name shares nothing with the lead's title.
    assert.equal(betterLeadName('Kent Academy: Home', 'kentacademycharlotte.com', { siteName: 'DEWA222 Slot', pageTitle: 'DEWA222 Slot', title: 'DEWA222 Slot' }), null);
});

check('a home page called "Home" or "Welcome" renames nothing', () => {
    assert.equal(betterLeadName('Joe Bloggs Ltd - Emergency Plumber Leeds', 'jbplumbing.co.uk', { siteName: '', pageTitle: 'Home', title: 'Home' }), null);
    assert.equal(betterLeadName('About Us | Welcome', 'xyz.com', { pageTitle: 'Welcome | Home', title: 'Welcome | Home' }), null);
});

check('a real name starting "Home" is not a page title and keeps its first word', () => {
    assert.ok(!looksLikePageTitle('Home Counties Plumbing'));
    assert.equal(betterLeadName('Home Counties Plumbing', 'hcplumbing.co.uk', { pageTitle: 'Home Counties Plumbing', title: 'Home Counties Plumbing' }), null);
    assert.equal(
        betterLeadName('Home Start Suffolk | Volunteering', 'hssuffolk.org.uk', { pageTitle: 'Home Start Suffolk | Families', title: '' })?.name,
        'Home Start Suffolk',
    );
});

check('a single shared word (a place, a page) is not a name', () => {
    assert.equal(betterLeadName('Services | Leeds', 'jbplumbing.co.uk', { pageTitle: 'Plumbers | Leeds', title: 'Plumbers | Leeds' }), null);
});

check('a title cut off with "..." is never the new name', () => {
    assert.equal(
        betterLeadName('Term Dates | Thomas Mills High School & Sixth ...', 'thomasmills.suffolk.sch.uk',
            { pageTitle: 'Home | Thomas Mills High School & Sixth ...', title: '' }),
        null,
    );
});

check('a trailing full stop goes, an abbreviation keeps its own', () => {
    assert.equal(betterLeadName("Welcome to Skinners' Kent Primary School.", 'skps.org.uk', null)?.name, "Skinners' Kent Primary School");
    assert.equal(
        betterLeadName('Law Firm | Lipsey & Clifford, P.C.', 'elclaw.com', { siteName: 'Lipsey & Clifford, P.C.', title: '' })?.name,
        'Lipsey & Clifford, P.C.',
    );
});

check('names cleanCompanyName already trusts are left to it', () => {
    assert.equal(betterLeadName('All Stationery | Smythson United Kingdom', 'smythson.com', { siteName: 'Smythson', title: 'Smythson' }), null);
});

check('directory domains are never renamed, whatever their home page says', () => {
    assert.equal(betterLeadName('Felixstowe School - Ofsted, Reviews | Locrating', 'locrating.com', { siteName: 'Locrating', title: 'Locrating' }), null);
    assert.equal(betterLeadName('Southgate School - 30 SOUTHGATE RD, Loudonville, NY', 'trulia.com', { siteName: 'Trulia', title: 'Trulia' }), null);
});

console.log('\n──── helpers ────');

check('isDirectoryDomain matches the site and its sub-addresses only', () => {
    assert.ok(isDirectoryDomain('locrating.com'));
    assert.ok(isDirectoryDomain('www.locrating.com'));
    assert.ok(isDirectoryDomain('reports.ofsted.gov.uk'));
    assert.ok(isDirectoryDomain('uk.linkedin.com'));
    assert.ok(!isDirectoryDomain('fxs.org.uk'));
    assert.ok(!isDirectoryDomain('notlocrating.com'));
});

check('looksLikePageTitle: several pieces, or "Welcome to"', () => {
    assert.ok(looksLikePageTitle('Term Dates | Felixstowe School and Sixth Form'));
    assert.ok(looksLikePageTitle('Welcome to Hillside Primary School'));
    assert.ok(!looksLikePageTitle('Hillside Primary School'));
});

console.log('\n──── the backfill script ────');

check('it writes only while the old title is still there, and never the cards a user renamed', () => {
    const src = read('scripts/backfill-lead-company-names.ts');
    assert.ok(src.includes('WHERE id = ${p.id} AND company_name = ${p.from}'), 'discovered_leads guarded by the old name');
    assert.ok(src.includes('CASE WHEN title = ${p.from}'), 'card title only while it equals the old title');
    assert.ok(src.includes("CASE WHEN data->>'leadName' = ${p.from}"), 'leadName only while it equals the old title');
});

check('it reads home pages with the same lookup discovery uses, and is a dry run by default', () => {
    const src = read('scripts/backfill-lead-company-names.ts');
    assert.ok(src.includes("import('../src/lib/discovery-search')") && src.includes('fetchSiteIdentity('));
    assert.ok(src.includes("const apply = args.includes('--apply')"));
    assert.ok(src.includes('reviewed.target !== host'), '--from refuses a file made against another database');
    assert.ok(src.includes("apply && !fromFile && urlVar !== 'NETLIFY_DATABASE_URL'"), 'prod --apply needs a reviewed --from file');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
