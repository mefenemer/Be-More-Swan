// tests/carousel-slide-editor.test.ts
//
// Each slide of a carousel of branded cards (make-carousel, prod #128) opens in the card editor on its
// own. Before this, get-social-drafts sent no post-level brandCard for a post with several slides (one
// card can't stand for them all), so the editor never opened on a carousel and a slide's words and
// smaller line could not be changed at all.
//
// Run:  npx tsx tests/carousel-slide-editor.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ws = read('../workspace.html');
const edit = read('../netlify/functions/edit-brand-card.ts');
const drafts = read('../netlify/functions/get-social-drafts.ts');

/** A top-level function of workspace.html, by name, as source. */
function fnSource(name: string): string {
    const start = ws.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
    assert.ok(start >= 0, `${name} not found`);
    const next = ws.slice(start + 1).search(/\n(?:async )?function |\n\/\*\*|\n\/\/ /);
    return ws.slice(start + 1, next < 0 ? undefined : start + 1 + next);
}

console.log('\nthe server');
check('get-social-drafts sends each slide\'s card with the slide', () => {
    assert.ok(drafts.includes('cardsByAsset.set(r.assetId, card);'), 'cards are not indexed by asset');
    assert.ok(drafts.includes('card: cardsByAsset.get(s.assetId) ?? null'), 'a slide carries no card');
    assert.ok(drafts.includes('brandCard: slideIds.length > 1 ? null :'), 'a carousel must still have no post-level card');
});
check('edit-brand-card edits ONE slide, found through this post\'s own slides', () => {
    assert.ok(edit.includes('const slideAssetId = body.assetId === undefined || body.assetId === null ? null : Number(body.assetId);'));
    assert.ok(edit.includes("Number.isInteger(slideAssetId) && slideAssetId > 0"), 'a junk assetId is not refused');
    // The id narrows the junction lookup scoped to postId (itself tenant-checked); it never replaces it.
    const lookup = edit.slice(edit.indexOf('.innerJoin(scheduledPostAssets, eq(scheduledPostAssets.contentAssetId, contentAssets.id))'));
    assert.ok(/eq\(scheduledPostAssets\.scheduledPostId, postId\), eq\(contentAssets\.provider, 'brand_card'\),\s*\.\.\.\(slideAssetId !== null \? \[eq\(contentAssets\.id, slideAssetId\)\] : \[\]\)/.test(lookup),
        'the slide is not looked up through this post');
    assert.ok(edit.includes("body.create === true && slideAssetId === null"), 'an assetId could create a card');
});
check('a card shared with a version of the post that has gone out can\'t be re-rendered', () => {
    assert.ok(edit.includes("inArray(scheduledPosts.status, ['publishing', 'published'])"));
    assert.ok(edit.includes('eq(scheduledPosts.organisationId, ctx.organisationId)'));
    assert.ok(edit.includes('ne(scheduledPosts.id, postId)'));
    // Saves only (review of #1075): a refused PREVIEW blanked the card on a sibling row still in review.
    assert.ok(edit.indexOf('if (live.length) return json(409') > edit.indexOf('if (body.preview === true) {'), 'previews are refused too');
    assert.ok(edit.indexOf('if (live.length) return json(409') < edit.indexOf('await persistBufferToR2('), 'checked after the new image is stored');
});

