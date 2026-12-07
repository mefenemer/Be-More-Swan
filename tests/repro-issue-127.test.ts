// tests/repro-issue-127.test.ts
//
// Prod issue #127 (2026-12-04, org 37, Video Producer chat 215, messages 2222–2226): the owner confirmed a
// brief card for "Episode 1" with presenter Daniel, throughout. The storyboard was planned (video_projects 4:
// brief.presenter {id: "daniel", throughout: true}; scenes 1, 5 and 6 of 6 "ai_presenter"). The owner asked
// "why is the AI presenter not selected and visible in the story board". The chat answered that the brief
// "doesn't have Daniel attached yet" and "I can't see the storyboard, so I can't say for certain that Daniel
// will appear".
//
// Causes:
//   1. The chat's YOUR VIDEOS list (video-producer.ts buildVideosSnapshot) listed every scene and its source
//      but never named the presenter, and nothing told the model that list IS the storyboard.
//   2. On the Videos tab a presenter scene, before it is made, was a grey box reading "AI presenter": Daniel's
//      face and name appeared nowhere in the storyboard.
//   3. The chat had promised 2 minutes; without a screen recording the card sends 60 seconds (the server's
//      allowsLongLength rule), and the card said "60 seconds" with no reason.
//
// Run:  npx tsx tests/repro-issue-127.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as vp from '../src/utils/video-producer';

let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// Project 4 as stored on prod (only what matters here).
const brief = { presenter: { id: 'daniel', throughout: true } };
const sb = { scenes: ['ai_presenter', 'stock_video', 'product_photo', 'product_photo', 'ai_presenter', 'ai_presenter'].map((source, i) => ({ id: `s${i + 1}`, source })) };

const presenterWords = (vp as Record<string, unknown>).presenterWords as ((b: unknown, s: unknown) => string) | undefined;

check('the chat\'s video list names the presenter and the scenes they are in', () => {
    assert.ok(typeof presenterWords === 'function', 'video-producer.ts has no presenterWords — the video list never names the presenter');
    const words = presenterWords!(brief, sb);
    assert.match(words, /Daniel/);
    assert.match(words, /throughout/);
    assert.match(words, /scenes 1, 5, 6 of 6/);
});

check('a video with no presenter adds nothing', () => {
    assert.ok(typeof presenterWords === 'function', 'presenterWords missing');
    assert.strictEqual(presenterWords!({}, sb), '');
});

const vpSrc = readFileSync(new URL('../src/utils/video-producer.ts', import.meta.url), 'utf8');
check('buildVideosSnapshot puts the presenter line on each video and says the list is the storyboard', () => {
    const body = vpSrc.slice(vpSrc.indexOf('export async function buildVideosSnapshot'));
    assert.ok(body.includes('presenterWords(brief, sb)'), 'the presenter line is not in the video list');
    assert.ok(body.includes('never say you cannot see a storyboard that is listed'), 'nothing tells the chat it can see the storyboard');
});

const tabSrc = readFileSync(new URL('../src/components/assistant-videos.js', import.meta.url), 'utf8');
check('the Videos tab shows the presenter\'s face and name on their scenes', () => {
    const scene = tabSrc.slice(tabSrc.indexOf('function sceneHtml('), tabSrc.indexOf('function sceneHtml(') + 1500);
    assert.ok(scene.includes('presenterSceneMediaHtml(v, s)'), 'a presenter scene is still a grey "AI presenter" box');
    const fn = tabSrc.slice(tabSrc.indexOf('function presenterSceneMediaHtml'), tabSrc.indexOf('function sceneHtml('));
    assert.ok(fn.includes("PresenterPicker.files(id).thumb"), 'no presenter picture');
});

const cardSrc = readFileSync(new URL('../src/components/disruptive-ui-registry.js', import.meta.url), 'utf8');
check('the brief card says why a 2-minute length became 60 seconds', () => {
    const card = cardSrc.slice(cardSrc.indexOf('function renderVideoBriefProposalCard'));
    assert.ok(card.includes('needs an AI presenter walking through one of your screen recordings'), 'the card drops 2 minutes to 60 seconds without saying why');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
