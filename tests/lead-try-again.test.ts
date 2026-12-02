// tests/lead-try-again.test.ts
// "Try again later" for Closed › No reply leads (docs/lead-try-again-later-plan.md; owner decisions
// 2026-12-02: 90 days, one second approach, bulk up to 10, reply rate counts the lead once + a
// "Replied after trying again" line, the new email mentions the first lightly).
//
// Pinned:
//   1. the rules (src/config/lead-try-again.ts): gap, cap, group, erasure, the second-approach prompt;
//   2. the stage rule: a second approach not yet sent is To approve, the first round's thread and
//      finished follow-ups are ignored, a late reply to round 1 still wins, round 2's own send counts;
//   3. the send path: a second approach never reuses round 1's thread (reply token / unsubscribe);
//   4. try_again moves the first send's stamp into history, keeps the sales-cycle start, drafts fresh,
//      checks do-not-contact and suppression before drafting, and sends nothing;
//   5. the queue code, board, chat and Results all know about the second round.
//
// Run:  npx tsx tests/lead-try-again.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { TRY_AGAIN_BULK_MAX, TRY_AGAIN_GAP_DAYS, TRY_AGAIN_MAX_ROUND, secondApproachBlock, tryAgainAvailableFrom, tryAgainBlock } from '../src/config/lead-try-again';
import { leadOutreachPhase } from '../src/config/lead-outreach-phase';
import { leadBoardStage } from '../src/config/lead-board-stage';
import { buildLeadPerformance } from '../src/utils/lead-performance';
import { LEAD_ACTIONS } from '../src/utils/chat-lead-action';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

console.log('Try again later — the rules');
const now = new Date('2026-12-02T12:00:00Z');
const old = new Date('2026-08-01T10:00:00Z');      // > 90 days before `now`
const recent = new Date('2026-11-01T10:00:00Z');   // < 90 days

check('owner decisions: 90 days, round 2 at most, 10 per click', () => {
    assert.strictEqual(TRY_AGAIN_GAP_DAYS, 90);
    assert.strictEqual(TRY_AGAIN_MAX_ROUND, 2);
    assert.strictEqual(TRY_AGAIN_BULK_MAX, 10);
});
check('a No reply lead last emailed 90+ days ago can be tried again', () => {
    assert.strictEqual(tryAgainBlock({ group: 'no_reply', round: undefined, erased: false, lastOutboundAt: old, now }), null);
});
check('too soon says from when; exactly 90 days is allowed', () => {
    const b = tryAgainBlock({ group: 'no_reply', round: 1, erased: false, lastOutboundAt: recent, now });
    assert.strictEqual(b?.code, 'too_soon');
    assert.strictEqual(b?.availableFrom, '2027-01-30T10:00:00.000Z');
    assert.ok(b?.message.includes('30 January 2027'), b?.message);
    const edge = new Date(now.getTime() - 90 * 86_400_000);
    assert.strictEqual(tryAgainBlock({ group: 'no_reply', round: 1, erased: false, lastOutboundAt: edge, now }), null);
    assert.strictEqual(tryAgainAvailableFrom(null), null);
});
check('never a third approach, never outside No reply, never an erased prospect', () => {
    assert.strictEqual(tryAgainBlock({ group: 'no_reply', round: 2, erased: false, lastOutboundAt: old, now })?.code, 'already_tried');
    for (const g of ['lost', 'opted_out', 'archived', 'disqualified', 'chasing', 'won', null]) {
        assert.strictEqual(tryAgainBlock({ group: g, round: 1, erased: false, lastOutboundAt: old, now })?.code, 'not_no_reply', String(g));
    }
    assert.strictEqual(tryAgainBlock({ group: 'no_reply', round: 1, erased: true, lastOutboundAt: old, now })?.code, 'erased');
    assert.strictEqual(tryAgainBlock({ group: 'no_reply', round: 1, erased: false, lastOutboundAt: null, now })?.code, 'never_emailed');
});
check('the second-approach prompt mentions the first email lightly and forbids guilt and "following up"', () => {
    const p = secondApproachBlock({ sentAt: '2026-03-10T10:00:00Z', subject: 'Films for retreats', body: 'Hi Jo…' });
    assert.ok(p.includes('THIS IS A SECOND APPROACH') && p.includes('in March'));
    assert.ok(p.includes('Mention the earlier email ONCE and lightly'));
    assert.ok(p.includes('never say "just following up"'));
    assert.ok(p.includes('under 75 words, no link'));
    assert.ok(p.includes('Subject: Films for retreats'));
});