console.log('\nthe editor');
check('_pceCardOf: the post\'s own card, else the SELECTED slide\'s card on a carousel', () => {
    const ctx: Record<string, unknown> = { _pceSlideIndex: 0 };
    vm.createContext(ctx);
    vm.runInContext(`${fnSource('_pceCardOf')}\n${fnSource('_pceCardSlideAssetId')}`, ctx);
    const run = (code: string) => vm.runInContext(code, ctx);
    const single = { brandCard: { assetId: 9, headline: 'Hi' }, slides: [] };
    const carousel = { brandCard: null, slides: [
        { assetId: 1, card: { assetId: 1, headline: 'Cover' } },
        { assetId: 2, card: null },
        { assetId: 3, card: { assetId: 3, headline: '2. Two' } },
    ] };
    ctx.single = single; ctx.carousel = carousel;
    assert.strictEqual(run('_pceCardOf(single).assetId'), 9);
    assert.strictEqual(run('_pceCardSlideAssetId(single)'), null, 'a single card needs no assetId');
    assert.strictEqual(run('_pceCardOf(carousel).headline'), 'Cover');
    assert.strictEqual(run('_pceCardSlideAssetId(carousel)'), 1);
    ctx._pceSlideIndex = 1;
    assert.strictEqual(run('_pceCardOf(carousel)'), null, 'a photo slide is not a card');
    ctx._pceSlideIndex = 2;
    assert.strictEqual(run('_pceCardSlideAssetId(carousel)'), 3);
    ctx._pceSlideIndex = 99;
    assert.strictEqual(run('_pceCardSlideAssetId(carousel)'), 3, 'an index past the end is the last slide');
    assert.strictEqual(run('_pceCardOf({ brandCard: null, slides: [{ assetId: 4, card: { assetId: 4 } }] })'), null, 'one slide is not a carousel');
});
check('the editor mounts on the slide\'s card and says which slide it is', () => {
    const sync = ws.slice(ws.indexOf('    const card = _pceCardOf(post);\n    // Only a card is mounted'), ws.indexOf('// The two-column stage only earns'));
    assert.ok(sync.includes('const hasCard = !!card && _pceMountCanvas();'));
    assert.ok(sync.includes('const slideAssetId = _pceCardSlideAssetId(post);'));
    assert.ok(sync.includes('if (prevPostId !== post.id || slideChanged) {'), 'switching slides keeps the last slide\'s handles');
    assert.ok(sync.includes('_pceState.assetId = slideAssetId;'));
    assert.ok(sync.includes('!slideChanged && _pceCardSavePending()'));
    assert.ok(sync.includes('`Slide ${Math.min(_pceSlideIndex, _pceSlides(post).length - 1) + 1}: branded card`'));
});
check('every preview and save names the slide (assetId)', () => {
    const values = fnSource('_pceValues');
    assert.ok(values.includes('if (_pceState.assetId) v.assetId = _pceState.assetId;'));
    assert.ok(fnSource('_pceRefreshPreview').includes('..._pceValues()'));
    assert.ok(fnSource('_pceSaveCardNow').includes('..._pceValues()'));
});
check('switching slides lands a pending card edit first', () => {
    const sel = fnSource('_pceSelectSlide');
    assert.ok(sel.startsWith('async function _pceSelectSlide('));
    assert.ok(sel.indexOf('await _pceFlushCardSave()') < sel.indexOf('_pceSlideIndex = Math.max(0, i);'), 'the edit is lost when the slide changes');
});
check('reordering, removing or adding slides keeps each slide\'s card, and lands a pending edit first', () => {
    const persist = fnSource('_pcePersistSlides');
    assert.ok(persist.indexOf('await _pceFlushCardSave()') < persist.indexOf("fetch('/.netlify/functions/set-post-slides'"), 'an edit typed before a reorder is dropped');
    assert.ok(persist.indexOf('const post = _rqPostCache[postId];') > persist.indexOf('await _pceFlushCardSave()'), 'the post is read before the save replaces it in the cache');
    assert.ok(persist.indexOf('_pceSlidesBusy = true;') < persist.indexOf('await _pceFlushCardSave()'), 'the strip is unlocked while the pending edit lands, so two moves can race');
    assert.ok(persist.includes('const cardOf = new Map(_pceSlides(post).filter(s => s.card).map(s => [Number(s.assetId), s.card]));'));
    assert.ok(persist.includes('card: s.card ?? cardOf.get(Number(s.assetId)) ?? null'), 'slides lose their card after set-post-slides');
    // Run the carry-over itself: set-post-slides answers without cards.
    const old = [{ assetId: 1, card: { assetId: 1 } }, { assetId: 2, card: null }, { assetId: 3, card: { assetId: 3 } }];
    const reply = [{ assetId: 3, url: 'u3', kind: 'image' }, { assetId: 1, url: 'u1', kind: 'image' }, { assetId: 9, url: 'u9', kind: 'image' }];
    const cardOf = new Map(old.filter((x) => x.card).map((x) => [Number(x.assetId), x.card]));
    const next = reply.map((x: Record<string, unknown>) => ({ ...x, card: (x.card as unknown) ?? cardOf.get(Number(x.assetId)) ?? null }));
    assert.deepStrictEqual(next.map((x) => (x.card as { assetId: number } | null)?.assetId ?? null), [3, 1, null]);
});
check('a card slide carries no text-box layer; "Edit the words" works on a slide', () => {
    assert.ok(ws.includes('const overlayCapable = !!post.thumbnailUrl && !_pceCardOf(post);'));
    assert.ok(fnSource('_pceEditCardWording').includes('if (!_pceCardOf(post))'));
});
check('the chat sees and changes the card of the slide on screen (GUI + chat parity)', () => {
    assert.ok(ws.includes("` (slide ${Math.min(_pceSlideIndex, _pceSlides(post).length - 1) + 1} of the carousel)`"), 'the chat is not told which slide');
    const h = ws.slice(ws.indexOf("document.addEventListener('post:textEdit'"));
    const handler = h.slice(0, h.indexOf("document.addEventListener('post:pictureAsk'"));
    assert.ok(handler.includes('const card = _pceCardOf(post);'));
    assert.ok(handler.includes('Number(_pceState.assetId || 0) === Number(_pceCardSlideAssetId(post) || 0)'), 'the chat could save into a different slide than the one it was told about');
    assert.ok(!handler.includes('post.brandCard'), 'the chat still only reaches a single card');
});

