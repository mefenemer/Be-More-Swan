-- db/z-mentor-tab-wording-fix-2026-12-09.sql — Help Centre: the Business Mentor's tabs, finishing the 6 Nov rename.
--
-- On 6 Nov the Mentor's first tab became **Suggestions** (pills To review / Accepted / Dismissed) and its
-- Commitments moved to the top of **Results** (src/components/assistant-mentor-overview.js,
-- src/components/mentor-commitments.js). db/z-mentor-overview-help-2026-11-06.sql changed the help wording.
-- But an EARLY DRAFT of that file (6de8a5a4) ran on prod first, leaving four sentences that still name an
-- "Overview" tab. The final file (cb0ba354) only replaces the ORIGINAL wording, so on prod it matched nothing.
--
-- This replaces those four draft sentences with the final wording. The result is exactly what the db files
-- build when replayed in order (checked 2026-12-09). Staging never had the draft and has no Mentor articles,
-- so this is a no-op there.
--
-- Safe to re-run: each REPLACE only finds the draft sentence, and the WHERE skips an article without one.
-- Strings are dollar-quoted (apostrophes NOT doubled) with no semicolons inside, safe to paste into a web
-- SQL editor.

BEGIN;

UPDATE help_articles
   SET content_md = REPLACE(REPLACE(content_md,
         $$Dismissed suggestions are on its **Overview** tab, under **Suggestions** ▸ **Dismissed**, each with **Bring back**.$$,
         $$Dismissed suggestions are on its **Suggestions** tab, under **Dismissed**, each with **Bring back**.$$),
         $$- Suggestions waiting for an answer are on the Overview tab, under **Suggestions** ▸ **Waiting**, and in your Inbox under **Needs you**.$$,
         $$- Suggestions waiting for an answer are on its **Suggestions** tab, under **To review**, and in your Inbox under **Needs you**.$$),
       updated_at = now()
 WHERE title = 'Meet Your Business Mentor'
   AND (content_md LIKE '%on its **Overview** tab, under **Suggestions** ▸ **Dismissed**%'
     OR content_md LIKE '%are on the Overview tab, under **Suggestions** ▸ **Waiting**%')
RETURNING title, 'wording updated' AS result;

UPDATE help_articles
   SET content_md = REPLACE(REPLACE(content_md,
         $$This week's are at the top of your Mentor's **Overview** tab, the full list with earlier weeks is on its **Results** tab, and you can set them in chat too.$$,
         $$They're at the top of your Mentor's **Results** tab, and you can set them in chat too.$$),
         $$**Accepted**, under **Suggestions** on the Overview tab, lists the suggestions you accepted$$,
         $$**Accepted**, on the Suggestions tab, lists the suggestions you accepted$$),
       updated_at = now()
 WHERE title = 'Your Weekly Review and Commitments'
   AND (content_md LIKE '%at the top of your Mentor''s **Overview** tab%'
     OR content_md LIKE '%under **Suggestions** on the Overview tab%')
RETURNING title, 'wording updated' AS result;

COMMIT;

-- Check (expect no rows):
--   SELECT title FROM help_articles
--    WHERE title IN ('Meet Your Business Mentor', 'Your Weekly Review and Commitments')
--      AND (content_md LIKE '%**Overview** tab%' OR content_md LIKE '%the Overview tab%');
