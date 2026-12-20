# Engage tab — PLAN (2026-12-20)

> Status: **Step 1 built** (branch `feat/engage-tab-step1` → staging). Steps 2–4 not started.
> Behind the `engage_tab` feature flag, off for everyone. Owner decision 2026-12-20: build it for every
> Social Media Manager, switched on for the owner's workspace first.

## What it is

The owner asked for help growing followers by "commenting on people's posts and interacting as a human
would". Doing that from the customer's account on autopilot breaks LinkedIn's User Agreement and Meta's
Platform Terms, and accounts caught at it lose reach or are restricted. So the Social Media assistant
**finds** the posts and **drafts** the comments, and the customer posts them from their own account. The
same pattern as the Lead Generator's Discussions tab (`src/config/discussion-sites.ts`).

Posting is out of scope: it is handled by the existing publishing pipeline.

## Steps

1. **Engage tab: LinkedIn suggestions, settings, weekly report, SMART goals** — built.
   - Daily scan (06:55 UTC) plus "Find posts now": one Google `site:linkedin.com/posts` search per
     topic and per watched account, last week only. An account search keeps only that account's posts.
   - The model scores each post and drafts a comment (`src/lib/engage-triage.ts`). Comments never sell,
     link, flatter or invent experience (`commentRules`).
   - Cards: Copy comment & open post, Mark commented, Redraft, Dismiss.
   - Weekly report on the tab: followers per platform (daily snapshot of the counts the app already
     holds, compared with a week ago), the week's posts (reach, interactions), comments made, and goals.
   - SMART goals: the most urgent follower / reach / engagement goal steers the drafts
     (`goalSteeringBlock`) and the daily limit is split across platforms by how far behind each one is
     (`engageGoalFocus`). Never mentions goal numbers in a comment.
   - One scan = one task (`engage_scan`, same as a Discussions scan).
2. **Instagram watch list** — built. Up to 10 business/creator accounts (`@handle` or profile link).
   Each scan reads their 5 newest posts through Business Discovery with the workspace's own Instagram
   connection (`src/utils/engage-instagram.ts`, GET only; `instagram_basic`, `instagram_manage_insights`,
   `pages_read_engagement`, all approved 2026-11-18). The caption is the full post text, so no
   "Google's summary" warning. Problems are shown in words on the tab (personal account, expired
   connection, permission refused). Check on a real account: a Page role held through Business Manager
   also needs `ads_read`, which we don't request — that shows as the permission message.
3. **Facebook groups and Pages, and "Found a post yourself?"** — built. Facebook gives apps no way to read
   groups or other Pages' posts, so places are saved as quick links. The user opens one, finds a post and
   pastes its address and words into the paste form; that drafts a card like the others (any of the three
   platforms; reason `pasted`). One paste = one helper task (`meterInteraction` + `chargeHelper`).
4. **Facebook and Instagram comments in the Comments tab** — built, behind `META_COMMENTS_ENABLED`
   (env, off). Comments on the business's OWN Page / Instagram posts are fetched on "Check for new
   comments" and with the 6-hourly LinkedIn ingest (`src/utils/meta-comments.ts`, `page-comments.ts`);
   "Post reply" posts one reply under one comment, only from a click. Needs `db/z-page-comments-meta.sql`
   and the permissions `pages_read_user_content`, `pages_manage_engagement`, `instagram_manage_comments`
   — asked for on Facebook Login only while the switch is on, and waiting on Meta App Review
   (docs/meta-app-review-comments.md). Switch it on on staging to test, and on prod to record.

Follow-up for step 1: a "Comments made" internal goal metric (goal-metrics.ts + poll-goal-telemetry.ts),
offered only where the flag is on.

## Switching it on

1. Apply `db/z-engage.sql` and the updated `db/z-task-costs.sql` (staging, then prod): `npm run db:migrate:apply`.
2. Add the workspace id to `feature_flags.allowed_workspace_ids` for `engage_tab` (Admin → Feature flags).
3. The Engage tab appears on that workspace's Social Media Manager. Add topics or accounts, press
   "Find posts now".
