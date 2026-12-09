-- db/help-articles-2026-12zzzzzzzzzzzzzz-video-producer.sql — Help Centre: the Video Producer (2026-10-31).
--
-- Sorts after db/help-articles-2026-12zzzzzzzzzzzzzz-mentor-sees-discussions.sql. Three articles
-- (docs/video-producer-plan.md §7.3, go-live copy):
--   Meet Your Video Producer                         set-up, what it makes, what it can't do, which plans
--   Making a Video: From Storyboard to Finished Post  the Videos tab, the storyboard, the cost, My Content (studio, 2026-11-09)
--   Weekly Videos, Video Versions and Campaign Videos  autopilot, "Make a video version", commission_video
--
-- ⚠️ INSERTED UNPUBLISHED (is_published = FALSE). The Video Producer role is Hidden until go-live, and
-- Ask Your Team answers from PUBLISHED articles only (src/utils/help-knowledge.ts). Publishing now would
-- put copy ahead of the product. Publish them when the role's status goes Live, with the statement at
-- the foot of this file. A re-run never changes is_published, so it can't unpublish them after that.
--
-- ⚠️ A re-run never changes an existing article at all (ON CONFLICT DO NOTHING, see the foot). The bodies
-- below are the 31 Oct text plus the 30 Nov hand-over wording, NOT the live articles. Never edit them to
-- change live copy: write a new file.
--
-- Written from the code, not the plan:
--   New video form, buttons, captions copy — src/components/assistant-videos.js, workspace.html
--   15 / 30 / 60 s, 3–8 scenes, at most 3 AI clips, no words in AI pictures, own product photos only —
--     src/lib/storyboard.ts VIDEO_LENGTHS, MIN_SCENES, MAX_SCENES, MAX_AI_CLIPS, storyboardSystemPrompt
--   tasks: AI clip 20, AI picture 1, voiceover 1 — src/config/task-weights.ts, video-producer.ts buildTasks
--   part-way stops keep made scenes, 20-minute stop — video-producer.ts buildProject, STUCK_AFTER_MS
--   saved to My Content, Ready, Download, Try the render again — video-producer.ts buildProject, video-render.ts
--   (docs/video-producer-studio-plan.md, Phases 1–5)
--   set-up questions — src/public/assistant-onboarding-schemas.js video_producer
--   autopilot 1–3 a week, spacing, waits while 2 wait, topics — src/utils/video-autopilot.ts
--   "Make a video version", one per post, back onto the post or a draft beside it — video-handoff.ts, video-post-media.ts
--   Commission a video, 2 tasks, delivered when Ready, onto a campaign post — campaign-vocab.ts, campaign-video-order.ts, video-post-media.ts
--   plans — src/utils/ai-credits.ts VIDEO_TIERS (Busywork Buster), video-projects.ts gate
--
-- Same rules as the other help files: bodies dollar-quoted, titles single-quoted with '' for
-- apostrophes, NO semicolons inside bodies (tests/video-producer-go-live.test.ts). Apply staging first:
--   node scripts/db-migrate.mjs apply --only help-articles-2026-12zzzzzzzzzzzzzz-video-producer --execute --yes

BEGIN;

INSERT INTO help_articles (category, sort_order, title, content_md, is_published) VALUES

('Your Assistants', 70, 'Meet Your Video Producer', $$
# Meet Your Video Producer

Your Video Producer makes short videos: vertical for Reels, Shorts and Stories, square for feeds, or wide for YouTube and your website. Tell it what a video should say, or give it your own footage. It writes the script from your business details and **Products & Services**, plans the scenes, adds a voiceover and captions, and saves the finished video to **My Content**.

You check the storyboard before anything is made. The finished video plays on its **Videos** tab, where you can download it. Your Social Media Assistant can post it to YouTube and your other channels, and your Blog Writer can put it in an article. Your Video Producer never posts anything itself.

## Setting it up

When you hire it, it asks:

- **Which voice should read your voiceovers?** Six voices, from Warm and friendly to Deep and confident.
- **How long should your videos usually be?** 15, 30 or 60 seconds.
- **What shape should your videos usually be?** Vertical 9:16, square 1:1 or wide 16:9.
- **What should viewers do at the end?** Optional. Used as the call to action unless you give a different one on a video.
- **Should it plan videos for you each week?** No, or one, two or three a week. See Weekly Videos, Video Versions and Campaign Videos.
- **Where should scenes come from by default?** Stock first with AI where stock won't fit, stock and your own pictures only, or lean on AI.

Every one of these can be changed on any video, and later from its **Assistant Profile**. You can also ask it in chat to change one.

## What a video is made of

Each video has 3 to 8 scenes. A scene can be stock footage, a stock photo, one of your own pictures, a branded card in your colours with your logo, an AI picture or an AI clip.

- **Your products are shown with your own pictures.** It never uses AI to picture your product. Upload product photos to **My Content** so it has them to use.
- **AI pictures and clips have no words in them.** Words go on screen as text over the scene, or on a branded card.
- **Still pictures move.** A slow push-in, pull-out or pan, so a photo doesn't sit still.
- **Captions** show the words as they're spoken, with the word being said picked out.

## What it can't do yet

- It makes videos up to 60 seconds. It doesn't make long YouTube videos.
- It doesn't post videos itself. Download the finished video, or press **Post to YouTube** or **Use in a post** and your Social Media Assistant posts it.

## Which plans include it

Making videos is on plans that include AI video, the Busywork Buster plan. See **Pricing** for what each plan includes.
$$, FALSE),

