# Turning blog posts into videos — PLAN + BUILT (FR#80, 2026-12-02)

**Owner, 2026-12-02: build it, with the recommendations on all four decisions** (published only, both entry points,
not back into the article yet, long videos as today). What was built differs from the first draft below in three
places, each simpler:
- **No database change.** The article reference lives only in the brief (`brief.sourceArticle`), which a new version
  and another shape already copy. There's no `source_blog_post_id` column and no new origin (widening the origin CHECK would
  not be additive). The picker makes origin `'user'`, the Blog Studio button `'handoff'`. The Videos tab and chat say
  "From one of your articles" whenever `sourceArticle` is set. "One live video per article" is a lookup on
  `brief->'sourceArticle'->>'blogPostId'` in `videoFromBlog`, not an index. The picker may make more than one video
  from an article on purpose, for example a 15-second one and a 60-second one.
- **The picker shows title and date only** (no card picture).
- **The Blog Writer chat** uses the existing `blog_action_proposal` card with a new action `"video"`, not a new card type.

Code: `src/utils/video-from-blog.ts`, `video-handoff.ts` `videoFromBlog`, `video-projects.ts` (`?articles=1`,
`from_blog`, create checks the article), `storyboard.ts` (`articleBlock`), `video-producer.ts` (`planProject`,
`readBrief`), `assistant-videos.js`, `blog-studio-modal.js`, `chat-blog-action.ts`, `disruptive-ui-registry.js`,
`chat-session.js`, `chat-orchestrator.ts`. Help: `db/help-articles-2026-12z…z-video-from-article.sql` (both DBs
after the release). Tests: `tests/video-from-blog.test.ts` (proof), `e2e/video-from-article.spec.ts`. The catalogue
and showcase sentence was not changed.

---


**Request (#80, prod board):** the Video Producer should be able to see the Blog Writer's published articles, so
the owner can make a video from one without copying and pasting it.

**Today (origin/staging 108dc8b9):** the hand-off only goes one way: a finished video can be put in a blog post
("Use in a blog post", `openBlogStudio({ withVideo })`, restored 2026-11-30). The Video Producer reads no
`blog_posts`. The New video form's "What should it say?" box is capped at **1,200 characters**
(`readBrief`, `video-producer.ts:158`), so pasting an article doesn't work anyway: a typical article is
5–15k characters.

**The model to copy:** "Make a video version" of a social post (`src/utils/video-handoff.ts` `videoFromPost`,
`video-projects.ts` `from_post`). The post's words become the brief, a free storyboard lands on the Videos tab,
and nothing is spent until the owner presses "Make the video". One live video per post.

## What gets built

### 1. The article is passed to the planner as source material, not squeezed into the brief
- New brief field `sourceArticle: { blogPostId }`. The message stays short and editable (prefilled with
  "A short video of my article “<title>”: <meta description>").
- `planProject` loads the article at planning time (scoped to the workspace): title, then `body_markdown` with
  `:::media` / `:::columns` directives and image markdown stripped, capped at **12,000 characters** (cut at a
  paragraph end). The planner prompt gets it as a `SOURCE ARTICLE` block with the rule: *say what the article
  says, in the video's length; never add claims that aren't in it.* Replan / Change it / new versions reread
  the **current** article text.
- Planning stays one model call and **free**, as it is for every storyboard. There's no separate summarising call.
- New column `video_projects.source_blog_post_id` (FK `blog_posts.id`, ON DELETE SET NULL) and origin
  `'blog'` with label "from one of your articles". This needs one additive SQL file (`db/z-video-from-blog.sql`),
  with a partial unique index for **one live video per article and shape**, the same rule as posts.

### 2. Video Producer side: "Start from an article"
- The New video form gets a **"Start from one of your articles"** picker above "What should it say?". It lists
  the workspace's **published** articles, newest first (title, date, card picture), from a new
  `GET video-projects?articles=1` endpoint (id, title, published date, meta description, card image; never the
  body). Picking one fills the message, sets `sourceArticle`, and shows "Made from “<title>” — the whole article
  is read when the storyboard is planned".
- It's only shown when the workspace has at least one published article. It doesn't need an active Blog Writer,
  because articles stay after an assistant is paused.
- The default call to action is "Read the full article", using the article's public link (hosted /blog/:slug or
  canonical URL). The owner can change or clear it.

### 3. Blog side: "Make a video of this article"
- In Blog Studio, a published article gets a **"Make a video of this article"** button, shown only when there's an
  active Video Producer and a plan that makes videos (the same gate as `?producer=1`). It calls a new
  `POST { action:'from_blog', blogPostId }`, `videoFromBlog()` in `video-handoff.ts`, built like
  `videoFromPost`. A second click returns the existing video instead of starting another.
- The default shape is 9:16. The owner changes it on the Videos tab before making it, or uses "reshape" later.

### 4. Chat (GUI and chat parity)
- The Video Producer chat gets a short `RECENT ARTICLES` block: up to 10 published articles, with id, title and
  date only. `video_brief_proposal` accepts `sourceBlogPostId`, so "make a video of my article about X" proposes
  a brief with the article attached. The chat-capabilities manifest gets regenerated.
- The Blog Writer chat can offer the hand-off on a published article. It uses the same `from_blog` action with a
  card, and the chat never claims the video is done.

### 5. Copy
Video Producer help article, the Blog Writer help line, and the Video Producer catalogue / showcase sentence
("can make a video from one of your published articles"). Help SQL goes on both databases.

## Tests (proof for the pipeline)
- `briefFromArticle` / `articleSourceText` (pure): directives and images stripped, cap at a paragraph end,
  refused when there's under 200 characters of text.
- The planner prompt contains the `SOURCE ARTICLE` block when `sourceArticle` is set, and doesn't otherwise.
  The proof test fails on today's code.
- `videoFromBlog`: refuses another workspace's article, refuses a draft, refuses with no active Video Producer,
  and a second call returns the same project.
- `?articles=1` never returns `body_markdown` and only lists this workspace's published articles.

## Out of scope / later
- Putting the finished video back into the article automatically (like `attachVideoToSourcePost` does for posts).
  "Use in a blog post" already exists for a new article. See decision 3.
- Autopilot turning every new article into a video.

## Decisions for the owner (my recommendation first)
1. **Which articles?** *Published only* (rec), so the words won't change under the video. Option: published and
   scheduled.
2. **Entry points?** *Both* (rec): the picker on the Video Producer, plus the button in Blog Studio. Option: the
   Video Producer picker only, which is exactly what #80 asks for.
3. **Put the finished video back into the article?** *Not now* (rec). Offer it later as "Add to the article", an
   edit to a live article that needs `refreshLiveSnapshot`. Option: build it in this release.
4. **Long videos (2/5/10 min) from an article?** *Same rules as today* (rec): only with an AI presenter. An
   article is a natural fit for a presenter walkthrough, but this changes no pricing.

## Size
About 1.5–2 days. SQL: one additive file, plus help copy SQL. No new costs, because planning stays free and building
is charged as today. It ships through the feature pipeline: proof → staging PR → staging SQL → owner ships.
