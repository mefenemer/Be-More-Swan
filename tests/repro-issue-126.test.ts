// tests/repro-issue-126.test.ts
//
// Prod issue #126 (2026-12-04, org 37, Video Producer chat 215, message 2218): the owner confirmed
// everything and said "Start with Episode 1" (a 2-minute, wide, AI presenter Daniel video over screen
// recordings). The chat replied "I can't create the Episode 1 storyboard from this chat" and listed
// five steps for the owner to do on the Videos tab. "The assistant should do all of this and not the user."
//
// Cause: the engine (readBrief / video-projects create) already takes a presenter, screen recordings
// (screenAssetIds, with the permission tick) and a 2, 5 or 10-minute length, exactly as the New video
// form sends them. But the chat's video_brief_proposal card could only carry 15, 30 or 60 seconds and no
// screen recordings, and the route prompt told the model to "send them there rather than proposing it"
// and that "Your brief card is always 15, 30 or 60 seconds". So the model was right that it couldn't.
//
// The fix: the card carries screenAssetIds (only with a presenter) and a long length (only with a
// presenter AND screen recordings, the same rule as the server's allowsLongLength), shows them, and asks
// for the same permission tick as the form before it plans. The prompt tells the model to offer that card.
//
// Run:  npx tsx tests/repro-issue-126.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readBrief } from '../src/utils/video-producer';
import { PRESENTERS } from '../src/lib/presenters';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// The registry is a browser IIFE: give it a window and let it attach.
const g = globalThis as unknown as { window?: Record<string, any> };
g.window = g.window || {};
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../src/components/disruptive-ui-registry.js');
const briefFromCard = g.window!.DisruptiveUIRegistry?.videoBriefFromCard as ((ui: unknown) => Record<string, any>) | undefined;

const presenter = PRESENTERS[0].id;
const episode1 = {
    type: 'video_brief_proposal',
    message: 'Episode 1: what a Be More Swan assistant does for a small business, walked through on the Episode 1 screens.',
    purpose: 'promo', lengthS: 120, shape: '16:9', voiceover: true,
    presenter, screenAssetIds: [501, 502],
};

check('the card turns a 2-minute presenter walkthrough into a brief the server keeps', () => {
    assert.ok(briefFromCard, 'DisruptiveUIRegistry.videoBriefFromCard is missing');
    const brief = briefFromCard!(episode1);
    assert.strictEqual(brief.lengthS, 120, 'the card cut the 2 minutes');
    assert.deepStrictEqual(brief.screenAssetIds, [501, 502], 'the card dropped the screen recordings');
    assert.strictEqual(brief.presenter?.id, presenter);
    const parsed = readBrief(brief);
    assert.ok(!('error' in parsed), JSON.stringify(parsed));
    if ('error' in parsed) return;
    assert.strictEqual(parsed.brief.lengthS, 120, 'the server cut it to a short video');
    assert.deepStrictEqual(parsed.brief.screenAssetIds, [501, 502]);
});

check('a long length needs a presenter AND screen recordings, like the server', () => {
    assert.ok(briefFromCard);
    const noScreens = briefFromCard!({ ...episode1, screenAssetIds: undefined });
    assert.strictEqual(noScreens.lengthS, 60);
    assert.strictEqual(noScreens.screenAssetIds, undefined);
    const noPresenter = briefFromCard!({ ...episode1, presenter: undefined });
    assert.strictEqual(noPresenter.lengthS, 60);
    assert.strictEqual(noPresenter.screenAssetIds, undefined, 'screens only ever sit beside a presenter');
    assert.strictEqual(briefFromCard!({ ...episode1, lengthS: 45 }).lengthS, 30, 'unknown length → the default');
    assert.deepStrictEqual(briefFromCard!({ ...episode1, screenAssetIds: [3, 3, 'x', -1, 4.5, 7] }).screenAssetIds, [3, 7]);
});

const reg = readFileSync(new URL('../src/components/disruptive-ui-registry.js', import.meta.url), 'utf8');
const card = reg.slice(reg.indexOf('function renderVideoBriefProposalCard'), reg.indexOf('function renderVideoReplanProposalCard'));

check('the card asks for the same permission tick as the form before it plans', () => {
    assert.ok(card.includes('data-vdp-consent'), 'no permission tick on the card');
    assert.ok(card.includes('I have permission to use the people and music in these videos'));
    assert.ok(card.includes('footageConsent: true'), 'the tick is never sent');
});

const orch = readFileSync(new URL('../netlify/functions/chat-orchestrator.ts', import.meta.url), 'utf8');
const route = orch.slice(orch.indexOf('video_producer: {'), orch.indexOf('website_assistant: {'));

check('the prompt offers the card instead of sending them to the New video form', () => {
    assert.ok(route.length > 1000, 'video_producer route not found');
    assert.ok(!route.includes('send them there rather than proposing it'), 'still sends them to the form');
    assert.ok(!route.includes('Your brief card is always 15, 30 or 60 seconds'), 'still says the card is short only');
    assert.ok(route.includes('"screenAssetIds": [<'), 'the brief card shape has no screenAssetIds');
    assert.ok(route.includes('"lengthS": 15 | 30 | 60 | 120 | 300 | 600'), 'the brief card shape has no long length');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
