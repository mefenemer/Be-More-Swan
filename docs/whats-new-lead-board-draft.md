# What's New draft: one Leads board for the Lead Generator

Send this only in the What's New email that goes out **after** the release carrying the Leads board
switch-over (docs/lead-board-plan.md step 5b, feature request #82) reaches prod, AND after
db/z-lead-board-stage.sql and the fill-in script have run on prod. Before that it isn't true yet.
It follows the docs/weekly-product-update.md rules: plain text, an emoji heading, one or two
sentences, UK English.

## Subject / preheader / intro (if this leads the email)

- **subject:** Every lead in one place
- **preheader:** Your Lead Generator now has one Leads board, grouped by where each lead is
- **intro:** This week your Lead Generator got simpler: one board for every lead.

## Items

**heading:** 🎯 One Leads board

**body:**
All leads and Outreach are now one Leads tab, grouped by where each lead is: New, To approve, Emailed, Replied, Won and Closed. Each lead has one button for its next step, and clicking it opens everything else in a side panel.

---

**heading:** ⚡ Fast with thousands of leads

**body:**
Each group shows 25 at a time and search looks through all of them. Tick leads, or "Select all" in a group, to approve, research, move, rate, export or delete them together.

---

**heading:** 🔎 Find more leads, all in one menu

**body:**
Searches, Lead ideas, Discussions and Watch list now open from the "Find more leads" button. Import, Export and your Follow-up plan are under "More".

## Checks before it goes out

- Confirm the release is live on prod, the board is on (registry `leadBoard.enabled: true`), and the
  prod fill-in reported every lead staged.
- Check the button names on prod still read "Find more leads", "More", "Show 25 more" and "Select all".
- Screenshot idea: the board on a test workspace with made-up leads (no real company or person in
  shot), or leave `image` off.
