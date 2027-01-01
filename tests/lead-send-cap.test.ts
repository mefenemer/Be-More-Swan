// tests/lead-send-cap.test.ts
// Leads board Phase 1b (docs/lead-board-plan.md §4 decision 6): 50 first emails per workspace per
// day, over it QUEUED (never refused), and "Approve & send" over 50 as a background run.
//
// Pinned:
//   1. the schedule (src/config/lead-send-schedule.ts): working days 09:00–17:00 in the workspace's
//      time zone, the day's budget spread over the ticks left, the "about N working days" estimate;
//   2. a waiting lead is Emailed › queued on the board, and never "send it yourself";
//   3. send_outreach enforces the cap AFTER every other gate and BEFORE anything is drafted or sent,
//      queues instead of refusing, answers the worker 'daily_cap', and clears the waiting stamp on send;
//   4. the worker sends only through send_outreach (in-process), as the approver, with a lease, and
//      binds no Date into raw SQL; the run API approves nothing itself;
//   5. the browser: bulk sends count "queued" as done, over 50 starts a background run, the banner
//      offers Stop / Resume, and a waiting lead can be held back.
//
// Run:  npx tsx tests/lead-send-cap.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { MAX_FIRST_EMAILS_PER_ORG_PER_DAY, MAX_SENDS_PER_ORG_PER_DAY } from '../src/config/outreach-sequences';
import { MAX_SENDS_PER_TICK, nextWindowOpen, sendWindow, sendsThisTick, workingDaysFor } from '../src/config/lead-send-schedule';
import { leadBoardStage } from '../src/config/lead-board-stage';
import { leadOutreachPhase } from '../src/config/lead-outreach-phase';
import { LEAD_BOARD_GROUPS } from '../src/config/lead-board-query';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

console.log('Daily first-email cap — the schedule');
const LON = 'Europe/London';

check('the cap is 50 first emails a day, beside the 50 follow-ups', () => {
    assert.strictEqual(MAX_FIRST_EMAILS_PER_ORG_PER_DAY, 50);
    assert.strictEqual(MAX_SENDS_PER_ORG_PER_DAY, 50);
});
check('the window is open on a weekday between 9 and 5, London time (winter = UTC)', () => {
    assert.strictEqual(sendWindow(new Date('2026-12-02T10:00:00Z'), LON).open, true);           // Wed 10:00
    assert.strictEqual(sendWindow(new Date('2026-12-02T08:59:00Z'), LON).open, false);          // before 9
    assert.strictEqual(sendWindow(new Date('2026-12-02T17:00:00Z'), LON).open, false);          // 5pm closes it
    assert.strictEqual(sendWindow(new Date('2026-12-05T10:00:00Z'), LON).open, false);          // Saturday
    assert.strictEqual(sendWindow(new Date('2026-12-02T16:00:00Z'), LON).minutesLeft, 60);
});
check('the window follows the workspace time zone (summer time, New York)', () => {
    assert.strictEqual(sendWindow(new Date('2026-07-01T08:30:00Z'), LON).open, true);           // 09:30 BST
    assert.strictEqual(sendWindow(new Date('2026-12-02T10:00:00Z'), 'America/New_York').open, false); // 05:00 there
    assert.strictEqual(sendWindow(new Date('2026-12-02T15:00:00Z'), 'America/New_York').open, true);  // 10:00 there
});
check('the local day starts at the workspace’s midnight', () => {
    assert.strictEqual(sendWindow(new Date('2026-07-01T12:00:00Z'), LON).dayStart.toISOString(), '2026-06-30T23:00:00.000Z');
});
check('next opening: today at 9 if before it, else the next working day; Friday evening → Monday', () => {
    assert.strictEqual(nextWindowOpen(new Date('2026-12-02T07:00:00Z'), LON).toISOString(), '2026-12-02T09:00:00.000Z');
    assert.strictEqual(nextWindowOpen(new Date('2026-12-02T12:00:00Z'), LON).toISOString(), '2026-12-03T09:00:00.000Z');
    assert.strictEqual(nextWindowOpen(new Date('2026-12-04T18:00:00Z'), LON).toISOString(), '2026-12-07T09:00:00.000Z');
});
check('sends are spread through the day, never all at 9am', () => {
    assert.strictEqual(sendsThisTick(50, 480), 2);       // 9am: 50 over 48 ticks
    assert.strictEqual(sendsThisTick(10, 480), 1);
    assert.strictEqual(sendsThisTick(50, 20), MAX_SENDS_PER_TICK);   // behind late in the day: capped per tick
    assert.strictEqual(sendsThisTick(3, 5), 3);
    assert.strictEqual(sendsThisTick(0, 300), 0);
    assert.strictEqual(sendsThisTick(10, 0), 0);
});
check('"about N working days" for a batch', () => {
    assert.strictEqual(workingDaysFor(1240), 25);
    assert.strictEqual(workingDaysFor(50), 1);
    assert.strictEqual(workingDaysFor(51), 2);
    assert.strictEqual(workingDaysFor(0), 0);
});

