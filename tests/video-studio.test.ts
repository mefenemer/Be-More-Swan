// tests/video-studio.test.ts
// The Video Producer as a studio (docs/video-producer-studio-plan.md, Phases 1–2): a finished video is
// rendered to My Content, never made into a post; it has a shape, not platforms.
//
// Run:  npx tsx tests/video-studio.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { VIDEO_SHAPES, isVideoShape, shapeFrame, shapeOrientation, storyboardUserPrompt, type VideoBrief } from '../src/lib/storyboard';
import { readBrief, withSetupDefaults, buildTasks as buildTasksAt, stillToMake } from '../src/utils/video-producer';
import { DEFAULT_TASK_COSTS } from '../src/config/task-weights';
// buildTasks takes the live costs since task costs moved to the database; these checks use the defaults.
const buildTasks = (sb: Parameters<typeof buildTasksAt>[0], b: Parameters<typeof buildTasksAt>[1], made?: Parameters<typeof buildTasksAt>[3]) =>
    buildTasksAt(sb, b, DEFAULT_TASK_COSTS, made);
import { outputName, containsAi } from '../src/utils/video-render';
import { judgeVideoProject } from '../src/utils/campaign-video-order';
import { videoFormatFor } from '../src/utils/video-post-media';
import { captionWithYoutubeTitle, youtubeMetaFromCaption } from '../src/utils/social-publish';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}`); throw err; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const vp = read('src/utils/video-producer.ts');
const build = vp.slice(vp.indexOf('export async function buildProject'), vp.indexOf('export const STUCK_AFTER_MS'));

check('the build saves a timeline and renders the project — no post, ever', () => {
    assert.ok(!build.includes('insert(scheduledPosts)'));
    assert.ok(build.includes("await save({ status: 'rendering', timeline"));
    assert.ok(build.includes('wakeRenderWorker(projectId)'));
    assert.ok(!build.includes('pending_approval'));
});

check('the render worker claims once, renders through the post resolvers, saves to My Content', () => {
    const r = read('src/utils/video-render.ts');
    assert.ok(r.includes("eq(videoProjects.status, 'rendering'), isNull(videoProjects.renderId)"), 'a duplicate wake starts nothing');
    assert.ok(r.includes('resolveEditClips(') && r.includes('resolveCaptionTrack(') && r.includes('resolveAudioTracks('));
    assert.ok(r.includes("status: 'ready', outputAssetId: asset.id"));
    assert.ok(r.includes("status: 'render_failed'"));
    assert.ok(!r.includes('scheduledPosts'), 'the post render path is untouched');
    assert.ok(read('netlify/functions/render-video-project-background.ts').includes('renderProject(getDb(), projectId)'));
});

check('a stuck render becomes render_failed (paid for, only the file is missing), not failed', () => {
    const sweep = vp.slice(vp.indexOf('export async function sweepStuckProjects'));
    assert.ok(sweep.indexOf("status: 'render_failed'") < sweep.indexOf("['reviewing', 'planning', 'building']"));
});

check('"Try the render again" re-renders the saved timeline, free', () => {
    const ep = read('netlify/functions/video-projects.ts');
    const rr = ep.slice(ep.indexOf("action === 'rerender'"), ep.indexOf("action === 'cancel'"));
    assert.ok(rr.includes("row.status !== 'render_failed'") && rr.includes('wakeRenderWorker(row.id'));
    assert.ok(!rr.includes('holdBuild'), 'no charge');
});

check('shapes: three, each with its frame and stock orientation', () => {
    assert.deepStrictEqual([...VIDEO_SHAPES], ['9:16', '1:1', '16:9']);
    assert.deepStrictEqual(shapeFrame('16:9'), { width: 1920, height: 1080 });
    assert.deepStrictEqual(shapeFrame('1:1'), { width: 1080, height: 1080 });
    assert.deepStrictEqual(shapeFrame(undefined), { width: 1080, height: 1920 });
    assert.strictEqual(shapeOrientation('1:1'), 'square');
    assert.ok(!isVideoShape('4:3'));
});

check('a brief has a shape (default vertical; setup can choose), never platforms', () => {
    const b = readBrief({ message: 'Our autumn menu is here' });
    assert.ok('brief' in b && b.brief.shape === '9:16');
    const w = readBrief({ message: 'Our autumn menu is here', shape: '16:9' });
    assert.ok('brief' in w && w.brief.shape === '16:9');
    assert.strictEqual(withSetupDefaults({}, { defaultShape: '1:1' }).shape, '1:1');
    assert.strictEqual(withSetupDefaults({ shape: '16:9' }, { defaultShape: '1:1' }).shape, '16:9');
});

check('every scene is made in the video\'s shape', () => {
    assert.ok(vp.includes('aspectRatio: shape, orgName'));
    assert.ok(vp.includes("generateAndPersistImage(db, { orgId, userId, prompt: scene.prompt || context, aspectRatio: shape })"));
    assert.ok(vp.includes('startImageUrl: frameUrl, aspectRatio: shape'));
    assert.ok(vp.includes('{ ...opts, orientation }'));
    assert.ok(build.includes('targetRatio: shape, ...frame') && build.includes('const frame = shapeFrame(shape)'));
    const brief: VideoBrief = { purpose: 'promo', lengthS: 30, message: 'x', voiceover: true, allowAi: 'stock_only', shape: '16:9' };
    assert.ok(/SHAPE: the video is wide \(16:9\)/.test(storyboardUserPrompt({ brief, businessName: 'B', businessFacts: '', library: [], today: '2026-11-09' })));
});

check('My Content name, version and "Contains AI"', () => {
    assert.strictEqual(outputName('Autumn menu', 1), 'Autumn menu');
    assert.strictEqual(outputName('Autumn menu', 2), 'Autumn menu (version 2)');
    assert.ok(containsAi({ title: '', caption: '', scenes: [{ id: 's1', beat: 'hook', voiceover: '', source: 'ai_video', targetS: 3 }] }));
    assert.ok(!containsAi({ title: '', caption: '', scenes: [{ id: 's1', beat: 'hook', voiceover: '', source: 'stock_video', targetS: 3 }] }));
});

check('a campaign video order is delivered when the video is ready', () => {
    const base = { storyboard: {}, creditsSpent: 0, scheduledPostId: null, note: null };
    assert.strictEqual(judgeVideoProject({ ...base, status: 'ready' }, []).kind, 'delivered');
    assert.strictEqual(judgeVideoProject({ ...base, status: 'rendering' }, []).kind, 'in_review');
    assert.strictEqual(judgeVideoProject({ ...base, status: 'render_failed' }, []).kind, 'in_review');
});

check('the Videos tab asks for a shape, plays the finished video and downloads it', () => {
    const t = read('src/components/assistant-videos.js');
    assert.ok(!t.includes('Post it as') && !t.includes('name="platforms"'));
    assert.ok(t.includes('name="shape"'));
    assert.ok(t.includes('content-asset-download?assetId='));
    assert.ok(t.includes("data-vid-act=\"rerender\""));
    assert.ok(t.includes("{ key: 'made', label: 'Ready', statuses: ['ready', 'built'] }"));
});

check('the chat is a studio too: shapes, My Content, never posts', () => {
    const o = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(o.includes('"shape": "9:16" | "1:1" | "16:9"'));
    assert.ok(!o.includes('"platforms": ["instagram", "youtube", "facebook"]'));
    assert.ok(o.includes('you never post, schedule or publish anything'));
    const card = read('src/components/disruptive-ui-registry.js');
    assert.ok(card.includes("shape: VIDEO_BRIEF_SHAPES[ui.shape] ? ui.shape : '9:16'"));
});

check('the SQL adds the studio columns and statuses; Drizzle mirrors them', () => {
    const sql = read('db/z-video-producer-studio.sql');
    for (const c of ['timeline', 'output_asset_id', 'version', 'parent_project_id', 'render_id']) assert.ok(sql.includes(`ADD COLUMN IF NOT EXISTS ${c}`), c);
    assert.ok(/'rendering', 'ready',\s*'render_failed'/.test(sql) && sql.includes("'archived'"));
    const schema = read('db/schema.ts');
    assert.ok(schema.includes('outputAssetId: integer("output_asset_id")') && schema.includes('timeline: jsonb()'));
});

// ── Phase 3: versions ───────────────────────────────────────────────────────────────────────────

check('Change it makes a new version that keeps what was made; the finished one is never changed', () => {
    const nv = vp.slice(vp.indexOf('export async function newVersion'));
    assert.ok(nv.includes('version: (row.version ?? 1) + 1, parentProjectId: row.id'));
    assert.ok(nv.includes('sceneAssets: row.sceneAssets, voiceoverAssetId: row.voiceoverAssetId'));
    assert.ok(nv.includes("status: opts.status ?? 'planned'"));
    const ep = read('netlify/functions/video-projects.ts');
    assert.ok(ep.includes("if (action === 'change')") && ep.includes("row.status !== 'ready'"));
    assert.ok(ep.includes("(action === 'replan' || action === 'edit_scene' || action === 'rewrite_script' || action === 'set_options' || action === 'approve_script' || VOICE_ACTIONS.includes(action)) && row.status === 'ready'") && ep.includes('row = await newVersion(db, row)'), 'chat replans and scene edits on a ready video make a version first');
    assert.ok(read('netlify/functions/chat-orchestrator.ts').includes("['planned', 'failed', 'ready'].includes(project.status)"));
});

check('only what is still to be made is estimated and held', () => {
    const sb = { title: 'T', caption: '', scenes: [
        { id: 's1', beat: 'hook' as const, voiceover: 'a b c', source: 'ai_image' as const, targetS: 3 },
        { id: 's2', beat: 'cta' as const, voiceover: 'd e f', source: 'ai_image' as const, targetS: 3 },
    ] };
    const brief: VideoBrief = { purpose: 'promo', lengthS: 15, message: 'x', voiceover: true, allowAi: 'stock_and_ai' };
    const all = buildTasks(sb, brief);
    assert.strictEqual(buildTasks(sb, brief, { sceneAssets: { s1: 5 }, voiceoverAssetId: 9 }), all - 1 - 1, 'one picture and the voiceover are already made');
    assert.deepStrictEqual(stillToMake(sb, { sceneAssets: { s1: 5, s2: 6 } }).scenes, []);
    assert.ok(read('netlify/functions/video-projects.ts').includes('holdBuild(db, orgId, row.storyboard as Storyboard, row.brief as VideoBrief, row)'));
});

check('the Videos tab offers Change it and shows the version', () => {
    const t = read('src/components/assistant-videos.js');
    assert.ok(t.includes('data-vid-act="change"') && t.includes("call('POST', { action: 'change', id })"));
    assert.ok(t.includes('Version ${esc(v.version)}'));
});

// ── Phase 4: hand-offs — removed 2026-11-10, BROUGHT BACK 2026-11-30 (owner) ───────────────────
// The Video Producer still never posts. A finished video goes to the ACTIVE Social Media Manager
// ("Post to YouTube" ticks YouTube alone; "Use in a post" lets them choose) or Blog Writer, through
// THAT assistant's own flow, and the chat offers the same with video_handover_proposal.

check('a finished video can be handed to the Social Media Assistant (YouTube or any post) or Blog Writer', () => {
    const t = read('src/components/assistant-videos.js');
    for (const has of ['data-vid-act="use-youtube"', 'data-vid-act="use-post"', 'data-vid-act="use-blog"', 'Post to YouTube', 'Use in a post', 'Use in a blog post', '?teammates=1', 'pceStartPostWithVideo', 'openBlogStudio', "only: 'youtube'", 'Suggested words to post']) {
        assert.ok(t.includes(has), `Videos tab lacks ${has}`);
    }
    // Each button only for an active teammate; YouTube only for a shape it takes.
    assert.ok(t.includes('tm.social && ytFits ?') && t.includes("const ytFits = shape === '9:16' || shape === '16:9'"));
    assert.ok(t.includes('${tm.blog ?'));
    assert.ok(read('netlify/functions/video-projects.ts').includes("activeAssistantInRole(db, orgId, 'social_media_manager')"));
    const ws = read('workspace.html');
    assert.ok(ws.includes("video.only === 'youtube'") && ws.includes("_pceVideoFormatFor('youtube', _pceCreateWith.shape)"));
    assert.ok(ws.includes('YouTube is switched off for this Social Media Assistant'), 'says why YouTube is not ticked');
    const reg = read('src/components/disruptive-ui-registry.js');
    assert.ok(reg.includes("register('video_handover_proposal'") && reg.includes("ui.to === 'youtube'"));
    const chat = read('netlify/functions/chat-orchestrator.ts');
    assert.ok(chat.includes('"to": "youtube"') && chat.includes('videoTeammatesBlock(db, orgId)'));
    assert.ok(chat.includes('you never post, schedule or publish anything yourself'));
    assert.ok(!chat.includes('You hand it to nobody and post it nowhere'));
    assert.ok(read('src/utils/video-handoff.ts').includes('No active Social Media Assistant: nobody here can post a video'));
});

check('the post picker ticks the right video format for each shape (YouTube Short vs Video, Facebook feed)', () => {
    // Runs the REAL _pceVideoFormatFor from workspace.html against the generated constants — a source
    // scan passed while every shape "fit" every format (ar is a string there, not an array; PR #970 review).
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(read('src/generated/platform-constants.js'), sandbox);
    const formats = (sandbox.window.PlatformConstants as { formats: Array<{ p: string }> }).formats;
    const ws = read('workspace.html');
    const start = ws.indexOf('function _pceVideoFormatFor(platform, shape)');
    assert.ok(start > -1, 'function found');
    const src = ws.slice(start, ws.indexOf('\n}\n', start) + 2);
    const fn = vm.runInNewContext(`const _pceFormatsFor = (p) => formats.filter((f) => f.p === p);\n${src}\n_pceVideoFormatFor`, { formats }) as (p: string, s: string) => { k: string } | null;
    const key = (p: string, s: string) => fn(p, s)?.k ?? null;
    assert.strictEqual(key('youtube', '9:16'), 'yt_short');
    assert.strictEqual(key('youtube', '16:9'), 'yt_vod');
    assert.strictEqual(key('youtube', '1:1'), null);
    // Facebook Reels are still 'planned', so a vertical video has no live Facebook format; a square one is a feed post.
    assert.strictEqual(key('facebook', '9:16'), null);
    assert.strictEqual(key('facebook', '1:1'), 'fb_feed');
    assert.strictEqual(key('instagram', '9:16'), 'ig_reel');
});

check('a requested video is still delivered back, but the Video Producer only says so in a line (owner, 2026-11-10)', () => {
    const notes = read('src/utils/video-post-media.ts');
    const block = notes.slice(notes.indexOf('export const SOURCE_POST_NOTES'), notes.indexOf('export async function attachVideoToSourcePost'));
    assert.ok(block.includes('Sent back to the post that asked for it') && !block.includes('Review Queue'));
    assert.ok(read('src/utils/video-render.ts').includes('Sent back to the campaign that asked for it'));
    const help = read('db/help-articles-2026-12zzzzzzzzzzzzzzzzzzzzzz-video-delivery.sql');
    assert.ok(help.includes("WHERE title = 'The Social Media Assistant'") && help.includes('## Video versions of your posts'));
    assert.ok(help.includes('## A video for your campaign') && help.includes('Commission a video'));
});

check('words-only scene edits keep the clip; a branded card or a new picture is made again', () => {
    const ep = read('netlify/functions/video-projects.ts');
    // The rule moved to video-producer.ts sceneLooks (shared with the script rewrite and notes).
    assert.ok(read('src/utils/video-producer.ts').includes("s.source === 'brand_card' ? (s.onScreenText ?? '') : ''"));
    assert.ok(ep.includes('const looks = sceneLooks;'));
    assert.ok(ep.includes('if (!after || looks(after) !== before) dropPresenterScene(assets, scene.id);'));
});

check('a ready or rendering video has no "Plan it again" / "Cancel" row — it has Change it', () => {
    assert.ok(read('src/components/assistant-videos.js').includes("!['cancelled', 'built', 'planning', 'building', 'reviewing', 'rendering', 'ready'].includes(v.status)"));
});

// ── Phase 5: back to the post it was made for ───────────────────────────────────────────────────

check('a video format per platform and shape: Reel / Short for vertical, YouTube video for wide, none for Threads', () => {
    assert.strictEqual(videoFormatFor('instagram', '9:16')?.key, 'ig_reel');
    assert.strictEqual(videoFormatFor('youtube', '9:16')?.key, 'yt_short');
    assert.strictEqual(videoFormatFor('youtube', '16:9')?.key, 'yt_vod');
    assert.ok(videoFormatFor('linkedin', '1:1'));
    assert.ok(videoFormatFor('threads', '9:16') === null || videoFormatFor('threads', '9:16')!.media !== 'image');
});

check('the video goes onto its post only when that is safe, else a new draft beside it', () => {
    const m = read('src/utils/video-post-media.ts');
    const a = m.slice(m.indexOf('export async function attachVideoToSourcePost'), m.indexOf('export async function placeVideoOnCampaignPost'));
    assert.ok(a.includes('isMediaEditable(post.status) && fmt && !hasOverlays(post.imageOverlays)'), 'only an editable post on a video platform with no text on its picture');
    assert.ok(a.includes("status: 'pending_approval'") && a.includes("return 'new_draft'"), 'otherwise a draft beside it — nothing the owner made is replaced');
    assert.ok(!a.includes("status: 'scheduled'"));
    const c = m.slice(m.indexOf('export async function placeVideoOnCampaignPost'));
    assert.ok(c.includes('carriesOnlyItsOwnPick(db, id, t.auto)'), 'a campaign video never replaces a picture the user chose');
});

check('the render puts a finished video back where it was made for, and says so', () => {
    const r = read('src/utils/video-render.ts');
    assert.ok(r.indexOf('attachVideoToSourcePost(db,') < r.indexOf("status: 'ready', outputAssetId: asset.id"));
    assert.ok(r.includes('placeVideoOnCampaignPost(db,'));
    assert.ok(read('src/utils/video-handoff.ts').includes("shape: '9:16',"));
});

check('a YouTube hand-off is titled with the video, not the words cut short', () => {
    const words = "Here's how we plan a brand video with you, from the first call to the finished film. Book a free 15-minute call.";
    // Before: the one-line words became the title, cut mid-word (staging post 223).
    assert.ok(youtubeMetaFromCaption(words, '', 'shorts').title.startsWith("Here's how we plan"));
    const cap = captionWithYoutubeTitle(words, 'From First Call to Finished Film');
    const meta = youtubeMetaFromCaption(cap, '', 'shorts');
    assert.strictEqual(meta.title, 'From First Call to Finished Film #Shorts');
    assert.ok(meta.description.includes(words), 'the words stay as the description');
    assert.strictEqual(captionWithYoutubeTitle(words, ''), words, 'no title: unchanged');
    assert.strictEqual(captionWithYoutubeTitle('Studio Tour', 'Studio tour'), 'Studio Tour', 'words already the title: no repeat');
    assert.strictEqual(captionWithYoutubeTitle('', 'A <b> title'), 'A b title', 'YouTube refuses < and >');
    const cmp = read('netlify/functions/create-manual-post.ts');
    assert.ok(cmp.includes("dest.platform === 'youtube' ? captionWithYoutubeTitle(caption, body.youtubeTitle) : caption"), 'only YouTube rows get the title line');
    const ws = read('workspace.html');
    assert.ok(ws.includes('youtubeTitle: withVideo.title'), 'the page sends the video title');
});

console.log(`\nvideo studio: ${passed} passed`);
