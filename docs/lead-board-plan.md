# Lead Generator: one Leads board — build plan (2026-12-02)

Mock-up: https://claude.ai/artifact/DohG8UHLGqwYsbb9LbetEJ (private to the owner).
Why: the monday.com comparison (2026-12-02). Our Lead Generator spreads one lead over All leads
and Outreach, opens on Searches, and shows five status-like columns. monday feels simple because
it is one board, grouped by stage, one status per row, one obvious button.

Nothing here changes how leads are found, scored, enriched, emailed or chased. It changes how
they are listed, and adds the server paging that a list of thousands needs.

---

## 1. What the user sees

- **Three tabs:** Leads (opens first) · Results · Settings.
- **Find more leads** button → New search, Lead ideas, Discussions, Watch list, Strategy. Each
  opens as it does today, but from the menu rather than as a tab.
- **Needs you** strip: "N emails to approve · N replies to answer". Clicking one shows that group.
- **Groups by stage**, top to bottom: New → To approve → Emailed → Replied → Won → Closed.
  Won and Closed start folded.
- **Row:** Lead (name, type · town, source tag if they came to you) · Stage · Rating · Next step
  button · Updated. Score, approval, "deletes in" move to the side panel.
- **Side panel** on click: contact, came from, why it fits, the email (edit / approve), what has
  happened, Not a fit / Mark as won, More details (score, retention).
- **List / Columns** switch.
- **Deleted** section stays at the foot, unchanged.

### Stage mapping (from `leadOutreachPhase`, src/config/lead-outreach-phase.ts)

