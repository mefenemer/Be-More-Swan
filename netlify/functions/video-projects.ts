// netlify/functions/video-projects.ts
// The Video Producer's projects (docs/video-producer-plan.md §5): brief → storyboard → finished post.
//
//   GET                                   → { projects: [...] }           (this workspace, newest first)
//   GET  ?id=N                            → { project }
//   POST { action:'create', assistantId, brief }        → plans in the background → { project }
//        brief.footageAssetIds + brief.footageConsent    → reviews the owner's own footage first ('reviewing'),
//                                                          FOOTAGE_REVIEW_TASKS when a video is new to it (footage-review.ts)
//   POST { action:'plan_from_review', id, ticks:{e1:true,…}, notes? } → the storyboard from the ticked edits (free)
//   POST { action:'replan', id, feedback? }              → re-plans with the owner's notes
//   POST { action:'edit_scene', id, sceneId, patch }    → changes one scene (re-checked by the rules)
//   POST { action:'build', id }                          → holds the estimate, builds in the background
//   POST { action:'change', id }                         → "Change it" on a ready video: a new version (free), video-producer.ts newVersion
//        replan / edit_scene on a READY video do the same first, then act on the new version (chat parity)
//   POST { action:'rerender', id }                       → a render_failed video: render the saved timeline again (free)
//   POST { action:'approve_script', id }                → the voiceover script approved on its own, before any picture (free)
//   POST { action:'rewrite_script', id, feedback? }     → the words rewritten, every scene's picture kept (free)
//   POST { action:'set_options', id, musicMood?, musicAssetId?, anotherTrack?, musicLevel?, look?, lowerThird? } → music (a mood,
//        none, or a track from My Content), colour look and
//        name-caption style, changed without re-planning (free; a ready video gets a new version first)
//   POST { action:'add_note', id, atS, text }           → a note on a moment of a ready video, tied to its scene
//   POST { action:'rename_chapter', id, chapter | sceneId, title } → rename a ready video's chapter ('' = its own name)
//   POST { action:'translate_captions', id, language } → translated captions (1 task; caption-translate.ts)
//   POST { action:'remove_translation', id, language }
//   GET  ?id&youtube=1[&fresh=1] → how it's doing on YouTube · ?id&captions=en|<code>&format=srt|vtt → a caption file
//   POST { action:'delete_note', id, noteId }
//   POST { action:'notes_to_version', id }              → a new version that turns those notes into scene edits (free)
//   POST { action:'reshape', id, shapes? }              → the same video in the other shapes (free when nothing
//                                                          paid needs making — then it starts making at once)
//   GET  ?tracks=1                                      → the workspace's own tracks (generated / uploaded) for the Music picker
//   GET  ?performance=1&assistantId=N                   → the Results tab's four figures (src/lib/video-results.ts)
//   GET  ?calendar=1&assistantId=N&from&to              → the Calendar tab: videos started and finished, by day
//   POST { action:'cancel', id }
//   POST { action:'archive' | 'restore' | 'delete', ids:[…] }  → { done:[ids], skipped:[{ id, reason }] } — the
//        Videos tab's bulk bar and the chat's video_tidy_proposal card. Not while a video is being made.
//        Delete removes the project only; its finished file stays in My Content. Free, and no plan gate:
//        a workspace that has lost video can still tidy what it made.
//   POST { action:'from_post', postId }                 → "Make a video version" of a post (video-handoff.ts):
//                                                          plans a storyboard for the active Video Producer
//   POST { action:'from_blog', blogPostId }             → FR#80 "Make a video of this article" (Blog Studio): a free
//                                                          storyboard for the active Video Producer, or the one already made
//   GET  ?articles=1                                    → { articles } — published articles for "Start from one of your articles"
//   GET  ?producer=1                                    → { producer: { id, name } | null } — is the button offered?
//   GET  ?teammates=1                                   → { social, blog } — the ACTIVE Social Media Manager and Blog
//                                                          Writer a finished video can be handed to, or null (restored 2026-11-30)
//
// Planning is free (one model call, like any draft). Building spends: the estimate is on the project
// before the click, held at the click, settled scene by scene (src/utils/video-producer.ts).
// Gate (owner decision D5, recommended 2026-10-31): the same as AI video — an assistant type with
// `ai_video_generation` AND a plan that includes video.

import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { aiAssistants, organisations, videoProjects } from '../../db/schema';
import { normalizeBrandKit } from '../../src/utils/brand-kit';
import { textFont } from '../../src/lib/scene-text';
import { requireTenant } from '../../src/utils/tenant';
import { orgHasAssistantFeature, featureUnavailableResponse } from '../../src/utils/assistant-capabilities';
import { getActiveTierKeyByOrg } from '../../src/utils/plan-features';
import { tierCanGenerateVideo } from '../../src/utils/ai-credits';
import { enforcePromptModeration } from '../../src/utils/moderation';
import { startClip, dropPresenterScene, holdBuild, projectView, readBrief, libraryPictures, sweepStuckProjects, withSetupDefaults, startProject, wakeVideoWorker, wakeRenderWorker, newVersion, sceneLooks, makeOtherShapes, videoResultsFor, type ProjectTimeline } from '../../src/utils/video-producer';
import { enforceStoryboard, isLongLength, isVideoShape, scriptTooLong, readCutWords, scriptOf, SCENE_SOURCES, type Storyboard, type VideoBrief } from '../../src/lib/storyboard';
import { addNote, readNotes, sceneTimes } from '../../src/lib/video-notes';
import { readWordsChange } from '../../src/lib/video-script';
import { renameChapter, videoChapters } from '../../src/lib/video-chapters';
import { CAPTION_LANGUAGES, toSrt, toVtt, YT_EXTENDED_SCOPES_FLAG } from '../../src/lib/youtube-extras';
import { isFeatureEnabled } from '../../src/utils/feature-flags';
import { AI_PRESENTER_FLAG, briefForWorkspace, screenRefusal } from '../../src/lib/presenters';
import { spokenLanguage, translationsOf, videoCaptionLines, youtubeResultsFor } from '../../src/utils/youtube-video';
import { removeTranslation, translateCaptions } from '../../src/utils/caption-translate';
import { isMusicChoice, isMusicLevel } from '../../src/lib/video-music';
import { ownMusicTrack, ownMusicTracks } from '../../src/utils/video-music-asset';
import { isVideoLook } from '../../src/lib/video-look';
import { isLowerThirdStyle, readNameCaption } from '../../src/lib/lower-third';
import { readSceneText } from '../../src/lib/scene-text';
import { clipPrompt, clipRefusal, clipTargetS, isClipLength, isClipStyle, CLIP_STYLES, type ClipLength } from '../../src/lib/ai-clip';
import { clipSoundAvailable, i2vModel } from '../../src/lib/fal-gateway';
import { holdCredits, settleHold, IMAGE_CREDIT_COST } from '../../src/utils/ai-credits';
import { generateAndPersistImage } from '../../src/lib/media-persist';
import { isOwnVoice, keepRecordings, linesToRecord, MAX_LINE_S, MAX_WHOLE_S, prepareOwnRecording } from '../../src/utils/own-voice';
import { contentAssets } from '../../db/schema';
import { randomUUID } from 'crypto';
import { activeVideoProducer, activeAssistantInRole, videoFromBlog, videoFromPost } from '../../src/utils/video-handoff';
import { checkBriefArticle, loadPublishedArticles } from '../../src/utils/video-from-blog';
import { asOwnVideos, canAffordReview, footageStatus, loadFootage, ownVideos } from '../../src/utils/footage-review';
import { getTaskCosts } from '../../src/utils/task-costs';
import { findPhrase, tightenStoryboard, type FootageReview } from '../../src/lib/footage';
import { TASK_LIMIT_MESSAGE } from '../../src/utils/work-metering';
import { withLambda } from '@netlify/aws-lambda-compat';

