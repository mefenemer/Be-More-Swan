# Meta App Review — comment replies (Submission 4, DRAFT, not submitted)

> **Status 2026-12-20: draft only. Nothing has been submitted to Meta.** The owner approves the
> submission. Only an app admin can submit it or tick the certifications.
> It needs step 4 of docs/engage-tab-plan.md first: Facebook and Instagram comments in the Comments
> tab, behind `META_COMMENTS_ENABLED`. It must be built and working on prod before recording.

Requests **Advanced access** for three permissions in **one** submission:

| Permission | What it is for | Graph calls |
|---|---|---|
| `pages_read_user_content` | Read comments people leave on the business's own Facebook Page posts | `GET /{page-post-id}/comments` |
| `pages_manage_engagement` | Post the owner's reply under a comment on the Page's own post, as the Page | `POST /{comment-id}/comments` |
| `instagram_manage_comments` | Read comments on the business's own Instagram posts, and post the owner's reply | `GET /{ig-media-id}/comments`, `POST /{ig-comment-id}/replies` |

The app does **not** ask for these:
- Commenting on other people's posts or Pages. The Engage tab only drafts those comments, and the owner
  posts them by hand.
- Likes, hiding or deleting comments.
- `pages_manage_posts` for comments. It is already approved, but only for publishing.

Before submitting, check that the "New requests" list holds exactly these three.

## What reviewers look for (lessons from 2026-11-02, still true)

1. The complete Meta login, with the permission **visibly granted**. Remove the app from Facebook
   first (C3), or Meta skips the permission screen.
2. The feature used end to end in one unbroken take: someone comments, the comment appears in
   Be More Swan, the owner replies, and the reply is seen **on Facebook or Instagram**.
3. An English UI, with captions explaining each button.
4. A statement that the app is not server-to-server.

## Before recording (on production)

- **C1. Step 4 is live on prod** with `META_COMMENTS_ENABLED=true`. With the flag on but no Advanced
  access yet, only app-role holders can grant the new permissions. Everyone else keeps today's grants.
- **C2. Record in the workspace that owns the Page** (prod org 37, Be More Swan). Its Business Info
  must name Be More Swan, so drafted replies introduce the right business.
- **C3. Remove Be More Swan from the Facebook login** (Settings → Business integrations → Remove) so
  the full permission screen shows. ⚠️ This cuts every connection made with that login, including
  Love Cat Studio (org 38), so reconnect both afterwards with the same businesses, Pages and IG
  accounts. Do it again before Recording B.
- **C4. A second person with an app role** (e.g. Mark, Tester) comments from their own account. Until
  Advanced access is granted, Meta only shows comments from app-role holders to the app. Record
  that person's screen too, or show the post in a second window side by side.
- **C5. A recent post** on the Be More Swan Page and on @bemoreswan to comment on.
- **C6. Dry run once, off camera:** comment → **Check for new comments** → the comment appears →
  Draft → Post reply → the reply shows on the post. Delete the test comments afterwards.
- **C7. English UI** everywhere, a window ≤ 1440 px wide, notifications off and no personal tabs.
  Record with `ffmpeg -f avfoundation`, and add captions with Pillow, as for Submission 3.

## Recording A: `pages_read_user_content` + `pages_manage_engagement` (Facebook, ~4 min, one take)

| # | On screen | Caption |
|---|---|---|
| 1 | bemoreswan.com → Log in | "Be More Swan: an AI team for small businesses. The business owner logs in." |
| 2 | Social Media Assistant → Connections → Facebook → **Connect** | "The owner connects their Facebook Page." |
| 3 | Facebook login → business → **Page** ticked | "The owner chooses which Page Be More Swan can use." |
| 4 | Permission screen, **zoomed**: read user content and manage engagement both on → Save | "Granting pages_read_user_content (read comments on the Page's posts) and pages_manage_engagement (reply to them as the Page)." |
| 5 | Back in Be More Swan → Connected | "The Page is connected." |
| 6 | Second window: Mark comments on the Page's latest post, e.g. "Do you work with sole traders?" | "A customer comments on the business's own Facebook post." |
| 7 | **Comments** tab → **Check for new comments** → Mark's comment with the post it is on | "Be More Swan reads comments on the Page's own posts: GET /{post-id}/comments." |
| 8 | **Draft a reply** → edit a word | "The assistant drafts a reply in the business's voice. Nothing is posted until the owner presses Post reply." |
| 9 | **Post reply** → confirm | "Only the owner's click posts it: POST /{comment-id}/comments with the Page token." |
| 10 | The comment moves to **Replied** | "Filed as replied." |
| 11 | Second window: refresh the post → the reply from the Be More Swan Page, **zoomed** | "The customer sees the reply under their comment, from the business's Page." |