console.log('A waiting lead on the board');
const ready = { contactEmail: 'owner@example.com', outreachDraft: { body: 'Hi' } };
check('approved + waiting stamp → Emailed › queued (the app sends it)', () => {
    const data = { ...ready, outreachQueuedAt: '2026-12-02T10:00:00Z' };
    assert.deepStrictEqual(leadOutreachPhase({ approvalStatus: 'approved', data }), { phase: 'to_approve', group: 'queued', needsAttention: false });
    assert.deepStrictEqual(leadBoardStage({ approvalStatus: 'approved', data }), { stage: 'emailed', group: 'queued', needsAttention: false });
    assert.ok((LEAD_BOARD_GROUPS as readonly string[]).includes('queued'));
});
check('the stamp alone (not yet approved) is still To approve; sent wins over waiting', () => {
    const data = { ...ready, outreachQueuedAt: '2026-12-02T10:00:00Z' };
    assert.strictEqual(leadBoardStage({ approvalStatus: 'pending_approval', data }).stage, 'to_approve');
    assert.strictEqual(leadBoardStage({ approvalStatus: 'scheduled', data: { ...data, outreachSentAt: '2026-12-02T11:00:00Z' } }).group, 'outside_app');
    assert.strictEqual(leadBoardStage({ approvalStatus: 'approved', data: ready }).group, 'send_yourself');
});

console.log('send_outreach — the gate');
const LG = read('netlify/functions/lead-generation.ts');
const branch = LG.slice(LG.indexOf("if (action === 'send_outreach') {"), LG.indexOf('// ── Can this assistant actually send anything?'));
check('the cap sits after the task allowance and before checkOnly, drafting and sending', () => {
    const cap = branch.indexOf('const firstCap = await firstEmailCap(db, orgId);');
    assert.ok(cap > 0, 'cap check present');
    assert.ok(branch.indexOf("reason: 'task_limit'") < cap, 'after the task allowance gate');
    assert.ok(cap < branch.indexOf('if (body.checkOnly === true) return json(200, { sent: false, ready: true, to: recipient });'), 'before checkOnly');
    assert.ok(cap < branch.indexOf('const thread = await openLeadThread('), 'before a thread is minted');
    assert.ok(cap < branch.indexOf('await sendGmailMessage('), 'before anything is sent');
});
check('over the cap: the worker waits, checkOnly says it would queue, a send queues', () => {
    assert.ok(branch.includes("if (body.fromQueue === true) return json(200, { sent: false, reason: 'daily_cap', to: recipient });"));
    assert.ok(branch.includes('return json(200, { sent: false, ready: true, wouldQueue: true, to: recipient });'));
    assert.ok(branch.includes("return json(200, { sent: false, queued: true, reason: 'queued', to: recipient, sendsFrom: sendsFrom.toISOString()"));
});
check('a send clears the waiting stamp and marks any queue row sent', () => {
    assert.ok(branch.includes('const { outreachDraftedAt: _wasDrafted, outreachQueuedAt: _wasQueued, ...rest } = data;'));
    assert.ok(branch.includes('await markQueuedSent(db, orgId, recordId);'));
});
check('the count is first emails WE sent today (not "Mark as sent", not replies), failing closed', () => {
    const q = read('src/utils/lead-send-queue.ts');
    assert.ok(q.includes("AND data->>'outreachSentVia' IN ('google', 'microsoft')"));
    assert.ok(q.includes("AND data->>'outreachSentAt' >= ${window.dayStart.toISOString()}"));
    assert.ok(q.includes('let sentToday = MAX_FIRST_EMAILS_PER_ORG_PER_DAY;'), 'an unreadable count means no room');
});

