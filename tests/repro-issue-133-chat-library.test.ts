// tests/repro-issue-133-chat-library.test.ts
// Issue #133 follow-up (owner, 2026-12-18): with a carousel open, the Social chat listed only the 30 newest
// My Content pictures. A workspace that had made more since (Angela's branded slides were days old) could not
// get an older one back by chat: the prompt told the model only listed numbers exist. Now any picture the user
// names in their message — by "#N" or by a word of its name ("the retirement slides") — is looked up in the
// whole library (still the org's own, unpurged, right media) and listed first, ahead of the newest 30.
// Run:  npx tsx tests/repro-issue-133-chat-library.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as cs from '../src/utils/carousel-slides';

let passed = 0;
function check(name: string, fn: () => void) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const orch = readFileSync(new URL('../netlify/functions/chat-orchestrator.ts', import.meta.url), 'utf8');
const lookup = (cs as any).libraryLookupFromMessage as undefined | ((m: string) => { ids: number[]; words: string[] });
const merge = (cs as any).mergeLibraryPictures as undefined | ((a: cs.LibraryPicture[], b: cs.LibraryPicture[]) => cs.LibraryPicture[]);

check('a "#N" the user names is looked up, whatever its age', () => {
    assert.ok(lookup, 'libraryLookupFromMessage is missing');
    assert.deepStrictEqual(lookup!('use my photos #3018 and # 3020, then #3018 again').ids, [3018, 3020]);
});

check('words from their message are looked up in names; filler words are not', () => {
    assert.ok(lookup, 'libraryLookupFromMessage is missing');
    const { words } = lookup!('Please put the branded Retirement slides back on this post');
    assert.deepStrictEqual(words, ['retirement']);
    assert.deepStrictEqual(lookup!("my shop-front photo").words, ['shop', 'front']);
    assert.deepStrictEqual(lookup!('move the second one to first and keep the last').words, [], 'slide-editing words searched');
});

check('the lookup is capped (no prompt flood from a pasted list)', () => {
    assert.ok(lookup, 'libraryLookupFromMessage is missing');
    const many = Array.from({ length: 50 }, (_, i) => `#${1000 + i}`).join(' ');
    assert.strictEqual(lookup!(many).ids.length, cs.LIBRARY_NAMED_MAX ?? 20);
    assert.ok(lookup!('alpha bravo charlie delta echoes foxtrot golfing hotel').words.length <= 5);
});

check('named pictures come first, then the newest, each once', () => {
    assert.ok(merge, 'mergeLibraryPictures is missing');
    const old: cs.LibraryPicture = { assetId: 3019, kind: 'card', name: 'Brand card — 5 Things Retirement Used to Mean' };
    const newest: cs.LibraryPicture[] = [{ assetId: 9001, kind: 'image', name: 'x' }, { assetId: 3019, kind: 'card', name: 'dup' }];
    assert.deepStrictEqual(merge!([old], newest).map((p) => p.assetId), [3019, 9001]);
});

check('the orchestrator looks up the named ones in the whole library before the newest 30', () => {
    const at = orch.indexOf('const targetLibrary: LibraryPicture[]');
    assert.ok(at > 0);
    const block = orch.slice(at, at + 700);
    assert.ok(block.includes('mergeLibraryPictures('), 'named pictures are not merged in');
    assert.ok(block.includes('Promise.all(['), 'the three lookups run one after another');
    assert.ok(block.includes('ids: libraryLookup.ids') && block.includes('words: libraryLookup.words'));
    assert.ok(orch.includes('const libraryLookup = libraryLookupFromMessage(typed);'));
});

check('the name lookup stays inside the org and escapes the user\'s % and _', () => {
    const fn = orch.slice(orch.indexOf('async function loadLibraryPictures('), orch.indexOf('async function loadLibraryPictures(') + 1800);
    assert.ok(fn.includes('eq(contentAssets.organisationId, orgId), isNull(contentAssets.purgedAt)'));
    assert.ok(fn.includes('ILIKE') && fn.includes("replace(/[\\\\%_]/g"), 'ILIKE without escaping');
});

check('the prompt no longer says the listed numbers are all that exist; it says how to reach an older one', () => {
    assert.ok(!orch.includes('the newest pictures they could put in as slides, each by its "#" number (only these numbers exist for you;'));
    assert.ok(orch.includes('This is not their whole library: when the one they mean isn\'t here, ask for a word from its name'));
});

console.log(`\n${passed} passed`);
