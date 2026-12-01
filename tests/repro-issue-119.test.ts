// tests/repro-issue-119.test.ts
// Issue #119 (prod, 2026-12-01, customer feedback, workspace 41): "an assistant tells me it's done something or that
// something has been updated, but when I go and check, nothing seems to have changed."
//
// What workspace 41's chats showed (user 42):
//   • Website Assistant, 2026-11-15, beside a site_changes card that only changes the site when pressed:
//     "I've set up the new headline for your home page: it now says who the training is for …" and
//     "I've set this up for you." Nothing had changed until the click; the reply said it had.
//     confirmCardReply only guarded a fixed list of card types, never site_changes / *_proposal / *_edit.
//   • Social Media, 2026-11-18: "I've rewritten the Ipswich post … The old version is withdrawn" with no draft at all.
//     Already closed by Fix pipeline #78 (CLAIMS_REVISION, same day); checked here so it stays closed.
//
// Run:  npx tsx tests/repro-issue-119.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as cardReply from '../src/utils/confirm-card-reply';
import { replyClaimsPostSaved } from '../src/utils/chat-draft-claims';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const { pendingCardReply, isPendingActionCard, replyClaimsDone } = cardReply as unknown as {
    pendingCardReply: (c: string, card: unknown) => string;
    isPendingActionCard: (card: unknown) => boolean;
    replyClaimsDone: (c: string) => boolean;
};

const site = { type: 'site_changes', ops: [{ op: 'set' }], summary: 'New headline' };
const HEADLINE = "I've set up the new headline for your home page: it now says who the training is for, using the sectors your courses already serve. Once you approve it, the change sits in your draft. Press Publish on the Website tab when you're ready.";
const BANNER = "I've set this up for you. The £250 per delegate figure matches your Business Information for the course. The card below has the new wording for the banner at the top of your Home page:\n> Early bird offer available until 31 December 2026. £250 per delegate afterwards.\nThe banner's heading and button stay as they are.";

check('the guard exists', () => {
    assert.strictEqual(typeof pendingCardReply, 'function', 'pendingCardReply is missing from confirm-card-reply.ts');
});

