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
import { websiteFromDomain, ownSiteDomain, websiteAsTyped, mergeRefoundLead, SCORING_CARD_KEYS } from '../src/utils/lead-enrichment';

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
check('real numbers that look like placeholders or carry a dash ending are kept', () => {
    assert.strictEqual(cleanPhone('tel:01234567123'), '01234567123');            // Bedford, 01234
    assert.deepStrictEqual(extractPhones('<p>Tel: 01234 567123</p>'), ['01234 567123']);
    assert.deepStrictEqual(extractPhones('<a href="tel:+49 30 12345-0">Call</a>'), ['+49 30 12345-0']);
    assert.deepStrictEqual(extractPhones('<p>Tel: +49 30 12345-0</p>'), ['+49 30 12345-0']);
});
check('a labelled time or date is not a phone number', () => {
    assert.deepStrictEqual(extractPhones('<p>Call us 09.00 - 17.30</p>'), []);
    assert.deepStrictEqual(extractPhones('<p>Call 01.01.2024</p>'), []);
    assert.deepStrictEqual(extractPhones('<p>Call 2024-2025</p>'), []);
    // …and it no longer beats the real number further down the page.
    assert.deepStrictEqual(extractPhones('<p>Call us 09.00 - 17.30</p><p>Tel: 01603 123456</p>'), ['01603 123456']);
    assert.deepStrictEqual(extractPhones('<p>Phone: (555) 123-4567</p>'), ['(555) 123-4567']);
});
check('dotted European numbers and their labels are taken; times and dates still are not', () => {
    assert.deepStrictEqual(extractPhones('<p>Tél : 01.42.68.53.00</p>'), ['01.42.68.53.00']);
    assert.deepStrictEqual(extractPhones('<p>Téléphone: +33 1.23.45.67.89</p>'), ['+33 1.23.45.67.89']);
    assert.deepStrictEqual(extractPhones('<p>Tel: 01 42 68 53 00</p>'), ['01 42 68 53 00']);
    assert.deepStrictEqual(extractPhones('<p>Telefon: 030 1234567</p>'), ['030 1234567']);
    assert.deepStrictEqual(extractPhones('<p>Teléfono: 0912 345 678</p>'), ['0912 345 678']);
    assert.deepStrictEqual(extractPhones('<p>Tél : 09.00 - 17.30</p>'), []);
    assert.deepStrictEqual(extractPhones('<p>Tél : 01.01.2024</p>'), []);
    // Split opening hours and date ranges (review on #1004): never a phone number.
    assert.deepStrictEqual(extractPhones('<p>Call us 09.00-12.00 14.00-18.00</p>'), []);
    assert.deepStrictEqual(extractPhones('<p>Tél : 09.00-12.00 14.00-18.00</p>'), []);
    assert.deepStrictEqual(extractPhones('<p>Phone 01.01.2024 - 31.12.2024</p>'), []);
    // A word that merely contains "tel" is not a label.
    assert.deepStrictEqual(extractPhones('<p>Hotel 01234 567890</p>'), []);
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

check('Add lead keeps a typed Website whole, as Edit lead does', () => {
    assert.strictEqual(websiteAsTyped('facebook.com/acmebakery'), 'https://facebook.com/acmebakery');
    assert.strictEqual(websiteAsTyped('acme.com'), 'https://acme.com');
    assert.strictEqual(websiteAsTyped('https://acme.com/'), 'https://acme.com');
    assert.strictEqual(websiteAsTyped('http://acme.com/shop'), 'http://acme.com/shop');
    assert.strictEqual(websiteAsTyped('javascript:alert(1)'), null);
    assert.strictEqual(websiteAsTyped('not a site'), null);
    const lg = read('netlify/functions/lead-generation.ts');
    assert.ok(lg.includes('websiteAsTyped(str(lead.website, 300))'), 'score_lead must keep the typed Website whole');
});

console.log('Never overwrite what is already on the lead');
const enrichment = read('src/utils/lead-enrichment.ts');
const hub = read('src/components/assistant-data-hub.js');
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
    const start = hub.indexOf('const EDIT_LEAD_FIELDS = [');
    assert.ok(start >= 0, 'EDIT_LEAD_FIELDS not found');
    const block = hub.slice(start, hub.indexOf('];', start));
    assert.ok(block.includes(`key: 'phone'`) && block.includes(`key: 'website'`));
});