## Recording B: `instagram_manage_comments` (Instagram, ~3 min, one take)

Do C3 again first.

| # | On screen | Caption |
|---|---|---|
| 1–3 | Log in → Connections → Instagram → Continue to Facebook → Page → **Instagram account** ticked | "Instagram professional accounts connect through Facebook Login." |
| 4 | Permission screen, **zoomed**: manage comments on → Save | "Granting instagram_manage_comments: read and reply to comments on the account's own posts." |
| 5 | Mark comments on @bemoreswan's latest post from his phone | "A customer comments on the business's own Instagram post." |
| 6 | Comments tab → Check for new comments → the comment | "Read with GET /{media-id}/comments." |
| 7–9 | Draft → edit → **Post reply** → confirm → Replied | "Posted only by the owner's click: POST /{comment-id}/replies." |
| 10 | Mark's phone: the reply from @bemoreswan, **zoomed** | "The customer sees the reply on Instagram." |

## How the app uses each permission (paste into "Allowed usage")

**`pages_read_user_content`:** Be More Swan is a web app that helps small businesses run their social
media. When a business owner connects their Facebook Page, comments that people leave on **that Page's
own posts** appear on the Social Media Assistant's Comments tab, next to the post they were left on.
Be More Swan reads them with `GET /{page-post-id}/comments`, using the Page access token, for posts
the Page published. It does not read comments anywhere else, and comment text is used only to show
the conversation and draft a reply.

**`pages_manage_engagement`:** On the Comments tab, the owner can ask the assistant to draft a reply to
a comment, edit it, and press **Post reply**. Be More Swan then posts that one reply under the comment
as the Page, with `POST /{comment-id}/comments`. A reply is only ever posted by the owner's click,
never automatically. The app does not like, hide or delete comments, and does not comment on other
Pages' posts.

**`instagram_manage_comments`:** For a connected Instagram professional account, comments on the
account's **own** posts appear on the same Comments tab (`GET /{ig-media-id}/comments`). The owner
can draft, edit and post a reply, which Be More Swan sends with `POST /{ig-comment-id}/replies` only
when the owner presses Post reply. Nothing is posted automatically, and the app does not comment on
other accounts' posts.

## In the submission form

- Notes: *"Be More Swan is a web app using Facebook Login with the user's own access token. It is not
  a server-to-server app and does not use system user tokens. Every reply is posted by the business
  owner's click, on comments left on the business's own posts. There is no automated commenting."*
- Data handling: comment text is stored to show the conversation and is deleted after 90 days (match
  the Messages retention; confirm when step 4 is built). Meta's data-deletion callback removes it.
  Add a line to the privacy notice before submitting.
- Check the reviewer login still works and hasn't expired (`META_REVIEW_LOGIN_EXPIRES`).

## Also update at the next renewal

The Engage tab (step 2) reads other business accounts' public posts through Instagram **Business
Discovery**, using the already-approved `instagram_basic`, `instagram_manage_insights` and
`pages_read_engagement`. Their "Allowed usage" text (docs/meta-app-review-submission.md) only
describes reading the business's own insights. Add a sentence so the stated use matches the code:
*"Be More Swan also uses Business Discovery to show the owner recent public posts from business
accounts they choose to follow, so they can comment on them by hand from Instagram."* Consider
including it in this submission's notes too.

## After approval

Leave `META_COMMENTS_ENABLED=true`. New Facebook and Instagram connections ask for the comment
permissions, and existing ones get them on their next Reconnect (the Comments tab offers it). Add a
What's New item and a help article ("Reply to Facebook and Instagram comments").
