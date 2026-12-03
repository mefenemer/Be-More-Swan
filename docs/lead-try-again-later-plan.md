# "Try again later" for No reply leads — plan (2026-12-02)

Feature request #82 follow-up (docs/lead-board-plan.md §4, owner decision 1). **BUILT 2026-12-02 on
`feat/lead-try-again`** (owner: "Yes, build it"). Owner decisions in §6. What changed from this design is in §7.

## 1. What it does

A lead in **Closed › No reply** (the whole follow-up plan ran, nobody answered) gets a **Try again
later** button. After a set gap since the last email, pressing it puts the lead back in **To approve**
with a **fresh** first email written for a second approach. Nothing is sent until the user approves
it, exactly like a first approach.

Never offered for: Opted out, Lost, Not a fit, turned down, erased, do-not-contact, a suppressed
address, or a lead whose gap has not passed yet (the button says when it will be available).

## 2. Why it is not a one-line change

1. **The stage rule never returns a sent lead to To approve.** `leadOutreachPhase`
   (`src/config/lead-outreach-phase.ts`) treats a lead with a thread, or with `data.outreachSentAt`,
   as sent; after the plan ends it is `finished/no_reply`. `outreachSentAt` is kept on purpose — it is
   the sales cycle's start date (goal metrics, revenue ledger). The board group is a cached copy of
   that rule (`src/config/lead-board-stage.ts` → `assistant_records.board_stage`).
2. **Re-using the old thread is unsafe.** `openLeadThread` (`src/utils/lead-threads.ts`) reuses the
   newest non-`closed` thread for the lead. A `stalled` No reply thread would be reused, and its
   `reply_token`/unsubscribe would belong to round 1. The 2026-08-24 fix forks a new thread only when
   the ADDRESS changes; a second approach to the same address needs its own thread too, so replies
   and unsubscribes attach to the round they answer.
3. **`send_outreach` overwrites `outreachSentAt`** on send (`lead-generation.ts` ~1690), which would
   move the sales-cycle start date to round 2.
4. **Follow-ups are one enrolment per thread** (`sequence_enrolments_thread_uidx`); round 2 must get
   its own, and round 1's (completed) must stay as history.

## 3. Proposed design

### Data (additive, no SQL needed for the rule; one optional index)
On the lead's `data` (jsonb, no migration):
- `outreachRound`: 1 when absent; 2 after Try again later (cap decided in §6).
- `roundStartedAt`: when the current round began (Try again later pressed).
- `firstOutreachSentAt`: copied from `outreachSentAt` the first time a round 2 starts, so the
  sales-cycle start date never moves. Readers of the start date switch to
  `firstOutreachSentAt ?? outreachSentAt` (goal metrics, `lead-generation.ts` ~123–150, ledger).

On `lead_threads`: no new column. "Which round a thread belongs to" = threads created at or after
`roundStartedAt` (createdAt comparison), which the phase rule and the board already order by.

### The stage rule
In `leadOutreachPhase`, before step 5 ("sent"):
- if `data.outreachRound >= 2` and the newest thread was created BEFORE `data.roundStartedAt`, treat
  the lead as **not sent in this round**: `to_approve/review` (or `send_yourself` when approved).
  The old thread's state and enrolment are ignored for the phase (they are round 1's).
- once round 2's first email goes, a new thread exists (created after `roundStartedAt`) and the
  rule works exactly as today.
The refresher needs no change: the button's write changes `data`, the record trigger marks the lead,
and the board moves it. Tests: every round-2 case in `tests/lead-outreach-phase.test.ts` and
`tests/lead-board-stage.test.ts`.

### Threads and sending
- `openLeadThread` gains `newRound: boolean`. When true it never reuses a thread created before
  `roundStartedAt` — it inserts a new thread (new `reply_token`, current address). `send_outreach`
  passes `newRound` when `data.outreachRound >= 2` and no thread exists since `roundStartedAt`.
- `send_outreach` writes `outreachSentAt` as today but first copies the original into
  `firstOutreachSentAt` when that is absent and `outreachRound >= 2`.
- The follow-up plan enrols the NEW thread (one enrolment per thread already guarantees no double
  chase); round 1's enrolment stays `completed`.
