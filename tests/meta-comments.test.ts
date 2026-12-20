// tests/meta-comments.test.ts
// Facebook Page and Instagram comments on the Comments tab (docs/engage-tab-plan.md step 4).
// Pins: the switch gates the scopes and every read and write; the parsers keep other people's
// comments and spot the account's own replies; reads are GETs on the account's own posts; the only
// write is one reply under one comment; Meta's refusals become plain words. Fetch is stubbed —
// nothing reaches Meta.
// Run:  npx tsx tests/meta-comments.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    COMMENT_SCOPES, fetchFacebookComments, fetchInstagramComments, metaCommentsEnabled, parseFacebookComments, parseInstagramComments,
    postMetaReply, withCommentScopes,
} from '../src/utils/meta-comments';
import { commentView } from '../src/utils/page-comments';

let passed = 0;
let total = 0;
let queue: Promise<void> = Promise.resolve();
function check(name: string, fn: () => void | Promise<void>): void {
    total++;
    queue = queue.then(async () => {
        try { await fn(); passed++; console.log(`  ✓ ${name}`); }
        catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
    });
}
const root = path.resolve(__dirname, '..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

type Call = { url: string; init?: RequestInit };
async function withFetch(responder: (url: string, init?: RequestInit) => Response, fn: (calls: Call[]) => Promise<void>) {
    const real = globalThis.fetch;
    const calls: Call[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url: String(url), init }); return responder(String(url), init); }) as typeof fetch;
    try { await fn(calls); } finally { globalThis.fetch = real; }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

console.log('\n──── the switch ────');

check('off unless META_COMMENTS_ENABLED is exactly "true"', () => {
    assert.strictEqual(metaCommentsEnabled({}), false);
    assert.strictEqual(metaCommentsEnabled({ META_COMMENTS_ENABLED: '1' }), false);
    assert.strictEqual(metaCommentsEnabled({ META_COMMENTS_ENABLED: 'true' }), true);
});

check('the comment permissions are asked for only when switched on, never twice', () => {
    const base = 'pages_show_list,pages_read_engagement';
    assert.strictEqual(withCommentScopes(base, false), base);
    assert.strictEqual(withCommentScopes(base, true), `${base},${COMMENT_SCOPES.join(',')}`);
    assert.strictEqual(withCommentScopes(`${base},pages_manage_engagement`, true).split(',').filter((s) => s === 'pages_manage_engagement').length, 1);
    assert.match(read('netlify/functions/meta-oauth.ts'), /withCommentScopes\(withMessagingScopes\(BASE_SCOPES, messagingEnabled\(\)\), metaCommentsEnabled\(\)\)/);
});

