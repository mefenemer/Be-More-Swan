// tests/chat-blog-article-text.test.ts
// FR#81 — "let the Blog Writing Assistant read its own articles' text".
//
// Asked to summarise scheduled article #163, the blog chat answered that it could only see the title
// and keywords. Now an article the user names (#id or title) rides on that turn with its full words.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
let failed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); console.log(`✓ ${name}`); }
    catch (err) { failed++; console.error(`✗ ${name}\n  ${(err as Error).message}`); }
}

(async () => {
    let mod: typeof import('../src/utils/chat-blog-article-text');
    try { mod = await import('../src/utils/chat-blog-article-text'); }
    catch { console.error('✗ src/utils/chat-blog-article-text.ts does not exist — the blog chat cannot read an article'); process.exit(1); }
    const { idsInText, titlesInText, pickArticles, renderArticleText, ARTICLE_TEXT_CHARS, MAX_ARTICLES } = mod;

    const articles = [
        { id: 163, title: 'Hire the Outcome, Not the Software' },
        { id: 170, title: 'Why small cafés win on Instagram' },
        { id: 171, title: 'Tips' },   // too short to match by title
    ];

    await check('"#163" names article 163', () => {
        assert.deepStrictEqual(idsInText('can you summarise my scheduled article #163 please'), [163]);
        assert.deepStrictEqual(idsInText('compare #170 and #163, then #170 again'), [170, 163]);
        assert.deepStrictEqual(idsInText('no number here, nor 163 without a hash'), []);
    });

    await check('an article named by its title is found, ignoring case and curly quotes', () => {
        assert.deepStrictEqual(titlesInText('summarise “hire the outcome, not the software” for me', articles), [163]);
        assert.deepStrictEqual(titlesInText('some tips please', articles), [], 'a short title matched an ordinary word');
    });

    await check('a follow-up that names nothing keeps the article named a moment ago', () => {
        const picked = pickArticles('now make that summary shorter', ['summarise #163', 'thanks'], articles);
        assert.deepStrictEqual(picked, { ids: [163], unknown: [], fromEarlier: true });
        // …but only within the last few messages, and a message that names nothing at all gets nothing.
        assert.deepStrictEqual(pickArticles('write me a new article', [], articles).ids, []);
        assert.deepStrictEqual(pickArticles('shorter', ['#163', 'a', 'b', 'c'], articles).ids, [], 'looked back too far');
    });

    await check('an id that is not this assistant\'s article is reported, never guessed', () => {
        const picked = pickArticles('summarise #999', [], articles);
        assert.deepStrictEqual(picked, { ids: [], unknown: [999], fromEarlier: false });
        assert.match(renderArticleText(picked, []), /#999 is not one of this assistant's articles/);
    });

    await check('a "#" number that is ordinary wording never loses the article named a moment ago', () => {
        // Review finding on #1021: "tip #3" stopped the look-back, so #163's text vanished.
        assert.deepStrictEqual(pickArticles('make tip #3 shorter', ['summarise #163'], articles),
            { ids: [163], unknown: [], fromEarlier: true });
        assert.deepStrictEqual(pickArticles('in #163 make tip #3 about pricing', [], articles),
            { ids: [163], unknown: [], fromEarlier: false });
        // With no article in play the line is there, but tells the model to ignore ordinary wording.
        assert.match(renderArticleText(pickArticles('how do I rank #1 on Google?', [], articles), []), /ignore this line/);
    });

    await check(`at most ${MAX_ARTICLES} articles ride on one turn`, () => {
        assert.strictEqual(pickArticles('#163 #170 #171', [], articles).ids.length, MAX_ARTICLES);
    });

    await check('the block carries the article\'s words — media, links and front matter stripped — and its status', () => {
        const body = '---\nslug: x\n---\nThe first paragraph about [outcomes](https://example.com).\n\n![a photo](https://cdn/x.jpg)\n:::media{id=4}\n\nThe second paragraph.';
        const out = renderArticleText({ ids: [163], unknown: [], fromEarlier: false }, [
            { id: 163, title: 'Hire the Outcome, Not the Software', status: 'scheduled', bodyMarkdown: body },
        ]);
        assert.match(out, /^ARTICLE TEXT/);
        assert.match(out, /#163 "Hire the Outcome, Not the Software" \(booked\)/);
        assert.match(out, /The first paragraph about outcomes\./);
        assert.match(out, /The second paragraph\./);
        assert.doesNotMatch(out, /https:|:::media|slug:/, 'link addresses, media directives or front matter leaked in');
    });

    await check('a very long article is cut at a paragraph and marked, an empty one is said to be empty', () => {
        const para = 'A sentence that goes on for a while. '.repeat(30);
        const long = Array.from({ length: 30 }, () => para).join('\n\n');
        const out = renderArticleText({ ids: [1], unknown: [], fromEarlier: false }, [{ id: 1, title: 'Long one here', status: 'draft', bodyMarkdown: long }]);
        assert.ok(out.length < ARTICLE_TEXT_CHARS + 1500, 'the article was not clipped');
        assert.match(out, /\[…\]/);
        const empty = renderArticleText({ ids: [2], unknown: [], fromEarlier: false }, [{ id: 2, title: 'Empty one here', status: 'draft', bodyMarkdown: '' }]);
        assert.match(empty, /has no text yet/);
    });

    await check('nothing named → nothing added to the turn', () => {
        assert.strictEqual(renderArticleText({ ids: [], unknown: [], fromEarlier: false }, []), '');
    });

    await check('the blog chat route reads the named article every turn and is told it can', () => {
        const orch = readFileSync(path.join(ROOT, 'netlify/functions/chat-orchestrator.ts'), 'utf8');
        const at = orch.indexOf("route.contentSnapshot === 'blog' ? await buildBlogSnapshot(");
        assert.ok(at > 0, 'the blog snapshot line moved');
        assert.match(orch.slice(at, at + 700), /buildArticleTextBlock\(db, orgId, session\.aiAssistantId, typed,/,
            'the blog chat never reads the article the user named');
        assert.match(orch, /READING AN ARTICLE — /, 'the blog prompt does not say it can read a named article');
        assert.match(orch, /never say you can only see titles/);
    });

    if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
})();