console.log('The stage rule — round 2');
const r1Thread = '2026-08-01T10:00:00.000Z';
const roundStart = '2026-12-01T09:00:00.000Z';
const round2 = { contactEmail: 'jo@x.example', outreachDraft: { body: 'Hi again' }, outreachStage: 'review', outreachRound: 2, roundStartedAt: roundStart };
check('a second approach not yet sent is To approve, though round 1 stalled', () => {
    const r = leadBoardStage({ approvalStatus: 'pending_approval', data: round2, threadState: 'stalled', threadCreatedAt: r1Thread, enrolment: { state: 'completed' } });
    assert.deepStrictEqual(r, { stage: 'to_approve', group: 'review', needsAttention: false });
});
check('round 1’s halted follow-ups no longer flag "needs fixing"', () => {
    const r = leadOutreachPhase({ approvalStatus: 'pending_approval', data: round2, threadState: 'open', threadCreatedAt: r1Thread, enrolment: { state: 'halted', haltReason: 'not_connected' } });
    assert.strictEqual(r.needsAttention, false);
    assert.strictEqual(r.group, 'review');
});
check('a late reply to round 1 still wins', () => {
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: round2, threadState: 'replied', threadCreatedAt: r1Thread }).stage, 'replied');
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data: round2, threadState: 'closed', threadCreatedAt: r1Thread }).group, 'opted_out');
});
check('once round 2 is sent, its own thread drives the stage', () => {
    const sent = { ...round2, outreachSentAt: '2026-12-02T10:00:00.000Z', outreachSentVia: 'google' };
    const r = leadBoardStage({ approvalStatus: 'scheduled', data: sent, threadState: 'open', threadCreatedAt: '2026-12-02T10:00:00.000Z', enrolment: { state: 'active' } });
    assert.deepStrictEqual(r, { stage: 'emailed', group: 'chasing', needsAttention: false });
    assert.strictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: sent, threadState: 'stalled', threadCreatedAt: '2026-12-02T10:00:00.000Z', enrolment: { state: 'completed' } }).group, 'no_reply');
});
check('a first approach is unchanged (no round fields)', () => {
    const d = { contactEmail: 'a@x.example', outreachSentAt: r1Thread };
    assert.strictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: d, threadState: 'stalled', threadCreatedAt: r1Thread, enrolment: { state: 'completed' } }).group, 'no_reply');
});
check('the browser copy of the rule is regenerated, and the refresher passes the thread date', () => {
    assert.ok(read('src/generated/platform-constants.js').includes('roundStartedAt'));
    const ref = read('src/lib/lead-board-stage.ts');
    assert.ok(ref.includes('createdAt: leadThreads.createdAt') && ref.includes('threadCreatedAt: thread?.createdAt ?? null'));
    assert.ok(read('netlify/functions/lead-threads.ts').includes('threadCreatedAt: t.createdAt ?? null'));
});

console.log('The send path and the action');
const LG = read('netlify/functions/lead-generation.ts');
check('a second approach never reuses round 1’s thread', () => {
    const lt = read('src/utils/lead-threads.ts');
    assert.ok(lt.includes('notBefore?: Date | null;'));
    assert.ok(lt.includes('existing.createdAt.getTime() < input.notBefore.getTime()') && lt.includes("existing.state !== 'closed' && !fromEarlierRound"));
    assert.ok(LG.includes('notBefore: roundStart && !Number.isNaN(roundStart.getTime()) ? roundStart : null,'));
});
const act = LG.slice(LG.indexOf("if (action === 'try_again') {"), LG.indexOf("if (action === 'improve_draft') {"));
check('try_again checks the rules, do-not-contact and suppression BEFORE drafting (and metering)', () => {
    const iBlock = act.indexOf('const block = tryAgainBlock(');
    const iDnc = act.indexOf('evaluateDoNotContact(data)');
    const iSupp = act.indexOf('await checkSuppression(db, orgId, recipient)');
    const iMeter = act.indexOf("await meterInteraction(db, orgId, 'helpers')");
    const iDraft = act.indexOf('await leadCall(');
    assert.ok(iBlock > 0 && iBlock < iDnc && iDnc < iSupp && iSupp < iMeter && iMeter < iDraft);
});
check('try_again moves the first send into history, keeps the cycle start, and sends nothing', () => {
    assert.ok(act.includes('outreachSentAt: _sentAt, outreachSentVia: _sentVia, outreachDraftedAt: _drafted, outreachQueuedAt: _queued,'));
    assert.ok(act.includes('previousApproaches: [...history, {'));
    assert.ok(act.includes('firstOutreachSentAt: typeof freshData.firstOutreachSentAt === \'string\' ? freshData.firstOutreachSentAt : firstSentAt,'));
    assert.ok(act.includes('outreachRound: 2,') && act.includes('roundStartedAt: startedAt,'));
    assert.ok(act.includes("approvalStatus: 'pending_approval', scheduledFor: null"));
    assert.ok(!/sendGmailMessage|sendOutlookMessage|openLeadThread/.test(act), 'nothing is sent');
    assert.ok(LG.includes("const first = typeof data.firstOutreachSentAt === 'string' ? data.firstOutreachSentAt : data.outreachSentAt;"), 'sales cycle start');
});
check('the queue code only counts this round’s threads as "emailed"', () => {
    const W = read('netlify/functions/process-lead-sends.ts');
    assert.strictEqual((W.match(/t\.created_at >= \$\{roundStartSql\('r'\)\}/g) || []).length, 3);
    assert.ok(read('netlify/functions/lead-send-jobs.ts').includes("AND t.created_at >= ${roundStartSql('r')})"));
    assert.ok(read('src/utils/lead-send-queue.ts').includes("pg_input_is_valid(${col}, 'timestamptz')"));
});

