-- db/z-blog-settings-owner-admin-help-2026-12-03.sql — Help Centre: renaming / removing a keyword on every
-- article is now for the workspace owner or an admin only (owner, 2026-12-03; src/utils/blog-settings-access.ts).
-- Ask Your Team answers ONLY from published help_articles, so the keywords article must say so.
--
-- Run on a database AFTER the code is live there. replace() on one exact sentence, so nothing else in the
-- article changes and re-running is harmless (the old text is gone).
-- ⚠️ RETURNING is load-bearing: expect ONE row with now_says_owner = true. No row = the title or the live
--    wording differs from db/z-blog-keywords-help-2026-11-14.sql — check before assuming it applied.
-- Dollar-quoted: everything inside $h$…$h$ is literal.

UPDATE help_articles
SET content_md = replace(content_md,
        $h$Archived articles are left out of the list but are changed too, so an article you bring back doesn't return with an old keyword.$h$,
        $h$Archived articles are left out of the list but are changed too, so an article you bring back doesn't return with an old keyword.

Only the workspace **owner** or an **admin** can rename or remove a keyword on every article. Other teammates see the list, and can still change the keywords on one article in Blog Studio.$h$),
    updated_at = now()
WHERE title = 'Blog Keywords: What Readers Browse Your Blog By'
RETURNING id, title, position('Only the workspace **owner**' in content_md) > 0 AS now_says_owner;
