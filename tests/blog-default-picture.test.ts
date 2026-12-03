// tests/blog-default-picture.test.ts — one feature image for every article without its own (FR#83).
//
// A customer asked (support #TK-13) whether one feature image could be used automatically on every
// blog article instead of choosing one per article in Blog Studio. There was no such setting: an
// article without a feature image showed a plain placeholder everywhere. This pins the rule
// (src/utils/blog-default-picture.ts), its use at publish, the list thumbnail, the chat card, and the
// GUI + chat surfaces that set it.
//
// Run:  npx tsx tests/blog-default-picture.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPublishedPayload, refreshQueue } from '../src/utils/blog-publish';
import { pickCardImage } from '../src/utils/blog-card-image';
import { checkDefaultPictureAsset, renderBlogDefaultPictureForChat } from '../src/utils/blog-default-picture';
import { BLOG_SETTINGS_FORBIDDEN, canManageBlogSettings } from '../src/utils/blog-settings-access';
import { blogKeywordCardFrom } from '../src/utils/chat-blog-keywords';
import {
    BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, blogDefaultPictureCardFrom, blogDefaultPictureFromUiElement, refreshBlogDefaultPictureCards,
} from '../src/utils/chat-blog-default-picture';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// A database that knows one default picture (#77) and two library assets.
function fakeDb(defaultId: number | null) {
    const assets: Record<number, { id: number; name: string; attributionName: string | null }> = {
        12: { id: 12, name: 'Own banner', attributionName: null },
        77: { id: 77, name: 'Logo banner', attributionName: null },
    };
    let lastId: number | null = null;
    const db: any = {
        execute: async () => (defaultId ? [{ id: defaultId }] : []),
        select: () => ({
            from: () => ({
                where: () => ({ limit: async () => (lastId && assets[lastId] ? [assets[lastId]] : []) }),
            }),
        }),
    };
    // buildPublishedPayload asks for exactly one asset; note which before it does.
    return { db, ask: (id: number | null) => { lastId = id; } };
}
const post = { title: 'Hello', bodyMarkdown: 'Some words.', metaTitle: null, metaDescription: null, tags: [] as string[] };

