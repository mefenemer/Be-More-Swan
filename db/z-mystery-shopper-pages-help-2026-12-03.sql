-- db/z-mystery-shopper-pages-help-2026-12-03.sql — Help Centre: the Mystery Shopper's pages-first Website and
-- Results tabs (docs/mystery-shopper-pages-first-plan.md, Slice 4). Ask Your Team answers ONLY from published
-- help_articles, so without this it cannot explain the page cards, "All pages" or the per-page chart.
--
-- Run on BOTH databases once the pages-first release is on each (staging first). The words follow
-- src/components/assistant-site-audit.js (button and heading names) and the colours against the target
-- (On target / Close within 10 / Needs work). A NEW article with its own title: it adds to, and never overwrites,
-- any Mystery Shopper article already in the Help Centre.
-- Idempotent: upserts by title. RETURNs, so the Neon SQL editor shows what it did. No semicolons inside
-- string literals (the Neon editor splits pasted scripts on them). The body is $$-quoted, so apostrophes in it
-- are written once.

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES
('Your Assistants', 80, 'Mystery Shopper: Each Page''s Score and Findings', $$
# Mystery Shopper: Each Page's Score and Findings

Your Mystery Shopper reads your website the way a buyer would and scores it out of 100. It can score your main page and up to 4 more pages of your site. Each page gets its own score, its own summary and its own list of findings, so you can see exactly where each page stands.

## The Website tab

At the top you'll find **Check all pages now** (called **Check my site now** when it scores one page), **Settings** and **View past checks**.

When it scores several pages, you then see:

- **The overall score.** This is the average of each page's latest score, and it is the number your target is set against. The line beside it names your weakest page. Click the name to open that page.
- **A card for each page.** Each card shows the page's score, the change since its last check, its three parts and how many things are waiting for you to review.
- **All pages.** This card opens the overview.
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
- **Everything, all pages.** The same five filters as a page (below), for your whole site. **To review** starts with **Waiting for you, page by page**, the two most important things on each page. It also holds ideas for your other assistants from every page, and any fixes for pages it no longer scores. **Done** holds everything finished, on any page.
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
| To review | **Why this page's score isn't higher** (the checks the page missed, each with **I'll work on this**), suggested fixes for this page and ideas for your other assistants |
| In progress | Changes you said you'll make and score checks you're working on, for this page |
| Done | Fixes a check confirmed and score checks the page now passes |
| Needs attention | Changes still not on the page after a week, and a check that couldn't finish |
| Archived | Fixes and ideas you rejected, and older ideas nobody acted on |

When you say **I'll work on this** on a missed check, it is saved against that page. The next check of that page confirms it once the page passes.

## The Results tab

When it scores several pages, the Results tab shows the overall score and then **Each page's latest score**. Every page is a bar, with a dark mark where your target is. The bar's colour and the words beside it say whether the page is on target. Click a page's bar to open that page on the Website tab.

**Website score over time** draws one line for each page, in its own colour, with the page names in the key above the chart. A bold **Overall** line shows the overall score after each round of checks. A page it no longer scores appears as a faded, dashed line marked **(no longer scored)**. Pick **Month**, **Quarter** or **Year**. Hover over the chart to read a check. **Show as a table** lists every check, with the overall score after each one.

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
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-03T09:46:42Z'
RETURNING title, is_published;

COMMIT;