| Board stage | Comes from today |
|---|---|
| New | pending_approval and NOT in Review (no address or no draft yet — today's "enrichment" leads) |
| To approve | phase `to_approve` (groups `review`, `send_yourself`) |
| Emailed | phase `following_up` (`chasing`, `no_follow_ups`, `outside_app`) |
| Replied | phase `replied` |
| Won | phase `finished`, group `won` |
| Closed | `lost`, `disqualified`, `no_reply`, `opted_out`, `archived` — the reason shows on the row |

The phase's group (e.g. "Follow-ups running", "Send it yourself") becomes the row's small grey
line under Next step, so nothing the Outreach tab tells the user today is lost. `needsAttention`
(mailbox disconnected) shows as a red "Reconnect" next step on the row.

---

## 2. Hundreds or thousands of leads

### Today
`assistant-data-hub.js` fetches **every** live lead with its full `data` jsonb (drafts, scoring
card) in one call (`assistant-records.ts` GET has no limit), then pages 25 rows in the browser
(`ROWS_PER_PAGE`). Search, filters, group counts and bulk select all run over that array. At a few
thousand leads that is megabytes per tab open, slow on phones, and close to the function's
response limit.

### Chosen approach: per-group "Show more", done on the server

Each stage group loads its **first 25 rows**. At the foot of the group:
"Showing 25 of 1,240 · **Show 25 more**". The header shows the true total from a counts query.
Columns view does the same per column ("Load more" at the bottom of each column).

Why this and not the alternatives:

- **Numbered pages (1 2 3 … 50)** need one pager per group: six pagers on one screen, and page 2
  of To approve means nothing beside page 7 of New. It is also what makes the current All leads
  tab feel like a database.
- **One flat paged list** loses the groups, which are the whole point of the design.
- **Infinite scroll over the whole board** would push Won and Closed out of reach behind 2,000 New
  leads, and breaks the footer and keyboard users.
- **Virtual scrolling** is a lot of code in a vanilla-JS front end for little gain over "Show
  more", and is hard to make accessible.
- "Show more" per group is the pattern monday uses for large groups, and it keeps the screen
  calm: most people only ever look at To approve and Replied, which are small.

Supporting rules that make it work at scale:

1. **Search and filters run on the server**, across all stages. Typing "bakery" returns matching
   rows per group, with counts per group ("To approve 3 · Emailed 12 …"). Groups with no match
   fold to a one-line "No matches".
2. **Sort inside each group is fixed and useful**, not a column-click sort:
   - New: Hot → Warm → Cold → unrated, newest first inside each — the best leads are always in
     the first 25 (owner decision 3).
   - To approve: oldest first (keeps the "no jumping" rule from Fix #38: order never depends on
     `updated_at`, so editing an email does not move it).
   - Emailed: next chase soonest first. Replied: newest reply first. Won / Closed: newest first.
3. **List rows are light.** The board endpoint returns only what a row draws (id, title, meta,
   stage, group, rating, source, next step, updated, needsAttention). The full record and draft
   load when the side panel opens.
4. **Keyset (cursor) paging, not OFFSET.** Cursor = the group's sort key + id, so "Show more"
   stays correct while leads are moving between stages, and stays fast on page 40.
5. **Selecting many leads and acting on them** — see §2a.
6. **Needs you and the tab badge** come from the same counts query, so they always agree.
7. **CSV export** keeps its own path (unchanged) — it already streams every lead.

### 2a. Selecting several leads and bulk actions (kept, and made to work at scale)

Today All leads has tick boxes, a bulk bar (count, delete with a reason, set rating, "next step"
for the selection) and Outreach has "Approve & send" over several leads (`lead-bulk-send.js`,
shared with the chat's "approve all" card). All of it stays; it moves onto the board.

**How selecting works**
- A tick box on every row (and every card in Columns view), and one on each group header that
  ticks **the rows loaded in that group**.
- Once a group's loaded rows are all ticked and the group has more, a line appears:
  "25 selected · **Select all 1,240 in New**". Choosing it asks the server for the exact leads
  that group + search + filters match (up to 5,000), so it covers leads not yet loaded.
- Selection can span groups (e.g. 3 in To approve + 2 in Replied). The bulk bar only offers the
  actions every selected lead allows, and says why one is missing ("2 selected leads have no
  email yet").
- Selection survives "Show more", search typing and leads changing stage under it; a lead that
  left the board (deleted elsewhere) is dropped from the count quietly.
- Shift-click ticks a range; Esc clears. Phone: long-press a card to start selecting.

**The bulk bar** (sticky at the foot of the screen while anything is ticked)
"N selected" · actions · Clear. Actions by where the leads are:

| Action | Allowed for | How it runs |
|---|---|---|
| Find contact details | New | existing per-lead path over the selected ids, chunked; task cost shown before confirming |
| Write emails | New with a contact | existing per-lead path over the selected ids, chunked |
| Approve & send | To approve | `LeadBulkSend` (one at a time through the single-lead path — unchanged rules: never confirms a named inbox, never overrules do-not-contact, stops on a workspace problem) |
| Set rating (Hot / Warm / Cold) | any | existing path over the selected ids, chunked |
| Mark as won / Not a fit | any open stage | server, over the selected ids; Not a fit asks for the reason once (today's reason chips) |
| Send back to New | To approve | existing path over the selected ids, chunked |
| Stop follow-ups | Emailed | existing path over the selected ids, chunked |
| Delete | any | server, over the selected ids; reason chips as today; goes to Deleted, never destroyed |
| Export CSV | any | existing CSV path, limited to the selection |

**Rules for large selections**
- Any action that **sends email or spends tasks** shows the count and the task cost and asks to
  confirm. **Approve & send over more than 50** becomes a background run (a job row, progress in
  the bar and the bell, stoppable), not a browser loop — 1,240 real emails from the user's own
  inbox must survive the tab being closed and must respect the inbox's daily sending limits.
- Everything else runs through its existing server path over the selected ids, in chunks (as the bulk delete already does to stay
  under the function time limit) and reports "Done: 1,238 · Skipped 2 (why)" with the skipped
  leads left ticked.
- The chat keeps parity: "approve all in To approve", "mark these 20 as cold" go through the same
  server actions.

### What it needs underneath: a stored stage

Today the phase is worked out in JavaScript from four things in three tables
(`approval_status`, `data`, `lead_threads.state`, `sequence_enrolments`). The server cannot filter
or count "To approve" across 5,000 leads without computing that per row.

So: a new column **`assistant_records.board_stage`** (text, null for non-lead records), plus an
index on `(organisation_id, ai_assistant_id, record_type, board_stage)`.

- **Database triggers mark a lead "stale"** in a small `lead_board_dirty` table whenever
  anything its stage reads changes: `assistant_records` (approval status, data), `lead_threads`
  (state, which lead, which is newest) and `sequence_enrolments` (state, halt reason, send error).
  Triggers cannot be forgotten by a new code path, which "call a function from every writer"
  could (dozens of writers). The triggers only mark; the rule itself stays in TypeScript.
- **`src/lib/lead-board-stage.ts` recomputes marked leads** with `leadBoardStage()`
  (`src/config/lead-board-stage.ts`) and clears the marks — race-safe: a mark is cleared only if
  it did not change while being worked on. It runs on the board's own reads (one assistant, step
  2), in a nightly sweep (`lead-board-stage-sweep`, 06:00, after retention) and in the staging
  lead runner.
- Marking never fails a lead write (it logs a warning instead) and runs as the table owner, so RLS
  or a missed grant can't break approvals or sends.
- Backfill: the SQL marks every existing lead; the sweep (or
  `scripts/refresh-lead-board-stages.ts`) drains them.
- `leadOutreachPhase` stays the single source of truth; the column is a cached copy of its answer.

Sort keys that are not columns today (next chase date, last reply date) are read in the board
query from the joined thread/enrolment; if that proves slow at volume, they get the same
"cached copy" treatment as a second step.

---

## 3. Build phases

Each phase is its own PR to staging, behind a flag until phase 5.

**Phase 1 — stored stage (no UI change)**
- `db/z-lead-board-stage.sql`: column + index. ⚠️ Both DBs before the code that writes it.
- `src/config/lead-board-stage.ts`: the mapping table above, pure, unit-tested against every
  `LEAD_OUTREACH_GROUPS` value.
- Triggers + `lead_board_dirty` (same SQL file); refresher `src/lib/lead-board-stage.ts`;
  nightly sweep + staging runner; backfill script (`scripts/refresh-lead-board-stages.ts`,
  `--url-var` for prod, never a fallback).
- Tests: `tests/lead-board-stage.test.ts` — every phase/group → stage, one vocabulary in rule /
  SQL / Drizzle, triggers on all three tables, refresher race safety.
- BUILT 2026-12-02 on `feat/lead-board-stage`.

**Phase 1b — daily first-email cap (owner decision 6)**
- `MAX_FIRST_EMAILS_PER_ORG_PER_DAY = 50` beside the follow-up cap; counted from `lead_messages`
  (opening emails = not the `seq:` template prefix). Enforced in `send_outreach`.
- Over the cap: lead marked queued with a send-after date; the background bulk run (Phase 2)
  drains the queue each working day, spread through working hours.
- Can ship before the board — it protects today's Outreach "Approve & send" bar too.
- **BUILT 2026-12-02 on `feat/lead-send-cap`** (owner: "Proceed with Build Phase 1b"):
  - `db/z-lead-send-queue.sql`: `lead_send_jobs` (a background run) and `lead_send_queue` (a lead
    waiting to send; one waiting row per lead). Apply to BOTH databases before the code deploys.
  - The cap is counted from the leads: first emails WE sent today (`outreachSentVia` google or
    microsoft) in the workspace's own day. Enforced in `send_outreach` after every other gate. Over
    it the lead is approved and stamped `outreachQueuedAt` → board **Emailed › Waiting to send**.
  - `process-lead-sends.ts` (every 10 min; staging: `run-lead-sends`) sends each through
    `send_outreach` in-process as the approver (`leadGenerationAction`). Working days 09:00–17:00
    workspace time, spread per tick (`src/config/lead-send-schedule.ts`). A workspace-wide refusal
    pauses the run (bell: `lead_send_job_paused`); a lead-specific refusal returns that lead to To
    approve; the end of a run is announced (`lead_send_job_finished`).
  - Approve & send over 50 → `lead-send-jobs.ts` start, then the browser approves each through the
    records endpoint (bulk approval stays forbidden there). The board banner shows progress, Stop
    and Resume; a waiting lead's panel has "Don't send it".

**Phase 2 — board API** — BUILT 2026-12-02 on `feat/lead-board-api`
- `netlify/functions/lead-board.ts` (auth, member access, org check) over
  `src/lib/lead-board-read.ts` (the SQL) and `src/config/lead-board-query.ts` (filters, cursor):
  - `GET ?assistantId&stage&cursor&q&rating&group&attention` → `{ rows, nextCursor, total? }`
  - `GET ?assistantId&counts=1&…` → `{ stages, closedGroups, needsYou, deleted }`
  - `POST { action: 'select', stages, …filters }` → `{ ids, total, capped }` (cap 5,000)
- **Change from the first draft: bulk actions are NOT re-implemented "by filter" here.** Each
  action already has a server path carrying rules (delete banks the reason and offers the domain
  exclusion; approve & send runs the do-not-contact and named-inbox gates; outcomes halt
  follow-ups). A second copy of each would be a second place to keep them right. So `select`
  turns "Select all N in this group" into the exact ids, and the board (step 3) runs each action's
  existing path over them in chunks, as the bulk delete already does. Approve & send over 50 is
  the background job in Phase 1b.
- First page and counts refresh the assistant's stale stages first; later pages don't, so
  "Show 25 more" pages over a stable order. Search over company, contact, email, industry and
  website (ILIKE, wildcards literal).
- Verified on staging in a rolled-back transaction with ~90 seeded leads: 22/22 checks (paging
  25/25/10 with every lead once, each stage's order, filters, counts, select, other orgs never
  seen). Repo tests: `tests/lead-board-read.test.ts`.

**Phase 3 — the board** — BUILT 2026-12-02 on `feat/lead-board-ui`
- `src/components/assistant-lead-board.js` (`window.AssistantLeadBoard`): groups by stage with
  counts, "Show 25 more", server search + Hot/Warm/Cold filters, Closed's quick filters, List /
  Columns, cards on phones, "Needs you" strip (+ tab badge), tick boxes, "Select all N in this
  group" (server-resolved ids), sticky bulk bar.
- `src/components/assistant-lead-board-actions.js` (`window.LeadBoardActions`): side panel and every
  action, each through its EXISTING path — Approve & send = `LeadBulkSend.run` (all gates, cap 50),
  research = `enrich_lead`, move / send back = `dataMerge outreachStage`, rating =
  `update_lead_details`, won / not a fit = `set_outcome`, delete = DELETE `{ids, reason}` in 25s,
  notes / outcome modals, Full details = the All leads panel (`openRecordModal`), Edit details =
  `AssistantDataHub.editLead`, Add a lead = the All leads add modal (newly exported `addLead`).
- **Preview switch:** registry `leadBoard: { enabled: false }`; `?leadBoard=1` opts one browser in,
  `?leadBoard=0` out (`window.LeadBoardFlag`). In preview the board is the first tab and the
  landing tab, and **the old tabs stay beside it** (a change from "hidden when the flag is on": hiding
  them in preview would take away the email editor and conversations, which the panel does not have
  yet).
- **Open in the existing screens for now (bring into the panel in step 5):** editing the drafted
  email and "mark as sent" (Outreach), reading a reply (Conversations), stopping follow-ups (needs
  the thread id, which board rows do not carry), the domain-exclusion offer after a delete (Full
  details still has it), Export CSV for a selection, "Try again later" for No reply (owner decision
  1 — needs a server action).
- Checked in a stubbed browser harness with 1,320 fake leads (nothing reached a server): paging,
  order, select-all 38 → Approve & send through LeadBulkSend (check → approve → send ×38), panel,
  Esc, search, Closed filters, Columns, rating and delete choices, phone width with no sideways
  scroll. Repo tests: `tests/lead-board-ui.test.ts`.

**Phase 4 — Find more leads menu** — BUILT 2026-12-02 on `feat/lead-board-finders`
- With the board on, the Searches, Discussions, Watch list and Strategy tab BUTTONS are tucked away
  (a CSS class on the tab strip, so a later toggle — Strategy's plan gate, Discussions' switch —
  cannot bring them back). They open from "Find more leads", each as the tab it always was, with a
  "Back to leads" bar on top; Leads stays highlighted. Old links / bookmarks / notifications that
  open those tabs still land on them, with the bar.
- Each finder's own badge (new searches needing you, new discussions, watch-list news) shows beside
  its menu item. The menu lists only finders the role really shows.
- All leads and Outreach stay visible until step 5. Tab chat already docks on every tab.
- "Full-width panels" turned out to be the tabs themselves: they already fill the page, so the
  only change needed was hiding their buttons and adding the way back.

**Phase 5a — the rest of the panel** — BUILT 2026-12-02 on `feat/lead-board-panel` (still preview-only)
- Email: edit in the panel (server-side merge of `outreachDraft`; the first edit keeps
  `draftOriginal`, as the Outreach tab does), "Ask for a rewrite" (`improve_draft`), Copy.
- Send it yourself: "I've sent it: mark as sent" — the Outreach tab's exact write (scheduled +
  chase date off weekends + `outreachSentAt`/`outreachSentVia: manual`, drafted stamp cleared).
- Conversation: the lead's newest thread in the panel (`lead-threads get`), Send reply
  (`reply`, confirmed first), Stop follow-ups (`stop_follow_ups`); board rows carry `threadId`.
- Bulk: Stop follow-ups (server resolves each lead's thread, `POST threads`), Export CSV for any
  selection (`POST export`, formula-safe cells, selection kept).
- Delete from the panel offers "stop this search finding <domain>" (`exclude_domain`), like All leads.
- Research message wording ("not due for research").
- **Not done — needs its own design: "Try again later" for No reply (owner decision 1).** Once an
  email was sent, `leadOutreachPhase` never returns a lead to To approve (`outreachSentAt` is kept on
  purpose), and re-using the old thread hits the known stale-`contact_email` issue (unsubscribe
  would suppress the wrong person). It needs a "round 2" field the phase rule reads and a NEW thread
  per round. Proposed as a separate small plan.

**Phase 5b(i) — gaps that had to close before the switch** — BUILT 2026-12-02 on `feat/lead-board-gaps`
(inventory of what lived only in All leads / Outreach; owner agreed fixes 1–7):
1. Single Approve & send asks what Outreach asked — confirm a named person's inbox, overrule a
   do-not-contact flag (confirm + 10-character reason, stored), connect an inbox — then approves and
   sends (check → approve → send). Bulk stays `LeadBulkSend` (skips those, and says so).
2. Deleted group, folded at the foot of the list (stage `deleted`, reason from
   `LeadRetention.REASON_LABELS/NOTES`), with Send back for enrichment on the row and in the panel — never in bulk (a paid lookup + model
   call per lead, no allowance check; All leads never offered a bulk version either).
3. Header "More": Import a list (CSV) and Export all leads (CSV / HubSpot / Salesforce) open the
   All leads modals (`AssistantDataHub.importLeads/exportLeads`, new); Follow-up plan opens its
   editor in a pop-up (the element is lent from the Outreach panel and returned).
4. The page's Needs-you card counts and opens the board (source `module`, fed by `setBadge`); the
   board's own strip hides when that card is in the header.
5. "They replied to me directly" in the panel (`record_direct_reply`) for Emailed leads.
6. With the board on, All leads / Outreach / Conversations buttons are tucked and ONE redirect at the
   top of `_activateMainTab` sends every request for them to Leads (notifications, dashboard, inbox
   reconnect, old links, in-app jumps). A reply notification opens that lead's panel (thread → lead,
   `GET row`). Dashboard shortcut and page nudge say Leads.
7. Follow-up plan button (see 3).
- Their components still initialise (hubTab / reviewQueue unchanged), so Add a lead, Full details,
  Import and the follow-up editor keep working.
- After the switch (agreed): archive/restore for Closed, "Send email now"/"Clear chase reminder" for
  send-yourself leads, can't-send banners, the offer strip (also in Settings/chat), nudge and preview
  of the next follow-up, conversation search, column filters / Why now (also in Full details).

**Phase 5b(ii) — the switch-over** — BUILT 2026-12-02 on `feat/lead-board-switch`
- Registry `leadBoard.enabled: true` — the board is on for everyone and is the OFF-SWITCH (false
  brings the old tabs back; then the chat prompt's old description must come back too).
- Chat: `leadGeneratorSurfaces()` describes the board (groups, panel, bulk bar, More, Find more
  leads) and maps every old name (All leads, Outreach and its stages, Conversations) to it; the lead
  action prompt, Why now, counts and import lines point at the Leads tab.
- Copy: search-finished messages (`NAMED_TABS = Searches, Leads`), retention notices, notification
  templates (catalog only — see below), chat replies and chat cards ("Move to To approve"), setup help
  text, goal metric notes.
- Board header gains Full screen (house rule: every tab has one, before its pink button).
- Tests: prompt/copy pins updated; Playwright `tab-chat` (landing on Leads, Searches via Find more
  leads, an old Outreach link landing on Leads) and `full-screen-buttons` (Leads + Searches via menu).
- Help Centre: `db/help-articles-2026-12…-lead-board.sql` — new article "The Leads Board: Every Lead
  in One Place", "Sending Outreach and Handling Replies" rewritten, a one-line note under the title of
  every other published article that names the old tabs. Dry-run on staging (rolled back): 11 notes,
  none left over, second run adds nothing. ⚠️ Apply on BOTH databases.
- What's New: `docs/whats-new-lead-board-draft.md` (send only after prod is live).
- ⚠️ Notification TEMPLATE text lives in the DB too (seed↔DB drift): the catalog change reaches new
  installs; existing rows need Admin ▸ notification templates (or a reseed) to pick up the new wording.

**Before the release to main (owner's go-ahead):**
1. `db/z-lead-board-stage.sql` on PROD (`--url-var DATABASE_URL_PROD`).
2. `scripts/refresh-lead-board-stages.ts --url-var=DATABASE_URL_PROD` until it reports done.
3. The help SQL on PROD.
4. Release staging → main.

**After the switch — the agreed follow-ups** — BUILT 2026-12-02 on `feat/lead-board-followups`
- Closed: **Turn down** (New / To approve, row-panel-bulk; the records endpoint's bulk reject, kept
  under Closed) and **Restore to To approve** (only turned-down leads — server `eligible` step
  `restore`; a lost / no-reply lead keeps its outcome).
- Send it yourself: **Send email now** (the single send with all its questions), **Back to To
  approve**; Emailed › outside the app: **Clear chase reminder** (scheduled → approved).
- **Can't send yet** banners (no postal address; no inbox while something waits) from
  `outreach_readiness`, with Connect your inbox. **First email offer** under More (`set_outreach_offer`).
- Follow-ups: **Send the next one now** (nudge, confirmed) and **Preview the next one**
  (`preview_follow_up`, nothing sent).
- **Also search emails** (searches conversation messages; opt-in) and **Filters**: contact, came
  from, fresh Why now, needs fixing.
- Needs-you card in plain words ("2 emails to approve and 1 lead that needs fixing"), "Open Leads →".
- "Try again later" for No reply: planned separately in `docs/lead-try-again-later-plan.md` (owner
  decisions there).

**Later, separate plan — inbound leads into New**
Form Builder entries, website chat and Facebook/Instagram messages arrive in New with a "Came to
you" tag and a drafted reply. Its own plan, after the board is live (it was the top gap in the
monday comparison).

---

## 4. Owner decisions (2026-12-02)

1. **Last group = "Closed"**, with the reason on each row (Lost, No reply, Opted out, Not a fit).
   Closed gets its own quick filters: All · No reply · Lost · Opted out. A "No reply" lead's next
   step is **Try again later** (re-enters To approve with a fresh draft after a set gap; never for
   Opted out). No separate group: no-reply leads are the biggest pile and the least actioned, and a
   seventh group would make the board longer for little use.
2. **25 rows per load.**
3. **New sorted Hot → Warm → Cold, newest first inside each rating.** Not by score: score is
   hidden on the row, so an order the user can't see would look random. Unrated leads go after
   Cold.
4. **Columns view ships in the first release.**
5. **No trial on the owner's workspace first.** Rollout is staging → prod for everyone, behind a
   flag that can be switched off if something goes wrong. Phase 5's flag step becomes "on for
   everyone at release".
6. **Approve & send over 50 → background run.** And a **daily sending cap**:
   - Today only follow-ups are capped (`MAX_SENDS_PER_ORG_PER_DAY = 50` in
     `src/config/outreach-sequences.ts`); first emails have no cap because each was a human click.
     A bulk "Approve & send 1,240" removes that natural brake.
   - New: **at most 50 first emails per workspace per day** (`MAX_FIRST_EMAILS_PER_ORG_PER_DAY`,
     same file, enforced in `send_outreach` so every path — single, bulk, chat — obeys it). With
     the 50 follow-ups that keeps one mailbox at or under ~100 outreach emails a day, far below
     Gmail's and Outlook's own limits and in the range sending advice gives for cold email from a
     normal business inbox.
   - Over the cap, leads are **not refused**: they wait as "Queued — sends tomorrow" (a group
     line in Emailed) and the background run carries on each day, spacing sends through working
     hours rather than all at 9am. The bulk confirm says it up front: "1,240 emails will send over
     about 25 days at 50 a day."
   - Operator-only change (like the discovery spend cap), not a user setting, in the first
     release.

## 5. Risks

- A lost mark (the trigger logs a warning rather than failing the write) leaves a lead in the
  wrong group until its next change. Visible in the Netlify/Postgres logs as `lead_board_mark`
  warnings.
- `data.outreachStage` (human Triage ↔ Review override) must keep working — it feeds the
  New ↔ To approve split, so the "Move to Outreach" / "Send back" buttons become "Move to To
  approve" / "Send back to New".
- Two definitions of "Qualified Leads" (goal vs card) are untouched by this; Results tab unchanged.
