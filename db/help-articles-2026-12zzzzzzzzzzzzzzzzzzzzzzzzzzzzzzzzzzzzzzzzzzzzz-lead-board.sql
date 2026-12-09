-- Help Centre: the Lead Generator's Leads board (2026-12-02). docs/lead-board-plan.md, step 5b.
-- Feature request #82. Sorts after the newest help file.
--
-- What changed in the product (written from the code):
--   one Leads tab, grouped New │ To approve │ Emailed │ Replied │ Won │ Closed (+ Deleted, folded)
--                                         — src/components/assistant-lead-board.js
--   which group a lead is in             — src/config/lead-board-stage.ts (folds leadOutreachPhase)
--   the panel, bulk bar, More menu        — src/components/assistant-lead-board-actions.js
--   Find more leads (Searches, Lead ideas, Discussions, Watch list, Strategy)
--   All leads, Outreach, Conversations    — tucked away, every link lands on Leads (redirectTab)
--
-- Three kinds of statement:
--   1. A NEW article, 'The Leads Board: Every Lead in One Place'.
--   2. 'Sending Outreach and Handling Replies' rewritten whole (same title, so ON CONFLICT updates it).
--   3. Every other PUBLISHED article that still names the All leads or Outreach tab gets one short
--      note under its title pointing at the new article. Guarded, so a second run adds nothing.
--
-- House rules: bodies dollar-quoted (apostrophes NOT doubled), single-quoted literals with '' for an
-- apostrophe, NO semicolons inside any body or literal (the Neon editor splits on them). Idempotent.
-- Apply staging first:
--   node scripts/db-migrate.mjs apply --only lead-board --execute --yes

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES

('Lead Management', 5, 'The Leads Board: Every Lead in One Place', $$
# The Leads Board: Every Lead in One Place

The Lead Generation Assistant keeps every lead on one **Leads** tab, grouped by where it is. It replaced the **All leads** and **Outreach** tabs.

## The groups

| Group | What is in it |
|---|---|
| **New** | Found or added, not ready to email yet: no contact address, or no email written so far |
| **To approve** | An email is written and waiting for your OK, or approved and waiting for you to send it yourself |
| **Emailed** | Sent. Follow-ups stop the moment they reply |
| **Replied** | They wrote back |
| **Won** | Now a customer |
| **Closed** | Lost, not a fit, no reply after the follow-ups, opted out, or turned down before anything was sent |
| **Deleted** | Folded at the foot. Leads you deleted, and leads that waited 30 days without a decision. Kept so a later search does not suggest them again |

Each group shows 25 leads at a time. Press **Show 25 more** for the next ones. The search box looks through every lead, and **Hot**, **Warm** and **Cold** narrow the list. **List** and **Columns** switch the layout.

**Needs you** at the top says how many emails are waiting for your approval and how many replies are waiting for an answer.

## One lead

Every lead has one button for its next step, for example **Find contact details**, **Approve & send** or **Read reply**.

Click a lead's name to open its panel:

- the contact, where the lead came from and why it fits
- the drafted email, with **Edit email**, **Ask for a rewrite** and **Copy**
- the conversation, with **Send reply**, **Stop follow-ups** and **They replied to me directly** (use this when they answered by phone or another email, so the follow-ups stop)
- **Add a note**, **Record outcome**, **Edit details** and **Delete**
- **Full details**, with the research, **Look again**, the **Why now** reason to contact them, the contact history and **Erase their data**

Approving one lead from its panel asks first when the address is a named person's own inbox. It also lets you overrule a do-not-contact flag, with a written reason, and offers to connect your inbox if none is set up.

## Several leads at once

Tick the leads, or tick a group and choose **Select all**. A bar appears with what all of them allow: **Approve & send** (up to 50), **Find contact details** (10 at a time, only leads not researched yet), **Move to To approve**, **Send back to New**, **Stop follow-ups**, **Set rating**, **Mark as won**, **Not a fit**, **Export CSV** and **Delete**.

A lead whose address is a named person's inbox, or that is flagged do-not-contact, is skipped by **Approve & send** in bulk. Open it and send it on its own.

## More, and Find more leads

**More** holds **Import a list (CSV)**, **Export all leads** (a CSV, or shaped for HubSpot or Salesforce) and **Follow-up plan**.

**Find more leads** opens the places leads are found: **Searches**, **Lead ideas**, **Discussions**, **Watch list** and, where your plan has it, **Strategy**. Each has a **Back to leads** link.

## Deleted leads

Open the **Deleted** group to see each lead with the reason it was dropped. **Send back for enrichment** returns one to your leads and reads the company's website again. It works one lead at a time.
$$, TRUE),

