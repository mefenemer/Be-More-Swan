// tests/repro-issue-120.test.ts
// Issue #120 (prod, 2026-12-01, customer feedback, workspace 41): "it sometimes mentions that a 'card' has been
// updated. I'm not quite sure what that means."
//
// "Card" is the system's name for the box with a button under a reply. Workspace 41's chats were full of it, from the
// model ("Press the button on the card and I'll rewrite and save it", "only one email per card", "The card below
// rewrites #2991 next") and from the server's own lines ("(No card came with this reply…)", "confirm on the card
// below"). Now: every server line is in plain words, a shared prompt rule asks for plain words, and the last step on
// every reply turns any "card" the model still writes into "box" / "below".
//
// Run:  npx tsx tests/repro-issue-120.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as cardReply from '../src/utils/confirm-card-reply';
import * as report from '../src/utils/report-sent-claim';
import * as shared from '../src/constants/assistant-shared-prompts';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const CARD = /\bcards?\b/i;
const orch = readFileSync('netlify/functions/chat-orchestrator.ts', 'utf8');

(async () => {
    await check('the lines the server writes to the customer never say "card"', () => {
        const lines: Record<string, string> = {
            NO_CARD_NOTE: cardReply.NO_CARD_NOTE,
            SITE_NO_CARD_REPLY: cardReply.SITE_NO_CARD_REPLY,
            MORE_CARDS_NOTE: cardReply.MORE_CARDS_NOTE,
            'confirmCardReply (claim)': cardReply.confirmCardReply("I've updated it.", {}),
            'confirmCardReply (refused)': cardReply.confirmCardReply('Done.', { blocked: 'Facebook is not connected' }),
            'pictureReply (with)': cardReply.pictureReply("I'm generating a picture now.", true),
            'pictureReply (without)': cardReply.pictureReply("I'm generating a picture now.", false),
            REPORT_NOT_SENT_NOTE: report.REPORT_NOT_SENT_NOTE,
            REPORT_CARD_WAITING_NOTE: report.REPORT_CARD_WAITING_NOTE,
            REPORT_CARD_READY_NOTE: report.REPORT_CARD_READY_NOTE,
        };
        const bad = Object.entries(lines).filter(([, v]) => CARD.test(v)).map(([k, v]) => `${k}: ${v}`);
        assert.deepStrictEqual(bad, []);
    });

    await check('the orchestrator\'s own fallback lines never say "card"', () => {
        const m = orch.match(/const CARD_ONLY_REPLY = '([^']*)'/);
        assert.ok(m, 'CARD_ONLY_REPLY');
        assert.ok(!CARD.test(m![1]), m![1]);
        assert.ok(!/content = '[^'\n]*\bcard\b[^'\n]*'/i.test(orch), 'a canned reply with "card" in it');
    });

    await check('the model\'s "card" wording is put into plain words (real replies from workspace 41)', async () => {
        const mod = await import('../src/utils/customer-wording').catch(() => null);
        assert.ok(mod, 'src/utils/customer-wording.ts is missing');
        const { plainCardWording } = mod!;
        const cases: Array<[string, string]> = [
            ["I've started with the next one, #2991. Press the button on the card below and I'll rewrite and save it.",
                "I've started with the next one, #2991. Press the button below and I'll rewrite and save it."],
            ['There are 139 emails waiting. The card below rewrites #2991 next.',
                'There are 139 emails waiting. The box below rewrites #2991 next.'],
            ['Pick one of the cards below.', 'Pick one of the boxes below.'],
            ['Got it — the card below will swap the photo. Nothing changes until you confirm on the card below.',
                'Got it — the box below will swap the photo. Nothing changes until you confirm below.'],
        ];
        for (const [from, to] of cases) assert.strictEqual(plainCardWording(from), to);
        for (const [from] of cases) assert.ok(!CARD.test(plainCardWording(from)));
        // Their own words about real cards, and the proposed wording quoted for a post, are left alone.
        assert.strictEqual(plainCardWording('The card below adds it.', { userMessage: 'Can you write a post about our gift card?' }), 'The card below adds it.');
        assert.strictEqual(plainCardWording('> Every bouquet comes with a card.'), '> Every bouquet comes with a card.');
        assert.strictEqual(plainCardWording('It has a branded card.'), 'It has a branded card.');
        // Review on PR #995: real cards, in a sentence not about the box under the reply, come through unchanged.
        for (const real of [
            'Go to Billing and add a new card, then remove the old one.',
            'The card on file will be charged on the 1st.',
            'Each card in our Christmas range is hand-painted, and every card comes with an envelope.',
            'You can pay per card or buy a pack of five cards.',
            'There are 139 emails waiting, but only one email per card.',
            // Round 2: a real card beside "the button below" too.
            'Click the button below to add a new card to your billing.',
            'Press the button below to update your card details.',
            // Round 4 (coordinator: only "card(s) below/above" is rewritten).
            '£29 is taken on the card you have on file.',
            'Put your QR code on the card so people can scan it.',
            'Here is the caption that goes on the card for your Christmas range.',
            'Press the button on the card and I will save it.',
        ]) assert.strictEqual(plainCardWording(real, { userMessage: 'How do I change how I pay?' }), real);
    });

    await check('every chat reply goes through it, after the card checks', () => {
        const at = orch.indexOf('content = plainCardWording(content, { userMessage: typed });');
        assert.ok(at > 0, 'plainCardWording is not run on the reply');
        assert.ok(at > orch.indexOf('const fixed = missingCardReply(content, !!uiElement);'), 'it must run after the missing-card check reads "card below"');
        assert.ok(at < orch.indexOf(".values({ chatSessionId: session.id, role: 'assistant', content, uiElementJson: uiElement })"), 'before the reply is saved');
    });

    await check('round 3 on #995: plain "press … below" wording still counts as pointing at the box', () => {
        const pointing = ['Press Save below to put it live.', 'press the button below and it goes live.', 'Click Approve below when you are happy.'];
        for (const t of pointing) {
            assert.ok(cardReply.replyPointsAtCard(t), t);
            assert.strictEqual(cardReply.missingCardReply(t, false), `${t}\n\n${cardReply.NO_CARD_NOTE}`, 'NO_CARD_NOTE when nothing came');
            assert.strictEqual(cardReply.missingCardReply(t, true), t, 'kept when the box is there');
            assert.ok(cardReply.proseReplyLostItsCard(t, { content: t, uiElement: null }), 'the #39 JSON retry fires');
        }
        for (const offer of [
            "Tell me which page and I'll put a button below for you to press.",
            'If you like, I can set that up and you can press Save below.',
            'Click the link below to read the guide.',
            // Round 4: a choice among items written in the reply itself.
            'Click on any of the ideas below to see more.',
            "Tap on one of the options below and I'll write it.",
            'Press Publish on the Website tab when you are ready.',
            // The report note points at the box in an EARLIER message: no NO_CARD_NOTE under it.
            report.REPORT_CARD_WAITING_NOTE,
        ]) assert.ok(!cardReply.replyPointsAtCard(offer), offer);
        // The Website Assistant's no-card guard treats "I've put the change below" as pointing, like "…on the card".
        assert.ok(!cardReply.replyClaimsSiteChange("I've put the new wording below for you to approve."));
    });

    await check('a shared prompt rule on every turn asks for plain words', () => {
        const rule = (shared as Record<string, unknown>).CUSTOMER_WORDING_RULE;
        assert.strictEqual(typeof rule, 'string', 'CUSTOMER_WORDING_RULE is missing');
        assert.match(rule as string, /never say "card"/i);
        assert.ok(orch.includes('ASSISTANT_PAGE_LAYOUT, CUSTOMER_WORDING_RULE, OUTSIDE_PRODUCTS_RULE'), 'not joined into promptWithRules');
        assert.ok(!/\bCards on a tab\b/.test(shared.ASSISTANT_PAGE_LAYOUT), 'the page layout taught "cards" for tab sections');
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