async function main() {
    console.log('\nPublish: own picture first, then the blog default\n');

    await check('an article without its own feature image is published with the default, marked isDefault', async () => {
        const f = fakeDb(77); f.ask(77);
        const p = await buildPublishedPayload(f.db, { ...post, featureAssetId: null } as any, 1);
        assert.deepEqual(p.featureImage, { assetId: 77, alt: 'Logo banner', attribution: null, isDefault: true });
    });

    await check('an article WITH its own feature image keeps it — the default never overrides a choice', async () => {
        const f = fakeDb(77); f.ask(12);
        const p = await buildPublishedPayload(f.db, { ...post, featureAssetId: 12 } as any, 1);
        assert.deepEqual(p.featureImage, { assetId: 12, alt: 'Own banner', attribution: null });
    });

    await check('no default set (or no blog_settings table yet) → no feature image, as before', async () => {
        const f = fakeDb(null); f.ask(null);
        const p = await buildPublishedPayload(f.db, { ...post, featureAssetId: null } as any, 1);
        assert.equal(p.featureImage, null);
        const broken: any = { ...f.db, execute: async () => { throw new Error('relation "blog_settings" does not exist'); } };
        const q = await buildPublishedPayload(broken, { ...post, featureAssetId: null } as any, 1);
        assert.equal(q.featureImage, null);
    });

    console.log('\nList thumbnail: the article\'s own first picture beats the default\n');

    await check('a default banner yields to the body\'s first picture on the card', () => {
        const ref = pickCardImage({ featureImage: { assetId: 77, alt: 'Logo', isDefault: true }, html: '<p>x</p><img data-bms-asset="5" alt="Own">' });
        assert.deepEqual(ref, { kind: 'asset', assetId: 5, alt: 'Own' });
    });
    await check('with no body picture, the default fills the card', () => {
        const ref = pickCardImage({ featureImage: { assetId: 77, alt: 'Logo', isDefault: true }, html: '<p>x</p>' });
        assert.deepEqual(ref, { kind: 'asset', assetId: 77, alt: 'Logo' });
    });
    await check('an OWN feature image still wins over the body', () => {
        const ref = pickCardImage({ featureImage: { assetId: 12, alt: 'Own' }, html: '<img data-bms-asset="5">' });
        assert.deepEqual(ref, { kind: 'asset', assetId: 12, alt: 'Own' });
    });

    console.log('\nThe setting\n');

    await check('only a picture from this workspace\'s library can be the default', () => {
        assert.match(checkDefaultPictureAsset(null) || '', /isn’t in your library/);
        assert.match(checkDefaultPictureAsset({ assetType: 'video' }) || '', /must be a picture/);
        assert.equal(checkDefaultPictureAsset({ assetType: 'image' }), null);
    });
    await check('the chat snapshot says whether one is set and how many articles it covers', () => {
        assert.match(renderBlogDefaultPictureForChat({ assetId: 77, name: 'Logo' }, { articles: 3, published: 2 }), /picture #77 "Logo".*3 articles \(2 live\)/);
        assert.match(renderBlogDefaultPictureForChat(null, { articles: 1, published: 0 }), /none set.*1 article \(0 live\)/);
    });

    console.log('\nChat card (blog_default_picture_proposal)\n');

    await check('the model\'s proposal is shape-checked', () => {
        assert.deepEqual(blogDefaultPictureFromUiElement({ type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: 'set', assetId: '#77' }), { op: 'set', assetId: 77 });
        assert.deepEqual(blogDefaultPictureFromUiElement({ type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: 'clear' }), { op: 'clear', assetId: null });
        assert.equal(blogDefaultPictureFromUiElement({ type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: 'set', assetId: 0 }), null);
        assert.equal(blogDefaultPictureFromUiElement({ type: 'blog_keyword_proposal', op: 'set', assetId: 1 }), null);
    });
    await check('the card is built from the library, never the model\'s words', () => {
        const c = blogDefaultPictureCardFrom({ op: 'set', assetId: 77 }, { name: 'Logo banner', assetType: 'image', url: 'https://x/y.png' }, null, { articles: 4, published: 1 });
        assert.equal(c.blocked, null);
        assert.equal(c.name, 'Logo banner');
        assert.equal(c.articles, 4);
    });
    await check('blocked: not in the library, not a picture, already the default, nothing to clear', () => {
        assert.match(blogDefaultPictureCardFrom({ op: 'set', assetId: 9 }, null, null, { articles: 0, published: 0 }).blocked || '', /isn’t in your library/);
        assert.match(blogDefaultPictureCardFrom({ op: 'set', assetId: 9 }, { name: 'v', assetType: 'video', url: null }, null, { articles: 0, published: 0 }).blocked || '', /must be a picture/);
        assert.match(blogDefaultPictureCardFrom({ op: 'set', assetId: 77 }, { name: 'L', assetType: 'image', url: null }, { assetId: 77, name: 'L' }, { articles: 0, published: 0 }).blocked || '', /already/);
        assert.match(blogDefaultPictureCardFrom({ op: 'clear', assetId: null }, null, null, { articles: 0, published: 0 }).blocked || '', /nothing to remove/);
    });
    await check('reopening a conversation: a card whose change was made since says Done', async () => {
        const db: any = { execute: async () => [{ id: 77 }] };
        const msgs = [
            { uiElement: { type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: 'set', assetId: 77, blocked: null } },
            { uiElement: { type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: 'set', assetId: 80, blocked: null } },
        ];
        const out = await refreshBlogDefaultPictureCards(db, 1, msgs);
        assert.equal((out[0].uiElement as any).settled, true);
        assert.equal((out[1].uiElement as any).settled, undefined);
    });

    console.log('\nSurfaces: GUI and chat reach the same endpoint\n');

    const studio = read('src/components/blog-studio-modal.js');
    const orchestrator = read('netlify/functions/chat-orchestrator.ts');
    const registry = read('src/components/disruptive-ui-registry.js');
    const chatSession = read('src/components/chat-session.js');
    const endpoint = read('netlify/functions/blog-default-picture.ts');

    console.log('\nWho may change a setting for the whole blog (owner, 2026-12-03: owners and admins)\n');

    await check('owners and admins only', () => {
        assert.equal(canManageBlogSettings('owner'), true);
        assert.equal(canManageBlogSettings('admin'), true);
        for (const r of ['member', 'viewer', '', null, undefined]) assert.equal(canManageBlogSettings(r as any), false, String(r));
    });
    await check('the chat cards are blocked for anyone else, before the click', () => {
        const pic = blogDefaultPictureCardFrom({ op: 'set', assetId: 77 }, { name: 'L', assetType: 'image', url: null }, null, { articles: 2, published: 1 }, false);
        assert.equal(pic.blocked, BLOG_SETTINGS_FORBIDDEN);
        const kw = blogKeywordCardFrom({ op: 'remove', from: 'wellbeing', to: null }, [{ keyword: 'wellbeing', articles: 2, published: 1 }] as any, false);
        assert.equal(kw.blocked, BLOG_SETTINGS_FORBIDDEN);
        // Not known (a reloaded card) stays as it was; the endpoint still refuses.
        assert.equal(blogKeywordCardFrom({ op: 'remove', from: 'wellbeing', to: null }, [{ keyword: 'wellbeing', articles: 2, published: 1 }] as any).blocked, null);
    });
    await check('both endpoints refuse a change from anyone else; a rebuild stays open', () => {
        const ep = read('netlify/functions/blog-default-picture.ts');
        const kwEp = read('netlify/functions/blog-keywords.ts');
        const gate = ep.indexOf("if (!canManageBlogSettings(ctx.role)) return json(403, { error: BLOG_SETTINGS_FORBIDDEN });");
        assert.ok(gate > ep.indexOf('if (body.refreshOnly !== true) {'), 'inside the change branch, not on refreshOnly');
        assert.ok(kwEp.indexOf("if (!canManageBlogSettings(ctx.role)) return json(403, { error: BLOG_SETTINGS_FORBIDDEN });") > kwEp.indexOf("if (event.httpMethod !== 'POST')"));
        const orch = read('netlify/functions/chat-orchestrator.ts');
        assert.ok(orch.includes('resolveBlogKeywordProposal(db, orgId, blogKeywordReq, { canManage: canManageBlogSettings(ctx.role) })'));
        assert.ok(orch.includes('resolveBlogDefaultPictureProposal(db, orgId, blogDefaultPictureReq, { canManage: canManageBlogSettings(ctx.role) })'));
    });

    console.log('\nRebuilding live articles\n');

    await check('rebuilds all of them, one failure never stops the rest', async () => {
        const seen: number[] = [];
        const r = await refreshQueue({}, 1, [1, 2, 3, 4, 5, 6], 20_000, async (_db, _o, id) => { seen.push(id); if (id === 3) throw new Error('boom'); return true; });
        assert.deepEqual(r, { refreshed: 5, failed: 1, left: 0 });
        assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5, 6]);
    });
    await check('a spent time budget stops new rebuilds and reports how many are left (the caller asks again)', async () => {
        const r = await refreshQueue({}, 1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 30, async () => { await new Promise((ok) => setTimeout(ok, 40)); return true; });
        assert.equal(r.refreshed, 4, 'the four started inside the budget finish');
        assert.equal(r.left, 6);
    });

    const assetsFn = read('netlify/functions/content-assets.ts');
    const defaultUtil = read('src/utils/blog-default-picture.ts');
    const publish = read('src/utils/blog-publish.ts');
    await check('deleting a picture from My Content rebuilds the live articles whose banner it was', () => {
        const del = assetsFn.indexOf('await db.delete(contentAssets).where(eq(contentAssets.id, assetId));');
        assert.ok(del > 0);
        assert.ok(assetsFn.indexOf('refreshLivePostsShowingPicture(db, existing.organisationId, assetId)') > del, 'after the row is gone, so the rebuild falls back');
        assert.ok(publish.includes("(${blogPosts.publishedPayload} -> 'featureImage' ->> 'assetId') = ${String(assetId)}"));
        assert.ok(/refreshLivePostsShowingPicture\(db: any, organisationId: number, assetId: number, budgetMs = 6_000\)/.test(publish), 'inside the DELETE\'s default 10 s');
        assert.ok(assetsFn.includes('blogArticlesLeft'), 'reports what is left');
        assert.ok(read('my-content.js').includes("body: JSON.stringify({ refreshOnly: true, organisationId: d.blogOrganisationId })"), 'My Content finishes the rest, in the picture\'s own workspace');
        assert.ok(assetsFn.includes('blogOrganisationId: existing.organisationId'));
        assert.ok(/requireOrgMembership\(db, ctx\.userId, other\)/.test(endpoint), 'only a workspace the caller belongs to');
        assert.ok(endpoint.indexOf('body.refreshOnly === true && body.organisationId != null') >= 0, 'only for a rebuild, never a change to the setting');
        assert.ok(endpoint.includes('if (otherWorkspace) return json(200, { ok: true, refreshed, failed, left });'), 'another workspace\'s picture and counts are not returned');
    });
    await check('the default picture is kept out of retention, and a purged one is never used', () => {
        assert.ok(defaultUtil.includes('library_kept_at = coalesce(library_kept_at, now()), retention_delete_after = NULL'));
        assert.ok(defaultUtil.includes('AND a.purged_at IS NULL'));
    });
    await check('both clients ask for the next batch while articles are left', () => {
        assert.ok(studio.includes("JSON.stringify({ refreshOnly: true })"));
        assert.ok(chatSession.includes("postActionCall('blog-default-picture', { refreshOnly: true })"));
    });

    await check('Blog setup has a "Default feature image" section, hidden inside an article\'s editor', () => {
        assert.ok(studio.includes('data-bs-sec="default-picture"'));
        assert.ok(studio.includes('#bms-blog-backdrop:not(.bs-setup) [data-bs-sec=default-picture],'));
        assert.ok(studio.includes(':not([data-bs-sec=default-picture]){display:none;}'));
        assert.ok(/setupTab\.sections = \[defaultPicture, keywords, search, widget\]/.test(studio), 'moves into the Blog setup tab');
        assert.ok(studio.includes("api('blog-default-picture', { method: 'POST'"));
    });
    await check('an article\'s Feature image card shows the default and offers "use on every article"', () => {
        assert.ok(studio.includes('renderFeature(res.body.feature, res.body.defaultFeature)'));
        assert.ok(studio.includes('id="bs-feature-make-default"'));
        assert.ok(/state\.hasFeature = own \|\| dflt;/.test(studio), 'no "no feature image" question when the default will be used');
    });
    await check('changing the default rebuilds the live articles without their own picture', () => {
        assert.ok(endpoint.includes('refreshLivePostsWithoutOwnPicture(db, orgId, { budgetMs: 18_000 })'));
    });
    await check('the chat can propose it, the card renders, and its click posts to the same endpoint', () => {
        assert.ok(orchestrator.includes('DEFAULT FEATURE IMAGE —'));
        assert.ok(orchestrator.includes('"type": "blog_default_picture_proposal"'));
        assert.ok(orchestrator.includes('blogAction ?? blogKeyword ?? blogDefaultPicture ??'));
        assert.ok(registry.includes("register('blog_default_picture_proposal', renderBlogDefaultPictureProposalCard)"));
        assert.ok(chatSession.includes("postActionCall('blog-default-picture'"));
        assert.ok(chatSession.includes("container.addEventListener('blog:defaultPicture', onBlogDefaultPicture)"));
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}\n`);
}

main();
