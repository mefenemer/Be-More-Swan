-- db/help-articles-2026-12zzzzzzzzzzzzzzzzzzzzzzzzzzzz-discussions-inline-disclosure.sql — Help Centre:
-- Discussions replies now say "I work at …" in the sentence that names the business; the
-- "(Full disclosure: …, so I'm biased.)" line is only added when a reply doesn't (owner, 2026-12-01;
-- src/config/discussion-sites.ts withDisclosure / disclosesInline).
--
-- Rewrites the one "You post, not us" paragraph of 'Finding Forum Threads Worth Replying To'.
-- ⚠️ Apply on PROD only after the staging→main release that carries this change — Ask Your Team answers
-- from published articles. Safe to run twice (the old sentence is gone after the first run). Staging first:
--   node scripts/db-migrate.mjs apply --only help-articles-2026-12zzzzzzzzzzzzzzzzzzzzzzzzzzzz-discussions-inline-disclosure --execute --yes

UPDATE help_articles
   SET content_md = replace(content_md,
       $$Every reply ends with a line like *(Full disclosure: I work at Your Business, so I'm biased.)*. Please keep it in.$$,
       $$Every reply says you work at the business. Usually it's in the sentence that names it, like *"I work at Your Business, and we…"*; if a reply names your business without saying so, a line like *(Full disclosure: I work at Your Business, so I'm biased.)* is added at the end. Please keep it in.$$),
       updated_at = now()
 WHERE title = 'Finding Forum Threads Worth Replying To'
   AND content_md LIKE '%Every reply ends with a line like *(Full disclosure:%'
RETURNING title, length(content_md);

-- Check (expect true, false):
--   SELECT bool_or(content_md LIKE '%Every reply says you work at the business%'),
--          bool_or(content_md LIKE '%Every reply ends with a line like%')
--     FROM help_articles WHERE title = 'Finding Forum Threads Worth Replying To';
