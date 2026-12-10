// tests/feature-match.test.ts — FR#93 "Already on our list" (owner, 2026-12-10).
// A new idea that closely matches a private request (not public until Planned) adds the person's vote there
// instead of creating a duplicate, and they are told so without seeing the private request. An uncertain
// match keeps today's behaviour: a new request in the Backlog.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ALREADY_LISTED_MESSAGE, ALREADY_YOURS_MESSAGE, MATCHABLE_PRIVATE_STATUSES, matchPrivateRequest, titleWords,
} from '../src/utils/feature-match';
import { PUBLIC_STATUSES } from '../src/utils/feature-requests';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
console.log('feature-match');

const C = (id: number, title: string, extra: Partial<{ assistantRef: string | null; submittedBy: number | null }> = {}) =>
    ({ id, title, assistantRef: null, submittedBy: 1, ...extra });
const candidates = [
    C(10, 'Bulk schedule posts from a CSV file'),
    C(11, 'Dark mode for the workspace'),
    C(12, 'Export leads to HubSpot', { assistantRef: 'lead_generator' }),
];
const sub = (title: string, assistantRef: string | null = null, userId = 99) => ({ title, assistantRef, userId });

check('match: the same idea in other words counts against the private request', () => {
    const m = matchPrivateRequest(sub('Schedule posts in bulk from CSV'), candidates);
    assert.strictEqual(m.kind, 'confident');
    assert.strictEqual((m as any).id, 10);
    assert.strictEqual((m as any).mine, false);
});

check('no match: an unrelated idea is a new request', () => {
    assert.deepStrictEqual(matchPrivateRequest(sub('Invoice reminders by text message'), candidates), { kind: 'none' });
});

check('uncertain match: similar but not sure stays a new request for an admin', () => {
    const m = matchPrivateRequest(sub('Bulk schedule posts from Google Sheets'), candidates);
    assert.strictEqual(m.kind, 'uncertain', JSON.stringify(m));
});

check('short titles never match on one or two shared words', () => {
    assert.notStrictEqual(matchPrivateRequest(sub('Dark mode'), candidates).kind, 'confident');
});

check('a different assistant never matches', () => {
    assert.strictEqual(matchPrivateRequest(sub('Export leads to HubSpot', 'social_media_manager'), candidates).kind, 'none');
    assert.strictEqual(matchPrivateRequest(sub('Export leads to HubSpot', 'lead_generator'), candidates).kind, 'confident');
});

check('their own earlier request: no extra vote, a different message', () => {
    const m = matchPrivateRequest(sub('Bulk schedule posts from a CSV file', null, 1), candidates);
    assert.strictEqual(m.kind, 'confident');
    assert.strictEqual((m as any).mine, true);
    assert.notStrictEqual(ALREADY_YOURS_MESSAGE, ALREADY_LISTED_MESSAGE);
});

check('words: case, punctuation, plurals and -ing forms meet; filler words are dropped', () => {
    assert.deepStrictEqual([...titleWords('Scheduling POSTS!')].sort(), [...titleWords('schedule post')].sort());
    assert.strictEqual(titleWords('Please add the ability to').size, 0);
});

check('only private, still-open requests can be matched — never public, declined or duplicate', () => {
    assert.deepStrictEqual([...MATCHABLE_PRIVATE_STATUSES], ['pending_review', 'under_review', 'open', 'on_hold']);
    for (const s of MATCHABLE_PRIVATE_STATUSES) assert.ok(!(PUBLIC_STATUSES as readonly string[]).includes(s), s);
});

check('the message names nothing about the private request', () => {
    assert.strictEqual(ALREADY_LISTED_MESSAGE, "We already have this on our list. We've added your vote.");
});

check('server: a confident match adds a vote and returns before any new request, email or acknowledgement', () => {
    const fn = read('netlify/functions/feature-requests.ts');
    const start = fn.indexOf('// FR#93 "Already on our list"');
    const insert = fn.indexOf('const [created] = await db.insert(featureRequests)');
    assert.ok(start > 0 && insert > start, 'the check runs before the insert');
    const block = fn.slice(start, insert);
    assert.ok(block.includes('inArray(featureRequests.status, MATCHABLE_PRIVATE_STATUSES'));
    assert.ok(block.includes('db.insert(featureRequestVotes).values({ featureId: match.id, userId }).onConflictDoNothing()'));
    assert.ok(block.includes('if (!match.mine)'), 'no vote on their own request');
    assert.ok(block.includes('syncVoteCount(db, match.id)'));
    assert.ok(block.includes("return json(200, { ok: true, alreadyListed: true, message:"), 'answers without an id or title');
    assert.ok(!/sendEmail|sendSupportAcknowledgement|broadcastFeatureStatusChange|title: /.test(block.slice(block.indexOf('if (match.kind'))), 'tells nobody, reveals nothing');
    assert.ok(block.includes("console.warn('[feature-requests] already-listed check failed; submitting as new:'"), 'a failed lookup still submits');
});

check('Help Centre form and the chat card both show the message', () => {
    const help = read('help-content.html');
    assert.ok(help.includes("d.alreadyListed ? (d.message ||"), 'Help Centre toast');
    const apply = read('src/components/mentor-apply.js');
    assert.ok(apply.includes('if (r && r.alreadyListed && r.message) return { message: r.message };'), 'chat card');
    // The card shows a returned message in place of its "Sent" text (disruptive-ui-registry.js mentorCard).
    assert.ok(read('src/components/disruptive-ui-registry.js').includes('say(message || doneText);'));
    assert.ok(read('src/components/chat-session.js').includes('respond({ ok: true, ...(out && typeof out === \'object\' ? out : {}) })'));
});

console.log(`\n${passed} passed`);
