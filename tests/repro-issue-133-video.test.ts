// tests/repro-issue-133-video.test.ts
// Issue #133 follow-up (owner, 2026-12-18): after #1127, ONE picture picked for a carousel swaps only the
// slide on screen. But a stock VIDEO or an AI VIDEO picked for an Instagram/Threads carousel (formats that
// take video slides) still went through attach-draft-media and emptied every slide, and a carousel whose
// first slide was a clip skipped the swap altogether. Now both swap one slide on a mixed carousel and are
// refused BEFORE anything is made or charged on a pictures-only one (Facebook multi-photo, LinkedIn).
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
const IG = { m: 'mixed', max: 20 };       // Instagram carousel: pictures and videos
const FB = { m: 'image', max: 20 };       // Facebook multi-photo: pictures only

function sandbox(fmt: { m: string; max: number }, opts: { firstIsVideo?: boolean } = {}) {
    const calls: { url: string; body: any }[] = [];
    const persisted: number[][] = [];
    const statuses: string[] = [];
    const post: any = { id: 6095, platform: 'instagram', mediaType: opts.firstIsVideo ? 'video' : 'image', slides: SLIDES.map(id => ({ assetId: id, url: `u${id}` })) };
    const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, textContent: '', src: '' });
    const ctx: any = {
        _gpCurrentPostId: 6095, _rqReviewPostId: 6095, _rqPostCache: { 6095: post },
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
        _pceActiveFormat: () => fmt,
        _rqReviewRenderActive: () => {},
        _pceAppendClipAssets: async () => {}, _pceExitClipAddMode: () => {}, _pceCloseMediaPicker: () => {},
        _gpAiGenTyped: () => 'a calm beach',
        gpApplyToGroup: () => true,
        gpAiMediaStatus: (m: string) => statuses.push(m),
        gpAiMediaBusy: () => {}, gpAiMirrorToSiblings: () => {}, gpAiShowThumb: () => {}, gpAiAttachedMsg: () => 'Media attached.',
    };
    vm.createContext(ctx);
    const names = ['_pceSlideSwapTarget', '_pceSlidesTakeVideo', '_pceSwapSlide', 'gpAiSelectPexels', 'gpAiGenerateVideo', 'gpAiPollVideo'];
    vm.runInContext(names.map(fnSource).join('\n') + '\nthis.gpAiSelectPexels = gpAiSelectPexels; this.gpAiGenerateVideo = gpAiGenerateVideo;', ctx);
    return { ctx, post, calls, persisted, statuses };
}
const ids = (post: any) => post.slides.map((s: any) => s.assetId);
const settle = () => new Promise(r => setImmediate(r));

(async () => {
await check('a stock video on an Instagram carousel replaces slide 2 only', async () => {
    const { ctx, post, calls } = sandbox(IG);
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.ok(!calls.some(c => c.url.includes('attach-draft-media')), 'attach-draft-media (empties the carousel) was called');
    assert.strictEqual(calls.find(c => c.url.includes('pexels-search'))?.body.append, true, 'the stock asset was put on the post by the server');
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('an AI video on an Instagram carousel replaces slide 2 only', async () => {
    const { ctx, post, calls } = sandbox(IG);
    await ctx.gpAiGenerateVideo();
    for (let i = 0; i < 5; i++) await settle();
    assert.ok(!calls.some(c => c.url.includes('attach-draft-media')), 'attach-draft-media (empties the carousel) was called');
    assert.deepStrictEqual(ids(post), [3019, 7002, 3020, 3021]);
});

await check('a carousel whose media type reads as video still swaps one slide', async () => {
    const { ctx, post } = sandbox(IG, { firstIsVideo: true });
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.deepStrictEqual(ids(post), [3019, 7001, 3020, 3021]);
});

await check('a pictures-only carousel refuses a stock video before anything is fetched', async () => {
    const { ctx, post, calls, statuses } = sandbox(FB);
    await ctx.gpAiSelectPexels({ url: 'v', title: 'clip' });
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.includes('This carousel takes pictures, not video. Your slides are unchanged.'), statuses.join(' | '));
});

await check('a pictures-only carousel refuses an AI video before anything is made or charged', async () => {
    const { ctx, post, calls, statuses } = sandbox(FB);
    await ctx.gpAiGenerateVideo();
    assert.strictEqual(calls.length, 0, 'generate-ai-video was called');
    assert.deepStrictEqual(ids(post), SLIDES);
    assert.ok(statuses.some(s => s.startsWith('This carousel takes pictures, not video. Nothing was made')), statuses.join(' | '));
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
