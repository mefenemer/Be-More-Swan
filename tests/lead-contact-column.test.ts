// tests/lead-contact-column.test.ts
// The Leads tab's "Contact" column — can this lead actually be reached?
//
// Outreach is email-only (`send_outreach` bails with reason 'no_recipient' without an address), and
// tier-1 enrichment hits roughly 3 in 10 UK SMB sites, so "no way to contact this one" is the
// MAJORITY state of the Leads table rather than an edge case. Until this column existed an
// unreachable lead was pixel-identical to a sendable one.
//
// ⚠️ THE TWO INVARIANTS WORTH DEFENDING, both of them couplings to the discovery worker:
//
//   1. `recordEnrichment()` must mirror `enrichAttemptedAt` onto the assistant_record on a MISS,
//      not only on a hit. That single key is what separates "None found" (we read the site; it
//      publishes nothing — go find an address by hand) from "Checking…" (nobody has looked yet).
//      It used to return early on a miss, and the column could not tell the two apart.
//
//   2. `enrichBatch()` must keep scraping `rating IN ('hot','warm')` only, because that is what
//      "Not checked" asserts about a cold lead. Widen or narrow that SQL and the column starts
//      claiming nobody looked at leads that were looked at, or vice versa.
//
// Both are quiet lies on a screen whose entire job is to say what can be acted on, and neither
// shows up as an error. This file fails when they drift.
//
// No database, no DOM: the component is a browser IIFE with no exports, so its logic is read as
// source and re-evaluated here, in the same style as the reject-strip checks.
// Run:  npx tsx tests/lead-contact-column.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { landmark } from './landmark';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const HUB = read('src/components/assistant-data-hub.js');
const REGISTRY = read('src/components/assistant-dashboard-registry.js');
const WORKER = read('netlify/functions/process-discovery-jobs.ts');
// `recordEnrichment` moved out of the worker into src/utils/lead-enrichment.ts when the Deleted
// section's "Send back for enrichment" gained the ability to enrich one lead outside any discovery
// job. Copying it would have made a second writer of enrichAttemptedAt / contactEmail / emailKind
// across two tables that must agree — so it is shared, and the two checks below follow it there.
// The behaviour they guard is unchanged; only its address is.
const ENRICH = read('src/utils/lead-enrichment.ts');

/** Lift `contactState` + `contactEmailOf` out of the IIFE and run them for real. */
function loadContactState(): (r: Record<string, unknown>) => string {
    const emailFn = HUB.slice(landmark(HUB, 'function contactEmailOf'), landmark(HUB, '/**', landmark(HUB, 'function contactEmailOf')));
    const start = HUB.indexOf('function contactState');
    assert.ok(start !== -1, 'contactState() is gone — the column no longer derives its state');
    const stateFn = HUB.slice(start, landmark(HUB, '\n  }', start) + 4);
    // contactState asks isMarkedShared whether the user said this address is a shared inbox.
    const sharedStart = landmark(HUB, 'function isMarkedShared');
    const sharedFn = HUB.slice(sharedStart, landmark(HUB, '\n  }', sharedStart) + 4);
    // eslint-disable-next-line no-new-func
    return new Function(`${emailFn}\n${sharedFn}\n${stateFn}\nreturn contactState;`)() as (r: Record<string, unknown>) => string;
}

const contactState = loadContactState();
const lead = (status: string, data: Record<string, unknown> = {}) => ({ status, data });

console.log('\n──── the five states ────');

check('a scraped generic inbox is sendable', () => {
    assert.strictEqual(contactState(lead('hot', { contactEmail: 'hello@acme.co.uk', emailKind: 'role' })), 'role');
});

check('a named individual is flagged apart from a role inbox', () => {
    // Not cosmetic: send_outreach puts a personal address behind an extra confirm, so the list has
    // to warn before the reviewer commits, not after.
    assert.strictEqual(contactState(lead('hot', { contactEmail: 'jo@acme.co.uk', emailKind: 'personal' })), 'personal');
});