- Round 1's thread stays open for an inbound reply: a late reply to round 1 still moves the lead to
  Replied (the newest thread with an inbound message wins — add that rule explicitly).

### The action
`lead-generation.ts` new action `try_again` `{ assistantId, recordId }`:
- server checks: lead's board group is `closed/no_reply`; not erased; `evaluateDoNotContact` clear;
  `checkSuppression` clear for the current address; gap since the last outbound message ≥ the
  setting; round < cap. Each refusal returns a plain reason (the button shows it).
- writes `outreachRound`, `roundStartedAt`, `firstOutreachSentAt` (if absent), `approvalStatus:
  'pending_approval'`, `outreachStage: 'review'`, clears `outreachDraftedAt`, and drafts a fresh
  first email with a **second-approach** prompt (it must not pretend to be a first contact: "I wrote
  in March…" style, still under 75 words, permission-asking). Task cost: one draft (as improve_draft).
- Board: Closed rows with group `no_reply` get the button (row next step + panel); the board row
  carries `lastOutboundAt` so the button can say "Available from 3 March" before the gap. Bulk: see §6.
- Chat parity: a `try_again` lead_action_proposal (`src/utils/chat-lead-action.ts`), blocked with the
  same reasons.

### Metrics
- "Qualified leads", "reply rate" and won counts must not double-count a lead: count the LEAD once,
  with the reply rate per round optional (§6).

## 4. What it costs to build
One PR, medium: phase rule + board stage + thread fork flag + action + prompt + board/chat UI + tests.
No SQL (an index on `lead_threads (assistant_record_id, created_at)` exists via `lead_threads_record_idx`
ordering; add one only if the volume test says so).

## 5. Risks
- Emailing someone a second time is a stronger act than the first: the gap, the suppression check at
  press time AND at send time, and a cap are the protections.
- A late round-1 reply after round 2 started must still be seen (rule above), or a reply is missed.

## 6. Decisions for the owner

**DECIDED by the owner 2026-12-02 (yes to all five):** **90 days**; **one second approach only**;
**bulk yes, capped at 10 per click** (each drafts; sending then obeys the 50-a-day cap); **count the
lead once** in the reply rate, plus a "Replied after trying again: N" line in Results; **mention the
first email lightly** ("I got in touch in March about…").

1. **Gap** before Try again later is available: 60, 90 or 180 days after the last email?
2. **Cap**: one second approach only (round 2), or allow a third?
3. **Bulk**: allow "Try again later" on several No reply leads at once (capped like research at 10,
   because each one drafts an email), or one at a time only?
4. **Metrics**: is a round-2 reply counted in the reply rate as a reply to that lead (once), or per round?
5. **Wording**: should the second-approach email mention the first one ("I got in touch in March")
   or read as a fresh, unrelated note?

## 7. As built (2026-12-02)

- Rules in `src/config/lead-try-again.ts` (gap 90, max round 2, bulk 10, `tryAgainBlock`, `secondApproachBlock`).
- **Simpler than §3 on one point:** `try_again` MOVES the first send's `outreachSentAt` / `outreachSentVia`
  into `data.previousApproaches` (with the first email's subject and words) and keeps the start date in
  `firstOutreachSentAt`. So every existing "has this lead been emailed?" check (improve, chat cards, the
  next-step rule, the queue) reads this round without being taught about rounds. Only the places that
  look at THREADS needed to know: the stage rule (step 5, new `threadCreatedAt` input; a late reply to
  round 1 still wins), `openLeadThread` (`notBefore`), and the background sender / run API
  (`roundStartSql`).
- The draft is metered like a preview (`meterInteraction 'helpers'`), after the rules, do-not-contact
  and suppression checks.
- Board: Closed › No reply rows show "Try again later" (or "Try again from 3 Mar" / "No reply, tried
  twice"); the panel's main button; bulk on a Closed selection, up to 10.
- Chat: `try_again` lead action (one lead per card); the snapshot lists CLOSED › NO REPLY with when each
  can be tried.
- Results: the Reply Rate card's line adds "Replied after trying again: N" (still one lead in the rate).
- No SQL.