console.log('\nthe Post Style chooser on a carousel');
check('it says what the slide on screen is, and offers nothing that acts on the whole post', () => {
    const style = fnSource('_pceRenderStyle');
    const carousel = style.indexOf('if (_pceIsCarousel(post)) {');
    assert.ok(carousel > 0 && carousel < style.indexOf('const isCard = !!post.brandCard;'), 'a carousel still gets the two post-wide tiles');
    assert.ok(style.includes('Carousel · ${slides.length} slides') && style.includes('Slide ${i + 1} is ${kind}'));
    assert.ok(!style.slice(carousel, style.indexOf('const isCard = !!post.brandCard;')).includes('onclick'), 'the carousel summary must not be a button');
});
check('choosing a style, the picker and making a card all leave a carousel alone', () => {
    assert.ok(fnSource('_pceChooseStyle').includes('if (_pceIsCarousel(post)) return;'));
    const create = fnSource('_pceCreateBrandCard');
    assert.ok(create.indexOf('if (_pceIsCarousel(post))') < create.indexOf("fetch('/.netlify/functions/edit-brand-card'"), 'a card could still be made on a carousel');
    assert.ok(ws.includes("_pceSwapCardFor !== post.id && !_pceIsCarousel(post);"), 'the picker still offers a branded card on a carousel');
    const ctx: Record<string, unknown> = {};
    vm.createContext(ctx);
    vm.runInContext(fnSource('_pceIsCarousel'), ctx);
    ctx.p = { slides: [{}, {}] }; ctx.q = { slides: [{}] }; ctx.r = {};
    assert.strictEqual(vm.runInContext('JSON.stringify([_pceIsCarousel(p), _pceIsCarousel(q), _pceIsCarousel(r), _pceIsCarousel(null)])', ctx), '[true,false,false,false]');
});
check('review of #1076: Move/Remove land a pending card edit BEFORE reading the order or moving the selection', () => {
    for (const name of ['_pceMoveSlide', '_pceRemoveSlide']) {
        const f = fnSource(name);
        const land = f.indexOf('if (!await _pceLandCardEditFirst()) return;');
        assert.ok(land > 0, `${name} does not land the pending edit first`);
        assert.ok(land < f.indexOf('_pceSlideIds(post)'), `${name} reads the order before the edit lands`);
        assert.ok(land < f.indexOf('_pceSlideIndex'), `${name} moves the selection before the edit lands`);
    }
    const land = fnSource('_pceLandCardEditFirst');
    assert.ok(land.indexOf('_pceSlidesBusy = true;') < land.indexOf('await _pceFlushCardSave()'), 'a second click could start while the edit lands');
    assert.ok(land.includes('finally { _pceSlidesBusy = false; }'));
});
check('review of #1076: a slide change while another is landing is SAID, and the add paths go by the save\'s answer', () => {
    const persist = fnSource('_pcePersistSlides');
    assert.ok(persist.includes('if (_pceSlidesBusy) { _pceSayStillSaving(); return false; }'), 'a busy strip still drops the change silently');
    assert.ok(persist.includes('return true;') && persist.includes('return false;'));
    assert.ok(fnSource('_pceSayStillSaving').includes("_pceSetSlidesMsg(text, 'error')"));
    assert.ok(fnSource('_pceAddSlidesFromLibrary').includes('const took = await _pcePersistSlides('), 'the library picker judges success from a post object the save may have replaced');
    assert.ok(ws.includes('const now = _pceSlideIds(_rqPostCache[_rqReviewPostId]);') && ws.includes('if (took && now.length === wanted.length'), 'the media picker judges success from a post object the save may have replaced');
});
check('re-review of #1076: uploading files is the third add path, and it waits its turn and goes by the save\'s answer', () => {
    const add = fnSource('_pceAddSlides');
    const busy = add.indexOf('if (_pceSlidesBusy) { _pceSayStillSaving(); return; }');
    assert.ok(busy > 0 && busy < add.indexOf('_pceSlidesBusy = true;'), 'an upload takes the lock from a change still landing');
    assert.ok(add.includes('if (!await _pcePersistSlides(ids)) {'), 'the picker closes even when the save failed');
});
check('review of #1078: a failed upload save offers the files again, ticked in a freshly loaded picker', () => {
    const add = fnSource('_pceAddSlides');
    assert.ok(add.includes('if (!await _pcePersistSlides(ids)) { await _pceOfferUploadedAgain(ids.slice(-take.length)); return; }'));
    const offer = fnSource('_pceOfferUploadedAgain');
    assert.ok(offer.indexOf('await _pceReloadSlideLibrary()') < offer.indexOf('_pceSlidePick = '), 'the grid is not reloaded before the files are ticked');
    assert.ok(offer.includes('add them with + when you’re ready'), 'a canvas drop (no picker) is not told where the files went');
    assert.ok(fnSource('_pceOpenSlideLibrary').includes('await _pceReloadSlideLibrary();'), 'two copies of the library fetch');
    assert.ok(fnSource('_pceReloadSlideLibrary').includes("fetch('/.netlify/functions/content-assets')"));
});
check('review of #1080: the library fetch says whether it loaded; the message reason is only ever an error', () => {
    const reload = fnSource('_pceReloadSlideLibrary');
    assert.ok(reload.includes('return true;') && reload.includes('return false;'), 'the caller cannot tell a failed load');
    assert.ok(reload.includes("if (!res.ok) throw new Error("), 'a failed response loads an empty library as if it worked');
    assert.ok(fnSource('_pceSetSlidesMsg').includes("el.dataset.kind = kind || '';"), 'the message does not record its kind');
});