check('an address the user marked as a shared inbox reads as a role inbox', () => {
    assert.strictEqual(contactState(lead('cold', { contactEmail: 'jo@acme.co.uk', emailKind: 'personal', emailMarkedShared: 'jo@acme.co.uk' })), 'role');
    // …but only for the address they marked.
    assert.strictEqual(contactState(lead('cold', { contactEmail: 'sam@acme.co.uk', emailKind: 'personal', emailMarkedShared: 'jo@acme.co.uk' })), 'personal');
});

check('an unknown emailKind degrades to role, never to personal', () => {
    // A missing kind must not manufacture a warning. Manual and CSV leads carry no emailKind.
    assert.strictEqual(contactState(lead('warm', { contactEmail: 'hello@acme.co.uk' })), 'role');
});

check('an attempt that found nothing reads "we looked and found nothing"', () => {
    const stamped = { enrichAttemptedAt: '2026-08-06T10:00:00.000Z' };
    assert.strictEqual(contactState(lead('warm', stamped)), 'none');
    assert.strictEqual(contactState(lead('hot', { ...stamped, contactEmail: '   ' })), 'none');
    // The stamp beats the rating: a cold lead that WAS somehow attempted still reports the truth.
    assert.strictEqual(contactState(lead('cold', stamped)), 'none');
});

check('a hot/warm lead with no attempt stamp is queued only while a job is LIVE', () => {
    // Phase 2 item 11. This used to assert 'checking' unconditionally, which is what the column
    // did — and it was the accepted lie documented above contactState(): a run that finished or
    // died left every unreached lead claiming to be in progress, permanently. `enrichBatch()` only
    // runs inside a live job, so the claim needs a live job behind it.
    const live = { enrichmentInFlight: true };
    assert.strictEqual(contactState({ ...lead('warm'), ...live }), 'checking');
    assert.strictEqual(contactState({ ...lead('hot'), ...live }), 'checking');

    assert.strictEqual(contactState(lead('warm')), 'missed');
    assert.strictEqual(contactState(lead('hot')), 'missed');
    assert.strictEqual(contactState({ ...lead('hot'), enrichmentInFlight: false }), 'missed');
});

check('a lead no address can help reads "nobody looked, and nobody will"', () => {
    // ⚠️ §5, 2026-08-25: this used to be keyed on a COLD rating. Rating is no longer part of the
    // rule — the user decides who is worth contacting. What is left is only what no address can
    // turn into a customer: a directory, an article, a supplier.
    assert.strictEqual(contactState(lead('cold', { prospectType: 'aggregator' })), 'unchecked');
    assert.strictEqual(contactState(lead('hot', { prospectType: 'content_page' })), 'unchecked');
});

check('a cold company IS looked up — the §5 change', () => {
    // The defect this closes: 89 leads the scorer had itself classified `target_business` were
    // stranded on a cold rating and never offered a lookup.
    assert.strictEqual(contactState(lead('cold', { prospectType: 'target_business' })), 'missed');
    // And an unclassified lead is read too — it might be a company. Free, unlike a paid lookup.
    assert.strictEqual(contactState(lead('cold')), 'missed');
});

check('a cold lead that somehow HAS an address still reports the address', () => {
    // CSV imports and manual entry bypass enrichment entirely, so a cold lead can carry one.
    // Reporting "Not checked" over a real address would send the user hunting for what they have.
    assert.strictEqual(contactState(lead('cold', { contactEmail: 'hello@acme.co.uk', emailKind: 'role' })), 'role');
});

console.log('\n──── the derivation still matches the pipeline ────');

