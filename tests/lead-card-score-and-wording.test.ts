// tests/lead-card-score-and-wording.test.ts
// Four faults on one prod lead card (smythson.com, reviewed by the owner 2026-12-02):
//   1. Research raised the score 35 → 37 on pages the card itself said were undated.
//   2. A 171-staff firm owned by an investment company sat at 37, three points from warm, though
//      the card called it "a weak fit for self-serve plans".
//   3. The address was called "a named person's own inbox" — the owner says it is not personal —
//      right under "No named person found on their website".
//   4. "Suggested: Park this one" sat above a single button: move it to Outreach.
//
// Run:  npx tsx tests/lead-card-score-and-wording.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { holdRiseWithoutDatedEvidence, normaliseLeadCard, type LeadScoringCard } from '../src/lib/discovery-scoring';
import { TOO_BIG_MAX_SCORE } from '../src/config/icp-profile';
import { needsPersonalInboxConfirmation } from '../src/config/lead-email-kind';
import { SCORING_CARD_KEYS } from '../src/utils/lead-enrichment';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const base = (over: Partial<LeadScoringCard> = {}): LeadScoringCard => ({
    ...normaliseLeadCard({ score: 37, rating: 'cold', reasons: ['mild product-launch signal'] }, 'Smythson'),
    ...over,
});

console.log('\n──── 1. no rise without dated evidence ────');

check('the Smythson rise (undated pages only) is held at the old score', () => {
    const out = holdRiseWithoutDatedEvidence(
        base({ score: 37 }),
        { score: 35, rating: 'cold' },
        [{ summary: 'collab collections', url: 'https://smythson.com/collabs', direction: 'positive' }],
        [{ url: 'https://smythson.com/collabs', date: null }],
    );
    assert.equal(out.score, 35);
    assert.equal(out.rating, 'cold');
    assert.match(out.reasons[0], /nothing found carries a date/);
    assert.equal(out.outreachDraft, null);
});

check('a rise backed by a dated positive signal stands', () => {
    const out = holdRiseWithoutDatedEvidence(
        base({ score: 62, rating: 'warm' }),
        { score: 35, rating: 'cold' },
        [{ summary: 'raised £2m', url: 'https://news.example/a', direction: 'positive' }],
        [{ url: 'https://news.example/a', date: '3 days ago' }],
    );
    assert.equal(out.score, 62);
    assert.equal(out.rating, 'warm');
});

check('a dated item that is not a positive signal does not unlock a rise', () => {
    const out = holdRiseWithoutDatedEvidence(
        base({ score: 50, rating: 'warm' }),
        { score: 35, rating: 'cold' },
        [{ summary: 'context', url: 'https://news.example/a', direction: 'neutral' }],
        [{ url: 'https://news.example/a', date: '2026-11-01' }],
    );
    assert.equal(out.score, 35);
});

check('a lead that was never scored gets its first score, not a hold at 0', () => {
    const out = holdRiseWithoutDatedEvidence(
        base({ score: 55, rating: 'warm' }),
        { score: 0, rating: 'cold', scoringFailed: true },
        [], [{ url: 'https://acme.example/', date: null }],
    );
    assert.equal(out.score, 55);
    assert.equal(out.rating, 'warm');
    const enrich = read('src/utils/lead-enrichment.ts');
    assert.ok(enrich.includes("data.scoringFailed === true || typeof data.score !== 'number' ? { scoringFailed: true }"),
        'research must tell the re-scorer when the lead was never scored');
    assert.ok(enrich.includes("(COALESCE(${assistantRecords.data}, '{}'::jsonb) - 'scoringFailed') ||"),
        'research must clear scoringFailed once it has scored the lead');
});

check('research saves tooBig every time, so a later card clears it', () => {
    assert.ok(read('src/utils/lead-enrichment.ts').includes('tooBig: next.tooBig ?? null,'));
});

check('a fall is never held', () => {
    const out = holdRiseWithoutDatedEvidence(base({ score: 20 }), { score: 35, rating: 'cold' }, [], []);
    assert.equal(out.score, 20);
});

check('the re-scorer applies the hold', () => {
    const src = read('src/lib/discovery-scoring.ts');
    assert.ok(src.includes('holdRiseWithoutDatedEvidence(normalised, current, signals, intel.evidence)'));
});

console.log('\n──── 2. far too big for what the sender sells ────');