('Lead Management', 20, 'Sending Outreach and Handling Replies', $$
# Sending Outreach and Handling Replies

Every lead you email is on the **Leads** tab, in these groups: **To approve**, **Emailed**, **Replied**, then **Won** or **Closed**.

## Approving an email

A lead with an email written sits in **To approve**. Open it to read the email in its panel. Change it with **Edit email**, or ask the assistant for a rewrite. Nothing is sent until you press **Approve & send**.

If no inbox is connected, approving offers to connect Gmail or Outlook. You can also send the email yourself: copy it from the panel, send it, then press **I've sent it: mark as sent**.

To approve several at once, tick them and press **Approve & send** in the bar. Up to 50 go at a time. A named person's own inbox, or a lead flagged do-not-contact, is skipped. Open it and send it on its own.

## After it is sent

The lead moves to **Emailed**. If your follow-up plan is on, the follow-ups go from your own mailbox and stop the moment they reply. Each lead shows when the next one goes. Change the plan with **More**, then **Follow-up plan**.

If they answered by phone or another email, open the lead and press **They replied to me directly**. The follow-ups stop.

## Replies

When they write back you get a notification, and the lead moves to **Replied**. The notification opens that lead. Read the reply in its panel and answer it with **Send reply**.

## How it ends

Press **Record outcome** to mark it won, lost or not a fit. Recording an outcome stops any follow-ups. A lead with no reply after the whole plan moves to **Closed**, under **No reply**.
$$, TRUE)

-- Re-run guard (2026-12-09): an existing article is rewritten only if nothing has changed it since
-- this file was written. A re-run, or a run after later files edited the article, leaves it alone.
ON CONFLICT (title) DO UPDATE SET
  category = EXCLUDED.category,
  sort_order = EXCLUDED.sort_order,
  content_md = EXCLUDED.content_md,
  updated_at = now()
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-02T11:32:02Z';

-- Every other published article that names the old tabs: one note under its title.
UPDATE help_articles
   -- Bodies are stored starting with a blank line (the dollar quote is followed by a newline), so the title
   -- line may have whitespace before it. An article with no "# " title gets the note at the top.
   SET content_md = CASE
           WHEN content_md ~ ('^\s*# [^' || chr(10) || ']*' || chr(10))
           THEN regexp_replace(content_md, '^(\s*# [^' || chr(10) || ']*' || chr(10) || ')',
                '\1' || chr(10) || '> The **All leads** and **Outreach** tabs are now one **Leads** tab. See *The Leads Board: Every Lead in One Place* for where everything is.' || chr(10))
           ELSE '> The **All leads** and **Outreach** tabs are now one **Leads** tab. See *The Leads Board: Every Lead in One Place* for where everything is.' || chr(10) || chr(10) || content_md
       END,
       updated_at = now()
 WHERE is_published
   AND title NOT IN ('The Leads Board: Every Lead in One Place', 'Sending Outreach and Handling Replies')
   AND (content_md LIKE '%All leads%' OR content_md LIKE '%All Leads%' OR content_md LIKE '%Outreach** tab%' OR content_md LIKE '%Outreach tab%')
   AND content_md NOT LIKE '%are now one **Leads** tab%'
RETURNING title;

COMMIT;

-- Published articles that name the old tabs and did NOT get the note (e.g. no "# " title line).
-- Expected: no rows. Anything listed needs a person to read it.
SELECT title
  FROM help_articles
 WHERE is_published
   AND (content_md LIKE '%All leads%' OR content_md LIKE '%Outreach tab%')
   AND content_md NOT LIKE '%are now one **Leads** tab%'
   AND title NOT IN ('The Leads Board: Every Lead in One Place', 'Sending Outreach and Handling Replies');