check('enrichment selects on the shared eligibility rule, which is what "Not checked" asserts', () => {
    // ⚠️ CHANGED 2026-08-25. This used to pin the literal `rating IN ('hot','warm')` inside
    // enrichBatch, which was one of the FOUR hand-typed copies of that rule. The gate now also
    // admits any lead the scorer classified `target_business`, and the rule has exactly one
    // definition — so what this defends is the single definition, not the string.
    const start = WORKER.indexOf('async function enrichBatch');
    assert.ok(start !== -1, 'enrichBatch() is gone — re-derive what "Not checked" can claim');
    const fn = WORKER.slice(start, landmark(WORKER, '\n}', start));
    assert.ok(/ENRICH_ELIGIBLE_SQL/.test(fn),
        'enrichBatch no longer selects on ENRICH_ELIGIBLE_SQL. contactState() infers "Not checked" from '
        + 'that same rule, so the column now lies about which leads were attempted — update both together.');
    assert.ok(!/rating IN \('hot','warm'\)/.test(fn),
        'a hand-typed hot/warm filter is back inside enrichBatch — it must come from the shared rule');
});

check('the attempt stamp is mirrored onto the record on a MISS, not just a hit', () => {
    // This is what makes "None found" mean "we looked". recordEnrichment used to return early on a
    // miss (`if (!hit || !assistantRecordId) return`), so the stamp never reached the table the
    // Leads tab reads and the column could not tell a miss from a pending attempt.
    const start = ENRICH.indexOf('export async function recordEnrichment');
    assert.ok(start !== -1, 'recordEnrichment() is gone');
    const fn = ENRICH.slice(start, landmark(ENRICH, '\n}', start));
    const guard = fn.slice(landmark(fn, 'if (!'), landmark(fn, 'assistantRecords)', landmark(fn, 'if (!')));
    assert.ok(!/!hit\s*\|\|/.test(guard),
        'the assistant_records mirror is hit-only again — every miss stops reaching the Leads tab, '
        + 'and the Contact column silently reverts to calling misses "Checking…"');
    assert.ok(/\.\.\.stamp/.test(fn),
        'the mirror must spread `stamp`, which carries enrichAttemptedAt on both paths');
});

check('the revenue ledger stays hit-only, unlike the mirror', () => {
    // Different jobs: the mirror is UI state, the ledger measures our scraper's hit RATE. Counting
    // misses there would report every attempt as a success.
    const start = landmark(ENRICH, 'export async function recordEnrichment');
    const fn = ENRICH.slice(start, landmark(ENRICH, '\n}', start));
    assert.ok(/if \(hit && ledger\)/.test(fn),
        'lead_enriched must only be emitted on a hit');
});

check('a backfill exists for records enriched before the mirror changed', () => {
    // Without it, every already-missed lead reads "Checking…" forever.
    const sql = read('db/backfill-enrich-attempted.sql');
    assert.ok(/enrichAttemptedAt/.test(sql) && /discovered_leads/.test(sql),
        'the backfill must read the stamp discovered_leads already had');
    assert.ok(/IS NULL/.test(sql), 'the backfill must skip rows that already carry the key (idempotent)');
});

check('contactState mirrors the eligibility rule — prospect type, not rating', () => {
    // ⚠️ CHANGED TWICE in three days, so the history matters. It was "cold means nobody looked";
    // then (§4.2 gate) "hot/warm OR target_business"; now (§5) prospect type ALONE. Each step
    // widened who gets read, and the thing worth defending is that the column states the SAME rule
    // the pipeline runs. tests/lead-contact-aggregate.test.ts runs this function against
    // isEnrichEligible() over the full cross-product; this check keeps the source honest.
    const src = HUB.slice(landmark(HUB, 'function contactState'), landmark(HUB, 'function cellValue'));
    const code = src.replace(/\/\/.*$/gm, '');
    assert.ok(!/status === 'hot'|status === 'warm'|status === 'cold'/.test(code),
        'a RATING is back in the Contact column — that is the defect that stranded 89 cold companies');
    assert.ok(/prospectType/.test(code), 'the prospect-type rule is missing from the column');
    for (const junk of ['aggregator', 'media', 'content_page', 'platform', 'supplier_to_target']) {
        assert.ok(code.includes(`'${junk}'`), `${junk} is no longer refused by the column`);
    }
    // ⚠️ The `unscored` branch belongs in the RATING column, not this one — §5 reads those leads
    // like any other possible company, so a "no lookup" chip here would be a lie.
    assert.ok(!/scoringFailed/.test(code),
        'scoringFailed is back in the Contact column — an unscored lead IS looked up under §5');
});

