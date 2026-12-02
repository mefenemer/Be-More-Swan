-- db/help-articles-2026-12zzz…z-video-from-article.sql — Help Centre: a video made from one of your articles (FR#80, 2 December 2026)
--
-- docs/blog-to-video-plan.md. The Video Producer can now make a video from a published blog article: "Start from one of
-- your articles" on New video, "Make a video of this article" in Blog Studio, or by asking either chat.
-- Two APPENDS, each guarded by its own heading (a no-op once applied, safe to re-run):
--   1. "## Make a video from one of your articles" on "Making a Video: From Storyboard to Finished Post".
--   2. "## Turn an article into a video" on "The Blog Writing Assistant".
-- No schema change. Apply to BOTH databases AFTER the release that carries FR#80 reaches them. Named to sort just before
-- video-record-screen (whose replace() must stay the last 2026-12z… file). Both appends are independent. Bodies dollar-quoted (apostrophes NOT doubled), titles single-quoted. No semicolons in bodies.

BEGIN;

UPDATE help_articles
   SET content_md = content_md || $$

## Make a video from one of your articles
Your Video Producer can turn an article you've published on your blog into a video, without copying and pasting it.
- **On the Videos tab:** press **New video**, then choose the article under **Start from one of your articles**. The message and the call to action fill in from it ("Read the full article" with its link). Change either, or say what the video is for, for example "the three main tips".
- **In Blog Studio:** open a published article and press **Make a video of this article**. Press it again and it opens the video it already started, rather than starting another.
- **In chat:** ask your Video Producer, or your Blog Writer, for "a video of my article about…". They show you a card to confirm first.
- Your Video Producer reads the whole article when it plans the storyboard. It picks the main points that fit the video's length and doesn't add anything that isn't in the article. A new version or another shape reads the article again, so later edits are included.
- Only published articles are listed. Planning is free, and the video uses tasks as usual, shown before anything is made. The article itself isn't changed.$$,
       updated_at = now()
 WHERE title = 'Making a Video: From Storyboard to Finished Post'
   AND content_md NOT LIKE '%## Make a video from one of your articles%';

UPDATE help_articles
   SET content_md = content_md || $$

## Turn an article into a video
When you have a Video Producer, a published article can become a video. In Blog Studio, open the article and press **Make a video of this article**, or ask your Blog Writer in chat. Your Video Producer reads the whole article and plans a short storyboard on its **Videos** tab, which is free. Nothing is made, and no tasks are used, until you check it there and press **Make the video**. The article isn't changed.$$,
       updated_at = now()
 WHERE title = 'The Blog Writing Assistant'
   AND content_md NOT LIKE '%## Turn an article into a video%';

COMMIT;

-- Check (both databases; expect true, true):
-- SELECT (SELECT position('## Make a video from one of your articles' in content_md) > 0 FROM help_articles WHERE title = 'Making a Video: From Storyboard to Finished Post') AS video_help,
--        (SELECT position('## Turn an article into a video' in content_md) > 0 FROM help_articles WHERE title = 'The Blog Writing Assistant') AS blog_help;
