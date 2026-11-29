// The server never lets a reply say a report went to Be More Swan unless its card was sent (prod 2026-11-29, org 37).
import assert from 'node:assert';
import { replyClaimsReportSent, latestReportCardSent, reportClaimReply, reportClaimNeedsCard, REPORT_NOT_SENT_REPLY, REPORT_CARD_READY_REPLY } from '../src/utils/report-sent-claim';
import { readFileSync } from 'node:fs';

// ── replyClaimsReportSent
{
    // catches the prod 2026-11-29 replies
    {
        assert.strictEqual(replyClaimsReportSent('Thanks, Mark. The report is on its way to the Be More Swan team, so they can look into why I couldn\'t read that YouTube link. You don\'t need to do anything else for it.'), true);
        assert.strictEqual(replyClaimsReportSent('Thanks, Mark. The truncated paste report is on its way to the Be More Swan team.\n\nIn the meantime, paste it in parts.'), true);
    }
    // catches other ways of saying it
    {
        for (const s of [
            'Done — I\'ve raised that bug report with Be More Swan.',
            'Your feature request has been sent.',
            'I\'ve logged all four with the Be More Swan team.',
            'I\'ve sent your idea to the Be More Swan developers.',
            'Be More Swan support has it now. The team has received your report.',
            'Thanks! Sent to support.',
            'I passed it on to Be More Swan, so they\'ll look at it.',
            'Got it — I have submitted your bug report.',
        ]) assert.strictEqual(replyClaimsReportSent(s), true, s);
    }
    // keeps offers, conditions, denials and questions
    {
        for (const s of [
            'Here\'s what will go to the Be More Swan team. I\'ll only raise it once you confirm.',
            'I can send this bug report to Be More Swan for you.',
            'Once you press Send report, it goes to the Be More Swan team.',
            'Nothing has been sent to Be More Swan yet.',
            'Your bug report hasn\'t been sent — you pressed Don\'t send.',
            'Shall I send this to Be More Swan?',
            'Want me to raise a bug report with Be More Swan?',
            'Should this go to Be More Swan as a feature request?',
        ]) assert.strictEqual(replyClaimsReportSent(s), false, s);
    }
    // keeps replies that are not about a report to us
    {
        for (const s of [
            'The pricing issue was raised by Sam, and the team agreed to revisit it in March.',
            'Your post about bed bugs is on its way to Facebook.',
            'Your video is on its way — rendering takes about two minutes.',
            'I\'ve logged three content ideas for next week.',
            'I\'ve passed it on to the team in Team Chat.',
            'Your post was sent to LinkedIn. In Be More Swan, you can see it under Published.',
            'I\'ve sent the newsletter draft to your inbox to check.',
        ]) assert.strictEqual(replyClaimsReportSent(s), false, s);
    }
}

// ── latestReportCardSent
{
    const card = (outcome?: string) => ({ role: 'assistant', uiElementJson: { type: 'mentor_support_request', summary: 'x', ...(outcome ? { outcome: { status: outcome } } : {}) } });
    // is true only when the latest report card was sent
    {
        assert.strictEqual(latestReportCardSent([]), false);
        assert.strictEqual(latestReportCardSent([{ role: 'assistant', uiElementJson: null }]), false);
        assert.strictEqual(latestReportCardSent([card()]), false);
        assert.strictEqual(latestReportCardSent([card('not_now')]), false);
        assert.strictEqual(latestReportCardSent([card('failed')]), false);
        assert.strictEqual(latestReportCardSent([card('applied')]), true);
        assert.strictEqual(latestReportCardSent([card('applied'), { role: 'user', uiElementJson: null }, { role: 'assistant', uiElementJson: { type: 'other_card' } }]), true);
        assert.strictEqual(latestReportCardSent([card('applied'), card()]), false);
        assert.strictEqual(latestReportCardSent([card('not_now'), card('applied')]), true);
    }
}

// ── reportClaimReply
{
    const claim = 'Thanks, Mark. The report is on its way to the Be More Swan team.';
    // replaces a claim with no card and nothing sent
    {
        assert.strictEqual(reportClaimReply(claim, { hasSupportCard: false, latestSent: false }), REPORT_NOT_SENT_REPLY);
    }
    // points at the card when one came with the reply
    {
        assert.strictEqual(reportClaimReply(claim, { hasSupportCard: true, latestSent: true }), REPORT_CARD_READY_REPLY);
    }
    // keeps the claim when the latest card really was sent
    {
        assert.strictEqual(reportClaimReply(claim, { hasSupportCard: false, latestSent: true }), claim);
    }
    // keeps a reply that claims nothing
    {
        assert.strictEqual(reportClaimReply('Here it is. Press Send report on the card below when you are happy.', { hasSupportCard: false, latestSent: false }), 'Here it is. Press Send report on the card below when you are happy.');
    }
    // asks for the card only when none came and none was sent
    {
        assert.strictEqual(reportClaimNeedsCard(claim, { uiElement: null, latestSent: false }), true);
        assert.strictEqual(reportClaimNeedsCard(claim, { uiElement: { type: 'x' }, latestSent: false }), false);
        assert.strictEqual(reportClaimNeedsCard(claim, { uiElement: null, latestSent: true }), false);
    }
}

// ── chat-orchestrator wires the guard
{
    const src = readFileSync('netlify/functions/chat-orchestrator.ts', 'utf8');
    // retries for the card, then guards the reply
    {
        assert.ok(src.includes('reportClaimNeedsCard(parsed.content'));
        assert.ok(src.includes('REPORT_CARD_RETRY'));
        assert.ok(src.includes('reportClaimReply(content, {'));
    }
}

console.log('report-sent-claim: ok');
