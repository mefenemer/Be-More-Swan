// tests/blog-settings-handlers.test.ts — the blog-wide settings endpoints, driven in-process (FR#83).
//
// The owner decided (2026-12-03) that only a workspace owner or admin may change a setting for the whole
// blog: the default feature image and renaming / removing a keyword on every article. Any member may
// still ask for a rebuild (refreshOnly), and My Content sends one for the picture's own workspace after
// a delete. tests/blog-default-picture.test.ts pins the wording; this runs the REAL handlers
// (handleBlogDefaultPicture / handleBlogKeywords) with stand-in dependencies, so a reordered check or a
// leaked field fails here, not on a customer's blog. No database.
//
// Run:  npx tsx tests/blog-settings-handlers.test.ts

import assert from 'node:assert';
import { handleBlogDefaultPicture, type BlogDefaultPictureDeps } from '../netlify/functions/blog-default-picture';
import { handleBlogKeywords, type BlogKeywordsDeps } from '../netlify/functions/blog-keywords';
import { BLOG_SETTINGS_FORBIDDEN } from '../src/utils/blog-settings-access';

let passed = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const ACTIVE = 10, OTHER = 20, STRANGER = 30;
const post = (body: unknown) => ({ httpMethod: 'POST', body: JSON.stringify(body) }) as any;
const get = () => ({ httpMethod: 'GET', body: null }) as any;
const parse = (res: any) => ({ status: res.statusCode as number, body: JSON.parse(res.body) });

/** Stand-ins that record every call. `role` is the caller's role in the ACTIVE workspace; they are a
 *  member of OTHER and not of STRANGER. */
function pictureDeps(role: string) {
    const calls: { fn: string; args: unknown[] }[] = [];
    const rec = (fn: string, value: unknown) => async (...args: unknown[]) => { calls.push({ fn, args: args.slice(1) }); return value; };
    const deps = {
        getDb: () => ({}) as any,
        requireTenant: async () => ({ userId: 7, organisationId: ACTIVE, role, assistantAccess: null }) as any,
        requireOrgMembership: (async (_db: unknown, userId: number, orgId: number) => {
            calls.push({ fn: 'requireOrgMembership', args: [userId, orgId] });
            return orgId === OTHER ? { role: 'member' } : null;
        }) as any,
        loadBlogDefaultPicture: rec('loadBlogDefaultPicture', { assetId: 5, name: 'Secret banner', url: 'https://x/5.jpg' }),
        countArticlesWithoutOwnPicture: rec('countArticlesWithoutOwnPicture', { articles: 9, published: 4 }),
        setBlogDefaultPicture: rec('setBlogDefaultPicture', { ok: true }),
        refreshLivePostsWithoutOwnPicture: rec('refreshLivePostsWithoutOwnPicture', { refreshed: 3, failed: 0, left: 2 }),
    } as unknown as BlogDefaultPictureDeps;
    return { deps, calls };
}

function keywordDeps(role: string) {
    const calls: string[] = [];
    const deps = {
        getDb: () => ({}) as any,
        requireTenant: async () => ({ userId: 7, organisationId: ACTIVE, role, assistantAccess: null }) as any,
        listBlogKeywords: async () => { calls.push('list'); return [{ keyword: 'spring', articles: 2, published: 1 }]; },
        renameBlogKeyword: async () => { calls.push('rename'); return { ok: true, articles: 2 }; },
        removeBlogKeyword: async () => { calls.push('remove'); return { ok: true, articles: 2 }; },
    } as unknown as BlogKeywordsDeps;
    return { deps, calls };
}