console.log('The worker and the run API');
const W = read('netlify/functions/process-lead-sends.ts');
check('the worker sends only through send_outreach, in-process, as the approver', () => {
    assert.ok(W.includes("import { leadGenerationAction } from './lead-generation';"));
    assert.ok(W.includes("action: 'send_outreach', assistantId: row.ai_assistant_id, recordId: row.assistant_record_id, fromQueue: true"));
    assert.ok(!/sendGmailMessage|sendOutlookMessage/.test(W), 'no second send path');
    assert.ok(W.includes('requireOrgMembership(db, userId, row.organisation_id)') && W.includes('canAccessAssistant(member.assistantIds ?? null, row.ai_assistant_id)'));
});
check('claims with a lease, skips locked rows, never sends a lead already emailed', () => {
    assert.ok(W.includes('FOR UPDATE OF q SKIP LOCKED'));
    assert.ok(W.includes("WHERE q.status = 'sending' AND q.lease_until < now()"));
    assert.ok(W.includes("reason = 'already_sent'"));
});
check('lead-generation exports the post-auth action and the handler still authenticates first', () => {
    assert.ok(LG.includes('export async function leadGenerationAction(db: ReturnType<typeof getDb>, tenant: { organisationId: number; userId: number; canEditClients?: boolean }, event: LeadGenerationRequest)'));
    const head = LG.slice(LG.indexOf('export default withLambda(async (event) => {'), LG.indexOf('export type LeadGenerationRequest'));
    assert.ok(head.indexOf('requireTenant(event, db)') < head.indexOf('return leadGenerationAction('));
});
check('scheduled every 10 minutes on prod, and driven on staging', () => {
    assert.ok(read('netlify.toml').includes('[functions.process-lead-sends]\n  schedule = "*/10 * * * *"'));
    assert.ok(read('.github/workflows/staging-crons.yml').includes('run-lead-sends            600     120'));
    assert.ok(read('netlify/functions/run-lead-sends.ts').includes("if (!secret) {"), 'the HTTP twin fails closed');
});
check('the run API queues only To approve leads never emailed, one run at a time, and approves nothing', () => {
    const J = read('netlify/functions/lead-send-jobs.ts');
    assert.ok(J.includes("AND r.approval_status = 'pending_approval'") && J.includes("NULLIF(r.data->>'outreachSentAt', '') IS NULL"));
    assert.ok(J.includes("code: 'ACTIVE_RUN'"));
    assert.ok(!/approval_status\s*=\s*'approved'/.test(J), 'approval stays on the records endpoint');
    assert.ok(J.includes('canAccessAssistant(ctx.assistantAccess, assistantId)'));
});
check('the SQL is additive, and a lead waits in the queue at most once', () => {
    const S = read('db/z-lead-send-queue.sql');
    assert.ok(S.includes('CREATE UNIQUE INDEX IF NOT EXISTS lead_send_queue_waiting_uidx') && S.includes("WHERE status IN ('queued','sending')"));
    assert.ok(!/\bDROP\b|DELETE FROM|ALTER TABLE assistant_records/.test(S));
});