/** Statuses a video can't be archived or deleted in: a credit hold and a background worker are on it. */
const BULK_BUSY = ['reviewing', 'planning', 'building', 'rendering'];

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export default withLambda(async (event) => {
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { userId, organisationId: orgId } = ctx;
    const headers = event.headers as Record<string, string | undefined>;

    const load = async (id: number) => {
        const [row] = await db.select().from(videoProjects)
            .where(and(eq(videoProjects.id, id), eq(videoProjects.organisationId, orgId))).limit(1);
        return row ?? null;
    };

    if (event.httpMethod === 'GET') {
        // The Review Queue asks before it offers "Make a video version": an active Video Producer AND
        // a plan that makes videos (the same gate the POST below applies).
        if (event.queryStringParameters?.producer) {
            const producer = await activeVideoProducer(db, orgId);
            const can = !!producer && tierCanGenerateVideo(await getActiveTierKeyByOrg(db, orgId));
            return json(200, { producer: can ? { id: producer!.id, name: producer!.name } : null });
        }
        // The Videos tab asks who a finished video can go to: "Use in a post" / "Post to YouTube" need an
        // active Social Media Manager, "Use in a blog post" an active Blog Writer. Never a paused one.
        if (event.queryStringParameters?.teammates) {
            const [social, blog] = await Promise.all([
                activeAssistantInRole(db, orgId, 'social_media_manager'),
                activeAssistantInRole(db, orgId, 'blog_writer'),
            ]);
            return json(200, { social, blog });
        }
        const qs = event.queryStringParameters ?? {};
        // FR#80: the New video form's "Start from one of your articles" — published articles, titles and summaries
        // only (never the words: the planner reads those itself, video-from-blog.ts).
        if (qs.articles) return json(200, { articles: await loadPublishedArticles(db, orgId) });
        // The Music picker's "A track from My Content": the workspace's generated and uploaded tracks.
        if (qs.tracks) return json(200, { tracks: (await ownMusicTracks(db, orgId)).map(({ storageKey: _k, ...t }) => t) });
        // The Results tab (registry metricsSource 'video'): what a studio makes, not post engagement.
        if (qs.performance) {
            const aid = Number(qs.assistantId);
            if (!Number.isInteger(aid) || aid <= 0) return json(400, { error: 'assistantId is required.' });
            const metrics = await videoResultsFor(db, orgId, aid);
            return json(200, { hasData: metrics.made > 0, metrics });
        }
        // The Calendar tab (registry calendarItems 'videos'): each video on the day it was started and
        // the day its finished file was saved. Read-only, like every dated item.
        if (qs.calendar) {
            const aid = Number(qs.assistantId);
            const from = new Date(String(qs.from || '')), to = new Date(String(qs.to || ''));
            if (!Number.isInteger(aid) || aid <= 0 || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return json(400, { error: 'assistantId, from and to are required.' });
            const rows = await db.select({ id: videoProjects.id, title: videoProjects.title, status: videoProjects.status, createdAt: videoProjects.createdAt, version: videoProjects.version, readyAt: contentAssets.createdAt })
                .from(videoProjects)
                .leftJoin(contentAssets, and(eq(contentAssets.id, videoProjects.outputAssetId), eq(contentAssets.organisationId, orgId)))
                .where(and(eq(videoProjects.organisationId, orgId), eq(videoProjects.aiAssistantId, aid)))
                .orderBy(desc(videoProjects.createdAt)).limit(300);
            const items: Array<{ id: number; kind: string; title: string; at: string; done: boolean }> = [];
            const inRange = (d: Date | null) => !!d && d >= from && d < to;
            for (const r of rows) {
                const title = r.version > 1 ? `${r.title} (version ${r.version})` : r.title;
                if (inRange(r.createdAt) && r.status !== 'cancelled') items.push({ id: r.id, kind: 'video_started', title, at: r.createdAt.toISOString(), done: false });
                if (r.readyAt && inRange(r.readyAt)) items.push({ id: r.id, kind: 'video_ready', title, at: r.readyAt.toISOString(), done: true });
            }
            return json(200, { items });
        }
        await sweepStuckProjects(db, orgId).catch((err) => console.error('[video-projects] sweep failed:', err));
        const id = Number(event.queryStringParameters?.id);
        // How a finished video is doing on YouTube (youtube-video.ts): views, likes, comments, and the
        // drop-off curve once that permission is granted. Read from YouTube at most every six hours.
        if (Number.isInteger(id) && id > 0 && qs.youtube) {
            const row = await load(id);
            if (!row) return json(404, { error: 'Video not found.' });
            // Whether a reconnect would now ask for the drop-off permission (the switch is on for this workspace).
            const canAsk = await isFeatureEnabled(orgId, YT_EXTENDED_SCOPES_FLAG).catch(() => false);
            return json(200, { youtube: await youtubeResultsFor(db, orgId, row, { fresh: qs.fresh === '1' }), canAskPermission: canAsk });
        }
        // "Edit the words" on one of the owner's own clips: the words said in that scene's part of their
        // video, each with its times and whether it's struck out (footage review words; nothing is charged).
        if (Number.isInteger(id) && id > 0 && qs.sceneWords) {
            const row = await load(id);
            const scene = (row?.storyboard as Storyboard | null)?.scenes?.find((s) => s.id === qs.sceneWords);
            if (!row || !scene || scene.source !== 'own_video' || !scene.assetId || scene.inS == null || scene.outS == null) return json(404, { error: 'That scene isn’t one of your own clips.' });
            const [video] = await loadFootage(db, orgId, [scene.assetId]);
            const struck = scene.cutWords ?? [];
            const words = (video?.words ?? []).filter((w) => w.start >= scene.inS! - 0.02 && w.end <= scene.outS! + 0.02 && w.end > w.start)
                // A scene of a long video can be 10 minutes of speech, about 1500 words (Phase 4b); 600 cut it short.
                .slice(0, 2000)
                .map((w) => ({ word: w.word, start: w.start, end: w.end, cut: struck.some((c) => Math.abs(c.start - w.start) < 0.03 && Math.abs(c.end - w.end) < 0.03) }));
            return json(200, { words, inS: scene.inS, outS: scene.outS });
        }
        // A caption file: ?captions=<the language spoken> (as spoken; 'en' for most videos) or a translation's code, &format=srt|vtt.
        if (Number.isInteger(id) && id > 0 && qs.captions) {
            const row = await load(id);
            if (!row || row.status !== 'ready') return json(404, { error: 'Video not found.' });
            const lines = qs.captions === spokenLanguage(row.brief) ? await videoCaptionLines(db, orgId, row.timeline) : translationsOf(row.timeline)[qs.captions] ?? [];
            if (!lines.length) return json(404, { error: 'No captions in that language yet.' });
            const vtt = qs.format === 'vtt';
            const name = `${(row.title || 'video').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'video'}-${qs.captions}.${vtt ? 'vtt' : 'srt'}`;
            return { statusCode: 200, headers: { 'Content-Type': vtt ? 'text/vtt; charset=utf-8' : 'application/x-subrip; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' }, body: vtt ? toVtt(lines) : toSrt(lines) };
        }
        if (Number.isInteger(id) && id > 0) {
            const row = await load(id);
            return row ? json(200, { project: await projectView(db, orgId, row) }) : json(404, { error: 'Video not found.' });
        }
        // ?assistantId=N narrows to one assistant's videos (its Videos tab); still org-scoped first.
        // The newest 50 on the tab, and the newest 50 archived (the Archived pill) — so archiving never
        // pushes a waiting video off the list.
        const forAssistant = Number(event.queryStringParameters?.assistantId);
        const scope = Number.isInteger(forAssistant) && forAssistant > 0
            ? and(eq(videoProjects.organisationId, orgId), eq(videoProjects.aiAssistantId, forAssistant))
            : eq(videoProjects.organisationId, orgId);
        const [live, archived, [org]] = await Promise.all([
            db.select().from(videoProjects).where(and(scope, isNull(videoProjects.archivedAt))).orderBy(desc(videoProjects.createdAt)).limit(50),
            db.select().from(videoProjects).where(and(scope, isNotNull(videoProjects.archivedAt))).orderBy(desc(videoProjects.archivedAt)).limit(50),
            db.select({ brandKit: organisations.brandKit }).from(organisations).where(eq(organisations.id, orgId)).limit(1),
        ]);
        // The brand colour and the font the render will use, for the scene text preview (scene-text.ts).
        const kit = normalizeBrandKit(org?.brandKit);
        return json(200, {
            projects: await Promise.all([...live, ...archived].map((r) => projectView(db, orgId, r))),
            brand: { accent: kit.primaryColor, font: textFont(kit.fontFamily) },
            // Which AI clip styles can have sound with the model each uses now (fal-gateway clipSoundAvailable).
            clipSound: Object.fromEntries(CLIP_STYLES.map((st) => [st, clipSoundAvailable(i2vModel(new Date(), st))])),
            // The languages captions can be translated into (youtube-extras.ts), for the Translate picker.
            captionLanguages: CAPTION_LANGUAGES,
            // Whether this workspace may choose an AI presenter (feature flag; off for customers until the
            // Terms notice for its per-second price has run — docs/video-producer-screen-walkthrough-plan.md §11.5).
            aiPresenter: await isFeatureEnabled(orgId, AI_PRESENTER_FLAG).catch(() => false),
        });
    }
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    let body: Record<string, unknown>;
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
    const action = String(body.action || '');

    // Tidying: archive, restore, delete — before the plan gate (nothing is made or spent).
    if (action === 'archive' || action === 'restore' || action === 'delete') {
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : [body.id]).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
        if (!ids.length) return json(400, { error: 'Choose at least one video.' });
        const rows = await db.select({ id: videoProjects.id, status: videoProjects.status, archivedAt: videoProjects.archivedAt })
            .from(videoProjects).where(and(eq(videoProjects.organisationId, orgId), inArray(videoProjects.id, ids)));
        const found = new Set(rows.map((r) => r.id));
        const skipped: Array<{ id: number; reason: string }> = ids.filter((id) => !found.has(id)).map((id) => ({ id, reason: 'That video wasn’t found.' }));
        const ok: number[] = [];
        for (const r of rows) {
            if (BULK_BUSY.includes(r.status)) skipped.push({ id: r.id, reason: 'It’s being made — cancel it or wait until it’s done.' });
            else if (action === 'archive' && r.archivedAt) skipped.push({ id: r.id, reason: 'It was already archived.' });
            else if (action === 'restore' && !r.archivedAt) skipped.push({ id: r.id, reason: 'It wasn’t archived.' });
            else ok.push(r.id);
        }
        if (ok.length) {
            // The status is checked again in the write: a video started between the read and here is left alone.
            const where = and(eq(videoProjects.organisationId, orgId), inArray(videoProjects.id, ok));
            const notBusy = sql`${videoProjects.status} NOT IN ('reviewing','planning','building','rendering')`;
            if (action === 'delete') await db.delete(videoProjects).where(and(where, notBusy));
            else await db.update(videoProjects).set({ archivedAt: action === 'archive' ? new Date() : null, updatedAt: new Date() }).where(and(where, notBusy));
        }
        return json(200, { done: ok, skipped });
    }

    // The gate, before anything is planned or spent.
    if (!tierCanGenerateVideo(await getActiveTierKeyByOrg(db, orgId))) {
        return json(403, { error: 'video_requires_upgrade', message: 'Videos are on the Busywork Buster and Digital Employee plans.' });
    }
    if (!await orgHasAssistantFeature(db, orgId, 'ai_video_generation')) {
        return featureUnavailableResponse('None of your assistants can make videos.');
    }

    if (action === 'create') {
        const assistantId = Number(body.assistantId);
        if (!Number.isInteger(assistantId)) return json(400, { error: 'assistantId is required.' });
        const [a] = await db.select({ id: aiAssistants.id, onboardingContext: aiAssistants.onboardingContext }).from(aiAssistants)
            .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
        if (!a) return json(404, { error: 'Assistant not found.' });
        // What the brief leaves out comes from the assistant's setup (assistant-onboarding-schemas.js
        // video_producer) — a chat card that names no voice gets the voice the owner chose at hire.
        // An AI presenter only where the ai_presenter flag is on: otherwise the brief is read without one
        // (and so with the voice chosen, not the presenter's) — never a priced feature by the back door.
        const hasPresenter = !!(body.brief && typeof body.brief === 'object' && (body.brief as Record<string, unknown>).presenter);
        const rawBrief = briefForWorkspace(body.brief, !hasPresenter || await isFeatureEnabled(orgId, AI_PRESENTER_FLAG).catch(() => false));
        const parsed = readBrief(withSetupDefaults(rawBrief, a.onboardingContext));
        if ('error' in parsed) return json(400, { error: parsed.error });
        const blocked = await enforcePromptModeration({ text: `${parsed.brief.message}\n${parsed.brief.cta ?? ''}`, userId, organisationId: orgId, source: 'video-projects' });
        if (blocked) return blocked;
        // Made from an article (FR#80): this workspace's, published, with words to make a video from.
        const articleRefused = await checkBriefArticle(db, orgId, parsed.brief);
        if (articleRefused) return json(400, { error: articleRefused });
        // Screen recordings beside a presenter (A3): the workspace's own uploads, with the same permission tick as footage.
        const screenIds = parsed.brief.screenAssetIds ?? [];
        if (screenIds.length) {
            const refused = screenRefusal(screenIds, (body.brief as Record<string, unknown> | undefined)?.footageConsent === true, await ownVideos(db, orgId, screenIds));
            if (refused) return json(refused.status, { error: refused.error });
        }
        const footage = parsed.brief.footageAssetIds ?? [];
        if (footage.length) {
            // The owner says the people and music in their videos may be used (plan §6) — every review.
            if ((body.brief as Record<string, unknown> | undefined)?.footageConsent !== true) {
                return json(400, { error: 'Tick “I have permission to use the people and music in these videos” first.' });
            }
            const status = await footageStatus(db, orgId, footage);
            if (status.length !== footage.length) return json(404, { error: 'One of those videos isn’t one of your own uploads.' });
            if (status.some((x) => x.needsReading)) return json(409, { error: 'Some of those videos haven’t been read yet. Press “Review my footage” again.' });
            if (!await canAffordReview(db, orgId, footage)) return json(402, { error: 'insufficient_credits', unit: 'tasks', cost: (await getTaskCosts()).weights.footage_review, message: TASK_LIMIT_MESSAGE });
        }
        const started = await startProject(db, {
            organisationId: orgId, assistantId, createdBy: userId, brief: rawBrief, onboardingContext: a.onboardingContext, origin: 'user', headers,
        });
        if (!started.ok) return json(400, { error: started.error });
        return json(202, { project: await projectView(db, orgId, started.row) });
    }

    // ── An AI clip on its own (ai-clip.ts): describe it → a one-scene project, free. The first frame
    // (1 task) and the clip itself are separate presses, each saying what it uses. ──
    if (action === 'clip_create') {
        const assistantId = Number(body.assistantId);
        const [a] = Number.isInteger(assistantId) ? await db.select({ id: aiAssistants.id }).from(aiAssistants)
            .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1) : [];
        if (!a) return json(404, { error: 'Assistant not found.' });
        const style = isClipStyle(body.style) ? body.style : 'realistic';
        const lengthS: ClipLength = isClipLength(body.lengthS) ? (Number(body.lengthS) as ClipLength) : 5;
        const shape = isVideoShape(body.shape) ? body.shape : '9:16';
        const description = typeof body.description === 'string' ? body.description.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
        const refused = clipRefusal(style, description);
        if (refused) return json(400, { error: refused });
        const blocked = await enforcePromptModeration({ text: description, userId, organisationId: orgId, source: 'video-projects' });
        if (blocked) return blocked;
        const brief = {
            message: description, lengthS: 15, voiceover: false, allowAi: 'ai_first', musicMood: 'none', captions: false,
            shape, platforms: ['instagram'],
            // Sound only where this style's model can make it — otherwise it would be promised and never made.
            clip: { style, lengthS, description, ...(body.sound === true && clipSoundAvailable(i2vModel(new Date(), style)) ? { sound: true } : {}) },
        } as unknown as VideoBrief;
        const storyboard: Storyboard = {
            title: `AI clip — ${description.slice(0, 50)}`, caption: '',
            scenes: [{ id: 's1', beat: 'value', voiceover: '', source: 'ai_video', prompt: clipPrompt(style, description), targetS: clipTargetS(lengthS) }],
        };
        const created = await startClip(db, { organisationId: orgId, assistantId: a.id, createdBy: userId, brief, storyboard });
        return json(201, { project: await projectView(db, orgId, created) });
    }

    // FR#80: Blog Studio's "Make a video of this article" — a free storyboard, or the video already made from it.
    if (action === 'from_blog') {
        const blogPostId = Number(body.blogPostId);
        if (!Number.isInteger(blogPostId) || blogPostId <= 0) return json(400, { error: 'blogPostId is required.' });
        const made = await videoFromBlog(db, { organisationId: orgId, userId, blogPostId, headers });
        if (!made.ok) return json(made.status, { error: made.error });
        return json(made.created ? 202 : 200, {
            created: made.created, assistantId: made.assistantId, assistantName: made.assistantName,
            project: await projectView(db, orgId, made.project),
        });
    }

    if (action === 'from_post') {
        const postId = Number(body.postId);
        if (!Number.isInteger(postId) || postId <= 0) return json(400, { error: 'postId is required.' });
        const made = await videoFromPost(db, { organisationId: orgId, userId, postId, headers });
        if (!made.ok) return json(made.status, { error: made.error });
        return json(made.created ? 202 : 200, {
            created: made.created, assistantId: made.assistantId, assistantName: made.assistantName,
            project: await projectView(db, orgId, made.project),
        });
    }

    const id = Number(body.id);
    let row = Number.isInteger(id) ? await load(id) : null;
    if (!row) return json(404, { error: 'Video not found.' });

    // An AI clip is a description, a style and a frame — not a storyboard. It is changed by a new frame or a
    // new clip, never re-planned (the planner would turn it into a promo video).
    const isClip = !!(row.brief as VideoBrief).clip;
    if (isClip && ['replan', 'edit_scene', 'rewrite_script', 'approve_script', 'plan_from_review', 'notes_to_version', 'reshape', 'set_line_voice', 'set_voice_file'].includes(action)) {
        return json(409, { error: 'An AI clip can’t be planned again. Try another first frame, or make a new clip.' });
    }
    if (action === 'clip_frame') {
        if (!isClip || !['planned', 'failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'This clip can’t take a new frame right now.' });
        const sb = structuredClone(row.storyboard) as Storyboard;
        const scene = sb.scenes[0];
        const hold = await holdCredits(db, { orgId, amount: IMAGE_CREDIT_COST, mediaType: 'image' });
        if (!hold.ok) return json(402, { error: 'insufficient_credits', cost: hold.cost, balance: hold.balance, unit: hold.unit });
        try {
            const assetId = await generateAndPersistImage(db, { orgId, userId, prompt: scene.prompt || (row.brief as VideoBrief).message, aspectRatio: ((row.brief as VideoBrief).shape ?? '9:16') as '9:16', timeoutMs: 18_000 });
            await settleHold(db, { orgId, amount: IMAGE_CREDIT_COST, success: true, mediaType: 'image', userId, assistantId: row.aiAssistantId });
            scene.assetId = assetId;
            await db.update(videoProjects).set({ storyboard: sb, status: 'planned', note: null, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
            return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
        } catch (err) {
            await settleHold(db, { orgId, amount: IMAGE_CREDIT_COST, success: false, mediaType: 'image', userId });
            console.error('[video-projects] clip frame failed:', err);
            return json(502, { error: 'The first frame couldn’t be made, and no task was used. Try again, or change the words.' });
        }
    }

    // A finished video is never changed in place (D-S1: every version is kept). "Change it", and a
    // replan or scene edit on a ready video — from the tab or a chat card — first make a new version.
    if (action === 'change') {
        if (row.status !== 'ready' || !row.storyboard) return json(409, { error: 'Only a finished video can be changed into a new version.' });
        return json(201, { project: await projectView(db, orgId, await newVersion(db, row)) });
    }

    // ── Notes on moments of a finished video ──
    if (action === 'add_note') {
        if (row.status !== 'ready') return json(409, { error: 'Notes go on a finished video.' });
        const text = typeof body.text === 'string' ? body.text : '';
        if (text.trim()) {
            const blocked = await enforcePromptModeration({ text, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        const tl = row.timeline as ProjectTimeline | null;
        // A chat card may name a scene by number instead of a time: the note goes on its start.
        const n = Number(body.sceneNumber);
        const times = sceneTimes(tl);
        const atS = body.atS == null && Number.isInteger(n) && n > 0 && times[n - 1] ? times[n - 1].startS + 0.1 : Number(body.atS);
        const added = addNote(readNotes(row.momentNotes), { id: randomUUID().slice(0, 8), atS, text, times, by: userId, now: new Date(), durationS: tl?.durationS ?? null });
        if ('error' in added) return json(400, { error: added.error });
        await db.update(videoProjects).set({ momentNotes: added.notes, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { note: added.note, project: await projectView(db, orgId, (await load(row.id))!) });
    }
    if (action === 'delete_note') {
        const notes = readNotes(row.momentNotes).filter((n) => n.id !== body.noteId);
        await db.update(videoProjects).set({ momentNotes: notes, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
    }
    // ── Chapters of a finished video: rename one ('' puts its own name back). Free; nothing is rendered —
    // the names show on the Videos tab and go in the YouTube description when it's posted. ──
    if (action === 'rename_chapter') {
        if (row.status !== 'ready' || !row.storyboard || !row.timeline) return json(409, { error: 'Chapters are on a finished video.' });
        const title = typeof body.title === 'string' ? body.title : '';
        if (title.trim()) {
            const blocked = await enforcePromptModeration({ text: title, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        const tl = row.timeline as ProjectTimeline;
        const chapters = videoChapters((row.storyboard as Storyboard).scenes ?? [], sceneTimes(tl), tl.chapterTitles, isLongLength((row.brief as VideoBrief | null)?.lengthS));
        const done = renameChapter(chapters, tl.chapterTitles, { n: Number(body.chapter), sceneId: typeof body.sceneId === 'string' ? body.sceneId : undefined }, title);
        if ('error' in done) return json(400, { error: done.error });
        await db.update(videoProjects).set({ timeline: { ...tl, chapterTitles: done.titles }, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { chapter: done.chapter, project: await projectView(db, orgId, (await load(row.id))!) });
    }
    // ── Translated captions (caption-translate.ts): 1 task a language, charged once it's saved ──
    if (action === 'translate_captions') {
        const r = await translateCaptions(db, row, body.language);
        if (!r.ok) return json(r.status, { error: r.error, ...(r.cost != null ? { unit: 'tasks', cost: r.cost } : {}) });
        return json(200, { translated: r, project: await projectView(db, orgId, (await load(row.id))!) });
    }
    if (action === 'remove_translation') {
        await removeTranslation(db, row, body.language);
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
    }
    if (action === 'notes_to_version') {
        if (row.status !== 'ready' || !row.storyboard) return json(409, { error: 'Notes become a new version of a finished video.' });
        const notes = readNotes(row.momentNotes);
        if (!notes.some((n) => n.sceneId)) return json(409, { error: 'Leave a note on a moment of the video first.' });
        // The notes move to the new version, which acts on them; the finished one keeps none.
        const v = await newVersion(db, row, { status: 'planning', momentNotes: notes });
        await db.update(videoProjects).set({ momentNotes: [], updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        await wakeVideoWorker({ projectId: v.id, action: 'plan', mode: 'notes' }, headers);
        return json(202, { project: await projectView(db, orgId, v) });
    }

    // ── The same video in the other shapes ──
    if (action === 'reshape') {
        if (row.status !== 'ready' || !row.storyboard) return json(409, { error: 'Finish the video first, then make it in the other shapes.' });
        const shapes = (Array.isArray(body.shapes) ? body.shapes : []).filter(isVideoShape);
        const r = await makeOtherShapes(db, row, { userId, shapes, headers });
        return json(r.made.length ? 202 : 200, { made: await Promise.all(r.made.map((x) => projectView(db, orgId, x))), skipped: r.skipped });
    }

    const VOICE_ACTIONS = ['set_line_voice', 'set_voice_file'];
    if ((action === 'replan' || action === 'edit_scene' || action === 'rewrite_script' || action === 'set_options' || action === 'approve_script' || VOICE_ACTIONS.includes(action)) && row.status === 'ready' && row.storyboard) {
        if (action === 'approve_script') return json(409, { error: 'This video is already made.' });
        row = await newVersion(db, row);
    }
    if ((action === 'replan' || action === 'edit_scene' || action === 'rewrite_script' || action === 'set_options' || VOICE_ACTIONS.includes(action)) && row.status === 'rendering') {
        return json(409, { error: 'The finished video is rendering — wait a moment, then change it.' });
    }

    // ── Script first: the words approved, or rewritten, before any picture is made ──
    if (action === 'approve_script') {
        if (!['planned', 'failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'There is no storyboard waiting to be checked.' });
        const sb = { ...(row.storyboard as Storyboard), scriptApprovedAt: new Date().toISOString() };
        await db.update(videoProjects).set({ storyboard: sb, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
    }
    if (action === 'rewrite_script') {
        if (!['planned', 'failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'There is no storyboard waiting to be checked.' });
        // Prod #129: notes and the owner's own script are never cut short; the length grows to speak the script.
        const words = readWordsChange(body, row.brief as VideoBrief, { keepScenes: (row.storyboard as Storyboard).scenes.length });
        if (!words.ok) return json(400, { error: words.error });
        const { feedback, script } = words;
        const said = [feedback, script].filter(Boolean).join('\n');
        if (said) {
            const blocked = await enforcePromptModeration({ text: said, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        const lengthChange = words.lengthS !== (row.brief as VideoBrief).lengthS ? { brief: { ...(row.brief as VideoBrief), lengthS: words.lengthS } } : {};
        // Words only: scene assets stay (planProject mode 'script' keeps every picture).
        await db.update(videoProjects).set({ status: 'planning', note: null, editCount: row.editCount + 1, ...lengthChange, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        await wakeVideoWorker({ projectId: row.id, action: 'plan', feedback, script, mode: 'script' }, headers);
        return json(202, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    // ── Music, colour look and name-caption style: no re-plan, nothing re-sourced ──
    if (action === 'set_options') {
        // A failed render can be changed too: its timeline is made again by "Make the video", which is
        // free when every scene and the voiceover are already made. Without this a video whose music
        // file had gone could only "Try the render again" — and fail the same way (2026-11-10).
        if (!['planned', 'failed', 'render_failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'This video can’t be changed right now.' });
        const brief = { ...(row.brief as VideoBrief) };
        const sb = { ...(row.storyboard as Storyboard) };
        // A track from My Content: checked to be this workspace's own music before it is kept.
        if (body.musicAssetId != null) {
            const own = await ownMusicTrack(db, orgId, Number(body.musicAssetId));
            if (!own) return json(400, { error: 'That track isn’t in your My Content.' });
            brief.musicMood = 'mine'; brief.musicAssetId = own.assetId; sb.music = null;
        } else if (isMusicChoice(body.musicMood) && body.musicMood !== 'mine' && body.musicMood !== brief.musicMood) {
            brief.musicMood = body.musicMood; brief.musicAssetId = null; sb.music = null;
        }
        // "Another track": the same mood, a new track made at "Make the video" (charged then, shown on
        // the button). Also how a version whose music failed tries again.
        if (body.anotherTrack === true) { if (sb.music?.trackId) brief.avoidTrackId = sb.music.trackId; sb.music = null; }
        if (isVideoLook(body.look)) brief.look = body.look;
        if (isLowerThirdStyle(body.lowerThird)) brief.lowerThird = body.lowerThird;
        if (isMusicLevel(body.musicLevel)) { if (body.musicLevel === 'normal') delete brief.musicLevel; else brief.musicLevel = body.musicLevel; }
        // AI voice or the owner's own (never both in one video). Switching drops the voice the video had:
        // an AI voiceover is made again (shown on "Make the video"); own recordings are asked for line by line.
        let voiceReset: Record<string, unknown> = {};
        // A presenter speaks in their own (AI) voice: the owner's recording would be lip-synced onto a made-up
        // face, or leave every presenter scene with nothing to say (review of #721).
        if (body.voiceMode === 'own' && brief.presenter) return json(409, { error: 'This video has an AI presenter, who speaks in their own voice. Make a video without a presenter to record it yourself.' });
        if ((body.voiceMode === 'own' || body.voiceMode === 'ai') && brief.voiceover !== false && (body.voiceMode === 'own') !== (brief.ownVoice === true)) {
            if (body.voiceMode === 'own') brief.ownVoice = true; else delete brief.ownVoice;
            sb.scenes = sb.scenes.map(({ voiceAssetId: _a, voiceS: _s, ...rest }) => rest);
            voiceReset = { voiceoverAssetId: null };
        }
        const back = row.status === 'render_failed' ? { status: 'planned', note: null } : {};
        await db.update(videoProjects).set({ brief, storyboard: sb, ...back, ...voiceReset, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    // ── The owner's own voice (own-voice.ts): one scene's line, or one recording of the whole script ──
    if ((action === 'set_line_voice' || action === 'set_voice_file') && (row.brief as VideoBrief | null)?.presenter) {
        return json(409, { error: 'This video has an AI presenter, who speaks in their own voice.' });
    }
    if (action === 'set_line_voice' || action === 'set_voice_file') {
        if (!['planned', 'failed', 'render_failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'This video can’t be changed right now.' });
        const brief = row.brief as VideoBrief;
        if (!isOwnVoice(brief)) return json(409, { error: 'This video uses an AI voice. Choose “My own voice” first.' });
        const sb = structuredClone(row.storyboard) as Storyboard;
        const back = row.status === 'render_failed' ? { status: 'planned', note: null } : {};
        const remove = body.assetId == null;
        if (action === 'set_line_voice') {
            const scene = sb.scenes.find((s) => s.id === body.sceneId);
            if (!scene) return json(404, { error: 'Scene not found.' });
            if (!(scene.voiceover || '').trim()) return json(400, { error: 'This scene has no words to record.' });
            let differs = false;
            if (remove) { delete scene.voiceAssetId; delete scene.voiceS; }
            else {
                const r = await prepareOwnRecording(db, { orgId, assetId: Number(body.assetId), script: scene.voiceover, maxS: MAX_LINE_S, language: spokenLanguage(brief) });
                if ('error' in r) return json(r.status, { error: r.error });
                scene.voiceAssetId = r.assetId; scene.voiceS = r.durationS; differs = r.differs;
            }
            // A line recorded on its own replaces any one-take recording of the whole script.
            await db.update(videoProjects).set({ storyboard: sb, voiceoverAssetId: null, ...back, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
            return json(200, { project: await projectView(db, orgId, (await load(row.id))!), differs });
        }
        // One recording of the whole script: it becomes the video's voiceover, timed scene by scene from its
        // words (as the AI voice is), and every line recording is dropped.
        let voiceoverAssetId: number | null = null, differs = false;
        if (!remove) {
            const r = await prepareOwnRecording(db, { orgId, assetId: Number(body.assetId), script: scriptOf(sb), maxS: MAX_WHOLE_S, language: spokenLanguage(brief) });
            if ('error' in r) return json(r.status, { error: r.error });
            voiceoverAssetId = r.assetId; differs = r.differs;
        }
        sb.scenes = sb.scenes.map(({ voiceAssetId: _a, voiceS: _s, ...rest }) => rest);
        await db.update(videoProjects).set({ storyboard: sb, voiceoverAssetId, ...back, updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!), differs });
    }

    if (action === 'plan_from_review') {
        if (row.status !== 'reviewed' && !(row.status === 'planned' && row.footageReview) && !(row.status === 'failed' && row.footageReview)) {
            return json(409, { error: 'This video has no footage review to plan from.' });
        }
        const review = structuredClone(row.footageReview) as FootageReview;
        const ticks = (body.ticks && typeof body.ticks === 'object' ? body.ticks : {}) as Record<string, unknown>;
        // Only what the owner ticked is applied (plan §4.3): an id absent from `ticks` counts as unticked.
        for (const sgn of review.suggestions) sgn.ticked = ticks[sgn.id] === true;
        const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 600) : '';
        if (notes) {
            const blocked = await enforcePromptModeration({ text: notes, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        await db.update(videoProjects).set({ status: 'planning', footageReview: review, note: null, sceneAssets: {}, voiceoverAssetId: null, updatedAt: new Date() })
            .where(eq(videoProjects.id, row.id));
        await wakeVideoWorker({ projectId: row.id, action: 'plan', feedback: notes || null }, headers);
        return json(202, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    if (action === 'replan') {
        if (row.status === 'planning' || row.status === 'building' || row.status === 'reviewing') return json(409, { error: 'It is already working on this video.' });
        if (row.status === 'reviewed') return json(409, { error: 'Tick the edits you want first, then press “Make the storyboard”.' });
        // Prod #129: notes and the owner's own script are never cut short; the length grows to speak the script.
        const words = readWordsChange(body, row.brief as VideoBrief, {
            // A countdown keeps one scene per item, so its script must fit the scenes it has (review of #1094).
            ...((row.brief as VideoBrief).countdown && row.storyboard ? { keepScenes: (row.storyboard as Storyboard).scenes.length } : {}),
        });
        if (!words.ok) return json(400, { error: words.error });
        const { feedback, script } = words;
        const said = [feedback, script].filter(Boolean).join('\n');
        if (said) {
            const blocked = await enforcePromptModeration({ text: said, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        const lengthChange = words.lengthS !== (row.brief as VideoBrief).lengthS ? { brief: { ...(row.brief as VideoBrief), lengthS: words.lengthS } } : {};
        // A new plan means new scenes: what was sourced for the old ones no longer fits.
        await db.update(videoProjects).set({ status: 'planning', note: null, sceneAssets: {}, voiceoverAssetId: null, editCount: row.editCount + 1, ...lengthChange, updatedAt: new Date() })
            .where(eq(videoProjects.id, row.id));
        await wakeVideoWorker({ projectId: row.id, action: 'plan', feedback, script }, headers);
        return json(202, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    if (action === 'edit_scene') {
        if (!['planned', 'failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'This video can no longer be changed here — open the post to edit it.' });
        const sb = structuredClone(row.storyboard) as Storyboard;
        const scene = sb.scenes.find((s) => s.id === body.sceneId);
        if (!scene) return json(404, { error: 'Scene not found.' });
        const patch = (body.patch && typeof body.patch === 'object' ? body.patch : {}) as Record<string, unknown>;
        // What the scene SHOWS before the edit: only a change to it re-sources the scene. New words on
        // screen over the same clip keep the clip (they're an overlay) — except on a branded card,
        // whose words are drawn into the picture (staging, 2026-11-09: a words-only edit swapped the stock clip).
        const looks = sceneLooks;
        const before = looks(scene);
        let voiceChanged = false;
        if (typeof patch.voiceover === 'string' && patch.voiceover !== scene.voiceover) { scene.voiceover = patch.voiceover; voiceChanged = true; }
        if (typeof patch.onScreenText === 'string') scene.onScreenText = patch.onScreenText;
        if (typeof patch.source === 'string' && (SCENE_SOURCES as readonly string[]).includes(patch.source)) scene.source = patch.source as typeof scene.source;
        if (typeof patch.keywords === 'string') scene.keywords = patch.keywords;
        if (typeof patch.prompt === 'string') scene.prompt = patch.prompt;
        if (patch.assetId != null) scene.assetId = Number(patch.assetId);
        if (typeof patch.tighten === 'boolean') { if (patch.tighten) delete scene.tighten; else scene.tighten = false; }
        if (patch.inS != null) scene.inS = Number(patch.inS);
        if (patch.outS != null) scene.outS = Number(patch.outS);
        // "Edit the words": the words the owner struck out, by their times in the source ([] puts them all back).
        if (Array.isArray(patch.cutWords) && scene.source === 'own_video' && scene.inS != null && scene.outS != null) {
            const cw = readCutWords(patch.cutWords, scene.inS, scene.outS);
            if (cw.length) scene.cutWords = cw; else delete scene.cutWords;
        }
        // A name caption on the scene ({ name, role }), or null / an empty name to take it off.
        // The words' place, timing, look and entrance (scene-text.ts). null clears one back to the default.
        for (const k of ['textPos', 'textWhen', 'textStyle', 'textAnim'] as const) {
            if (!(k in patch)) continue;
            const v = readSceneText({ [k]: patch[k] })[k];
            if (v) (scene as unknown as Record<string, unknown>)[k] = v; else delete scene[k];
        }
        if ('nameCaption' in patch) { const nc = readNameCaption(patch.nameCaption); if (nc) scene.nameCaption = nc; else delete scene.nameCaption; }
        // A walkthrough layout (scene-cover.ts): { layout, source, assetId?, inS?, keywords?, fromS?, toS?, corner?, size? },
        // or null for the presenter full frame. Checked by enforceStoryboard below (own videos and pictures only).
        const coverBefore = JSON.stringify(scene.cover ? { s: scene.cover.source, a: scene.cover.assetId ?? null, k: scene.cover.keywords ?? null } : null);
        if ('cover' in patch) {
            if (patch.cover && typeof patch.cover === 'object') scene.cover = patch.cover as Storyboard['scenes'][number]['cover'];
            else delete scene.cover;
        }
        // Changed words need approving again (script first).
        if (voiceChanged) sb.scriptApprovedAt = null;
        const text = [scene.voiceover, scene.onScreenText, scene.prompt, scene.keywords, scene.cover?.keywords].filter(Boolean).join('\n');
        if (text) {
            const blocked = await enforcePromptModeration({ text, userId, organisationId: orgId, source: 'video-projects' });
            if (blocked) return blocked;
        }
        const brief = row.brief as VideoBrief;
        const footage = await loadFootage(db, orgId, brief.footageAssetIds ?? []);
        // A chat card names words to cut as they were said: found in the scene's part of the video, then struck out.
        if (typeof patch.cutPhrase === 'string' && patch.cutPhrase.trim() && scene.source === 'own_video' && scene.assetId && scene.inS != null && scene.outS != null) {
            const words = footage.find((f) => f.id === scene.assetId)?.words ?? [];
            const hit = findPhrase(words.filter((w) => w.start >= scene.inS! - 0.02 && w.end <= scene.outS! + 0.02), patch.cutPhrase);
            if (!hit.length) return json(400, { error: 'Those words aren’t said in that scene. Use “Edit the words” on the Videos tab to pick them.' });
            scene.cutWords = readCutWords([...(scene.cutWords ?? []), ...hit.map((w) => ({ start: w.start, end: w.end }))], scene.inS, scene.outS);
        }
        // Screen recordings beside a presenter (A3) are covers' videos too, never footage.
        const screens = asOwnVideos(await loadFootage(db, orgId, brief.screenAssetIds ?? []));
        const enforced = enforceStoryboard(sb, brief, await libraryPictures(db, orgId), [...asOwnVideos(footage), ...screens]);
        // A changed cut, or "Keep as filmed", is tightened again from the review's words.
        const tightened = footage.length ? tightenStoryboard(enforced.storyboard, brief, footage) : { storyboard: enforced.storyboard, changes: [] };
        // A scene keeps the owner's recording of its line while the words stay the same.
        const storyboard = keepRecordings(sb, tightened.storyboard);
        const changes = [...enforced.changes, ...tightened.changes];
        const assets = { ...(row.sceneAssets as Record<string, number>) };
        const after = storyboard.scenes.find((s) => s.id === scene.id);
        if (!after || looks(after) !== before) dropPresenterScene(assets, scene.id);   // re-sourced on the next build (a presenter's pieces too, Phase 4c-2)
        // A different screen (or none) is found again; a new layout, corner or time over the same screen keeps it.
        const coverAfter = JSON.stringify(after?.cover ? { s: after.cover.source, a: after.cover.assetId ?? null, k: after.cover.keywords ?? null } : null);
        if (coverAfter !== coverBefore || !after?.cover) delete assets[`${scene.id}~cover`];
        await db.update(videoProjects).set({
            storyboard, changes, sceneAssets: assets, status: 'planned', editCount: row.editCount + 1,
            // The voiceover is one track for the whole script — any line changing re-records it.
            ...(voiceChanged ? { voiceoverAssetId: null } : {}),
            updatedAt: new Date(),
        }).where(eq(videoProjects.id, row.id));
        return json(200, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    if (action === 'build') {
        if (!['planned', 'failed'].includes(row.status) || !row.storyboard) return json(409, { error: 'This video is not ready to make.' });
        // An AI clip is made from the first frame the owner saw (ai-clip.ts).
        if ((row.brief as VideoBrief).clip && !(row.storyboard as Storyboard).scenes[0]?.assetId) return json(409, { error: 'See the first frame first.' });
        // In the owner's own voice, every line is recorded first (or one recording covers the script).
        if (isOwnVoice(row.brief as VideoBrief)) {
            const missing = linesToRecord(row.storyboard as Storyboard, !!row.voiceoverAssetId);
            if (missing.length) {
                const nums = missing.map((s) => (row.storyboard as Storyboard).scenes.indexOf(s) + 1);
                return json(409, { error: `Record ${nums.length === 1 ? `scene ${nums[0]}’s line` : `the lines for scenes ${nums.join(', ')}`} first, or remove ${nums.length === 1 ? 'its' : 'their'} words.` });
            }
        }
        // A long script that can't be spoken: said now, before any tasks are held (the worker checks again; review of #761).
        const tooLong = scriptTooLong(row.storyboard as Storyboard, row.brief as VideoBrief);
        if (tooLong) return json(409, { error: tooLong });
        const hold = await holdBuild(db, orgId, row.storyboard as Storyboard, row.brief as VideoBrief, row);
        if (!hold.ok) return json(402, { error: 'insufficient_credits', cost: hold.cost, balance: hold.balance, unit: hold.unit });
        // Campaign orders and the weekly autopilot plan a storyboard with no person behind it
        // (createdBy null); whoever presses "Make the video" owns what it makes. Without this the
        // worker refused it seconds later ("…no longer has an account") and it bounced back.
        await db.update(videoProjects).set({ status: 'building', createdBy: row.createdBy ?? userId, creditHold: hold.credits, startedAt: new Date(), note: null, updatedAt: new Date() })
            .where(eq(videoProjects.id, row.id));
        await wakeVideoWorker({ projectId: row.id, action: 'build' }, headers);
        return json(202, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    if (action === 'rerender') {
        if (row.status !== 'render_failed' || !row.timeline) return json(409, { error: 'There is nothing to render again for this video.' });
        await db.update(videoProjects).set({ status: 'rendering', createdBy: row.createdBy ?? userId, renderId: null, note: null, updatedAt: new Date() })
            .where(eq(videoProjects.id, row.id));
        await wakeRenderWorker(row.id, headers);
        return json(202, { project: await projectView(db, orgId, (await load(row.id))!) });
    }

    if (action === 'cancel') {
        if (row.status === 'building') return json(409, { error: 'It is making this video right now — wait for it to finish.' });
        if (row.status === 'reviewing') return json(409, { error: 'It is watching your footage right now — wait a moment.' });
        if (row.status === 'rendering') return json(409, { error: 'The finished video is rendering — wait a moment.' });
        await db.update(videoProjects).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(videoProjects.id, row.id));
        return json(200, { ok: true });
    }

    return json(400, { error: 'Unknown action.' });
});
