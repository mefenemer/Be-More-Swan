-- db/z-mystery-shopper-followups-help-2026-12-05.sql — Help Centre for the Mystery Shopper follow-ups (2026-12-05):
--   1. 'Goals: Setting Targets and Tracking Progress' gains "When the deadline passes" (Target Reached / Deadline
--      Passed, src/utils/goal-deadline.ts). The rest of the article is prod's text as it stands (read 2026-12-05).
--   2. 'Mystery Shopper: Each Page''s Score and Findings' — z-mystery-shopper-competitors-help-2026-12-04.sql's text
--      plus one sentence on the "Compared in" link under What they changed.
--
-- Run on BOTH databases once this change is on each (staging first). Idempotent: upserts by title. RETURNs.
-- No semicolons inside string literals (the Neon editor splits pasted scripts on them). Bodies are $$-quoted.

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES
('Your Assistants', 3, 'Goals: Setting Targets and Tracking Progress', $$

# Goals: Setting Targets and Tracking Progress

Goals tell an assistant what success looks like — and it reads them when it decides what to write and which calls to action to use.

## Setting a goal

Open the assistant's **Goals** tab (or **Manage goals** on the Goal Progress card) and add a goal. Every field makes it SMART:

1. **Goal name** — so you can tell your goals apart.
2. **Objective** — *Grow my Audience*, *Increase Interaction*, *Drive Traffic*, or a *Business Outcome*.
3. **Target metric** — the list depends on the objective and on what you've connected. For example Instagram or LinkedIn followers, engagement rate, reach, link clicks, search clicks, qualified leads or email subscribers.
4. **Target value** and **target date**.
5. **Context** — anything that should steer the work toward this goal.

## How progress is measured

- Most metrics are **measured automatically** from your connected accounts by a background check. How often depends on your plan — hourly at best, daily on the entry plan. The Goal Progress card says when the next check is due.
- **Check again now** re-measures every goal on the spot.
- Some figures only you have (revenue, enquiries). These are **reported by you** — enter the latest figure on the card and we'll remind you when one is due.

## When a goal falls behind

If a goal is off pace, the assistant offers a **One-Click Fix** and its own **Recommendations** for getting back on track. Nothing changes until you choose one.

## When the deadline passes

Once a goal's target date is over, its card shows **Target Reached** if the latest figure meets your target, or **Deadline Passed** if it doesn't, instead of On Track, At Risk or Off Track. Open the goal and edit it to set a new target or a later date, and tracking carries on.
$$, TRUE)
-- Re-run guard (2026-12-09): an existing article is rewritten only if nothing has changed it since
-- this file was written. A re-run, or a run after later files edited the article, leaves it alone.
ON CONFLICT (title) DO UPDATE SET
  category = EXCLUDED.category,
  sort_order = EXCLUDED.sort_order,
  content_md = EXCLUDED.content_md,
  is_published = EXCLUDED.is_published,
  updated_at = now()
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-05T07:53:46Z'
RETURNING title, is_published;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES
('Your Assistants', 80, 'Mystery Shopper: Each Page''s Score and Findings', $$
# Mystery Shopper: Each Page's Score and Findings

Your Mystery Shopper reads your website the way a buyer would and scores it out of 100. It can score your main page and up to 8 more pages of your site. Each page gets its own score, its own summary and its own list of findings, so you can see exactly where each page stands.

## The Website tab

At the top you'll find **Check all pages now** (called **Check my site now** when it scores one page), **Settings** and **View past checks**. Settings opens in place of the tab. To get back, press **← Back to the review** at the top, or **Back without saving** at the bottom. **Save settings** saves and takes you back.

## Settings

Settings has two sections, each with a button that fills in the empty boxes for you:

- **Pages it scores.** Your **Main page** and up to 8 other pages of your site. **Suggest pages** fills the empty boxes with pages linked from your main page, such as your pricing, services or about page. It is free.
- **Competitors (up to 5).** **Suggest competitors** searches the web for businesses your buyers are likely to compare you with, and fills the empty boxes with the ones it found, each with a short reason. It is free.

A suggestion is only typed into its box. Change or clear any you don't want. Nothing changes until you press **Save settings**.

When it scores several pages, you then see:

- **Overall Website Score.** This card runs across the top. It shows the average of each page's latest score (the number your target is set against), how many pages are below your target and which page is weakest. Click it to open the overview.
- **A card for each page.** Each card shows the page's score, the change since its last check, its three parts and how many things are waiting for you to review. Pages are named by their address on your site, for example **/pricing**, or **Homepage**.
- **Add a page.** This card appears while there is room. It opens Settings at the next empty page box.

The colour on each card compares the page with your target, and the words always say the same thing:

| You see | What it means |
| --- | --- |
| On target (green) | The page has reached your target |
| Close (amber) | The page is within 10 points of your target |
| Needs work (red) | The page is more than 10 points below your target |
| Not scored yet | The page hasn't had a check that finished yet |

With one page there are no cards. That page opens straight away, with an **Add a page** link under it.

## The overview

**Overall Website Score** opens the overview of your whole site:

- **How your pages compare.** Every page's score and three parts, weakest page first. Click a row to open that page.
- **Everything, all pages.** The same five filters as a page (below), for your whole site. Each filter lists its items under a heading for each page. Anything left from a page you took off the list is under **Pages it no longer scores**, at the end. **Done** holds everything finished, on any page.

When a competitor changed something this week, a line at the top of the Website tab says who, with a link to **Your competitors** on the Results tab.

## One page

Open a page from its card to see:

- Its score, the change since its last check and its three parts.
- **Open page**, which opens the page on your site in a new tab.
- **Check this page now**, which checks that page alone. It appears when it scores several pages.
- **What the shopper said about this page**, the summary from its latest check.

Under these are the page's findings in five filters, which follow each suggestion from check to done:

| Filter | What's in it |
| --- | --- |
| To review | **Why this page's score isn't higher** (the checks the page missed and the suggested fixes, in one list, most important first) and ideas for your other assistants |
| In progress | Changes you said you'll make and score checks you're working on, for this page |
| Done | Fixes a check confirmed and score checks the page now passes |
| Needs attention | Changes still not on the page after a week, and a check that couldn't finish |
| Archived | Fixes, score checks and ideas you rejected, and older ideas nobody acted on |

## Deciding on each item

Each item is one card with everything you need to decide on it, so nothing sends you further down the page.

When your Mystery Shopper writes a suggested fix for a missed check, the fix is shown in that check's card: what the page says now (**On your site now**) beside the wording it suggests (**Suggested**). Under it:

- **I'll make this change** moves it to **In progress**. Made the change? Say so there, or the next check will spot it.
- **Reject** moves the check and its fix to **Archived**, and your Mystery Shopper won't suggest that change again. You can say why: the reason becomes one of its Rules.
- **Copy suggestion** copies the suggested wording, ready to paste into your own site builder or send to whoever runs your site.

A missed check with no suggested fix of its own shows **How to fix it**: a short explanation of what to change. Under it are **I'll work on this**, **Reject** and **Copy suggestion**.

Suggested fixes that aren't for a particular missed check sit in the same list, in order of importance, each with the same three buttons.

**Bring back** in **Archived** returns anything you rejected to **To review**.

## Folding pages and acting on several items at once

When it scores several pages, each filter lists its items under a heading for each page. Click a page's heading to fold its items away, and again to open them.

Every item has a tick box. Tick the box beside a page's heading to pick all of that page's items, or **Select all** to pick everything in the filter. The bar above then acts on everything you ticked, with the same action each item has on its own:

| Filter | Actions for the ticked items |
| --- | --- |
| To review | **I'll work on these**, **Reject** |
| In progress | **I've done these**, **Undo** |
| Needs attention | **I've done these** |
| Done | **Not done after all** |
| Archived | **Bring back** |

Each button shows how many of the ticked items it applies to. Briefing another assistant stays one at a time, because it opens that assistant's chat. To give a reason when you reject a fix, reject it on its own: the reason becomes one of your Mystery Shopper's Rules.

When you say **I'll make this change** or **I'll work on this** on a missed check, it is saved against that page. The next check of that page confirms it once the page passes.

## The Results tab

The Results tab is one section, **Goals & Metrics**. First come your **Goals**, already open: the score you're working towards, with **Update goal progress**, **Review Progress** and **Add New Goal**. A goal is measured again as soon as a check finishes, so it keeps up with the score below it. Then come the metrics. When it scores several pages, they are:

- **Overall website score.** The average of your pages' latest scores, with how far it is from your target, and how many **Pages on target**.
- **Your pages.** One row for each page, weakest first: its score, whether it is on target, the change since its last check and a small line of its recent scores. Click a row (**Open →**) to open that page on the Website tab.
- **Website score over time.** It starts with the bold **Overall** line only. Click a page's name above the chart to add its line, and again to take it away. A page it no longer scores is marked **(no longer scored)**. Pick **Month**, **Quarter** or **Year**. Hover over the chart to read a check. **Show as a table** lists every check, with the overall score after each one.
- **Your competitors**, with **Edit competitors**. Your main page beside each competitor's, as the last check read them: the headline, the main button, the prices shown and the proof shown. Under it, **Where they're ahead of you** lists the checks you fail against them that are waiting for you. Click one to open it on the Website tab, with how to fix it. Then **What they changed**: every change to each competitor's headline, buttons, prices, proof or offer in the last 30 days, newest first, with the day it was spotted. When a change is to something one of those checks compares (a competitor's proof, prices, structured data or main button) and your pages still miss that check, the change says **Compared in** and names the check. Click it to open that check on the Website tab.
- **Fixes and competitors.** Fixes waiting for you to decide, fixes a later check confirmed are live, and the changes your competitors made in the last 30 days. **See the changes** opens **Your competitors**, the card above it.

With one page, the Metrics show the score and its three parts, one line over time, **Your competitors** and **Fixes and competitors**.

## What a check costs

Every page is checked once a week on your check day. A check where nothing on the page or your competitors' sites changed keeps the last score and costs nothing. A check that works out the score again uses tasks from your monthly allowance, once for each page it re-scores.

## Ask in chat

You can ask your Mystery Shopper about any page, for example "why is my pricing page scoring lower?" It answers from that page's own latest check. Tell it "I've changed the pricing page" and it offers to check that page alone.
$$, TRUE)
-- Re-run guard (2026-12-09): an existing article is rewritten only if nothing has changed it since
-- this file was written. A re-run, or a run after later files edited the article, leaves it alone.
ON CONFLICT (title) DO UPDATE SET
  category = EXCLUDED.category,
  sort_order = EXCLUDED.sort_order,
  content_md = EXCLUDED.content_md,
  is_published = EXCLUDED.is_published,
  updated_at = now()
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-05T07:53:46Z'
RETURNING title, is_published;

COMMIT;
