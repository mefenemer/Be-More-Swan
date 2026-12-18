// tests/repro-issue-133-video.test.ts
// Issue #133 follow-up (owner, 2026-12-18): after #1127, ONE picture picked for a carousel swaps only the
// slide on screen. But a stock VIDEO or an AI VIDEO picked for an Instagram carousel still went through
// attach-draft-media and emptied every slide, and a carousel whose first slide was a clip skipped the swap
// altogether. Instagram's publisher refuses video slides (publish-instagram.ts), so there the video is now
// refused BEFORE anything is made or charged, as on a pictures-only carousel. Threads, whose publisher does
// send video slides, swaps one slide — unless the save also reaches a platform that can't take it.
// Runs the REAL functions from workspace.html in a sandbox with the network and editor stubbed.
// Run:  npx tsx tests/repro-issue-133-video.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const html = readFileSync(new URL('../workspace.html', import.meta.url), 'utf8');
function fnSource(name: string): string {
    const m = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(html);
    if (!m) return '';
    let depth = 0;
    for (let j = html.indexOf('{', m.index); j < html.length; j++) {
        if (html[j] === '{') depth++;
        else if (html[j] === '}' && --depth === 0) return html.slice(m.index, j + 1);
    }
    return '';
}

const SLIDES = [3019, 3018, 3020, 3021];
const IG = { m: 'mixed', max: 20 };       // Instagram carousel: format says mixed, publisher refuses video slides
const TH = { m: 'mixed', max: 20 };       // Threads carousel: publishes video slides
const FB = { m: 'image', max: 20 };       // Facebook multi-photo: pictures only

function sandbox(fmt: { m: string; max: number }, opts: { firstIsVideo?: boolean; platform?: string; siblings?: Array<{ id: number; platform: string; fmt: { m: string; max: number }; status?: string }> } = {}) {
    const calls: { url: string; body: any }[] = [];
    const persisted: number[][] = [];
    const statuses: string[] = [];
    const platform = opts.platform ?? (fmt === TH ? 'threads' : fmt === FB ? 'facebook' : 'instagram');
    const post: any = { id: 6095, platform, status: 'scheduled', mediaType: opts.firstIsVideo ? 'video' : 'image', slides: SLIDES.map(id => ({ assetId: id, url: `u${id}` })) };
    const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, textContent: '', src: '' });
    const ctx: any = {
        _gpCurrentPostId: 6095, _rqReviewPostId: 6095, _rqPostCache: { 6095: post, ...Object.fromEntries((opts.siblings || []).map(x => [x.id, { id: x.id, platform: x.platform, fmt: x.fmt, status: x.status ?? 'scheduled' }])) },
        _rqReviewGroupIds: [6095, ...(opts.siblings || []).map(x => x.id)],
        _pceClipAddMode: false, _pcePickerAddOnly: false, _pceSlideIndex: 1, _gpAiMediaType: 'video', _gpAiMediaPrompt: '', _gpCap: null,
        _pceOwnAssets: {},
        document: { getElementById: el, querySelectorAll: () => [] },
        window: { taskCost: () => '20 tasks' },
        setTimeout: (f: () => void) => { f(); return 0; },
        fetch: async (url: string, o: any) => {
            const body = o?.body ? JSON.parse(o.body) : {};
            calls.push({ url, body });
            if (url.includes('pexels-search')) return { ok: true, json: async () => ({ assetId: 7001, postIds: [6095] }) };
            if (url.includes('generate-ai-video?jobId=')) return { ok: true, json: async () => ({ status: 'completed', assetId: 7002, videoUrl: 'v7002' }) };
            if (url.includes('generate-ai-video')) return { ok: true, status: 200, json: async () => ({ jobId: 'j1' }) };
            // attach-draft-media: what it does to a post — its media becomes the one asset.
            post.slides = [{ assetId: body.assetId, url: `u${body.assetId}` }];
            return { ok: true, json: async () => ({ postIds: [6095], thumbnailUrl: 'x' }) };
        },
        _pcePersistSlides: async (ids: number[]) => { persisted.push(ids.slice()); post.slides = ids.map(id => ({ assetId: id, url: `u${id}` })); return true; },
        _pceSlides: (p: any) => (p && Array.isArray(p.slides) ? p.slides : []),
        _pceSlideIds: (p: any) => (p?.slides || []).map((s: any) => s.assetId),
        _pcePickerPost: () => post,
        _pcePostIsVideo: (p: any) => p?.mediaType === 'video',
        _pceActiveFormat: (p: any) => (p && p.fmt) || fmt,
        _rqReviewRenderActive: () => {},
        _pceAppendClipAssets: async () => {}, _pceExitClipAddMode: () => {}, _pceCloseMediaPicker: () => {},
        _gpAiGenTyped: () => 'a calm beach',
        gpApplyToGroup: () => true,
        gpAiMediaStatus: (m: string) => statuses.push(m),
        gpAiMediaBusy: () => {}, gpAiMirrorToSiblings: () => {}, gpAiShowThumb: () => {}, gpAiAttachedMsg: () => 'Media attached.',
    };
    vm.createContext(ctx);
    const names = ['_pceIsEditablePost', '_pceSlideSaveTargets', '_pceVideoSlideBlocker', '_pceSlideSwapTarget', '_pceSlidesTakeVideo', '_pceNoVideoSlideWhy', '_pceSwapSlide', 'gpAiSelectPexels', 'gpAiGenerateVideo', 'gpAiPollVideo'];
    const consts = ['_PCE_VIDEO_SLIDE_PLATFORMS', '_PCE_VIDEO_SLIDE_PLATFORM_NAMES'].map((c) => new RegExp(`^const ${c} = [^;]*;`, 'm').exec(html)?.[0] ?? '').join('\n');
    vm.runInContext(consts + '\n' + names.map(fnSource).join('\n') + '\nthis.gpAiSelectPexels = gpAiSelectPexels; this.gpAiGenerateVideo = gpAiGenerateVideo;', ctx);
    return { ctx, post, calls, persisted, statuses };
}
const ids = (post: any) => post.slides.map((s: any) => s.assetId);
const settle = () => new Promise(r => setImmediate(r));

