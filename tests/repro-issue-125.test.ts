// tests/repro-issue-125.test.ts
// Fix pipeline #125 (prod, Business Mentor chat 204, 2026-12-04 08:13): asked to check whether three suggestions
// were resolved, the Mentor answered "Sorry — something went wrong formatting that on my end…". The hidden
// [card-dropped] row (msg 2211) kept the raw reply: a full, correct answer written as PLAIN TEXT, then an EMPTY
// envelope tacked on the end — `{"reply":"","uiElement":null}`. parseModelJson found that envelope, its reply
// was "", so the words were thrown away; the handler then saw no card and no words and showed the retry line.
// Runs the REAL parser and retry rule the orchestrator uses.
import assert from 'node:assert';
import { parseStructuredReply } from '../netlify/functions/chat-orchestrator';
import { proseReplyLostItsCard } from '../src/utils/confirm-card-reply';

const prose = `Here's where each one stands, Mark.

1. Forum replies: done. Zaphod's Discussions tab shows 3 threads replied to. There are now 19 new ones waiting.

2. Free trial as your call to action: not yet. You can set it in Business Information ▸ Products & Services ▸ Calls to action. The button below takes you there.

3. Dex's newsletter goal: resolved. I no longer see it among your goals, so it's been closed or removed.

These three weren't saved as commitments, so there's nothing to tick off on your Results tab.`;

// The prod shape: prose, then an empty envelope.
const raw2211 = `${prose}\n\n{"reply":"","uiElement":null}`;
const parsed = parseStructuredReply(raw2211);
assert.strictEqual(parsed.content, prose, 'the words before the empty envelope are the reply');
assert.strictEqual(parsed.uiElement, null);
// It points at a button it did not send, so it is asked again as JSON like any other lost card.
assert.ok(proseReplyLostItsCard(raw2211, parsed), 'prose + empty envelope pointing at a button is asked again');

// Fenced envelope after the prose: same.
const fenced = parseStructuredReply(`${prose}\n\n\`\`\`json\n{"reply": "", "uiElement": null}\n\`\`\``);
assert.strictEqual(fenced.content, prose);

// An empty envelope with a card after prose keeps the words AND the card.
const withCard = parseStructuredReply(`${prose}\n\n{"reply":"","uiElement":{"type":"mentor_take_me_there","summary":"x"}}`);
assert.strictEqual(withCard.content, prose);
assert.deepStrictEqual(withCard.uiElement, { type: 'mentor_take_me_there', summary: 'x' });

// Unchanged: a normal envelope, and a whole empty envelope with nothing around it (still no words).
assert.strictEqual(parseStructuredReply('{"reply":"Hello","uiElement":null}').content, 'Hello');
assert.strictEqual(parseStructuredReply('{"reply":"","uiElement":null}').content, '');
// Unchanged: an envelope WITH words after some preamble keeps the envelope's words (the preamble is not the reply).
assert.strictEqual(parseStructuredReply('Sure.\n{"reply":"The real answer","uiElement":null}').content, 'The real answer');

console.log('repro-issue-125: ok');