async function main() {
    console.log('blog-default-picture handler');

    await check('a member cannot set the default: 403 with the owner/admin wording, nothing saved or rebuilt', async () => {
        const { deps, calls } = pictureDeps('member');
        const { status, body } = parse(await handleBlogDefaultPicture(post({ assetId: 5 }), deps));
        assert.strictEqual(status, 403);
        assert.strictEqual(body.error, BLOG_SETTINGS_FORBIDDEN);
        assert.deepStrictEqual(calls.map((c) => c.fn), []);
    });

    await check('a member cannot clear the default either', async () => {
        const { deps, calls } = pictureDeps('viewer');
        const { status } = parse(await handleBlogDefaultPicture(post({ assetId: null }), deps));
        assert.strictEqual(status, 403);
        assert.ok(!calls.some((c) => c.fn === 'setBlogDefaultPicture'));
    });

    for (const role of ['owner', 'admin']) {
        await check(`an ${role} sets it in the active workspace, then the live blog is rebuilt`, async () => {
            const { deps, calls } = pictureDeps(role);
            const { status, body } = parse(await handleBlogDefaultPicture(post({ assetId: 5 }), deps));
            assert.strictEqual(status, 200);
            assert.deepStrictEqual(calls.find((c) => c.fn === 'setBlogDefaultPicture')?.args, [ACTIVE, 5, 7]);
            assert.deepStrictEqual(calls.find((c) => c.fn === 'refreshLivePostsWithoutOwnPicture')?.args[0], ACTIVE);
            assert.strictEqual(body.canManageBlogSettings, true);
            assert.strictEqual(body.default.assetId, 5);
        });
    }

    await check('a member may still rebuild their active workspace (refreshOnly changes no setting)', async () => {
        const { deps, calls } = pictureDeps('member');
        const { status, body } = parse(await handleBlogDefaultPicture(post({ refreshOnly: true }), deps));
        assert.strictEqual(status, 200);
        assert.ok(!calls.some((c) => c.fn === 'setBlogDefaultPicture'));
        assert.strictEqual(calls.find((c) => c.fn === 'refreshLivePostsWithoutOwnPicture')?.args[0], ACTIVE);
        assert.strictEqual(body.left, 2);
        assert.strictEqual(body.canManageBlogSettings, false);
    });

    await check('a non-member naming another workspace gets 403 and nothing is rebuilt', async () => {
        const { deps, calls } = pictureDeps('owner');
        const { status } = parse(await handleBlogDefaultPicture(post({ refreshOnly: true, organisationId: STRANGER }), deps));
        assert.strictEqual(status, 403);
        assert.deepStrictEqual(calls.find((c) => c.fn === 'requireOrgMembership')?.args, [7, STRANGER]);
        assert.ok(!calls.some((c) => c.fn === 'refreshLivePostsWithoutOwnPicture'));
    });

    await check('a junk organisationId gets 403 without a membership lookup', async () => {
        const { deps, calls } = pictureDeps('owner');
        for (const organisationId of ['abc', -1, 2.5]) {
            const { status } = parse(await handleBlogDefaultPicture(post({ refreshOnly: true, organisationId }), deps));
            assert.strictEqual(status, 403, String(organisationId));
        }
        assert.ok(!calls.some((c) => c.fn === 'refreshLivePostsWithoutOwnPicture'));
        assert.ok(!calls.some((c) => c.fn === 'requireOrgMembership'));
    });

    await check("a member's rebuild of another workspace returns ONLY {ok, refreshed, failed, left}", async () => {
        const { deps, calls } = pictureDeps('member');
        const { status, body } = parse(await handleBlogDefaultPicture(post({ refreshOnly: true, organisationId: OTHER }), deps));
        assert.strictEqual(status, 200);
        assert.deepStrictEqual(body, { ok: true, refreshed: 3, failed: 0, left: 2 });
        assert.strictEqual(calls.find((c) => c.fn === 'refreshLivePostsWithoutOwnPicture')?.args[0], OTHER);
        // Its picture and counts are never read for that workspace.
        assert.ok(!calls.some((c) => c.fn === 'loadBlogDefaultPicture' || c.fn === 'countArticlesWithoutOwnPicture'));
    });

    await check('organisationId never lets anyone SET another workspace\'s default (refreshOnly only)', async () => {
        const { deps, calls } = pictureDeps('owner');
        await handleBlogDefaultPicture(post({ assetId: 5, organisationId: OTHER }), deps);
        assert.deepStrictEqual(calls.find((c) => c.fn === 'setBlogDefaultPicture')?.args[0], ACTIVE);
        assert.ok(!calls.some((c) => c.fn === 'requireOrgMembership'));
    });

    await check('GET tells a member they cannot manage it', async () => {
        const { deps } = pictureDeps('member');
        const { status, body } = parse(await handleBlogDefaultPicture(get(), deps));
        assert.strictEqual(status, 200);
        assert.strictEqual(body.canManageBlogSettings, false);
    });

    console.log('blog-keywords handler');

    for (const action of [{ action: 'rename', from: 'spring', to: 'Spring' }, { action: 'remove', keyword: 'spring' }]) {
        await check(`a member cannot ${action.action} a keyword on every article: 403, nothing changed`, async () => {
            const { deps, calls } = keywordDeps('member');
            const { status, body } = parse(await handleBlogKeywords(post(action), deps));
            assert.strictEqual(status, 403);
            assert.strictEqual(body.error, BLOG_SETTINGS_FORBIDDEN);
            assert.deepStrictEqual(calls, []);
        });
    }

    await check('an admin renames it', async () => {
        const { deps, calls } = keywordDeps('admin');
        const { status, body } = parse(await handleBlogKeywords(post({ action: 'rename', from: 'spring', to: 'Spring' }), deps));
        assert.strictEqual(status, 200);
        assert.deepStrictEqual(calls, ['rename', 'list']);
        assert.strictEqual(body.articles, 2);
    });

    await check('a member can still read the list, told they cannot manage it', async () => {
        const { deps } = keywordDeps('member');
        const { status, body } = parse(await handleBlogKeywords(get(), deps));
        assert.strictEqual(status, 200);
        assert.strictEqual(body.keywords.length, 1);
        assert.strictEqual(body.canManageBlogSettings, false);
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
}

main();