check('every Meta path in the Comments tab checks the switch', () => {
    const pc = read('src/utils/page-comments.ts');
    assert.match(pc, /const metaGroups = metaCommentsEnabled\(\) \? await loadMetaPosts/);
    assert.match(pc, /async function postMetaCommentReply[\s\S]*if \(!metaCommentsEnabled\(\)\) return/);
    assert.match(read('netlify/functions/ingest-linkedin-insights.ts'), /if \(metaCommentsEnabled\(\)\) \{/);
});

console.log('\n──── reading comments ────');

const PAGE = '1111';
const IG = '1784';

check('Facebook: other people’s comments kept, the Page’s own skipped, its reply marks the comment answered', () => {
    const r = parseFacebookComments({ data: [
        { id: 'c1', message: 'Do you work with sole traders?', created_time: '2026-12-19T10:00:00+0000', from: { id: '9' }, comments: { data: [{ id: 'r1', message: 'Yes we do!', from: { id: PAGE } }] } },
        { id: 'c2', message: 'Our own note', from: { id: PAGE } },
        { id: 'c3', message: '   ', from: { id: '9' } },
        { id: 'c4', message: 'Love this', from: { id: '8' } },
    ] }, PAGE);
    assert.deepStrictEqual(r.toKeep.map((c) => c.id), ['c1', 'c4']);
    assert.strictEqual(r.toKeep[0].createdAt?.toISOString(), '2026-12-19T10:00:00.000Z');
    assert.strictEqual(r.answered.get('c1')?.id, 'r1');
    assert.ok(!r.answered.has('c4'));
    assert.deepStrictEqual(parseFacebookComments(null, PAGE).toKeep, []);
});

check('Instagram: replies live under `replies`; the account’s own reply marks it answered', () => {
    const r = parseInstagramComments({ data: [
        { id: 'i1', text: 'Where are you based?', timestamp: '2026-12-19T09:00:00+0000', from: { id: '55' }, replies: { data: [{ id: 'ir1', text: 'Bristol!', from: { id: IG } }] } },
        { id: 'i2', text: 'Nice', from: { id: '56' }, replies: { data: [{ id: 'ir2', text: 'someone else', from: { id: '57' } }] } },
    ] }, IG);
    assert.deepStrictEqual(r.toKeep.map((c) => c.id), ['i1', 'i2']);
    assert.strictEqual(r.answered.get('i1')?.text, 'Bristol!');
    assert.ok(!r.answered.has('i2'), 'a reply by someone else is not an answer');
});

check('reads are GETs on the post’s comments edge', async () => {
    await withFetch(() => json({ data: [] }), async (calls) => {
        const fb = await fetchFacebookComments('TOKEN', '1111_222');
        const ig = await fetchInstagramComments('TOKEN', '1799');
        assert.ok(fb.ok && ig.ok);
        assert.strictEqual(calls.length, 2);
        assert.match(calls[0].url, /\/1111_222\/comments\?filter=toplevel/);
        assert.match(calls[1].url, /\/1799\/comments\?/);
        for (const c of calls) assert.strictEqual(c.init?.method, 'GET');
    });
});

check('a refused read reports what Meta said', async () => {
    await withFetch(() => json({ error: { code: 10, message: 'Requires pages_read_user_content' } }, 403), async () => {
        const r = await fetchFacebookComments('TOKEN', '1111_222');
        assert.ok(!r.ok && r.failure.status === 403 && r.failure.code === 10 && /pages_read_user_content/.test(r.failure.message));
    });
});

console.log('\n──── replying ────');

check('Facebook reply: one POST to /{comment-id}/comments with the message', async () => {
    await withFetch(() => json({ id: 'new1' }), async (calls) => {
        const r = await postMetaReply('facebook', 'TOKEN', 'c1', 'Yes, we do.');
        assert.deepStrictEqual(r, { ok: true, id: 'new1' });
        assert.strictEqual(calls.length, 1);
        assert.match(calls[0].url, /\/c1\/comments$/);
        assert.strictEqual(calls[0].init?.method, 'POST');
        const body = new URLSearchParams(String(calls[0].init?.body));
        assert.strictEqual(body.get('message'), 'Yes, we do.');
    });
});

check('Instagram reply: one POST to /{comment-id}/replies', async () => {
    await withFetch(() => json({ id: 'r9' }), async (calls) => {
        const r = await postMetaReply('instagram', 'TOKEN', 'i1', 'Bristol!');
        assert.ok(r.ok);
        assert.match(calls[0].url, /\/i1\/replies$/);
    });
});

check('a 5xx or no answer is unconfirmed; a refusal is not, and says what to do', async () => {
    await withFetch(() => json({}, 502), async () => {
        const r = await postMetaReply('facebook', 'T', 'c1', 'x');
        assert.ok(!r.ok && r.unconfirmed);
    });
    await withFetch(() => { throw new Error('network'); }, async () => {
        const r = await postMetaReply('instagram', 'T', 'c1', 'x');
        assert.ok(!r.ok && r.unconfirmed);
    });
    await withFetch(() => json({ error: { code: 190, message: 'expired' } }, 400), async () => {
        const r = await postMetaReply('facebook', 'T', 'c1', 'x');
        assert.ok(!r.ok && !r.unconfirmed && /Reconnect/.test(r.error));
    });
    await withFetch(() => json({ error: { code: 200, message: 'perm' } }, 403), async () => {
        const r = await postMetaReply('instagram', 'T', 'c1', 'x');
        assert.ok(!r.ok && !r.unconfirmed && /allow comment access/.test(r.error));
    });
});

check('the module never likes, hides, deletes or comments anywhere but under a comment', () => {
    const src = read('src/utils/meta-comments.ts');
    assert.strictEqual((src.match(/method: 'POST'/g) ?? []).length, 1, 'exactly one write');
    assert.ok(!/\/likes|is_hidden|method: 'DELETE'|\/feed|\/media_publish/.test(src));
});

console.log('\n──── the tab ────');

check('a Facebook comment opens the post and says Facebook', () => {
    const row = {
        id: 1, organisationId: 1, aiAssistantId: 2, connectionId: 3, scheduledPostId: 4, platform: 'facebook', commentUrn: 'c1', objectUrn: '1111_222',
        authorUrn: '9', body: 'Hi', commentedAt: null, draftReply: null, status: 'new', repliedVia: null, replyText: null, replyCommentUrn: null,
        decidedBy: null, decidedAt: null, createdAt: new Date('2026-12-19T10:00:00Z'), updatedAt: new Date('2026-12-19T10:00:00Z'),
    } as Parameters<typeof commentView>[0];
    const v = commentView(row, 'Our post', 'https://www.facebook.com/1111/posts/222');
    assert.strictEqual(v.platform, 'facebook');
    assert.strictEqual(v.linkedInUrl, null);
    assert.strictEqual(v.openUrl, 'https://www.facebook.com/1111/posts/222');
    assert.strictEqual(commentView({ ...row, repliedVia: 'instagram', platform: 'instagram' }).repliedVia, 'instagram');
    assert.strictEqual(commentView(row, null, 'javascript:alert(1)').openUrl, null);
    const ui = read('src/components/assistant-comments.js');
    assert.match(ui, /Open on \$\{esc\(nameOf\(c\)\)\}/);
    assert.match(ui, /title: `Post this reply on \$\{nameOf\(c\)\}\?`/);
});

check('the database accepts Facebook and Instagram rows', () => {
    const sqlFile = read('db/z-page-comments-meta.sql');
    assert.match(sqlFile, /platform IN \('linkedin', 'facebook', 'instagram'\)/);
    assert.match(sqlFile, /replied_via IN \('app', 'linkedin', 'facebook', 'instagram'\)/);
    assert.match(read('db/schema.ts'), /page_comments_platform_check", sql`\$\{t\.platform\} IN \('linkedin','facebook','instagram'\)`/);
});

check('Instagram: the account’s own reply is also recognised by its @username', () => {
    const r = parseInstagramComments({ data: [
        { id: 'i1', text: 'Hi', from: { id: '55', username: 'Fan' }, replies: { data: [{ id: 'ir1', text: 'Thanks!', from: { id: 'other-scoped-id', username: 'BeMoreSwan' } }] } },
        { id: 'i2', text: 'Our own caption note', from: { id: 'x', username: 'bemoreswan' } },
    ] }, IG, '@bemoreswan');
    assert.deepStrictEqual(r.toKeep.map((c) => c.id), ['i1']);
    assert.strictEqual(r.answered.get('i1')?.id, 'ir1');
});

check('the Meta SQL waits for the table, and sync stops at its deadline', () => {
    assert.match(read('db/z-page-comments-meta.sql'), /to_regclass\('public\.page_comments'\) IS NULL/);
    assert.match(read('src/utils/page-comments.ts'), /if \(Date\.now\(\) > deadline\) \{ total\.posts \+= g\.posts\.length; total\.skippedForTime/);
    const ingest = read('netlify/functions/ingest-linkedin-insights.ts');
    assert.match(ingest, /if \(Date\.now\(\) > metaDeadline\)/);
    assert.match(ingest, /'23514'/);
});

queue.then(() => {
    console.log(`\n${passed}/${total} passed`);
    if (passed !== total) process.exit(1);
});
