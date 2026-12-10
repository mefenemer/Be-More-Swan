// tests/carousel-photos-fr90.test.ts
// FR#90 — "make a carousel from my own photos": one of the workspace's My Content photos per numbered
// point, picked in order, each point's words drawn over its photo; the cover (and closing slide) stay branded.
//
// What could quietly regress:
//   · a photo slide reworded later (edit-brand-card, edit-carousel-slides) silently turning into a plain card
//   · another workspace's photo being drawn (the photo must be read through this org's own row)
//   · the wrong number of photos accepted, or a WebP/HEIC drawn blank instead of refused
//   · the chat card making (and charging for) a carousel without the user picking photos
//
// Run:  npx tsx tests/carousel-photos-fr90.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { process.exitCode = 1; console.log(`  ✗ ${name}\n    ${err instanceof Error ? err.message : err}`); }
}

(async () => {
    await check('a library row is a usable photo only when it is a JPG/PNG/GIF image with a file', async () => {
        const { cardPhotoProblem, cardPhotoMime } = await import('../src/lib/card-photo');
        assert.equal(cardPhotoProblem({ assetType: 'image', mimeType: 'image/jpeg', storageKey: 'k' }), null);
        assert.equal(cardPhotoProblem({ assetType: 'image', mimeType: 'image/png', externalUrl: 'https://x/y.png' }), null);
        assert.equal(cardPhotoMime({ name: 'Shop front.JPG' }), 'image/jpeg');
        assert.match(String(cardPhotoProblem({ assetType: 'image', mimeType: 'image/webp', storageKey: 'k', name: 'a.webp' })), /WEBP the slides can’t use/);
        assert.match(String(cardPhotoProblem({ assetType: 'video', mimeType: 'video/mp4', storageKey: 'k' })), /not videos/);
        assert.match(String(cardPhotoProblem(undefined)), /isn’t in your library/);
        assert.match(String(cardPhotoProblem({ assetType: 'image', mimeType: 'image/jpeg', storageKey: 'k', purgedAt: new Date() })), /deleted/);
        // Review of #1099: a turned-down file never becomes a slide.
        assert.match(String(cardPhotoProblem({ assetType: 'image', mimeType: 'image/jpeg', storageKey: 'k', status: 'rejected', name: 'x.jpg' })), /turned down/);
    });

    await check('review of #1099: a typed URL goes through the guarded fetch; photos are checked before any task or model call', () => {
        const src = read('src/lib/card-photo.ts');
        assert.ok(src.includes('await safeFetchBinary(url, { maxBytes: CARD_PHOTO_MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS })'), 'a member-typed URL is fetched unguarded');
        assert.ok(!/await fetch\(url/.test(src), 'a plain fetch is still there');
        const mc = read('netlify/functions/make-carousel.ts');
        const pre = mc.indexOf('const problem = await cardPhotosProblem(db, orgId, photoIds);');
        assert.ok(pre > 0 && pre < mc.indexOf('hasTaskCapacity(db, orgId)') && pre < mc.indexOf('writeCarouselCopy(String('), 'a bad photo is found only after the model call');
        assert.ok(mc.includes('texts.items.length > MAX_PHOTO_POINTS'), 'a long list could run past 26 s');
        assert.ok(mc.includes('if (Date.now() > photosBy) throw'), 'queued reads keep starting after the deadline');
        assert.ok(mc.includes('Math.min(PHOTO_COPY_DEADLINE_MS, carouselCopyDeadlineMs('));
    });

    await check('the photo is read through THIS workspace\'s own row', () => {
        const src = read('src/lib/card-photo.ts');
        assert.ok(src.includes('eq(contentAssets.id, assetId), eq(contentAssets.organisationId, orgId)'), 'another workspace\'s photo could be drawn');
    });

    await check('renderBrandCard draws the words over the photo (the photo shows; the card is not the brand colour)', async () => {
        const { renderBrandCard } = await import('../src/lib/brand-card');
        const { normalizeBrandKit } = await import('../src/utils/brand-kit');
        // A 2×2 pure-red PNG as the "photo".
        const red = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAeBgEDtV5W4QAAAABJRU5ErkJggg==';
        const kit = normalizeBrandKit({ primaryColor: '#0f766e' });
        const withPhoto = await renderBrandCard({ headline: '1. Book ahead', subline: 'It saves the wait.', kit, aspectRatio: '1:1', photo: red });
        const plain = await renderBrandCard({ headline: '1. Book ahead', subline: 'It saves the wait.', kit, aspectRatio: '1:1' });
        assert.ok(withPhoto.png.length > 1000);
        assert.notDeepEqual(withPhoto.png, plain.png, 'the photo was ignored');
        // Anything that isn't a PNG/JPEG/GIF data URI is ignored rather than handed to the renderer.
        const bogus = await renderBrandCard({ headline: '1. Book ahead', subline: 'It saves the wait.', kit, aspectRatio: '1:1', photo: 'https://evil.example/x.png' });
        assert.deepEqual(bogus.png, plain.png);
    });

    await check('make-carousel takes one photo per numbered point, refuses the wrong count, puts photo i on item i', () => {
        const src = read('netlify/functions/make-carousel.ts');
        assert.ok(src.includes('if (photoIds && photoIds.length !== texts.items.length)'), 'the wrong number of photos is accepted');
        assert.ok(src.includes('photo: photos && i >= 1 && i <= photos.length ? photos[i - 1] : null,'), 'the cover or closing slide gets a photo, or the order is off');
        assert.ok(src.includes('error: err instanceof CardPhotoError ? err.message :'), 'a photo that can\'t be used is not refused with its reason');
        // Checked before any task is spent: the count before hasTaskCapacity; the photos before drawing.
        assert.ok(src.indexOf('photoIds.length !== texts.items.length') < src.indexOf('hasTaskCapacity(db, orgId)'));
        assert.ok(src.indexOf("'error' in photoResult") < src.indexOf('renderAndPersistBrandCard(db, {'));
    });

    await check('the photo is remembered on the card, and a reword redraws over it', () => {
        assert.ok(read('src/lib/media-persist.ts').includes('...(params.photo ? { photoAssetId: params.photo.assetId } : {})'));
        const card = read('netlify/functions/edit-brand-card.ts');
        assert.ok(card.includes('photo = await loadCardPhoto(db, ctx.organisationId, photoAssetId)'), 'editing a photo slide drops its photo');
        assert.ok(card.includes('...(photoAssetId ? { photoAssetId } : {})'));
        const slides = read('netlify/functions/edit-carousel-slides.ts');
        assert.ok(slides.includes('const photo = photoAssetId ? await loadCardPhoto(db, orgId, photoAssetId) : null;'), 'a chat reword drops the photo');
        assert.ok(slides.includes('...(photoAssetId ? { photoAssetId } : {})'));
    });

    await check('the editor picks one photo per point, in order, and only drawable ones', () => {
        const ws = read('workspace.html');
        assert.ok(ws.includes('id="pce-carousel-photos-go" onclick="_pceOpenCarouselPhotos()"'));
        assert.ok(ws.includes("make.disabled = st.busy || st.pick.length !== st.need;"), 'Make is pressable with the wrong number of photos');
        assert.ok(ws.includes("const ok = await _pceMakeCarousel({ photoAssetIds: st.pick.slice(), closingSlide: st.closingSlide });"));
        assert.ok(ws.includes("...(Array.isArray(opts.photoAssetIds) ? { photoAssetIds: opts.photoAssetIds } : {}),"));
        assert.ok(ws.includes("${usable ? `onclick=\"_pceToggleCarouselPhoto(${a.id})\"` : 'disabled'}"), 'a WebP could be picked');
        // Review of #1099: picks belong to one post and list; turned-down files aren't offered; the 10-point limit.
        assert.ok(ws.includes("if (!post || post.id !== st.postId || _pceListItemCount(post.caption) !== st.need) {"), 'old picks could be sent for another post');
        assert.ok(ws.includes("&& a.status !== 'rejected' && a.provider !== 'brand_card'"), 'a turned-down photo is offered');
        assert.ok(ws.includes('if (need > _PCE_MAX_PHOTO_POINTS) {'));
    });

    await check('the chat card with photos only opens the picker: nothing is made or charged on its press', async () => {
        const { postActionFromUiElement } = await import('../src/utils/chat-post-action');
        const r = postActionFromUiElement({ type: 'post_action_proposal', action: 'carousel', postId: 5, photos: true });
        assert.equal(r?.photos, true, 'the photos choice is dropped from the proposal');
        assert.equal(postActionFromUiElement({ type: 'post_action_proposal', action: 'approve', postId: 5, photos: true })?.photos, undefined);
        const cs = read('src/components/chat-session.js');
        const i = cs.indexOf("if (d.action === 'carousel' && d.photos === true) {");
        assert.ok(i > 0 && i < cs.indexOf("document.dispatchEvent(new CustomEvent('post:actionStarting'"), 'the photos press runs make-carousel');
        assert.ok(cs.slice(i, i + 600).includes("new CustomEvent('post:pickCarouselPhotos'"));
        assert.ok(read('workspace.html').includes("document.addEventListener('post:pickCarouselPhotos'"));
        assert.ok(read('src/components/disruptive-ui-registry.js').includes("photos: ui.action === 'carousel' && ui.photos === true,"));
        assert.ok(read('netlify/functions/chat-orchestrator.ts').includes('add "photos": true'));
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