check('review fixes: never to a decided lead, a paused assistant, or a stopped run; confirmation kept', () => {
    assert.ok(W.includes("if (rec.outcome || rec.board_stage === 'deleted' || rec.approval_status === 'rejected') {"), 'outcome / deleted re-checked before each send');
    assert.ok(LG.includes('await cancelQueuedForOutcome(db, orgId, recordId);'), 'set_outcome takes it out of the queue');
    assert.ok(W.includes("const ASSISTANT_SENDING = sql`a.is_active AND a.archived_at IS NULL AND a.lifecycle_status IN ('ready_for_work', 'working')`;"));
    assert.ok((W.match(/AND \$\{ASSISTANT_SENDING\}/g) || []).length === 2, 'both the org scan and the claim filter on it');
    assert.ok(W.includes("pause_reason = 'assistant_paused'"));
    assert.ok(W.includes("WHERE q.job_id = j.id AND j.status IN ('stopped', 'done') AND q.status = 'queued'"), 'a stopped run leaves nothing waiting');
    assert.ok(W.includes("JOIN lead_messages m ON m.lead_thread_id = t.id AND m.direction = 'outbound'"), 'sent = an outbound message, not a thread');
    assert.ok(W.includes('...(row.confirm_personal ? { confirmPersonal: true } : {})') && LG.includes("confirmPersonal: body.confirmPersonal === true,"));
    assert.ok(read('db/z-lead-send-queue.sql').includes('confirm_personal     BOOLEAN NOT NULL DEFAULT false'));
    assert.ok(W.includes("await createNotification(db, 'lead_send_skipped', {"), 'a single waiting email that will not go is announced');
    assert.ok(read('netlify.toml').includes('[functions.run-lead-sends]\n  timeout = 26'));
});

check('a send that failed after the thread was minted is never retried (no duplicate cold email)', () => {
    const i = W.indexOf('if (status !== 200) {');
    assert.ok(i > 0 && i < W.indexOf('if ((status === 200 && reason && RETRY_REASONS.has(reason)) || status !== 200) {'), 'checked before the retry');
    assert.ok(W.includes("await skip(db, row, 'send_uncertain', null, false);"));
    assert.ok(W.includes("if ((!row.job_id || reason === 'send_uncertain') && row.created_by) {"), 'the approver is told to check Sent');
    // A tick KILLED mid-send gets nothing back: its expired lease is the signal.
    assert.ok(W.includes("WHERE q.status = 'sending' AND q.lease_until < now()"));
    assert.ok(W.includes("CASE WHEN NULLIF(r.data->>'outreachSentAt', '') IS NOT NULL THEN 'sent'") && W.includes("reason = CASE WHEN x.next_status = 'skipped' THEN 'send_uncertain'"), 'decided in one statement: no gap for another tick');
});

console.log('The browser');
const BULK = read('src/components/lead-bulk-send.js');
const ACT = read('src/components/assistant-lead-board-actions.js');
const BOARD = read('src/components/assistant-lead-board.js');
check('bulk sends count a queued email as done, and say it goes on the next working day', () => {
    assert.ok(BULK.includes('} else if (r.queued) {') && BULK.includes('out.queued.push('));
    assert.ok(ACT.includes('const doneIds = new Set([...(result.sent || []), ...(result.queued || [])].map((s) => s.recordId));'));
});
check('over 50: a background run — start, then approve each through the records endpoint', () => {
    assert.ok(ACT.includes('if (ids.length > SEND_MAX) return backgroundSend(assistantId, ids, progress);'));
    assert.ok(ACT.includes("send(SEND_JOBS, 'POST', { action: 'start', assistantId, ids })"));
    assert.ok(ACT.includes("send(RECORDS, 'PATCH', { id, approvalStatus: 'approved' })"));
    assert.ok(!ACT.includes('Sending larger batches in the background is on its way'));
});
check('the banner shows progress and offers Stop / Resume; a waiting lead can be held back', () => {
    assert.ok(BOARD.includes('Sending in the background: ${fmt(j.sent)} of ${fmt(j.total)} sent'));
    assert.ok(BOARD.includes("btn('stop', 'Stop sending')") && BOARD.includes("btn('resume', 'Resume sending')"));
    assert.ok(ACT.includes("btn('unqueue', 'Don’t send it: back to To approve')"));
    assert.ok(ACT.includes("send(SEND_JOBS, 'POST', { action: 'unqueue', assistantId: ctx.assistantId, recordId: id })"));
});

console.log(`\n${passed} passed`);
