// tests/repro-issue-133.test.ts
// Issue #133 (prod, 2026-12-14): Facebook post #6108 + its Instagram twin were a 7-slide branded carousel.
// The chat opened the post's picture step; one photo picked there ("Replace with this") went through
// attach-draft-media, which empties the post's media first, so the carousel became one photo.
// Now one picture on a post with several slides swaps the slide on screen and keeps the rest.
// Runs the REAL functions from workspace.html in a sandbox with the network and editor stubbed.
// Run:  npx tsx tests/repro-issue-133.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const html = readFileSync(new URL('../workspace.html', import.meta.url), 'utf8');

/** A top-level function's source by brace matching, or '' when the file has none by that name. */
function fnSource(name: string): string {
    const m = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(html);
    if (!m) return '';
    let i = html.indexOf('{', m.index), depth = 0;
    for (let j = i; j < html.length; j++) {
        if (html[j] === '{') depth++;
        else if (html[j] === '}' && --depth === 0) return html.slice(m.index, j + 1);
    }
    return '';
}

const SLIDES = [3019, 3018, 3020, 3021, 3022, 3024, 3032];

function sandbox(slideIds: number[], slideIndex: number) {
    const calls: { url: string; body: any }[] = [];
    const persisted: number[][] = [];
    const statuses: string[] = [];
    const post: any = { id: 6108, platform: 'facebook', mediaType: 'image', slides: slideIds.map(id => ({ assetId: id, url: `u${id}` })), contentAssetIds: slideIds.slice() };
    const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, textContent: '', title: '', src: '' });
    const ctx: any = {
        _gpCurrentPostId: 6108, _rqReviewPostId: 6108, _rqPostCache: { 6108: post },
        _pceClipAddMode: false, _pcePickerAddOnly: false, _pceSlideIndex: slideIndex,
        document: { getElementById: el, querySelectorAll: () => [] },
        fetch: async (url: string, opts: any) => {
            calls.push({ url, body: JSON.parse(opts?.body || '{}') });
            // What attach-draft-media does to a post: its media becomes the one asset.
            const b = JSON.parse(opts?.body || '{}');
            post.slides = [{ assetId: b.assetId, url: `u${b.assetId}` }];
            post.contentAssetIds = [b.assetId];
            return { ok: true, json: async () => ({ postIds: [6108], thumbnailUrl: `u${b.assetId}`, assetType: 'image' }) };
        },
        _pcePersistSlides: async (ids: number[]) => {
            persisted.push(ids.slice());
            post.slides = ids.map(id => ({ assetId: id, url: `u${id}` }));
            post.contentAssetIds = ids.slice();
            return true;
        },
        _pceSlides: (p: any) => (p && Array.isArray(p.slides) ? p.slides : []),
        _pceSlideIds: (p: any) => (p?.slides || []).map((s: any) => s.assetId),
        _pcePickerPost: () => post,
        _pcePostIsVideo: (p: any) => p?.mediaType === 'video',
        _rqReviewRenderActive: () => {},
        gpApplyToGroup: () => true,
        gpAiMediaStatus: (m: string) => statuses.push(m),
        gpAiMediaBusy: () => {},
        gpAiMirrorToSiblings: () => {},
        gpAiShowThumb: () => {},
        gpAiAttachedMsg: () => 'Media attached.',
        _gpAiMediaType: 'image',
        _pceOwnAssets: {},
        _pceActiveFormat: () => ({ m: 'image', max: 20 }),
        _rqReviewGroupIds: [6108],
    };
    vm.createContext(ctx);
    const src = ['_pceIsEditablePost', '_pceSlideSaveTargets', '_pceVideoSlideBlocker', '_pceSlideSwapTarget', '_pceSlidesTakeVideo', '_pceNoVideoSlideWhy', '_pceSwapSlide', 'gpAiSelectOwn'].map(fnSource).join('\n');
    const consts = ['_PCE_VIDEO_SLIDE_PLATFORMS', '_PCE_VIDEO_SLIDE_PLATFORM_NAMES'].map((c) => new RegExp(`^const ${c} = [^;]*;`, 'm').exec(html)?.[0] ?? '').join('\n');
    vm.runInContext(consts + '\n' + src + '\nthis.gpAiSelectOwn = gpAiSelectOwn; this._pceSlideSwapTarget = _pceSlideSwapTarget; this._pceSwapSlide = _pceSwapSlide;', ctx);
    return { ctx, post, calls, persisted, statuses };
}

