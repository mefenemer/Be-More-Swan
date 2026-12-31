// The server never lets a reply say a report went to Be More Swan unless its card was sent (prod 2026-11-29, org 37,
// Video Producer: four reports "on their way to the Be More Swan team", none sent). Narrow on purpose (review of #960):
// only in a chat about a report, only the claiming sentence is taken out, and ordinary replies that name Be More Swan
// are left alone.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { replyClaimsReportSent, reportCardState, reportClaimNeedsCard, reportClaimReply, reportTalk, REPORT_CARD_READY_NOTE, REPORT_CARD_WAITING_NOTE, REPORT_NOT_SENT_NOTE } from '../src/utils/report-sent-claim';

const PROD_1 = 'Thanks, Mark. The report is on its way to the Be More Swan team, so they can look into why I couldn\'t read that YouTube link. You don\'t need to do anything else for it.';
const PROD_2 = 'Thanks, Mark. The truncated paste report is on its way to the Be More Swan team.\n\nIn the meantime, paste it in parts.';

// ── Claims
for (const s of [
    PROD_1, PROD_2,
    'Done — I\'ve raised that bug report with Be More Swan.',
    'Your feature request has been sent.',
    'I\'ve logged all four with the Be More Swan team.',
    'I\'ve sent your idea to the Be More Swan developers.',
    'The Be More Swan team has received your report.',
    'Thanks! Sent to support.',
    'I passed it on to Be More Swan, so they\'ll look at it.',
    'Got it — I have submitted your bug report.',
    // Shapes the first version missed (review of #960).
    'Sent! The Be More Swan team will look at it.',
    'Your bug report went to Be More Swan.',
    'I\'ve let the Be More Swan team know.',
    'All four are with the Be More Swan team now.',
    'Reported to Be More Swan.',
    'It\'s been sent to Be More Swan, nothing else needed from you.',
    // Second review of #960.
    'Done, it\'s with Be More Swan now.',
    'Be More Swan now has your report.',
    'Your report has been received by Be More Swan.',
    'Thanks, it\'s on the Be More Swan team\'s list now.',
    'Done — that\'s with the Be More Swan team now.',
]) assert.strictEqual(replyClaimsReportSent(s), true, s);

// ── Offers, conditions, denials, questions, and how-it-works answers
for (const s of [
    'Here\'s what will go to the Be More Swan team. I\'ll only raise it once you confirm.',
    'I can send this bug report to Be More Swan for you.',
    'Once you press Send report, it goes to the Be More Swan team.',
    'Nothing has been sent to Be More Swan yet.',
    'Your bug report hasn\'t been sent — you pressed Don\'t send.',
    'It was not sent to Be More Swan.',
    'Shall I send this to Be More Swan?',
    'Want me to raise a bug report with Be More Swan?',
    'Should this go to Be More Swan as a feature request?',
    'Feature requests are logged on the Be More Swan roadmap.',
    'Bug reports are sent to the developers, who reply by email.',
    // Not about us, even in a report chat (no bare "it"/"them").
    'I\'ve sent it to the team in Team Chat.',
    'I\'ve sent them to your inbox to check.',
    'It went to your spam folder, by the look of it.',
]) assert.strictEqual(replyClaimsReportSent(s), false, s);

// ── reportTalk: the gate. Ordinary replies in ordinary chats never reach the claim check.
assert.strictEqual(reportTalk({ typed: 'Please raise a bug report: the chat cuts off my paste.', history: [], cardRecent: false }), true);
assert.strictEqual(reportTalk({ typed: 'confirmed', history: [{ content: 'Here\'s what will be sent to the Be More Swan team. I\'ll only raise it once you confirm.' }], cardRecent: false }), true);
assert.strictEqual(reportTalk({ typed: 'can you add this as a feature request', history: [], cardRecent: false }), true);
assert.strictEqual(reportTalk({ typed: 'thanks', history: [], cardRecent: true }), true);
assert.strictEqual(reportTalk({ typed: 'thanks', history: [], cardRecent: false }), false);
for (const typed of ['Tell the team the shoot moved to Friday', 'Send it to the team in Team Chat', 'Draft a post about our product team', 'Our support team is overwhelmed, write a job ad', 'send review requests to last week\'s customers', 'what did my monthly report say?', 'log three content ideas for next week', 'post this to the team in Team Chat', 'make me a video about bed bugs']) {
    assert.strictEqual(reportTalk({ typed, history: [], cardRecent: false }), false, typed);
}
// The reviewer's false positives: in a chat that isn't about a report, each one is kept word for word.
for (const s of [
    'Your review requests were sent. Replies will show in Be More Swan under Reviews.',
    'I\'ve logged three content ideas for next week. You\'ll see them in Be More Swan on the Plan tab.',
    'I\'ve passed it on to the team in Team Chat. Be More Swan will notify you.',
    'Your report is on its way — the PDF will be in Be More Swan under My Content.',
    'The monthly report was sent to your inbox from Be More Swan.',
    'The issue was raised by Sam in the meeting about Be More Swan pricing.',
]) {
    const talk = reportTalk({ typed: 'ok thanks', history: [{ content: 'Here you go.' }], cardRecent: false });
    assert.strictEqual(reportClaimReply(s, { talk, hasSupportCard: false, state: 'none' }), s, s);
    assert.strictEqual(reportClaimNeedsCard(s, { talk, uiElement: null, state: 'none' }), false, s);
}

