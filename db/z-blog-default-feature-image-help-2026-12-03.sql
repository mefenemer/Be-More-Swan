-- db/z-blog-default-feature-image-help-2026-12-03.sql — Help Centre: the blog's default feature image (FR#83).
-- Ask Your Team answers ONLY from published help_articles, so without this it cannot say the setting exists or
-- where it is (the question in support #TK-13 was exactly that).
--
-- Run on a database AFTER the feature's code is live there (it describes Blog setup ▸ Default feature image).
-- The words follow src/components/blog-studio-modal.js and src/utils/blog-default-picture.ts.
-- Idempotent: upserts by title. RETURNs, so the Neon SQL editor shows what it did. No semicolons inside
-- string literals (the Neon editor splits pasted scripts on them). The body is $$-quoted.

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES
('Your Assistants', 42, 'One Feature Image for Every Blog Article', $$
# One Feature Image for Every Blog Article

The **feature image** is the banner at the top of an article. It is also the picture people see when the article is shared. You can choose one for each article in Blog Studio, or set **one default feature image** that every article without its own uses automatically.

## Set the default feature image

1. Open your Blog Writing Assistant. On its **Blogs** tab, click **Blog setup**.
2. Open the **Default feature image** section.
3. Click **Upload an image**, or **Choose from your library** and click the picture you want.

You can also open any article in Blog Studio and, in its **Feature image** section, click **Use this picture on every article that has no feature image of its own**.

Only the workspace **owner** or an **admin** can set, change or remove the default. Other teammates see it, and can still choose a picture for one article.

## Which articles use it

- An article with its **own** feature image keeps it. The default never replaces a picture you chose.
- Every other article shows the default as its banner, including new articles.
- When you change or remove the default, your live articles are updated straight away. Readers see the change within about 5 minutes.

On your blog's list of articles, an article that has pictures in its text shows its first picture as the thumbnail, so the list does not show the same picture on every article. Articles with no pictures at all show the default there too.

## Use a different picture on one article

Open the article in Blog Studio and choose a picture in its **Feature image** section. That article then uses its own picture. Remove it again and the article goes back to the default.

## Remove the default

In **Blog setup** ▸ **Default feature image**, click **Remove the default**. Articles without their own feature image then show a plain placeholder.

## Asking in chat

Ask your Blog Writing Assistant, for example "use the feature image from my article about spring gardening on every article" or "remove the default feature image". It shows a card with the picture and how many articles it affects, and nothing changes until you click it. It can only pick a picture that is already used in one of your articles. For any other picture, choose it yourself in **Blog setup** ▸ **Default feature image**.
$$, TRUE)
-- Re-run guard (2026-12-09): an existing article is rewritten only if nothing has changed it since
-- this file was written. A re-run, or a run after later files edited the article, leaves it alone.
ON CONFLICT (title) DO UPDATE SET
  category = EXCLUDED.category,
  sort_order = EXCLUDED.sort_order,
  content_md = EXCLUDED.content_md,
  is_published = EXCLUDED.is_published,
  updated_at = now()
  WHERE help_articles.updated_at < TIMESTAMPTZ '2026-12-03T08:23:07Z'
RETURNING title, is_published;

COMMIT;