(async () => {
await check('one photo picked for slide 7 of a 7-slide carousel keeps the other 6 slides', async () => {
    const { ctx, post, calls } = sandbox(SLIDES, 6);
    await ctx.gpAiSelectOwn(3033);
    assert.ok(!calls.some(c => c.url.includes('attach-draft-media')), 'attach-draft-media (which empties the carousel) was called');
    assert.deepStrictEqual(post.contentAssetIds, [3019, 3018, 3020, 3021, 3022, 3024, 3033]);
});

await check('the slide on screen is the one swapped, in its place', async () => {
    const { ctx, post } = sandbox(SLIDES, 2);
    await ctx.gpAiSelectOwn(3033);
    assert.deepStrictEqual(post.contentAssetIds, [3019, 3018, 3033, 3021, 3022, 3024, 3032]);
});

await check('a picture that is already another slide moves into this slot, never duplicated or lost', async () => {
    const { ctx, persisted } = sandbox(SLIDES, 0);
    await ctx.gpAiSelectOwn(3032);
    assert.deepStrictEqual(persisted[0], [3032, 3018, 3020, 3021, 3022, 3024]);
});

await check('the user is told the other slides are kept', async () => {
    const { ctx, statuses } = sandbox(SLIDES, 6);
    await ctx.gpAiSelectOwn(3033);
    assert.ok(statuses.some(s => s === 'Slide 7 replaced. Your other 6 slides are kept.'), statuses.join(' | '));
});

await check('a one-picture post still replaces through attach-draft-media, as before', async () => {
    const { ctx, calls, persisted } = sandbox([3019], 0);
    await ctx.gpAiSelectOwn(3033);
    assert.ok(calls.some(c => c.url.includes('attach-draft-media')));
    assert.strictEqual(persisted.length, 0);
});

await check('adding a clip (add mode) never takes the slide-swap path', async () => {
    const { ctx, calls } = sandbox(SLIDES, 0);
    ctx._pceClipAddMode = true;
    await ctx.gpAiSelectOwn(3033);
    assert.ok(calls.some(c => c.url.includes('attach-draft-media')));
});

await check('stock and AI pictures take the same swap on a carousel', () => {
    const stock = fnSource('gpAiSelectPexels');
    assert.ok(stock.includes('const swap = _pceSlideSwapTarget();'), 'videos too since the follow-up: tests/repro-issue-133-video.test.ts');
    assert.ok(stock.includes('append: _pceClipAddMode || !!swap'), 'stock asset made without touching the post');
    assert.ok(stock.indexOf('if (swap) {') < stock.indexOf('gpAiShowThumb('), 'swap happens before the one-picture path');
    const ai = fnSource('gpAiRunGenerate');
    assert.ok(ai.indexOf('const swap = _pceSlideSwapTarget();') < ai.indexOf("fetch('/.netlify/functions/regenerate-post-media'"), 'target read before the server empties the slides');
    assert.ok(ai.includes('applyToGroup: gpApplyToGroup(), append: !!swap }),'), 'AI picture made without touching the post');
    assert.ok(ai.includes('if (await _pceSwapSlide(swap, d.assetId) && d.wordsDropped) {'));
});

await check('review: AI append never writes the post, so nothing is left to bake over the slides at approval', () => {
    const fn = readFileSync(new URL('../netlify/functions/regenerate-post-media.ts', import.meta.url), 'utf8');
    const early = fn.indexOf('if (body.append === true) {');
    assert.ok(early > 0 && early < fn.indexOf('await db.delete(scheduledPostAssets)'), 'returns before the swap');
    assert.ok(early < fn.indexOf('imageOverlays: overlays.length'), 'returns before words are saved on the post');
    assert.ok(early > fn.indexOf('await settleHold(db, { orgId, amount: IMAGE_CREDIT_COST, success: true'), 'the charge still settles');
    assert.ok(fn.slice(early, early + 1500).includes('overlays: [], appended: true, wordsDropped: overlays.length > 0'));
});

await check('review: a failed swap clears the busy state and says the slides are unchanged', async () => {
    const { ctx, statuses } = sandbox(SLIDES, 6);
    let busy: boolean | null = null;
    ctx.gpAiMediaBusy = (b: boolean) => { busy = b; };
    ctx._pcePersistSlides = async () => false;
    assert.strictEqual(await ctx.gpAiSelectOwn(3033), false);
    assert.strictEqual(busy, false);
    assert.ok(statuses.includes('That couldn\u2019t replace the slide. Your slides are unchanged.'), statuses.join(' | '));
});

await check('review: a video is refused on a pictures-only carousel, slides untouched', async () => {
    const { ctx, calls, persisted, statuses } = sandbox(SLIDES, 0);
    ctx._gpAiMediaType = 'video';
    assert.strictEqual(await ctx.gpAiSelectOwn(4000), false);
    assert.strictEqual(calls.length + persisted.length, 0);
    assert.ok(statuses.includes('Facebook can\u2019t publish a video as a carousel slide. Your slides are unchanged.'), statuses.join(' | '));
});

await check('review: slides changed while an AI picture was made are not undone', async () => {
    const { ctx, post, persisted } = sandbox(SLIDES, 6);
    const target = ctx._pceSlideSwapTarget();
    // While generating, the user removes slide 2 and moves the closing slide (3032) to the front.
    post.slides = [3032, 3019, 3020, 3021, 3022, 3024].map(id => ({ assetId: id, url: `u${id}` }));
    await ctx._pceSwapSlide(target, 5000);
    assert.deepStrictEqual(persisted[0], [5000, 3019, 3020, 3021, 3022, 3024], 'the slide that was on screen is swapped where it is now; the removal stays');
});

await check('review: switching post while an AI picture is made never writes this list to the other post', async () => {
    const { ctx, persisted, statuses } = sandbox(SLIDES, 6);
    const target = ctx._pceSlideSwapTarget();
    ctx._rqReviewPostId = 6095;   // the user opened the Instagram tab
    assert.strictEqual(await ctx._pceSwapSlide(target, 5000), false);
    assert.strictEqual(persisted.length, 0);
    assert.ok(statuses.some(m => m.startsWith('You moved to another post')), statuses.join(' | '));
});

await check('review: a video tile ticked in picture mode is refused on a pictures-only carousel', async () => {
    const { ctx, persisted } = sandbox(SLIDES, 0);
    ctx._pceOwnAssets[4001] = { type: 'video' };
    assert.strictEqual(await ctx.gpAiSelectOwn(4001), false);
    assert.strictEqual(persisted.length, 0);
});

await check('review: a picture that moves from another slide says so', async () => {
    const { ctx, statuses } = sandbox(SLIDES, 0);
    await ctx.gpAiSelectOwn(3032);
    assert.ok(statuses.includes('That was slide 7, so it moved to slide 1. The carousel now has 6 slides.'), statuses.join(' | '));
});

await check('the library bar names the slide, and one ticked picture can be added as a slide', () => {
    const sync = fnSource('_pceSyncOwnSelection');
    assert.ok(sync.includes('rep.textContent = swap ? `Replace slide ${swap.index + 1}` : \'Replace with this\';'));
    assert.ok(sync.includes('const canSlides = !!slides && slides.editable && !_pcePickerAddOnly && (n > 1 || (n === 1 && slides.have > 0));'), 'one picture adds only to existing slides');
});

console.log(`\n${passed} passed`);
})();