// ── reportCardState: the latest report card, read from the whole chat
assert.strictEqual(reportCardState(null), 'none');
assert.strictEqual(reportCardState({ type: 'other_card' }), 'none');
assert.strictEqual(reportCardState({ type: 'mentor_support_request' }), 'unanswered');
assert.strictEqual(reportCardState({ type: 'mentor_support_request', outcome: { status: 'applied' } }), 'sent');
assert.strictEqual(reportCardState({ type: 'mentor_support_request', outcome: { status: 'not_now' } }), 'declined');
assert.strictEqual(reportCardState({ type: 'mentor_support_request', outcome: { status: 'failed' } }), 'declined');

// ── reportClaimReply: only the claim goes; the rest of the reply stays
{
    const out = reportClaimReply(PROD_2, { talk: true, hasSupportCard: false, state: 'none' });
    assert.ok(!/on its way/.test(out), out);
    assert.ok(out.includes('In the meantime, paste it in parts.'), out);
    assert.ok(out.includes('Thanks, Mark.'), out);
    assert.ok(out.endsWith(REPORT_NOT_SENT_NOTE), out);
}
assert.strictEqual(reportClaimReply('The report is on its way to the Be More Swan team.', { talk: true, hasSupportCard: false, state: 'declined' }), REPORT_NOT_SENT_NOTE);
// Beside the report card: the claim goes, the reply points at the card.
{
    const out = reportClaimReply('Here it is. Your bug report has been sent to Be More Swan.', { talk: true, hasSupportCard: true, state: 'none' });
    assert.strictEqual(out, `Here it is.\n\n${REPORT_CARD_READY_NOTE}`);
}
// A card that was sent, or a failed read: kept.
assert.strictEqual(reportClaimReply(PROD_1, { talk: true, hasSupportCard: false, state: 'sent' }), PROD_1);
assert.strictEqual(reportClaimReply(PROD_1, { talk: true, hasSupportCard: false, state: 'unknown' }), PROD_1);
// The card is on screen, unpressed; the user typed "confirmed" and the model said "sent" (second review of #960).
assert.strictEqual(reportClaimReply('Done — it\'s been sent to the Be More Swan team.', { talk: true, hasSupportCard: false, state: 'unanswered' }), REPORT_CARD_WAITING_NOTE);
// Removed by position: the same words inside another sentence stay.
{
    const out = reportClaimReply('Your report "Sent!" label shows on the card. Sent!', { talk: true, hasSupportCard: false, state: 'none' });
    assert.strictEqual(out, `Your report "Sent!" label shows on the card.\n\n${REPORT_NOT_SENT_NOTE}`);
}
// Not in a report chat: kept.
assert.strictEqual(reportClaimReply(PROD_1, { talk: false, hasSupportCard: false, state: 'none' }), PROD_1);

// ── reportClaimNeedsCard
assert.strictEqual(reportClaimNeedsCard(PROD_1, { talk: true, uiElement: null, state: 'none' }), true);
assert.strictEqual(reportClaimNeedsCard(PROD_1, { talk: true, uiElement: null, state: 'declined' }), true);
assert.strictEqual(reportClaimNeedsCard(PROD_1, { talk: true, uiElement: { type: 'x' }, state: 'none' }), false);
assert.strictEqual(reportClaimNeedsCard(PROD_1, { talk: true, uiElement: null, state: 'unanswered' }), false);
assert.strictEqual(reportClaimNeedsCard(PROD_1, { talk: false, uiElement: null, state: 'none' }), false);

// ── chat-orchestrator wires it: card state from the whole chat, the gate, the retry and its keep rule, the guard
{
    const src = readFileSync('netlify/functions/chat-orchestrator.ts', 'utf8');
    for (const marker of [
        "sql`${chatMessages.uiElementJson}->>'type' = ${SUPPORT_CARD_TYPE}`",
        'reportTalk({ typed, history, cardRecent: reportCardRecent })',
        "reportState = 'unknown';",
        "if (reportState === 'unanswered' && !reportCardRecent) reportState = 'none';",
        'reportClaimNeedsCard(parsed.content, { talk, uiElement: parsed.uiElement, state: reportState })',
        'reportRetry ? REPORT_CARD_RETRY : designClaim ? DESIGN_START_RETRY : CARD_FORMAT_RETRY',
        't === SUPPORT_CARD_TYPE || (!reparsed.uiElement && reparsed.content.trim() && !replyClaimsReportSent(reparsed.content))',
        'reportClaimReply(content, { talk, hasSupportCard, state: reportState })',
    ]) assert.ok(src.includes(marker), marker);
}

console.log('report-sent-claim: ok');
