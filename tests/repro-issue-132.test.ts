// tests/repro-issue-132.test.ts
// Prod #132 (2026-12-11): "Removing one platform deleted the whole post, and it's missing from Archived."
//
// The user asked the Social Media chat to stop a scheduled post going to Facebook. The chat said the
// card "acts only on #6094" (Facebook), but the card it built carried postIds [6094, 6087, 6089] —
// every platform of the cross-post — because a remove always took the whole group, and there was no
// way to name one platform. Pressing Remove cancelled all three (22:01:56). The editor gave no way
// out either: the × on a SCHEDULED tab goes to set-post-platforms, which keeps committed rows and
// answers "Facebook is already scheduled, so it was not removed" ("why can't I delete the fb post tab?").
//
// The three rows were cancelled, which IS the Archived column (get-social-drafts 'archived' family =
// rejected + cancelled; they were its newest rows). The chat then said it could not see them there.
//
// Fixed: remove takes `only` (platforms), the card says which platforms go and which stay, and the
// editor's × on a booked tab moves just that row to Archived.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { postActionFromUiElement, resolvePostActionProposal } from '../src/utils/chat-post-action';

let passed = 0, total = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

function fakeDb(...answers: unknown[][]) {
    const queue = [...answers];
    return {
        select: () => {
            const rows = queue.shift() ?? [];
            const chain: any = {
                from: () => chain, where: () => chain, limit: () => Promise.resolve(rows),
                then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(rows).then(res, rej),
            };
            return chain;
        },
    } as any;
}

// The reporter's rows (org 40, assistant 4, group 27ce6d17…), as they were before the click.
const post6094 = { id: 6094, status: 'scheduled', platform: 'facebook', publishDate: new Date('2026-12-13T17:30:00Z'), caption: 'Most of what you believe about retirement…', crosspostGroupId: '27ce6d17' };
const group = [
    { id: 6087, status: 'scheduled', platform: 'instagram' },
    { id: 6089, status: 'scheduled', platform: 'linkedin' },
    { id: 6094, status: 'scheduled', platform: 'facebook' },
];

async function main() {
    console.log('\nrepro #132 — remove one platform of a scheduled post\n');

    await check('"stop it going to Facebook" is a remove with only: ["facebook"] (was: no way to say it)', () => {
        const r = postActionFromUiElement({ type: 'post_action_proposal', action: 'remove', postId: 6094, only: ['Facebook'] });
        assert.deepStrictEqual(r?.only, ['facebook']);
    });

    await check('the card takes out ONLY #6094 and says Instagram and LinkedIn keep going', async () => {
        const req = postActionFromUiElement({ type: 'post_action_proposal', action: 'remove', postId: 6094, only: ['facebook'] })!;
        const card = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, req, 'Europe/Athens');
        assert.ok(card);
        assert.deepStrictEqual(card!.postIds, [6094], `the click would cancel ${JSON.stringify(card!.postIds)}`);
        assert.deepStrictEqual(card!.platforms, ['facebook']);
        assert.deepStrictEqual([...(card!.keeps ?? [])].sort(), ['instagram', 'linkedin']);
        assert.strictEqual(card!.blocked, null);
    });

    await check('a stored scoped card keeps its scope when the chat is reloaded', async () => {
        const req = postActionFromUiElement({ type: 'post_action_proposal', action: 'remove', postId: 6094, only: ['facebook'] })!;
        const card = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, req);
        const again = postActionFromUiElement(card);
        assert.deepStrictEqual(again?.only, ['facebook']);
    });

    await check('without "only", remove is still the whole post — and the card says so in bold', async () => {
        const card = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, { action: 'remove', postId: 6094, reason: null, when: null });
        assert.deepStrictEqual(card!.postIds, [6094, 6087, 6089]);
        const reg = read('src/components/disruptive-ui-registry.js');
        assert.ok(reg.includes('This removes the whole post — all ${labels.length} platforms'));
    });

    await check('naming a platform the post does not go to removes nothing', async () => {
        const card = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, { action: 'remove', postId: 6094, reason: null, when: null, only: ['x'] });
        assert.deepStrictEqual(card!.postIds, []);
        assert.match(String(card!.blocked), /doesn’t go to that platform/);
    });

    await check('review notes: kept rows in Review are not called "booked"; a scoped card reports the removed row', async () => {
        const inReview = group.map((r) => ({ ...r, status: 'pending_approval' }));
        const named = { ...post6094, id: 6087, platform: 'instagram', status: 'pending_approval' };
        const req = postActionFromUiElement({ type: 'post_action_proposal', action: 'remove', postId: 6087, only: ['facebook'] })!;
        const card = await resolvePostActionProposal(fakeDb([named], inReview), 40, 4, req);
        assert.deepStrictEqual(card!.postIds, [6094]);
        assert.deepStrictEqual(card!.platforms, ['facebook'], 'header names the platform being removed, not the named row');
        assert.strictEqual(card!.keepsBooked, false);
        const booked = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, req);
        assert.strictEqual(booked!.keepsBooked, true);
        const none = await resolvePostActionProposal(fakeDb([post6094], group), 40, 4, { ...req, only: ['x'] });
        assert.deepStrictEqual(none!.platforms, ['x']);
    });

    await check('the chat is told how to drop one platform, and never to promise the others stay without "only"', () => {
        const o = read('netlify/functions/chat-orchestrator.ts');
        assert.ok(o.includes('set "only": ["facebook"] and the card takes out just that platform'));
        assert.ok(o.includes('never tell them other platforms stay unless the card has "only"'));
    });

    await check('the editor × on a booked tab moves just that row to Archived instead of refusing', () => {
        const ws = read('workspace.html');
        const fn = ws.slice(ws.indexOf('async function rqReviewRemovePlatform(id)'), ws.indexOf('\n/**\n * Why this platform cannot publish'));
        assert.ok(fn.includes("const BOOKED_REMOVABLE = ['approved', 'scheduled', 'paused', 'paused_credits', 'failed'];"));
        assert.ok(fn.includes('/.netlify/functions/scheduled-posts?ids=${encodeURIComponent(String(id))}'), 'one row, by id — never the group');
        assert.ok(fn.indexOf('BOOKED_REMOVABLE.includes(post.status)') < fn.indexOf('_pceApplyPlatforms(remaining)'), 'checked before the path that refuses booked rows');
    });

    await check('cancelled posts are in the Archived column (why #6087/#6089/#6094 were there all along)', () => {
        const src = read('src/config/post-status.ts');
        assert.match(src, /archived:\s*\[[^\]]*'cancelled'/);
    });

    console.log(`\n${passed}/${total} passed\n`);
}
main();
