// tests/repro-issue-139.test.ts
// Fix pipeline #139 (prod 2026-12-29, Brand Designer): "Brand Designer says it's making my handout but nothing appears",
// and the report she asked for "was ready to send, but there was no button". Six replies in a row said a design was
// starting and carried no card, so nothing was made; two said a report was below with none. Nothing caught any of them:
// no ask-again, no note, no [card-dropped] row. Runs the REAL rules the orchestrator uses.
// Run: npx tsx tests/repro-issue-139.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { NO_CARD_NOTE, missingCardReply, proseReplyLostItsCard } from '../src/utils/confirm-card-reply';

let passed = 0, total = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const REPORTS = [
    'The report is below, and nothing goes to the Be More Swan team until you press the button to send it.',
    "I'm sorry. The report is below, and it goes to the Be More Swan team when you press the button to send it. Once sent, you can follow it under Help & Support.",
    'Your report is ready to send.',
];
const STARTS = [
    'Thanks. Your A5 handout is starting now. When it opens in the editor, you can change any of the words.',
    "Of course. I'll start a fresh handout from your own words. This starts now, and the editor will open with the new design.",
    "I'm starting your new A4 handout now from your own words, with a small, quiet title at the top. The editor will open with the design as it's being made.",
    "I'm sorry. My last message said it was starting, but I never actually sent the new brief through, so there was nothing to appear. That was my mistake. I'm sending it now with your words exactly as agreed. It should show up under \"Being made\" on the Briefs tab.",
    "I'm sorry for the mix-up. Your new A4 handout is going through with this message, using your words exactly as agreed. It should appear under \"Being made\" on the Briefs tab, and the editor will open with it.",
    "I'm sorry. My last two messages said the brief was going through, but it never actually did. It's below now with your words exactly as agreed.",
    "I'm sorry. My last messages promised the brief and never sent it. Your new A4 handout is attached to this message, with your words exactly as agreed.",
];
const NOT_STARTS = [
    'What should it be about? Once you answer, I will start it.',
    "Shall I start it now?",
    'Your handout is on the Briefs tab with one page waiting for you.',
    'Nothing has been made yet. Tell me the words you want on it.',
    "It hasn't started yet, because the wording could not be used.",
    'Calm green suits your business, and white keeps it easy to read.',
    'You can see every design you have asked for on the Briefs tab.',
    'If you want a bigger page, A4 gives each question more room.',
];

(async () => {
    await check('a report said to be there, with none, is asked for again and never left unexplained', () => {
        for (const t of REPORTS) {
            assert.ok(proseReplyLostItsCard(JSON.stringify({ reply: t, uiElement: null }), { content: t, uiElement: null }), t);
            assert.ok(missingCardReply(t, false).endsWith(NO_CARD_NOTE), t);
            assert.strictEqual(missingCardReply(t, true), t);
        }
        for (const t of ["Tell me what happened and I'll have the report below for you to check.", 'Your report is on the Help page.']) assert.strictEqual(missingCardReply(t, false), t);
    });

    await check('every reply that said a design was starting is caught, and honest replies are not', async () => {
        const { replyClaimsDesignStart } = await import('../src/utils/design-start-claim');
        for (const t of STARTS) assert.ok(replyClaimsDesignStart(t), t);
        for (const t of NOT_STARTS) assert.ok(!replyClaimsDesignStart(t), t);
    });

    await check('what is left says plainly that nothing started, and claims nothing', async () => {
        const { DESIGN_NOT_STARTED_NOTE, DESIGN_WAITING_NOTE, replyClaimsDesignStart, withoutDesignStartClaims } = await import('../src/utils/design-start-claim');
        for (const t of STARTS) {
            const shown = withoutDesignStartClaims(t, DESIGN_NOT_STARTED_NOTE);
            assert.ok(shown.endsWith(DESIGN_NOT_STARTED_NOTE) && !replyClaimsDesignStart(shown), shown);
            assert.strictEqual(missingCardReply(shown, false), shown, 'one note, not two');
        }
        assert.ok(!replyClaimsDesignStart(DESIGN_WAITING_NOTE));
    });

    await check('the chat asks once more for the design, only for the Brand Designer and not while one is being made', () => {
        const chat = readFileSync(new URL('../netlify/functions/chat-orchestrator.ts', import.meta.url), 'utf8');
        const claim = chat.slice(chat.indexOf('const designClaim ='), chat.indexOf('const reportRetry ='));
        assert.ok(claim.includes('route === ROUTES.brand_designer && !parsed.uiElement') && claim.includes("eq(visualBriefs.status, 'generating')") && claim.includes('eq(visualBriefs.organisationId, orgId)'));
        assert.ok(chat.includes('strictProse || lostCard || designClaim || reportRetry') && chat.includes('designClaim ? DESIGN_START_RETRY'));
        assert.ok(chat.indexOf('await startDesignFromChat(db') < chat.indexOf('designNotStarted = true'), 'judged after the start was tried');
    });

    console.log(`\n${passed}/${total} passed`);
})();
