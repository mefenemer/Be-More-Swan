-- db/z-mystery-shopper-review-inline-help-2026-12-03.sql — Help Centre: the Mystery Shopper after the owner's
-- 2026-12-03 changes: up to 8 other pages, each missed check shows its own suggested fix in the same card with
-- "I'll make this change" / "Reject" / "Copy", Reject on a score check (Archived, Bring back), Needs you items that
-- open their card, and the Results tab's new layout (Overall website score, Your pages, chart lines you pick).
-- Replaces the text of the article z-mystery-shopper-tab-tidy-help-2026-12-03.sql wrote (same title).
--
-- Run on BOTH databases once this change is on each (staging first). Words follow
-- src/components/assistant-site-audit.js. Idempotent: upserts by title. RETURNs. No semicolons inside string
-- literals (the Neon editor splits pasted scripts on them). The body is $$-quoted.

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES
('Your Assistants', 80, 'Mystery Shopper: Each Page''s Score and Findings', $$
# Mystery Shopper: Each Page's Score and Findings

Your Mystery Shopper reads your website the way a buyer would and scores it out of 100. It can score your main page and up to 8 more pages of your site. Each page gets its own score, its own summary and its own list of findings, so you can see exactly where each page stands.

## The Website tab

At the top you'll find **Check all pages now** (called **Check my site now** when it scores one page), **Settings** and **View past checks**. Settings opens in place of the tab. To get back, press **← Back to the review** at the top, or **Back without saving** at the bottom. **Save settings** saves and takes you back.

When it scores several pages, you then see:

- **The overall score.** This is the average of each page's latest score, and it is the number your target is set against. The line beside it names your weakest page. Click the name to open that page.
- **A card for each page.** Each card shows the page's score, the change since its last check, its three parts and how many things are waiting for you to review.
- **All pages.** This card shows your overall score with its own ring and label, and opens the overview.
- **Add a page.** This card appears while there is room. It opens Settings at the next empty page box.

The colour on each card compares the page with your target, and the words always say the same thing:

| You see | What it means |
| --- | --- |
| On target (green) | The page has reached your target |
| Close (amber) | The page is within 10 points of your target |
| Needs work (red) | The page is more than 10 points below your target |
| Not scored yet | The page hasn't had a check that finished yet |

With one page there are no cards. That page opens straight away, with an **Add a page** link under it.

## All pages

**All pages** is the overview of your whole site:

- **How your pages compare.** Every page's score and three parts, weakest page first. Click a row to open that page.
- **Everything, all pages.** The same five filters as a page (below), for your whole site. Each filter lists its items under a heading for each page. Anything left from a page you took off the list is under **Pages it no longer scores**, at the end. **Done** holds everything finished, on any page.
- **What your competitors changed**, with **Edit competitors**.

## One page

Open a page from its card to see:

- Its score, the change since its last check and its three parts.
- **Open page**, which opens the page on your site in a new tab.
- **Check this page now**, which checks that page alone. It appears when it scores several pages.
- **What the shopper said about this page**, the summary from its latest check.

Under these are the page's findings in five filters, which follow each suggestion from check to done:

| Filter | What's in it |
| --- | --- |
| To review | **Why this page's score isn't higher** (the checks the page missed, each with its own suggested fix where there is one), other suggested fixes for this page and ideas for your other assistants |
| In progress | Changes you said you'll make and score checks you're working on, for this page |
| Done | Fixes a check confirmed and score checks the page now passes |
| Needs attention | Changes still not on the page after a week, and a check that couldn't finish |
| Archived | Fixes, score checks and ideas you rejected, and older ideas nobody acted on |

## Deciding on each item

Each item is one card with everything you need to decide on it, so nothing sends you further down the page.

When your Mystery Shopper writes a suggested fix for a missed check, the fix is shown in that check's card: what the page says now (**On your site now**) beside the wording it suggests (**Suggested**). Under it:

- **I'll make this change** moves it to **In progress**. Made the change? Say so there, or the next check will spot it.
- **Reject** moves the check and its fix to **Archived**, and your Mystery Shopper won't suggest that change again. You can say why: the reason becomes one of its Rules.
- **Copy** copies the suggested wording.

A missed check with no suggested fix of its own has **I'll work on this**, **Reject** and a button to ask your Mystery Shopper how to fix it.

Suggested fixes that aren't for a particular missed check are listed under **Other suggested fixes** (just **Suggested fixes** when no missed check has one of its own), each with the same three buttons. A fix written before 3 December 2026 starts there, and moves into its check's card when a later check suggests it again.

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

When it scores several pages, the Results tab has three parts:

- **Overall website score.** The average of your pages' latest scores, with how far it is from your target, and how many **Pages on target**.
- **Your pages.** One row for each page, weakest first: its score, whether it is on target, the change since its last check and a small line of its recent scores. Click a row (**Open →**) to open that page on the Website tab.
- **Website score over time.** It starts with the bold **Overall** line only. Click a page's name above the chart to add its line, and again to take it away. A page it no longer scores is marked **(no longer scored)**. Pick **Month**, **Quarter** or **Year**. Hover over the chart to read a check. **Show as a table** lists every check, with the overall score after each one.

With one page, the Results tab shows the score and its three parts, and one line over time.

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
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-03T16:04:02Z'
RETURNING title, is_published;

COMMIT;