/** _pceOfferUploadedAgain run for real against a stub DOM: which message, which ticks. */
async function offerAgain(o: { open: boolean; loads: boolean; lib: number[]; uploaded: number[]; msg: string; kind: string; picked?: number[] }) {
    const els: Record<string, any> = {
        'pce-slide-library': { classList: { contains: (c: string) => c === 'hidden' && !o.open } },
        'pce-slides-msg': { textContent: o.msg, dataset: { kind: o.kind } },
    };
    const ctx: any = {
        _pceSlideLib: [], _pceSlidePick: o.picked ?? [], said: null as null | string,
        _pceEl: (id: string) => els[id],
        _pceRenderSlideLibrary: () => {}, footDrawn: 0,
        _pceRenderSlideLibraryFoot: () => { ctx.footDrawn++; },
        _pceReloadSlideLibrary: async () => { if (o.loads) ctx._pceSlideLib = o.lib.map(id => ({ id })); return o.loads; },
        _pceSetSlidesMsg: (t: string) => { ctx.said = t; },
    };
    vm.createContext(ctx);
    vm.runInContext(fnSource('_pceOfferUploadedAgain'), ctx);
    await vm.runInContext(`_pceOfferUploadedAgain(${JSON.stringify(o.uploaded)})`, ctx);
    return { said: String(ctx.said), picked: JSON.stringify(Array.from(ctx._pceSlidePick)), footDrawn: ctx.footDrawn as number };
}
const asyncChecks: Array<[string, () => Promise<void>]> = [
    ['review of #1080: "ticked below" only when every upload is ticked', async () => {
        const ok = await offerAgain({ open: true, loads: true, lib: [7, 201, 202], uploaded: [201, 202], msg: 'Could not save the slides.', kind: 'error' });
        assert.strictEqual(ok.picked, '[201,202]');
        assert.ok(ok.said.startsWith('Could not save the slides. ') && ok.said.includes('ticked below'), ok.said);
        const failed = await offerAgain({ open: true, loads: false, lib: [], uploaded: [201], msg: 'Could not save the slides.', kind: 'error' });
        assert.ok(!failed.said.includes('ticked below'), 'a library that failed to load is said to have the files ticked');
        const missing = await offerAgain({ open: true, loads: true, lib: [201], uploaded: [201, 202], msg: 'Could not save the slides.', kind: 'error' });
        assert.ok(!missing.said.includes('saved in your library and ticked below'), 'a library missing one upload is said to have them all ticked');
    }],
    ['review of #1082: a failed reload clears earlier ticks and redraws Add; a partial reload never points at +', async () => {
        const failed = await offerAgain({ open: true, loads: false, lib: [], uploaded: [201], msg: 'Could not save the slides.', kind: 'error', picked: [7, 8] });
        assert.strictEqual(failed.picked, '[]', 'ticks made before the upload survive behind "Could not load your library."');
        assert.ok(failed.footDrawn > 0, 'the Add button still counts the old ticks');
        assert.ok(failed.said.includes('close this and open it again'), failed.said);
        const partial = await offerAgain({ open: true, loads: true, lib: [201], uploaded: [201, 202], msg: 'Could not save the slides.', kind: 'error', picked: [7] });
        assert.strictEqual(partial.picked, '[201]');
        assert.ok(!partial.said.includes('with +') && partial.said.includes('the ones listed so far are ticked below'), partial.said);
        const none = await offerAgain({ open: true, loads: true, lib: [7], uploaded: [201], msg: 'Could not save the slides.', kind: 'error', picked: [7] });
        assert.strictEqual(none.picked, '[]');
        assert.ok(!none.said.includes('ticked below') && none.said.includes('close this and open it again'), 'nothing ticked, yet the message says ticked below');
    }],
    ['review of #1080: progress text is never quoted as the reason', async () => {
        const r = await offerAgain({ open: false, loads: true, lib: [], uploaded: [201, 202], msg: 'Uploading 2 files…', kind: '' });
        assert.ok(!r.said.includes('Uploading') && r.said.startsWith('The slides couldn’t be saved. '), r.said);
    }],
];