check('review fixes: never to someone who answered since; two clicks can’t undo a send', () => {
    const send = LG.slice(LG.indexOf("if (action === 'send_outreach') {"));
    assert.ok(send.includes("if (Number(data.outreachRound) >= 2) {") && send.includes("t.state IN ('replied', 'closed')") && send.includes("reason: 'answered_since'"));
    assert.ok(send.indexOf("reason: 'answered_since'") < send.indexOf('const thread = await openLeadThread('), 'before anything is sent');
    assert.ok(act.includes(".returning({ id: assistantRecords.id });") && act.includes("if (!written.length) return json(409,"), 'conditional write');
    const C = read('src/utils/chat-lead-action.ts');
    assert.ok(C.includes("if (rec.boardGroup === 'replied') return 'They’ve replied, so this email won’t be sent.") && C.includes("rec.boardGroup === 'replied' ? 'They’ve replied, so it won’t be sent.'"));
    assert.ok(read('netlify/functions/chat-orchestrator.ts').includes(".filter((r) => r.boardGroup !== 'replied' && r.boardGroup !== 'opted_out')"));
    assert.ok(read('netlify/functions/lead-threads.ts').includes("roundStartedAt: typeof d.roundStartedAt === 'string' ? d.roundStartedAt : null,"));
});

console.log('Board, chat and Results');
const ACT = read('src/components/assistant-lead-board-actions.js');
check('the board copies the rules exactly', () => {
    assert.ok(ACT.includes(`const TRY_AGAIN_GAP_DAYS = ${TRY_AGAIN_GAP_DAYS};`) && ACT.includes(`const TRY_AGAIN_BULK_MAX = ${TRY_AGAIN_BULK_MAX};`));
    assert.ok(ACT.includes("if (!row || row.group !== 'no_reply' || Number(row.round || 1) >= 2 || !row.lastEmailAt) return null;"));
});
check('row, panel and bulk (capped at 10) all call try_again', () => {
    assert.ok(ACT.includes("{ key: 'tryagain', label: 'Try again later' }"));
    assert.ok(ACT.includes('if (ids.length > TRY_AGAIN_BULK_MAX) {'));
    assert.ok(ACT.includes("leadGen(assistantId, 'try_again', { recordId: id })") && ACT.includes("leadGen(assistantId, 'try_again', { recordId: row.id })"));
    assert.ok(ACT.includes("primary = btn('tryagain', 'Try again later', true);"));
    const B = read('src/components/assistant-lead-board.js');
    assert.ok(B.includes("return { label: 'Try again later', act: 'tryagain' };") && B.includes("return { text: 'No reply, tried twice' };"));
    const R = read('src/lib/lead-board-read.ts');
    assert.ok(R.includes('lastEmailAt: str(r.last_email_at),') && R.includes("CASE WHEN r.board_group = 'no_reply' THEN"));
});
check('chat: try_again is an action, advertised, blocked by the same rules, and wired to the click', () => {
    assert.ok((LEAD_ACTIONS as readonly string[]).includes('try_again'));
    const O = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(O.includes('"reject" | "try_again" | "set_outcome"') && O.includes('Nine actions:') && O.includes('CLOSED › NO REPLY'));
    const C = read('src/utils/chat-lead-action.ts');
    assert.ok(C.includes("if (req.action === 'try_again') {") && C.includes("if (req.action === 'try_again' && !card.blocked) {"));
    assert.ok(read('src/components/chat-session.js').includes("postActionCall('lead-generation', { action: 'try_again', assistantId: aid, recordId: d.recordId })"));
    assert.ok(read('src/components/disruptive-ui-registry.js').includes("try_again: { head: 'Try this lead again', button: 'Write a new email'"));
});
check('Results: the reply rate counts the lead once, plus "Replied after trying again: N"', () => {
    const base = { discovered: 10, approved: 5, rejected: 1, contacted: 4, replied: 2, optedOut: 0, won: 0, lost: 0, disqualified: 0, wonValueGbp: null };
    const p = buildLeadPerformance({ ...base, repliedAfterTryAgain: 1 });
    assert.strictEqual(p.metrics.replyRate, 0.5, 'still 2 of 4 leads');
    assert.ok(p.trends.replyRate.includes('Replied after trying again: 1'), p.trends.replyRate);
    assert.ok(!buildLeadPerformance(base).trends.replyRate.includes('trying again'));
    assert.ok(read('netlify/functions/get-lead-performance.ts').includes('count(DISTINCT lead_key) FILTER (WHERE after_try_again)::int'));
});

console.log(`\n${passed} passed`);
