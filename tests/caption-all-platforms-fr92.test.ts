// tests/caption-all-platforms-fr92.test.ts
// FR#92 — "update one caption across all platforms at once": the chat's suggested caption, beside a post
// open in the editor, can go to this platform only (as before, #83) or to every platform of the post,
// each other one re-written to suit its platform by rewrite-post-text `adapt`.
//
// What could quietly regress:
//   · #83 coming back: a caption written for one platform fanned out verbatim, or by default
//   · the adaptation inventing facts, or adding hashtags, or working on the row's own old caption
//   · the card claiming "added to all" when a platform failed
//   · a platform that has already gone out being rewritten
//
// Run:  npx tsx tests/caption-all-platforms-fr92.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { process.exitCode = 1; console.log(`  ✗ ${name}\n    ${err instanceof Error ? err.message : err}`); }
}

const rewrite = read('netlify/functions/rewrite-post-text.ts');
const ws = read('workspace.html');
const reg = read('src/components/disruptive-ui-registry.js');
const chat = read('netlify/functions/chat-orchestrator.ts');

check('rewrite-post-text has an `adapt` action that rewrites the GIVEN caption for this row\'s platform', () => {
    assert.ok(rewrite.includes("'longer', 'adapt'];"), 'adapt is not a valid action');
    assert.ok(rewrite.includes("? displayCaption(typeof body.from === 'string' ? body.from : '') || ''"), 'adapt works on the row\'s own caption, not the new one');
    assert.ok(rewrite.includes("adapt: 'caption'"), 'adapt may only write the caption');
});

check('the adaptation keeps the facts: no new claims, no hashtags, within the platform limit', () => {
    const i = rewrite.indexOf("case 'adapt':");
    assert.ok(i > 0);
    const block = rewrite.slice(i, i + 900);
    assert.match(block, /Do NOT add facts, figures, names, '\s*\+ `prices, quotes, offers or claims/);
    assert.match(block, /do NOT add hashtags/);
    assert.match(block, /Stay within \$\{limit\} characters/);
});

check('#83 holds: the open platform still gets the exact words through onlyThis, and only "all" fans out', () => {
    const i = ws.indexOf('async function _pceApplyChatCaption(');
    assert.ok(i > 0);
    const fn = ws.slice(i, ws.indexOf('\n}\n', i));
    assert.ok(fn.includes('await rqReviewSaveAmend({ onlyThis: true });'), 'the open platform is no longer saved on its own');
    assert.ok(fn.includes('if (!allPlatforms) return { platforms: 1 };'), 'a plain press fans out');
    assert.ok(fn.includes('return _pceAdaptCaptionToSiblings(caption, post.platform);'));
});

check('only the other platforms that can still be edited are rewritten, each through `adapt`, then saved', () => {
    assert.ok(ws.includes(".filter((id) => id !== own && _pceIsEditablePost(_rqPostCache[id]))"), 'a published platform could be rewritten');
    assert.ok(ws.includes("body: JSON.stringify({ postId: s.id, action: 'adapt', from: caption, fromPlatform }),"));
    assert.ok(ws.includes("body: JSON.stringify({ caption: d.caption }),"), 'the adapted caption is never saved, or overwrites hashtags/link');
    assert.ok(ws.includes('otherPlatforms: (forPostId) => _pceCaptionSiblings(forPostId).map((s) => s.platform),'), 'the card can\'t know the other platforms');
});

check('the card offers "only" and "all N platforms" side by side, and never claims a failed one', () => {
    assert.ok(reg.includes("typeof target.otherPlatforms === 'function' ? target.otherPlatforms("));
    assert.ok(reg.includes('Add to all ${others.length + 1} platforms'));
    assert.ok(reg.includes("allPlatforms: all });"), 'the press never says which button');
    assert.ok(reg.includes("couldn’t be rewritten; edit"), 'a failed platform would be reported as done');
});

check('review of #1098: over-limit platforms are named, siblings follow the caption\'s own platform, the pop-up chat offers it too', () => {
    assert.ok(ws.includes('if (d.overLimit) over.push(s.platform);'), 'a caption over the platform limit is claimed as suited');
    assert.ok(reg.includes('is still over'), 'the card never says a platform is over its limit');
    assert.ok(reg.includes('target.otherPlatforms(ui.forPostId == null ? null : Number(ui.forPostId))'), 'the platforms named follow whichever tab is open');
    assert.ok(ws.includes('otherPlatforms: (forPostId) => _pceCaptionSiblings(forPostId).map((s) => s.platform),\n            apply: _pceApplyChatCaption,'), 'the pop-up chat has no "all platforms" button');
});

check('the chat knows the card can add it to every platform, and drafts for the open one', () => {
    assert.ok(chat.includes('The card has an "Add to all platforms" button as well'));
    // Review of #1098: only when the post really has other editable platforms, never a button that isn't there.
    assert.ok(chat.includes('target.otherPlatforms && target.otherPlatforms.length'));
    assert.ok(chat.includes('].filter(Boolean).join'), 'an empty line would be left in the prompt');
    assert.ok(chat.includes('still draft it for this post'));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