(async () => {
await check('a stock video on a Threads carousel replaces slide 2 only', async () => {
    const { ctx, post, calls } = sandbox(TH);
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.ok(!calls.some(c => c.url.includes('attach-draft-media')), 'attach-draft-media (empties the carousel) was called');
    assert.strictEqual(calls.find(c => c.url.includes('pexels-search'))?.body.append, true, 'the stock asset was put on the post by the server');
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('an AI video on a Threads carousel replaces slide 2 only', async () => {
    const { ctx, post, calls } = sandbox(TH);
    await ctx.gpAiGenerateVideo();
    for (let i = 0; i < 5; i++) await settle();
    assert.ok(!calls.some(c => c.url.includes('attach-draft-media')), 'attach-draft-media (empties the carousel) was called');
    assert.deepStrictEqual(ids(post), [3019, 7002, 3020, 3021]);
});

await check('a carousel whose media type reads as video still swaps one slide', async () => {
    const { ctx, post } = sandbox(TH, { firstIsVideo: true });
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('a pictures-only carousel refuses a stock video before anything is fetched', async () => {
    const { ctx, post, calls, statuses } = sandbox(FB);
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.includes('Facebook can\u2019t publish a video as a carousel slide. Your slides are unchanged.'), statuses.join(' | '));
});

await check('a pictures-only carousel refuses an AI video before anything is made or charged', async () => {
    const { ctx, post, calls, statuses } = sandbox(FB);
    await ctx.gpAiGenerateVideo();
    assert.strictEqual(calls.length, 0, 'generate-ai-video was called');
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.some(s => s.startsWith('Facebook can\u2019t publish a video as a carousel slide. Nothing was made')), statuses.join(' | '));
});

await check('review: an Instagram carousel refuses a stock or AI video up front (its publisher refuses video slides), slides kept', async () => {
    const a = sandbox(IG);
    await a.ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.strictEqual(a.calls.length, 0);
    assert.deepStrictEqual(ids(a.post), SLIDES);
    assert.ok(a.statuses.some(m => m.startsWith('Instagram carousels can\u2019t publish video slides yet')), a.statuses.join(' | '));
    const b = sandbox(IG);
    await b.ctx.gpAiGenerateVideo();
    assert.strictEqual(b.calls.length, 0, 'generate-ai-video was called (tasks spent)');
    assert.ok(b.statuses.some(m => m.endsWith('Nothing was made and no tasks were used.')), b.statuses.join(' | '));
});

await check('review: a Threads carousel that also goes to Facebook multi-photo refuses a video (the save reaches both)', async () => {
    const { ctx, post, calls } = sandbox(TH, { siblings: [{ id: 6096, platform: 'facebook', fmt: FB }] });
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(ids(post), SLIDES);
    ctx.gpApplyToGroup = () => false;   // "just this platform": only the Threads post is written
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('review: an AI clip is checked again when it arrives — "apply to all" ticked meanwhile stops it reaching Facebook', async () => {
    const { ctx, post, statuses } = sandbox(TH, { siblings: [{ id: 6096, platform: 'facebook', fmt: FB }] });
    ctx.gpApplyToGroup = () => false;   // started with "just this platform"
    const realFetch = ctx.fetch;
    ctx.fetch = async (url: string, o: any) => {
        if (url.includes('generate-ai-video?jobId=')) ctx.gpApplyToGroup = () => true;   // ticked while it was made
        return realFetch(url, o);
    };
    await ctx.gpAiGenerateVideo();
    for (let i = 0; i < 5; i++) await settle();
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.some(m => m.endsWith('so the clip wasn\u2019t put on the post. It is in My Content.')), statuses.join(' | '));
});

await check('review: a drafted carousel with NO saved format and a clip first still swaps one slide', async () => {
    const { ctx, post } = sandbox({ m: 'image', max: 1 }, { firstIsVideo: true, platform: 'threads' });   // ig_feed/th_text fallback: one item
    ctx._gpAiMediaType = 'image';
    await ctx.gpAiSelectPexels({ url: 'p', title: 'photo' });
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('review: a Reel left with two asset ids is still not a carousel', async () => {
    const { ctx, post, persisted } = sandbox({ m: 'video', max: 1 }, { firstIsVideo: true, platform: 'instagram' });
    ctx._gpAiMediaType = 'image';
    await ctx.gpAiSelectPexels({ url: 'p', title: 'photo' });
    assert.strictEqual(persisted.length, 0, 'a slide was written into a Reel');
    void post;
});

await check('review: moved to another post while the AI clip was made → "you moved", not a platform refusal', async () => {
    const { ctx, statuses } = sandbox(TH);
    const realFetch = ctx.fetch;
    ctx.fetch = async (url: string, o: any) => {
        if (url.includes('generate-ai-video?jobId=')) { ctx._rqReviewPostId = 9999; ctx._rqPostCache[9999] = { id: 9999, platform: 'instagram' }; }
        return realFetch(url, o);
    };
    await ctx.gpAiGenerateVideo();
    for (let i = 0; i < 5; i++) await settle();
    assert.ok(statuses.some(m => m.startsWith('You moved to another post')), statuses.join(' | '));
});

await check('quirk 1: an already-published Instagram version does not block a Threads video swap (the save never writes it)', async () => {
    const { ctx, post, calls } = sandbox(TH, { siblings: [{ id: 6096, platform: 'instagram', fmt: IG, status: 'published' }] });
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.ok(calls.some(c => c.url.includes('pexels-search')), 'the stock video was refused');
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('quirk 1: an Instagram version the save DOES write still blocks it, and the message says how to get past', async () => {
    const { ctx, post, calls, statuses } = sandbox(TH, { siblings: [{ id: 6096, platform: 'instagram', fmt: IG }] });
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.some(m => m.startsWith('Instagram carousels can\u2019t publish video slides yet') && m.includes('untick the "apply to all" box')), statuses.join(' | '));
});

await check('quirk 2: a single X or LinkedIn carousel names its platform as the reason, not "takes pictures"', async () => {
    for (const [plat, name] of [['twitter', 'X'], ['linkedin', 'LinkedIn']]) {
        const { ctx, statuses } = sandbox({ m: 'mixed', max: 4 }, { platform: plat });
        await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
        assert.ok(statuses.includes(`${name} can\u2019t publish a video as a carousel slide. Your slides are unchanged.`), statuses.join(' | '));
    }
});

await check('a one-video post (a Reel) still replaces, as before', async () => {
    const { ctx, post, calls, persisted } = sandbox({ m: 'video', max: 1 }, { firstIsVideo: true });
    post.slides = [{ assetId: 5000, url: 'u5000' }];
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    // The server's own attach (append false) replaces the post's video; no slide write.
    assert.strictEqual(calls.find(c => c.url.includes('pexels-search'))?.body.append, false);
    assert.strictEqual(persisted.length, 0);
});

console.log(`\n${passed} passed`);
})();
