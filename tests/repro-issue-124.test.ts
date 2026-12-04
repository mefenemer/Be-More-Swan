// tests/repro-issue-124.test.ts
// Fix pipeline #124 (prod, workspace 40, Lead Generator chat 244, 2026-12-03): "Lead and draft email not appearing
// in Lead Generation Assistant chat." Asked to add Mental Health Connecticut as a lead, the assistant said the scored
// lead and draft were "below", twice, and no card came either time. No lead was saved (assistant_records has none),
// and no [card-dropped] row was written. Four replies in that chat pointed at a card with none, all missed:
//   2173 08:16 "Below are the 13 most recent drafts waiting for your approval…" (a send_all card)
//   2177 08:18 "Below is a rewrite for **#2889 Town of Clinton**." (an improve card)
//   2189 08:33 "Here's Mental Health Connecticut scored below as a **warm lead (62)**…" (a lead_scoring_card)
//   2191 08:34 "They're below now. … The draft below opens with a formal greeting…"
// None of them used the word "card", so replyPointsAtCard matched nothing: no ask-again, no "No card came" note,
// no diagnostic row. Runs the REAL rules the orchestrator uses.
import assert from 'node:assert';
import { CARD_FORMAT_RETRY, missingCardReply, NO_CARD_NOTE, proseReplyLostItsCard, replyPointsAtCard } from '../src/utils/confirm-card-reply';

const r2173 = `Understood. Let's get your emails out.

Below are the **13 most recent drafts waiting for your approval**, each shown word for word with the signature and the follow-ups that will go out if there's no reply. Read through them, then press **Approve & send** to send them all from your connected inbox. Nothing goes until you press it.`;
const r2177 = `Most of these also leave out your introduction sentence.

Below is a rewrite for **#2889 Town of Clinton**. It will get a formal greeting, your introduction sentence, a permission question to finish, and "Kind regards," above the signature. Pressing **Rewrite** saves the new version and sends nothing.`;
const r2189 = `Here's Mental Health Connecticut scored below as a **warm lead (62)**, with a first email drafted to your rules.

**Why warm rather than hot:**
- **Strong channel fit.** They run tailored workshops, talks and workplace wellness sessions across Connecticut.`;
const r2191 = `I'm sorry, that's my mistake. The lead and its email didn't come through with my last message, so there was nothing for you to see. They're below now.

Once it's saved, **Mental Health Connecticut** will appear on your **Leads** tab in the **New** group, because it doesn't have an email address yet.

The draft below opens with a formal greeting and uses your introduction sentence.`;

for (const [id, text] of [['2173', r2173], ['2177', r2177], ['2189', r2189], ['2191', r2191]] as const) {
    assert.ok(replyPointsAtCard(text), `#${id} points at a card`);
    assert.ok(proseReplyLostItsCard(text, { content: text, uiElement: null }), `#${id} written as prose is asked again as JSON`);
    assert.ok(missingCardReply(text, false).endsWith(NO_CARD_NOTE), `#${id}: the user is told no card came`);
    assert.strictEqual(missingCardReply(text, true), text, `#${id}: with the card, nothing is added`);
}

// The same reply sent as JSON with "uiElement": null lost its card just the same — it is asked again too,
// with words that fit both (the retry no longer says the reply "was plain text").
const asJson = JSON.stringify({ reply: r2189, uiElement: null });
assert.ok(proseReplyLostItsCard(asJson, { content: r2189, uiElement: null }), 'JSON with a null card that points at one is asked again');
assert.doesNotMatch(CARD_FORMAT_RETRY, /was plain text/);
assert.match(CARD_FORMAT_RETRY, /"uiElement": null never draws one/);
// A JSON reply whose card the route refused is not asked again (asking does not fix a refusal).
assert.ok(!proseReplyLostItsCard(JSON.stringify({ reply: r2189, uiElement: { type: 'not_a_card' } }), { content: r2189, uiElement: null }));
// A JSON reply that carries its card, or points at nothing, is left alone.
assert.ok(!proseReplyLostItsCard(JSON.stringify({ reply: r2189, uiElement: { type: 'lead_scoring_card' } }), { content: r2189, uiElement: { type: 'lead_scoring_card' } }));
assert.ok(!proseReplyLostItsCard(JSON.stringify({ reply: 'You have 13 drafts waiting.', uiElement: null }), { content: 'You have 13 drafts waiting.', uiElement: null }));
// A broken JSON attempt is still left alone (the unparseable fallback handles it).
assert.ok(!proseReplyLostItsCard('{"reply": "Here it is scored below", "uiElement": {', { content: 'x', uiElement: null }));

// Not claims: text that sets out its own content below, and offers.
for (const t of [
    'Below are three ideas for your next post:\n\n1. A behind-the-scenes photo\n2. A client story',
    'Here is the email, below:\n\n> Dear team,',
    "Tell me which lead and I'll put the draft below for you to check.",
    'I can show it below if you like.',
    'Your score is below average for this industry.',
    'Prices start below £50.',
    // Review of #1058: mid-sentence, and content set out as a table, heading or code block.
    'Your engagement fell below 2%. The figure below is a rough guide.',
    'Below is a summary of your week.\n\n| Day | Posts |\n| --- | --- |',
    'Below is the plan.\n\n## Week 1',
    'Below is the snippet.\n\n```html\n<p>Hi</p>\n```',
]) {
    assert.ok(!replyPointsAtCard(t), `not a card claim: ${t.slice(0, 50)}`);
}
console.log('repro-issue-124: passed');