check('review of #1078: a canvas drop checks for a change still landing BEFORE switching the format', () => {
    const at = ws.indexOf('    // Another slide change still landing: say so BEFORE switching the format');
    assert.ok(at > 0, 'the canvas drop has no busy check');
    const after = ws.slice(at);
    assert.ok(after.indexOf('if (_pceSlidesBusy) { _pceSayStillSaving(); return; }') < after.indexOf('await _pceChooseFormat(target.k);'), 'the format switches before the busy check');
});
check('review of #1076: "same card, save still pending" compares the PREVIOUS post id', () => {
    const sync = ws.slice(ws.indexOf('    const card = _pceCardOf(post);\n    // Only a card is mounted'), ws.indexOf('// The two-column stage only earns'));
    const prev = sync.indexOf('const prevPostId = _pceState.postId;');
    assert.ok(prev > 0 && prev < sync.indexOf('_pceState.postId = post.id;'), 'the previous id is read after it is overwritten');
    assert.ok(sync.includes('const sameCardStillPending = prevPostId === post.id && !slideChanged && _pceCardSavePending();'));
});
check('the Media step names a carousel, not "Photo"', () => {
    assert.ok(ws.includes("if (_pceIsCarousel(post)) return `Carousel · ${_pceSlides(post).length} slides`;"));
});
check('edit-brand-card refuses "make a card" on a carousel instead of re-rendering slide 1', () => {
    const guard = edit.indexOf('if (body.create === true && slideAssetId === null && slideCount > 1) {');
    assert.ok(guard > 0, 'no server guard');
    assert.ok(guard < edit.indexOf('const creating = '), 'the guard runs after the create decision');
    assert.ok(edit.includes('contentAssetIds: scheduledPosts.contentAssetIds'), 'the post\'s slides are not read');
});

(async () => {
    for (const [name, fn] of asyncChecks) {
        try { await fn(); passed++; console.log(`  ✓ ${name}`); }
        catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
    }
    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
