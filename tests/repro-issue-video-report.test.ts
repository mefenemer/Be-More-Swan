// tests/repro-issue-video-report.test.ts
// Prod 2026-11-29, org 37, Video Producer chat session 215: the owner asked the assistant to raise three bugs and a
// feature request. Each time it answered in PROSE (no JSON envelope, so no mentor_support_request card), writing the
// card's fields as text ("_report: summary → …", "Here's what will be sent … Only your click sends it."). The
// owner typed "confirmed", the model said the report was "on its way", and nothing reached the Fix pipeline or the
// Feature requests board.
//
// The server already asks once more for JSON when a prose reply points at a card it did not send
// (proseReplyLostItsCard, issue #39) and adds NO_CARD_NOTE otherwise — but this wording didn't count as pointing at
// a card. It does now. The Video Producer's 1,200-token ceiling also cut its first long reply mid-word
// ("Would you like me to tur"), the reply that set the prose pattern; it now has the same headroom as other
// long-writing routes.
//
// Run:  npx tsx tests/repro-issue-video-report.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { missingCardReply, NO_CARD_NOTE, proseReplyLostItsCard, replyPointsAtCard } from '../src/utils/confirm-card-reply';

// The four replies as stored (message ids 1845, 1851, 1855, 1859).
const replies = [
    'I can raise that for you. Here\'s what will be sent to the Be More Swan team as a bug report. Only your click sends it.\n\n_report: summary → "Video Producer couldn\'t open a YouTube link the user shared and said it returned an error, when it should be able to read it."\n\nI\'ll raise it as a problem with the product, so the team can check whether the video-reference feature can read YouTube links.\n\n_report: destination → issue\n\nI\'ll only raise it once you confirm.',
    'I\'ll raise this as a second bug report, about the chat input cutting off a long paste. Here\'s what will be sent to the Be More Swan team. Only your click sends it.\n\n_report: summary → "A user pasted a full video transcript into the Video Producer chat and it was truncated."\n\n_report: destination → issue\n\nI\'ll only send it once you confirm.',
    'I\'ll raise this as a feature request. Here\'s what will be sent to the Be More Swan team. Only your click sends it.\n\n_report: summary → "A user wants a confirm or reject button."\n\n_report: destination → feature\n\nI\'ll only send it once you confirm.',
    'I\'ll raise that as a bug. Here\'s what will be sent to the Be More Swan team. Only your click sends it.\n\n_report: summary → "The Video Producer\'s reply was cut off mid-sentence."\n\n_report: destination → issue\n\nI\'ll only send it once you confirm.',
];

for (const [i, r] of replies.entries()) {
    assert.ok(replyPointsAtCard(r), `reply ${i + 1} describes a report card as if it were there`);
    assert.ok(proseReplyLostItsCard(r, { content: r, uiElement: null }), `reply ${i + 1} is asked again as JSON`);
    assert.ok(missingCardReply(r, false).endsWith(NO_CARD_NOTE), `reply ${i + 1} says no card came with it`);
}
// Each signal on its own.
assert.ok(replyPointsAtCard('Only your click sends it.'));
assert.ok(replyPointsAtCard('Here’s what will be sent to the Be More Swan team.'));
// Review of #951: an email preview and a markdown italic tip are not report cards.
assert.ok(!replyPointsAtCard('Here’s what will be sent to your list on day 1:\n\nSubject: Welcome'));
assert.ok(!replyPointsAtCard('_Tip: hook → problem → answer_'));
assert.ok(replyPointsAtCard('Thanks.\n\n_report: destination → issue'));
// Still offers, not claims, and ordinary prose is untouched.
assert.ok(!replyPointsAtCard('If you like, I can raise it, and I\'ll show you what will be sent first.'));
assert.ok(!replyPointsAtCard('The voiceover → captions → render order is fixed.'));
assert.ok(!replyPointsAtCard('Scene 1: hook → problem → answer.'));
// With the real card, nothing is added.
assert.strictEqual(missingCardReply(replies[0], true), replies[0]);

// The Video Producer's ceiling: a six-episode plan doesn't fit in 1,200 tokens.
const src = readFileSync(path.join(__dirname, '..', 'netlify/functions/chat-orchestrator.ts'), 'utf8');
const vp = src.slice(src.indexOf('    video_producer: {'), src.indexOf('buildRolePrompt', src.indexOf('    video_producer: {')));
const max = Number(/maxTokens:\s*(\d+)/.exec(vp)?.[1]);
assert.ok(max >= 2500, `Video Producer maxTokens is ${max}; a long plan was cut off at 1200`);

console.log('repro-issue-video-report: ok');