check('tooBig caps the score, rates it cold and drops the draft', () => {
    const card = normaliseLeadCard({
        score: 37, rating: 'cold', reasons: ['heritage house'],
        tooBig: 'owned by an investment firm; corporate gifting team',
        outreachDraft: { to: null, subject: 'Hi', body: 'Hello' },
    }, 'Smythson');
    assert.equal(card.score, TOO_BIG_MAX_SCORE);
    assert.equal(card.rating, 'cold');
    assert.equal(card.outreachDraft, null);
    assert.equal(card.tooBig, 'owned by an investment firm; corporate gifting team');
    assert.match(card.reasons[0], /far bigger than the businesses you sell to/);
});

check('no tooBig, no cap', () => {
    const card = normaliseLeadCard({ score: 55, rating: 'warm', reasons: [] }, 'Bramble & Co');
    assert.equal(card.score, 55);
    assert.equal(card.tooBig, undefined);
});

check('the re-scorer asks for tooBig, and a later card clears an old one', () => {
    const src = read('src/lib/discovery-scoring.ts');
    assert.ok(src.includes('"tooBig": "<the size evidence'), 'the rescore JSON must ask for tooBig');
    assert.ok(src.includes('SIZE ("tooBig")'), 'the rescore prompt must say when to set it');
    assert.ok((SCORING_CARD_KEYS as readonly string[]).includes('tooBig'));
});

console.log('\n──── 3. "one person’s work address", and a way to say it is shared ────');

check('a user-marked shared inbox needs no confirmation — for that address only', () => {
    assert.equal(needsPersonalInboxConfirmation('personal', 'scrape', 'delphinejardin@smythson.com'), true);
    assert.equal(needsPersonalInboxConfirmation('personal', 'scrape', 'delphinejardin@smythson.com', 'DelphineJardin@smythson.com'), false);
    assert.equal(needsPersonalInboxConfirmation('personal', 'scrape', 'someone.else@smythson.com', 'delphinejardin@smythson.com'), true);
});

check('every enforcement point passes the marked address', () => {
    assert.ok(read('netlify/functions/lead-generation.ts').includes('recipient, data.emailMarkedShared)'));
    assert.ok(read('netlify/functions/signal-inbox.ts').includes('resolveLeadRecipient(rec), rec.emailMarkedShared)'));
    const chat = read('src/utils/chat-lead-action.ts');
    assert.ok(chat.includes('resolveLeadRecipient(data), data.emailMarkedShared)'));
    assert.ok(chat.includes('resolveLeadRecipient(d), d.emailMarkedShared)'));
    assert.ok(read('src/generated/platform-constants.js').includes('markedShared'), 'browser mirror not regenerated');
});

check('"named person’s own inbox" is gone from what users read', () => {
    for (const p of [
        'src/components/assistant-data-hub.js', 'src/components/assistant-lead-board-actions.js',
        'src/components/chat-session.js', 'src/components/disruptive-ui-registry.js',
        'src/components/lead-bulk-send.js', 'src/utils/chat-lead-action.ts',
        'netlify/functions/process-lead-sends.ts', 'netlify/functions/chat-orchestrator.ts',
    ]) {
        assert.ok(!/named person[’']s own inbox/.test(read(p)), `${p} still says "named person's own inbox"`);
    }
});

check('the panel no longer contradicts itself, and offers "It’s a shared inbox"', () => {
    const hub = read('src/components/assistant-data-hub.js');
    assert.ok(!hub.includes('No named person found'), 'the old line is back');
    assert.ok(hub.includes('No contact name found on their website'));
    assert.ok(hub.includes('data-lead-mark-shared'), 'no shared-inbox button');
    assert.ok(hub.includes("dataMerge: { emailMarkedShared:"), 'the button must merge one key, not rewrite data');
    assert.ok(hub.includes("short: 'Individual'"), 'the chip still says Named person');
});

console.log('\n──── 4. Park, when Park is the advice ────');

check('a researched cold lead is offered Park (delete), not Move to Outreach', () => {
    const hub = read('src/components/assistant-data-hub.js');
    const fn = hub.slice(hub.indexOf('function nextStepGuidance('), hub.indexOf('function wireNextStepAction('));
    const park = fn.indexOf("leadRating(record) === 'cold'");
    const move = fn.indexOf("askAssistant('move-to-outreach'");
    assert.ok(park > 0 && move > park, 'the cold check must come before the move-to-Outreach step');
    assert.ok(fn.includes("action: { key: 'delete', label: 'Park it (delete)' }"));
    const research = fn.indexOf("if (!d.intel)", fn.indexOf('isPastApprovalGate'));
    assert.ok(research > 0 && research < park, 'an unresearched cold lead should still be researched first');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