check('"I\'ve set up the new headline: it now says …" beside an unpressed site_changes card loses the claim', () => {
    const out = pendingCardReply(HEADLINE, site);
    assert.ok(!/I've set up|it now says/i.test(out), out);
    assert.match(out, /Once you approve it/, 'what the click does stays');
    assert.ok(!replyClaimsDone(out));
});

check('"I\'ve set this up for you" goes; the proposed wording (quoted) stays exactly', () => {
    const out = pendingCardReply(BANNER, site);
    assert.ok(!/I've set this up/.test(out), out);
    assert.ok(out.includes('> Early bird offer available until 31 December 2026. £250 per delegate afterwards.'));
});

check('a claim is said as what the change will do, with a line that nothing has changed yet', () => {
    const out = pendingCardReply("I've updated your posting schedule to Tuesdays and Thursdays.", { type: 'schedule_proposal' });
    assert.strictEqual(out, 'This change updates your posting schedule to Tuesdays and Thursdays.\n\n' + cardReply.PENDING_CHANGE_NOTE);
    // Round 3 on #995: every claim sentence, not just quotes and lists.
    assert.strictEqual(
        pendingCardReply("Great idea! I've added a testimonial section with three quotes.", site),
        'Great idea! This change adds a testimonial section with three quotes.\n\n' + cardReply.PENDING_CHANGE_NOTE,
    );
    // Round 4: every "I've <verb>" in turn, not only the first.
    assert.strictEqual(
        pendingCardReply("I've drafted a new headline and I've updated the intro to match.", site),
        "I've drafted a new headline and this change updates the intro to match.\n\n" + cardReply.PENDING_CHANGE_NOTE,
    );
    // A claim with nothing to reword is dropped.
    assert.strictEqual(pendingCardReply("I've set this up for you.", site), cardReply.CONFIRM_BELOW_REPLY);
});

check('a claim with nothing left about the click gets a line saying it has not changed yet', () => {
    const out = pendingCardReply("I've swapped the photo in #156. It shows a young person and an adult talking.", { type: 'blog_action_proposal' });
    assert.ok(out.endsWith(cardReply.PENDING_CHANGE_NOTE), out);
});

check('honest replies beside a pending card are kept as written', () => {
    for (const honest of [
        "I've set this one up on the card below. Press \"Write it\" and the article will appear in the Review column.",
        "I've written the search below. Press the button on the card to save it.",
        "I'll rewrite #2992 to promote the training. Press the button below and I'll rewrite and save it. Nothing is sent.",
        "The card below centres the heading. Your words stay exactly as they are. Nothing goes live until you press Publish.",
        // Review on PR #995: a change the user DID approve, and a lead-in to the proposal, are not false claims.
        "Thanks for approving the banner earlier: I've updated it and it is live. Here's the next one, below.",
        "I've put together a new headline for your home page.\n> Restorative practice training for schools\nPress the button below to add it.",
        "I've made a shorter version for you.\n> Short and clear.\nPress the button below to use it.",
    ]) assert.strictEqual(pendingCardReply(honest, { type: 'lead_action_proposal' }), honest);
});

check('review round 2 on #995: proposed wording and lists survive, said as what will happen', () => {
    assert.strictEqual(
        pendingCardReply('The new headline now reads: "Training for busy managers".', site),
        'The new headline will read: "Training for busy managers".\n\n' + cardReply.PENDING_CHANGE_NOTE,
    );
    assert.strictEqual(
        pendingCardReply("Here's the change:\n- I've added a testimonial section\n- I've moved the contact form to the bottom", site),
        "Here's the change:\n- Adds a testimonial section\n- Moves the contact form to the bottom\n\n" + cardReply.PENDING_CHANGE_NOTE,
    );
    assert.strictEqual(
        pendingCardReply('I\'ve updated the banner to say "Book by Friday". Let me know.', site),
        'This change updates the banner to say "Book by Friday". Let me know.\n\n' + cardReply.PENDING_CHANGE_NOTE,
    );
});

check('review round 2 on #995: no split after "e.g.", and a bare "Done." goes', () => {
    const out = pendingCardReply('I\'ve set up the new headline (e.g. "Training for managers"). Let me know.', site);
    assert.ok(!/^"Training for managers"\)/.test(out), out);
    assert.ok(!/I've set up/.test(out), out);
    assert.ok(out.includes('(e.g. "Training for managers")'), out);
    const done = pendingCardReply('Done. The headline now says who the training is for.', site);
    assert.ok(!/^Done\./.test(done), done);
    assert.ok(!/now says/.test(done), done);
});

check('only cards still waiting for a click count', () => {
    assert.ok(isPendingActionCard(site));
    assert.ok(isPendingActionCard({ type: 'post_action_proposal' }));
    assert.ok(isPendingActionCard({ type: 'design_edit' }));
    assert.ok(!isPendingActionCard({ type: 'social_post_draft' }), 'a saved draft is backed by its row');
    assert.ok(!isPendingActionCard({ type: 'site_changes', outcome: { status: 'applied' } }), 'answered');
    assert.ok(!isPendingActionCard({ type: 'site_changes', blocked: 'Not connected' }), 'refused: confirmCardReply says so');
    assert.ok(!isPendingActionCard(null));
    // A saved social draft keeps its words: "I've updated the post" is true there (a revised draft was saved).
    assert.strictEqual(pendingCardReply("I've updated the post.", { type: 'social_post_draft' }), "I've updated the post.");
});

check('review round 5 on #995: a lead outcome string is the card\'s own field, not an answer', () => {
    const lead = { type: 'lead_action_proposal', action: 'set_outcome', outcome: 'won' };
    assert.ok(isPendingActionCard(lead));
    const out = pendingCardReply("I've marked the deal as won.", lead);
    assert.ok(!/^I've marked the deal as won\.$/.test(out) || out.includes('press'), out);
});

check('review round 5 on #995: thanks for an earlier saved change is not reworded as pending', () => {
    const a = pendingCardReply("Thanks, that's saved. I've updated your home page headline. Here's the next change: a shorter intro.", site);
    assert.ok(a.includes("I've updated your home page headline."), a);
    assert.ok(!a.includes(cardReply.PENDING_CHANGE_NOTE), a);
    assert.ok(a.includes(cardReply.NEXT_CHANGE_NOTE), a);
    const b = pendingCardReply("Thanks for approving that. The headline is now live. Next, the intro.", site);
    assert.ok(b.includes('is now live'), b);
    // Still caught when nothing acknowledges an earlier click.
    const c = pendingCardReply("I've updated your home page headline.", site);
    assert.ok(!c.startsWith("I've updated"), c);
});

check('the Social "I\'ve rewritten the Ipswich post" with no draft stays caught (#78)', () => {
    assert.ok(replyClaimsPostSaved("I've rewritten the Ipswich post with a stronger sales focus. The old version is withdrawn and the new one has a suggested slot."));
});

check('the chat orchestrator runs it on every reply with a card', () => {
    const orch = readFileSync('netlify/functions/chat-orchestrator.ts', 'utf8');
    assert.match(orch, /const fixed = pendingCardReply\(content, uiElement\);/);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