console.log('The lead panel');
check('the Contact section still shows the email address and its inbox notices', () => {
    const start = hub.indexOf('// 4c. Contact');
    const end = hub.indexOf("leadSection('contact'", start);
    assert.ok(start >= 0 && end > start, 'Contact section not found');
    const body = hub.slice(start, end);
    assert.ok(body.includes("contact.insertAdjacentHTML('beforeend', email"), 'the email address is no longer drawn in the Contact body');
    assert.ok(body.includes('one person’s work address'), 'the personal-inbox notice is gone');
    assert.ok(body.includes('A general company inbox'), 'the role-inbox line is gone');
    assert.ok(body.includes('No email address — we checked their website'), 'the no-address sentence is gone');
    assert.ok(body.indexOf("insertAdjacentHTML('beforeend', email") < body.indexOf("label('Phone')"), 'email must come before Phone/Website');
});

// The Edit lead helpers, run for real: pulled out of the IIFE by name.
function grab(name: string): string {
    const i = hub.indexOf(`function ${name}(`);
    let depth = 0;
    for (let k = hub.indexOf('{', i); k < hub.length; k++) {
        if (hub[k] === '{') depth++;
        if (hub[k] === '}' && --depth === 0) return hub.slice(i, k + 1);
    }
    throw new Error(`${name} not found`);
}
// eslint-disable-next-line no-new-func
const helpers = new Function(`${grab('websiteOf')}${grab('typedWebsite')}${grab('stampPhoneWebsite')}return { websiteOf, stampPhoneWebsite };`)() as {
    websiteOf: (r: { data: Record<string, unknown> }) => string | null;
    stampPhoneWebsite: (prev: Record<string, unknown>, next: Record<string, unknown>) => void;
};
check('a typed website gets https://, a changed phone becomes the user\'s', () => {
    const next: Record<string, unknown> = { website: 'acme.com', phone: '0800 123 4567' };
    helpers.stampPhoneWebsite({ phone: '01603 123456', phoneSource: 'website', phoneFoundOn: 'https://acme.com/contact' }, next);
    assert.deepStrictEqual(next, { website: 'https://acme.com', phone: '0800 123 4567', phoneSource: 'manual' });
});
check('emptying Website or Phone sticks: marked, and no domain fallback', () => {
    const next: Record<string, unknown> = { domain: 'acme.com' };
    helpers.stampPhoneWebsite({ domain: 'acme.com', website: 'https://acme.com', phone: '01603 123456', phoneSource: 'website' }, next);
    assert.strictEqual(next.websiteCleared, true);
    assert.strictEqual(next.phoneCleared, true);
    assert.strictEqual(helpers.websiteOf({ data: next }), null);
    assert.ok(enrichment.includes(`->> 'phoneCleared' IS NULL`) && enrichment.includes(`->> 'websiteCleared' IS NULL`), 'a search must not refill a cleared box');
});
check('Edit lead checks a typed Website the way Add lead does', () => {
    const typedWebsite = new Function(`${grab('typedWebsite')}return typedWebsite;`)() as (r: string) => string | null;
    for (const raw of ['facebook.com/acmebakery', 'acme.com', 'https://acme.com/', 'http://acme.com/shop', 'acme', 'acme .com', 'javascript:alert(1)']) {
        assert.strictEqual(typedWebsite(raw), websiteAsTyped(raw), `the two forms disagree on "${raw}"`);
    }
    assert.strictEqual(typedWebsite('acme'), null);
    assert.strictEqual(typedWebsite('acme .com'), null);
    const submit = hub.slice(hub.indexOf('function openEditLeadModal('));
    assert.ok(submit.includes('if (nextData.website && !typedWebsite(nextData.website))'), 'Edit lead must refuse a Website that is not a web address');
});
check('Add lead refuses a Website that is not a web address, as Edit lead does', () => {
    const start = hub.indexOf('function openAddLeadModal(');
    const body = hub.slice(start, hub.indexOf('function ', start + 30));
    assert.ok(body.includes('if (lead.website && !typedWebsite(lead.website))'), 'Add lead must refuse an invalid Website before scoring');
});
check('the background search honours a removed or corrected Website', () => {
    const w = read('netlify/functions/process-discovery-jobs.ts');
    assert.strictEqual((w.match(/\(ar\.data ->> 'websiteCleared'\) IS NOT NULL AND COALESCE\(ar\.data ->> 'website', ''\) = '' AS website_removed/g) || []).length, 2,
        'both worker queries (contact search, research) must read website_removed');
    assert.ok(w.includes('r: lead.website_removed ? NOTHING_READ : await runContactWaterfall({'), 'the contact search must not read a removed Website');
    assert.ok(w.includes('if (!overBudget && !lead.website_removed) {'), 'the research pass must not read a removed Website');
    assert.strictEqual((w.match(/siteToRead\(lead\.website, lead\.domain/g) || []).length, 2, 'both steps must read a corrected Website');
});
check('a company found again keeps the lead\'s details: merged, not replaced (promoteOne wiring)', () => {
    const w = read('netlify/functions/process-discovery-jobs.ts');
    const start = w.indexOf('async function promoteOne(');
    const fn = w.slice(start, w.indexOf('\n}\n', start));
    const upd = fn.slice(fn.indexOf('if (existing) {'), fn.indexOf('} else {'));
    assert.ok(upd.includes('const next = mergeRefoundLead(current, data as Record<string, unknown>, sameCompany);'), 'the update must go through mergeRefoundLead');
    // Written only if the lead is unchanged since it was read; a changed lead is re-read and merged again.
    assert.ok(upd.includes('${assistantRecords.data} IS NOT DISTINCT FROM ${JSON.stringify(existing.data ?? null)}::jsonb'), 'the write must be conditional on the data read');
    assert.ok(upd.includes('if (written.length > 0) break;') && upd.includes('existing.data = fresh.data;'), 'a lost race must re-read and retry');
    assert.ok(upd.includes('const sameCompany = !oldSite || !newSite || oldSite === newSite;'));
    assert.ok(!/\.set\(\{ status: lead\.rating, data, /.test(upd), 'the update must not replace data wholesale');
});

console.log('A company found by two searches (mergeRefoundLead)');
const firstSearch = {
    type: 'lead_scoring_card', leadName: 'Acme', score: 0, rating: 'cold', reasons: ['could not be scored'],
    suggestedNextStep: 'Run the search again', outreachDraft: null, excludedBy: null, doNotContact: false,
    doNotContactReason: null, scoringFailed: true, outsideArea: 'Ohio, United States', prospectType: 'aggregator',
    domain: 'acme.com', website: 'https://acme.com',
};
const userTouched = {
    ...firstSearch,
    contactName: 'Jane Doe', contactEmail: 'jane@acme.com', emailSource: 'manual', phone: '0800 123 4567',
    phoneSource: 'manual', notes: 'Met at the fair', intel: { gatheredAt: '2026-11-01' },
    outreachDraft: { to: 'jane@acme.com', subject: 'Hello', body: 'Edited by me' },
};
const secondSearch = {
    type: 'lead_scoring_card', leadName: 'Acme', score: 82, rating: 'hot', reasons: ['great fit'],
    suggestedNextStep: 'Email them', outreachDraft: { to: null, subject: 'New', body: 'Model draft' },
    excludedBy: null, doNotContact: false, doNotContactReason: null, prospectType: 'target_business',
    domain: 'acme.com', website: 'https://acme.com',
};
check('a lead filed unscored and then scored loses "not scored" and the old area/type', () => {
    const out = mergeRefoundLead(firstSearch, secondSearch, true);
    assert.strictEqual(out.scoringFailed, undefined, 'scoringFailed must not survive a real score');
    assert.strictEqual(out.outsideArea, undefined, 'a stale outsideArea must not survive');
    assert.strictEqual(out.prospectType, 'target_business');
    assert.strictEqual(out.score, 82);
    assert.strictEqual(out.rating, 'hot');
    assert.deepStrictEqual(out.reasons, ['great fit']);
});
check('what the user entered survives, and their edited draft is kept', () => {
    const out = mergeRefoundLead(userTouched, secondSearch, true);
    for (const k of ['contactName', 'contactEmail', 'emailSource', 'phone', 'phoneSource', 'notes', 'intel']) {
        assert.deepStrictEqual(out[k], (userTouched as Record<string, unknown>)[k], `${k} was lost`);
    }
    assert.deepStrictEqual(out.outreachDraft, userTouched.outreachDraft);
});
check('a new do-not-contact verdict drops the old draft', () => {
    const out = mergeRefoundLead(userTouched, { ...secondSearch, doNotContact: true, doNotContactReason: 'asked', outreachDraft: null }, true);
    assert.strictEqual(out.outreachDraft, null);
    assert.strictEqual(out.doNotContact, true);
});
check('a removed Website does not come back; a corrected one is kept', () => {
    const removed = mergeRefoundLead({ ...firstSearch, website: undefined, websiteCleared: true }, secondSearch, true);
    assert.strictEqual(removed.website, undefined);
    assert.strictEqual(removed.websiteCleared, true);
    const corrected = mergeRefoundLead({ ...firstSearch, website: 'https://acme-shop.com' }, secondSearch, true);
    assert.strictEqual(corrected.website, 'https://acme-shop.com');
});
check('a different company with the same name replaces the lead', () => {
    const other = { ...secondSearch, domain: 'acme.co.uk', website: 'https://acme.co.uk' };
    const out = mergeRefoundLead(userTouched, other, false);
    assert.deepStrictEqual(out, other);
});
check('every optional scoring-card field is in the cleared list', () => {
    const scoring = read('src/lib/discovery-scoring.ts');
    const body = scoring.slice(scoring.indexOf('export interface LeadScoringCard {'), scoring.indexOf('\n}\n', scoring.indexOf('export interface LeadScoringCard {')));
    const keys = [...body.matchAll(/^    ([a-zA-Z]+)\??:/gm)].map((m) => m[1]);
    assert.ok(keys.length >= 10, 'could not read LeadScoringCard');
    for (const k of keys) assert.ok((SCORING_CARD_KEYS as readonly string[]).includes(k), `SCORING_CARD_KEYS misses ${k}`);
});

check('older leads get their found domain, so the panel can show a website', () => {
    const api = read('netlify/functions/assistant-records.ts');
    assert.ok(api.includes('return { ...r, data: { ...d, domain: dom } };'), 'the records API must fill data.domain from the discovery row');
    assert.ok(api.includes('eq(discoveredLeads.organisationId, orgId), inArray(discoveredLeads.assistantRecordId, ids)'), 'the lookup must be org-scoped');
    const w = read('netlify/functions/process-discovery-jobs.ts');
    assert.ok(w.includes('const withDomain = lead.domain && !cardObj.domain ? { ...cardObj, domain: lead.domain } : cardObj;'), 'new leads must store their domain');
    assert.ok(w.includes('eq(discoveredLeads.assistantRecordId, existing.id),'), 'the same-company check must read an older lead\'s discovery row');
    const chat = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(chat.includes('SELECT dl.domain FROM discovered_leads dl'), 'chat must fall back to the discovery row\'s domain');
    // All three read the NEWEST discovery row, never whichever comes first.
    assert.ok(api.includes('.orderBy(desc(discoveredLeads.id));') && api.includes('if (!domainOf.has(f.assistantRecordId))'), 'records API must keep the newest row per lead');
    assert.ok(chat.includes('ORDER BY dl.id DESC LIMIT 1'), 'chat must take the newest row');
    assert.ok(w.includes('.orderBy(sql`${discoveredLeads.id} DESC`)'), 'the same-company check must take the newest earlier row');
});
check('a removed Website is not described as "we checked their website"', () => {
    const start = hub.indexOf('// 4c. Contact');
    const body = hub.slice(start, hub.indexOf("leadSection('contact'", start));
    assert.ok(body.includes("const siteRemoved = !!d.websiteCleared"));
    assert.ok(body.includes('you removed this lead’s website, so there was no site to check'));
    assert.ok(body.includes("siteRemoved ? 'Not known — no website to check'"));
});
check('the nightly research sweep follows the Website rule', () => {
    const sw = read('netlify/functions/lead-enrichment-sweep.ts');
    assert.ok(sw.includes("NOT (${assistantRecords.data} ->> 'websiteCleared' IS NOT NULL AND COALESCE(${assistantRecords.data} ->> 'website', '') = '')"), 'the sweep must skip a removed Website');
    assert.ok(sw.includes('domain: ownSiteDomain(websiteOf(c.data)) || c.domain,'), 'the sweep must read a corrected Website');
});
check('an old lead whose website is only its domain can have it removed', () => {
    const next: Record<string, unknown> = { domain: 'old.com' };
    helpers.stampPhoneWebsite({ domain: 'old.com' }, next);
    assert.strictEqual(next.websiteCleared, true);
    assert.strictEqual(helpers.websiteOf({ data: next }), null);
});
check('a website stored the old way (lead.website) is shown, after Website and before the domain', () => {
    assert.strictEqual(helpers.websiteOf({ data: { lead: { website: 'acme.co.uk' } } }), 'https://acme.co.uk');
    assert.strictEqual(helpers.websiteOf({ data: { lead: { website: 'acme.co.uk' }, domain: 'other.com' } }), 'https://acme.co.uk');
    assert.strictEqual(helpers.websiteOf({ data: { website: 'https://new.com', lead: { website: 'old.com' } } }), 'https://new.com');
    assert.strictEqual(helpers.websiteOf({ data: { websiteCleared: true, lead: { website: 'old.com' } } }), null);
    // An unreadable stored Website does not hide a good one behind it.
    assert.strictEqual(helpers.websiteOf({ data: { website: 'acme', domain: 'acme.com' } }), 'https://acme.com');
    const chat = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(chat.includes("#>> '{lead,website}'"), 'chat must see lead.website too');
});
check('emptying an unreadable stored Website removes the junk, not the domain behind it', () => {
    const next: Record<string, unknown> = { domain: 'acme.com' };
    helpers.stampPhoneWebsite({ website: 'acme', domain: 'acme.com' }, next);
    assert.strictEqual(next.websiteCleared, undefined, 'junk removal must not mark the website removed');
    assert.strictEqual(helpers.websiteOf({ data: next }), 'https://acme.com');
});
check('chat skips a stored website that is not a web address', () => {
    const chat = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(chat.includes("->> 'website' LIKE '%.%'") && chat.includes("#>> '{lead,website}' LIKE '%.%'"));
});
check('an unreadable stored Website is shown in Edit lead, not silently dropped on save', () => {
    const modal = hub.slice(hub.indexOf('function openEditLeadModal('));
    assert.ok(modal.includes("const siteBox = storedSite && !typedWebsite(storedSite) ? storedSite : (websiteOf(record) ?? '');"));
    assert.ok(modal.includes("f.key === 'website' ? siteBox"));
});
check('an old lead with only a domain still shows a website; unsafe links never do', () => {
    assert.strictEqual(helpers.websiteOf({ data: { domain: 'old.com' } }), 'https://old.com');
    assert.strictEqual(helpers.websiteOf({ data: { website: 'javascript:alert(1)' } }), null);
});

check('the call link drops a printed (0), and a phone with no real number is plain text', () => {
    assert.ok(hub.includes(".replace(/\\(0\\)/g, '').replace(/[^\\d+]/g, '')"), 'tel: link must strip (0) before the other characters');
    assert.ok(hub.includes("const dialable = dialDigits.replace(/\\D/g, '').length >= 7 ? dialDigits : '';"), 'a phone under 7 digits must not get a tel: link');
    assert.ok(hub.includes('${dialable ? `<a href="tel:${esc(dialable)}"'), 'the tel: link must be drawn only when dialable');
});
check('Research and Look again read a corrected Website before the found domain', () => {
    const lg = read('netlify/functions/lead-generation.ts');
    assert.ok(lg.includes('ownSiteDomain(recordSite) || lead?.domain'), 'Look again must prefer the lead\'s Website');
    assert.ok(lg.includes('ownSiteDomain(site) || link?.domain'), 'Research must prefer the lead\'s Website');
});
check('a Website the user removed stops Research and Look again reading the found domain', () => {
    const lg = read('netlify/functions/lead-generation.ts');
    assert.ok(lg.includes("const websiteRemoved = !!data.websiteCleared && !str(data.website as string, 300);"), 'Look again must honour a removed Website');
    assert.ok(lg.includes("const websiteRemoved = !!recData.websiteCleared && !str(recData.website as string, 300);"), 'Research must honour a removed Website');
    assert.ok(lg.includes('websiteRemoved ? null : (ownSiteDomain(recordSite)') && lg.includes('websiteRemoved ? null : (ownSiteDomain(site)'));
});
check('a Website that is a social or directory page is not the site Research reads', () => {
    assert.strictEqual(ownSiteDomain('https://www.acmebakery.co.uk/'), 'acmebakery.co.uk');
    assert.strictEqual(ownSiteDomain('facebook.com/acmebakery'), null);
    assert.strictEqual(ownSiteDomain('https://m.facebook.com/acmebakery'), null);
    assert.strictEqual(ownSiteDomain('instagram.com/acme'), null);
    assert.strictEqual(ownSiteDomain('linktr.ee/acme'), null);
    assert.strictEqual(ownSiteDomain('acme.business.site'), null);
    assert.strictEqual(ownSiteDomain(''), null);
});

console.log(`\n${passed}/${total} passed`);
if (passed !== total) process.exit(1);
