// tests/video-from-blog.test.ts — FR#80 (docs/blog-to-video-plan.md): the Video Producer makes a video from one of the
// workspace's published articles, reading the WHOLE article when it plans (the brief box holds only 1200 characters).
// Proof test for the feature pipeline: fails on the code before FR#80 (no module, no sourceArticle, no SOURCE ARTICLE
// block, no from_blog), passes with it.

import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
/** The text between two markers, asserting both exist (a moved marker must not read as an empty pass). */
function between(src: string, from: string, to: string): string {
    const a = src.indexOf(from);
    assert.ok(a >= 0, `source landmark missing: ${from}`);
    const b = src.indexOf(to, a + from.length);
    assert.ok(b > a, `source landmark missing: ${to}`);
    return src.slice(a, b);
}

(async () => {
    console.log('video-from-blog (FR#80)');
    const path = join(root, 'src/utils/video-from-blog.ts');
    await check('the module exists', () => assert.ok(existsSync(path)));
    const m: any = existsSync(path) ? await import('../src/utils/video-from-blog') : {};

    const para = 'Garlic goes in the ground in October, a hand’s width apart, pointy end up. ';
    const body = `# Spring planting\n\n:::media{asset=12 alt="a"}\n:::\n\n${para.repeat(4)}\n\n![p](asset://3)\n\nWater [weekly](https://e.test) until the shoots show.`;
    const article = { id: 7, title: 'Plant garlic now', summary: 'When and how to plant garlic.', body, url: 'https://shop.test/blog/garlic' };

    await check('readSourceArticle keeps a positive id and drops anything else', () => {
        assert.deepStrictEqual(m.readSourceArticle({ blogPostId: '42' }), { blogPostId: 42 });
        for (const bad of [null, undefined, {}, { blogPostId: 0 }, { blogPostId: -3 }, { blogPostId: 1.5 }, { blogPostId: 'x' }, 'nope']) {
            assert.strictEqual(m.readSourceArticle(bad), null, JSON.stringify(bad));
        }
    });

    await check('briefFromArticle: a short message naming the article, its summary, and "Read the full article" with its link', () => {
        const b = m.briefFromArticle(article);
        assert.strictEqual(b.message, 'A video of my article “Plant garlic now”: When and how to plant garlic.');
        assert.strictEqual(b.cta, 'Read the full article: https://shop.test/blog/garlic');
        assert.deepStrictEqual(b.sourceArticle, { blogPostId: 7 });
        assert.ok(b.message.length >= 10, 'readBrief needs at least 10 characters');
    });

    await check('briefFromArticle with no summary or link still makes a usable brief and no call to action', () => {
        const b = m.briefFromArticle({ id: 3, title: 'Hello', summary: null, url: null });
        assert.ok(b.message.startsWith('A video of my article “Hello”'));
        assert.strictEqual(b.cta, null);
    });

    await check('the SOURCE ARTICLE block carries the article words, without media directives, pictures or link addresses', () => {
        const block: string = m.articleVideoBlock(article);
        assert.ok(block.startsWith('SOURCE ARTICLE'));
        assert.match(block, /never add a claim, number or promise that is not in it/);
        assert.match(block, /Title: Plant garlic now/);
        assert.match(block, /Its link: https:\/\/shop\.test\/blog\/garlic/);
        assert.match(block, /Garlic goes in the ground in October/);
        assert.match(block, /Water weekly until the shoots show\./);
        assert.ok(!block.includes(':::media'), 'media directive left in');
        assert.ok(!block.includes('asset://'), 'picture left in');
        assert.ok(!block.includes('https://e.test'), 'link address left in');
    });

    await check('the article is capped near ARTICLE_VIDEO_CHARS, at a paragraph or sentence', () => {
        const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} says one useful thing about soil.`).join('\n\n');
        const block: string = m.articleVideoBlock({ ...article, body: long });
        const words = block.slice(block.indexOf('The article:\n') + 'The article:\n'.length);
        assert.ok(words.length <= m.ARTICLE_VIDEO_CHARS + 10, `too long: ${words.length}`);
        assert.ok(words.length > m.ARTICLE_VIDEO_CHARS * 0.6, `cut too short: ${words.length}`);
        assert.ok(/\[…\]$/.test(words), 'the cut is marked');
    });

    await check('an article with too few words, or none, gives no block (the brief still carries the video)', () => {
        assert.strictEqual(m.articleVideoBlock({ ...article, body: 'Too short.' }), null);
        assert.strictEqual(m.articleVideoBlock(null), null);
    });

    await check('the chat list names ids and titles, and says what to do when nothing is published', () => {
        const list = m.articlesForVideoChat([{ id: 9, title: 'Plant garlic now', summary: 'When to plant.', url: null, publishedAt: '2026-11-30T10:00:00.000Z' }]);
        assert.match(list, /sourceBlogPostId/);
        assert.match(list, /- id 9: "Plant garlic now" \(published 2026-11-30\) — When to plant\./);
        assert.match(m.articlesForVideoChat([]), /None published yet/);
    });

    // ── The brief and the planner ──
    const vp: any = await import('../src/utils/video-producer');
    const sb: any = await import('../src/lib/storyboard');

    await check('readBrief keeps the article reference (and only a valid one)', () => {
        const ok = vp.readBrief({ message: 'A video of my article “Plant garlic now”', sourceArticle: { blogPostId: 7 } });
        assert.deepStrictEqual(ok.brief.sourceArticle, { blogPostId: 7 });
        const none = vp.readBrief({ message: 'A video about our autumn menu', sourceArticle: { blogPostId: 'x' } });
        assert.ok(!('sourceArticle' in none.brief));
    });

    const promptArgs = (articleBlock: string | null) => ({
        brief: vp.readBrief({ message: 'A video of my article “Plant garlic now”', sourceArticle: { blogPostId: 7 } }).brief,
        businessName: 'Shop', businessFacts: '', library: [], today: '2026-12-02', articleBlock,
    });

    await check('the planner prompt carries the SOURCE ARTICLE block when there is one, right after what it must say', () => {
        const p: string = sb.storyboardUserPrompt(promptArgs(m.articleVideoBlock(article)));
        const must = p.indexOf('WHAT IT MUST SAY:');
        const src = p.indexOf('SOURCE ARTICLE');
        assert.ok(must >= 0 && src > must, 'SOURCE ARTICLE block missing or before the brief');
        assert.match(p, /Garlic goes in the ground in October/);
    });

    await check('without an article the prompt is unchanged', () => {
        const p: string = sb.storyboardUserPrompt(promptArgs(null));
        assert.ok(!p.includes('SOURCE ARTICLE'));
    });

    // ── Wiring (source scans) ──
    const producer = read('src/utils/video-producer.ts');
    await check('planProject reads the article (org-scoped) and hands its block to the planner', () => {
        const plan = between(producer, 'export async function planProject(', '\nexport function sceneLooks(');
        assert.match(plan, /readSourceArticle\(brief\.sourceArticle\)/);
        assert.match(plan, /loadArticleForVideo\(db, p\.organisationId, articleRef\.blogPostId\)/);
        assert.match(plan, /articleBlock,/);
    });

    const fromBlog = read('src/utils/video-from-blog.ts');
    await check('articles are always read within the workspace, and the list never returns the article words', () => {
        const list = between(fromBlog, 'export async function loadPublishedArticles(', '\n}\n');
        assert.match(list, /eq\(blogPosts\.organisationId, organisationId\)/);
        assert.match(list, /eq\(blogPosts\.status, 'published'\)/);
        assert.ok(!list.includes('bodyMarkdown'), 'the picker list must not carry the article body');
        const one = between(fromBlog, 'export async function loadArticleForVideo(', '\n}\n');
        assert.match(one, /eq\(blogPosts\.organisationId, organisationId\)/);
        assert.match(one, /opts\.published && r\.status !== 'published'/);
    });

    const handoff = read('src/utils/video-handoff.ts');
    await check('videoFromBlog: active Video Producer only, published article only, enough words, and a second press returns the first video', () => {
        const fn = between(handoff, 'export async function videoFromBlog(', '\n}\n');
        assert.match(fn, /activeVideoProducer\(db, args\.organisationId\)/);
        assert.match(fn, /loadArticleForVideo\(db, args\.organisationId, args\.blogPostId, \{ published: true \}\)/);
        assert.match(fn, /ARTICLE_MIN_CHARS/);
        assert.ok(fn.indexOf('liveVideoOf(') < fn.indexOf('startProject('), 'an existing video is returned before a new one is started');
        const live = between(handoff, 'async function liveVideoOf(', '\n}\n');
        assert.match(live, /eq\(videoProjects\.organisationId, organisationId\)/);
        assert.match(live, /notInArray\(videoProjects\.status, \['cancelled', 'failed'\]\)/);
        assert.match(live, /'sourceArticle'->>'blogPostId'/);
    });

    const api = read('netlify/functions/video-projects.ts');
    await check('the endpoint: ?articles=1, from_blog behind the video gate, and create checks the article', () => {
        assert.match(api, /if \(qs\.articles\) return json\(200, \{ articles: await loadPublishedArticles\(db, orgId\) \}\)/);
        const gate = api.indexOf('if (!tierCanGenerateVideo(await getActiveTierKeyByOrg(db, orgId))) {');
        assert.ok(gate > 0, 'gate landmark missing');
        assert.ok(api.indexOf("if (action === 'from_blog') {") > gate, 'from_blog must sit after the plan gate');
        const create = between(api, "if (action === 'create') {", "if (action === 'clip_create') {");
        assert.match(create, /checkBriefArticle\(db, orgId, parsed\.brief\)/);
    });

    await check('checkBriefArticle refuses an article that is not this workspace’s published one', () => {
        const fn = between(fromBlog, 'export async function checkBriefArticle(', '\n}\n');
        assert.match(fn, /loadArticleForVideo\(db, organisationId, ref\.blogPostId, \{ published: true \}\)/);
    });

    const videos = read('src/components/assistant-videos.js');
    await check('the New video form offers "Start from one of your articles" and sends the reference', () => {
        assert.match(videos, /Start from one of your articles/);
        assert.match(videos, /\$\{API\}\?articles=1/);
        assert.match(videos, /sourceArticle: \{ blogPostId: Number\(fd\.get\('sourceArticleId'\)\) \}/);
    });

    const studio = read('src/components/blog-studio-modal.js');
    await check('Blog Studio: "Make a video of this article" only on a published article with a Video Producer, via from_blog', () => {
        assert.match(studio, /id="bs-make-video"/);
        const sync = between(studio, 'function syncVideoButton(post) {', '\n  }\n');
        assert.match(sync, /post\.status !== 'published'/);
        assert.match(sync, /videoProducer\(\)/);
        assert.match(studio, /action: 'from_blog', blogPostId: postId/);
    });

    await check('chat: the Video Producer card can carry the article, and the Blog Writer has a "video" action', async () => {
        assert.match(read('src/components/disruptive-ui-registry.js'), /sourceArticle: \{ blogPostId: Number\(ui\.sourceBlogPostId\) \}/);
        const cba: any = await import('../src/utils/chat-blog-action');
        assert.ok(cba.BLOG_ACTIONS.includes('video'));
        const session = read('src/components/chat-session.js');
        assert.match(session, /action: 'from_blog', blogPostId: d\.postId/);
        // The readable sentence first, never the code (review of #1011).
        assert.match(between(session, "d.action === 'video'", "d.action === 'remove'"), /r\.message \|\| r\.error/);
        const orch = read('netlify/functions/chat-orchestrator.ts');
        assert.match(orch, /loadPublishedArticles\(db, orgId, ARTICLE_CHAT_LIMIT\)\.then\(articlesForVideoChat\)/);
        assert.match(orch, /"sourceBlogPostId": <id>/);
        assert.match(orch, /\| "keywords" \| "video",/);
    });

    console.log(`${passed} passed`);
})();