('Your Assistants', 71, 'Making a Video: From Storyboard to Finished Post', $$
# Making a Video: From Storyboard to Finished Post

Everything happens on your Video Producer's **Videos** tab. You can start the same way in chat: tell it what the video should say and press **Plan this video** on the card it shows.

## 1. Ask for a video

Press **New video** and fill in:

- **What should it say?** A sentence or two, in your own words.
- **Length**, **Call to action**, **Voice** and **Pictures from**. These start from your set-up answers.
- **Shape**: Vertical 9:16, Square 1:1 or Wide 16:9.

Press **Plan this video**. Planning is free.

## 2. Check the storyboard

In about a minute the storyboard appears: each scene with its voiceover line, any words on screen, and where its picture or footage comes from. If it changed anything to keep to the rules, such as the length or the number of AI clips, a note under the title lists what it adjusted.

- **Change** on a scene lets you rewrite its line or words on screen, or change where its picture comes from.
- **Plan it again** writes a new storyboard. Say what should be different and it follows your notes. This is free too.
- **Cancel** drops the video.

## 3. Make the video

**Make the video** shows what it will use before you press it. Planning never uses anything. Making the video uses tasks from your monthly allowance only for:

| What | Tasks |
|---|---|
| Each AI clip (at most 3 in a video) | 20 |
| Each AI picture | 1 |
| The voiceover | 1 |
| Stock footage, stock photos, your own pictures, branded cards | none |

Making takes a few minutes and you can leave the page. If it stops part-way, the scenes already made are kept and you aren't charged for the rest. Press **Make the video** again to finish it. If something takes longer than 20 minutes, it is stopped and what wasn't made isn't charged.

## 4. Watch it and use it

When it's made, the finished video is rendered and saved to **My Content**. This takes a few more minutes. On the **Videos** tab it moves to **Ready**, where you can play it, see the words it suggests posting with it, and press **Download**. If the finished video fails to render, press **Try the render again**. That's free.

- **Change it** makes a new version. Everything already made is kept, so only the scenes you change are made, and paid for, again. The earlier version stays in **My Content**.

- **Post to YouTube** hands it to your Social Media Assistant with YouTube ticked. A vertical video goes up as a Short and a wide one as a Video. A square video doesn't fit YouTube, so make a vertical or wide version first. The draft starts with the video and the suggested words as its description, you can add other places, and you approve it in the **Review Queue** before anything goes up.
- **Use in a post** hands it to your Social Media Assistant. You choose where it goes, the draft starts with the video and the suggested words, and you approve it in the **Review Queue** as usual.
- **Use in a blog post** starts a new article for your Blog Writer with the video in it.

Handing a video over is free. The buttons appear when you have that assistant hired and working. You can also ask your Video Producer in chat to put a finished video on YouTube. Your Video Producer never posts anything itself.

A goal on your Video Producer counts **Videos Made**: the videos it finished and saved to **My Content**.
$$, FALSE),

('Your Assistants', 72, 'Weekly Videos, Video Versions and Campaign Videos', $$
# Weekly Videos, Video Versions and Campaign Videos

Besides the videos you ask for, a video can start in three other ways. Each one arrives on your Video Producer's **Videos** tab as a storyboard for you to check, marked with where it came from. None of them makes a video or uses any tasks until you press **Make the video**.

## Weekly videos (autopilot)

Answer **Should it plan videos for you each week?** with one, two or three a week, in set-up or on its **Assistant Profile**. You can also ask it in chat.

- It plans a storyboard about one of your **Products & Services**, the one featured least recently first. With none listed, it plans a useful tip from your business description. With neither, it plans nothing.
- One a week waits a week between storyboards, two a week waits three days, three a week waits two days.
- It adds no more while two of its storyboards are still waiting for you.
- These are marked **Planned by autopilot**.

## A video version of a post

Your Social Media Assistant can ask for one: press **Make a video version** on a post in its **Review Queue**. The storyboard arrives here marked **From one of your posts**. When the video is finished it is sent back to that post, and it's also in **My Content**. What happens to the post is explained in The Social Media Assistant.

## A video for a campaign

Your Campaign Assistant can ask for one with **Commission a video** in a campaign plan, using 2 of the campaign's tasks. The storyboard is marked **For a campaign**. When the video is finished it is sent back to the campaign, and it's also in **My Content**.
$$, FALSE)

-- ⚠️ DO NOTHING, not DO UPDATE (2026-12-09). These articles have been changed since by later files
-- (about 20 appends and rewordings, 2 Nov to 2 Dec). Re-running this file with DO UPDATE on 30 Nov reset
-- "Making a Video" and "Meet Your Video Producer" to the text below and wiped all of them, on both
-- databases. To change these articles, write a NEW db file (REPLACE / append, guarded) instead of editing
-- the bodies here: a re-run now only inserts an article that is missing.
ON CONFLICT (title) DO NOTHING;

COMMIT;

-- Check (expect 3 rows, is_published = f until go-live):
-- SELECT title, is_published, length(content_md) FROM help_articles WHERE title IN ('Meet Your Video Producer', 'Making a Video: From Storyboard to Finished Post', 'Weekly Videos, Video Versions and Campaign Videos') ORDER BY sort_order;
--
-- At go-live (Video Producer status Live), publish them:
-- UPDATE help_articles SET is_published = TRUE, updated_at = now() WHERE title IN ('Meet Your Video Producer', 'Making a Video: From Storyboard to Finished Post', 'Weekly Videos, Video Versions and Campaign Videos') RETURNING title, is_published;
