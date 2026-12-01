// tests/lead-phone-website.test.ts
// The Lead Generator's Phone and Website fields: what the website reader takes as the company's
// phone number (only what the page states — never a bare run of digits), how a domain becomes a
// website link, and that a search never overwrites a number or website already on the lead.
//
// Run:  npx tsx tests/lead-phone-website.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanPhone, extractPhones } from '../src/lib/discovery-enrich';
import { websiteFromDomain } from '../src/utils/lead-enrichment';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}\n    ${(e as Error).message}`); }
}
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

console.log('Phone numbers');
check('a tel: link is taken, tidied', () => {
    assert.deepStrictEqual(extractPhones('<a href="tel:+44%201603%20123456">Call</a>'), ['+44 1603 123456']);
});
check('schema.org telephone is taken', () => {
    const html = '<script type="application/ld+json">{"@type":"LocalBusiness","telephone":"01603 123456"}</script>';
    assert.deepStrictEqual(extractPhones(html), ['01603 123456']);
});
check('labelled text is taken', () => {
    assert.deepStrictEqual(extractPhones('<footer><p>Tel: 01603 123 456</p></footer>'), ['01603 123 456']);
    assert.deepStrictEqual(extractPhones('<p>Call us on 0800 123 4567 today</p>'), ['0800 123 4567']);
});
check('a labelled number never runs on into the next element', () => {
    assert.deepStrictEqual(extractPhones('<p>Tel: 01603 123456</p><p>2024 Acme Ltd</p>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Call us on 01603 123456</p><span>9</span>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Phone: 01603 123456</p><p>01603 654321</p>'), ['01603 123456']);
});
check('opening hours after the number are not part of it', () => {
    assert.deepStrictEqual(extractPhones('<p>Call us on 01603 123456 (9am-5pm)</p>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Tel: 01603 123456 - 9am to 5pm</p>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Tel: 01603 123456 9am to 5pm</p>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Tel: +44 (0)1603 123456</p>'), ['+44 (0)1603 123456']);
});
check('a bare run of digits is NOT taken', () => {
    assert.deepStrictEqual(extractPhones('<p>Company number 01234567. Order 445566778.</p>'), []);
});
check('the same number in two forms is returned once, tel: link first', () => {
    const html = '<a href="tel:+441603123456">01603 123456</a><p>Phone: 01603 123456</p>';
    assert.deepStrictEqual(extractPhones(html), ['+441603123456']);
});
check('placeholders and fragments are refused', () => {
    assert.strictEqual(cleanPhone('tel:0000000000'), null);
    assert.strictEqual(cleanPhone('tel:1234567890'), null);
    assert.strictEqual(cleanPhone('tel:123'), null);
    assert.strictEqual(cleanPhone('tel:javascript:alert(1)'), null);
});

console.log('Website');
check('a domain becomes an https link', () => {
    assert.strictEqual(websiteFromDomain('acme.co.uk'), 'https://acme.co.uk');
    assert.strictEqual(websiteFromDomain('https://www.Acme.com/about'), 'https://www.acme.com');
    assert.strictEqual(websiteFromDomain(''), null);
    assert.strictEqual(websiteFromDomain('not a domain'), null);
});

console.log('Never overwrite what is already on the lead');
const enrichment = read('src/utils/lead-enrichment.ts');
check('phone and website merge only while the record has none', () => {
    assert.ok(enrichment.includes(`COALESCE(\${assistantRecords.data} ->> 'phone', '') = ''`), 'phone must be fill-only');
    assert.ok(enrichment.includes(`COALESCE(\${assistantRecords.data} ->> 'website', '') = ''`), 'website must be fill-only');
});
check('erasure clears the phone keys', () => {
    const erasure = read('src/utils/prospect-erasure.ts');
    for (const k of ['phone', 'phoneSource', 'phoneFoundOn']) assert.ok(erasure.includes(`'${k}',`), `erasure misses ${k}`);
    assert.ok(erasure.includes(`- 'phone'`), 'erasure must strip signals.phone');
});
check('Edit lead offers Phone and Website', () => {
    const hub = read('src/components/assistant-data-hub.js');
    const start = hub.indexOf('const EDIT_LEAD_FIELDS = [');
    assert.ok(start >= 0, 'EDIT_LEAD_FIELDS not found');
    const block = hub.slice(start, hub.indexOf('];', start));
    assert.ok(block.includes(`key: 'phone'`) && block.includes(`key: 'website'`));
});

console.log(`\n${passed}/${total} passed`);
if (passed !== total) process.exit(1);