check('an unscored lead says so in the RATING column', () => {
    // Its status is NULL (the worker writes NULL rather than 'cold' for a card nothing judged), and
    // cellValue would render an em-dash — indistinguishable from a rating that had not loaded.
    assert.ok(/scoringFailed === true/.test(HUB), 'the Rating column no longer detects an unscored lead');
    assert.ok(/'Not scored'/.test(HUB), 'the "Not scored" label is gone');
    assert.ok(/NOT a cold lead/.test(HUB), 'the tooltip no longer denies the cold verdict outright');
});

console.log('\n──── the column is wired and states are total ────');

check('the lead hub lists the column, and its key is the synthetic one', () => {
    const hub = REGISTRY.slice(landmark(REGISTRY, 'hubTab: {', landmark(REGISTRY, 'lead_qualifier:')));
    assert.ok(/\{ key: 'contact', label: 'Contact' \}/.test(hub),
        'the Leads hub no longer lists the Contact column');
    // Synthetic: there is no `contact` field on a record, so cellValue MUST special-case it or the
    // dot-path fallback silently renders an em-dash for every row.
    assert.ok(/if \(key === 'contact'\)/.test(HUB),
        'cellValue no longer resolves the synthetic `contact` key — every row would read "—"');
});

check('every state contactState can return has a chip', () => {
    const map = HUB.slice(landmark(HUB, 'const CONTACT_CHIP'), landmark(HUB, '};', landmark(HUB, 'const CONTACT_CHIP')));
    const declared = [...map.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]).sort();
    // 'missed' joined the set for Phase 2 item 11: hot/warm, never looked up, and no live job to
    // look it up — previously rendered as "Checking…" forever.
    //
    // ⚠️ 'unscored' was added here for §4.2 and REMOVED by §5 one commit later. Under §4.2 an
    // unscored lead got no lookup, so the Contact column had to explain why; under §5 it does get
    // read like any other possible company, so a "no lookup" chip would be a lie in the other
    // direction. The unscored fact moved to the RATING column, which is where it always belonged.
    assert.deepEqual(declared, ['checking', 'missed', 'none', 'personal', 'role', 'unchecked'],
        'CONTACT_CHIP and contactState() have drifted — an unmapped state throws on render');
});

check('the chip renders the STATE, and keeps the address out of the cell', () => {
    const row = HUB.slice(landmark(HUB, 'function rowHtml'), landmark(HUB, 'function refreshRow'));
    const branch = row.slice(landmark(row, "c.key === 'contact'"));
    // The tooltip carries the ADDRESS when there is one, and the reason for its absence otherwise
    // (item 11), now joined by the social-profile hint (item 7). Both, never the raw address in the
    // cell — a column of a hundred people's contact details answers a question nobody asked.
    //
    // Matched loosely on purpose: the ordering is what matters (address first, everything else only
    // when there is no address), not the expression that builds the fallback.
    assert.ok(/const tip = email \|\|/.test(branch),
        'the tooltip must prefer the address over any fallback');
    assert.ok(/s\.why/.test(branch),
        'the tooltip must still fall back to why there is no address');
    assert.ok(/socialHint\(record\)/.test(branch),
        'the fallback must name the profiles a row carries, or they are only findable row by row');
    assert.ok(/title="\$\{esc\(tip\)\}"/.test(branch),
        'the address should ride in the tooltip, so it is available without being rendered per row');
    assert.ok(/\$\{esc\(s\.short\)\}/.test(branch),
        'the cell must render the state label, never the raw address');
});

console.log(`\n${passed} checks passed.`);
