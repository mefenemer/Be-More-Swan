// tests/repro-issue-129.test.ts
//
// Prod issue #129 (2026-12-09, org 40, Video Producer chat session 258): "I'm telling you what words to
// put in my script and you're not doing that."
//
// The owner pasted their script for video 9 four times. Each time the chat put it in a
// video_replan_proposal as `feedback` (665–740 characters), and:
//   1. the card showed the notes cut at 600 characters, and video-projects.ts cut what it sent to 600 —
//      the script's last sentences, and on the final card "Make it 60 seconds.", never reached the planner;
//   2. video 9 was still a 30-second video (about 75 words), the script is about 125 words, so the
//      planner's over-budget pass told the model to "cut it to 75 words" — rewording the owner's lines;
//   3. nothing told the planner the words were a script to keep, not notes to follow.
//
// The fix (src/lib/video-script.ts): the owner's words travel as `script` — shown in full on the card,
// never cut, the length grown to speak them, and the scenes end up carrying exactly those words whatever
// the planner returns. Notes past 2,000 characters are refused with a reason, never cut.
//
// Run:  npx tsx tests/repro-issue-129.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// The owner's script (chat message 2443/2447 on prod), with the closing line they chose.
const SCRIPT = `What if you could grow the way a kudzu vine does?
It doesn't wait for permission or a perfect path. It just keeps reaching, one tendril at a time, steady and sure. It climbs toward the light and holds on to whatever helps it rise. And when the ground shifts beneath it, it puts down new roots and keeps growing.
That's the kind of strength this season asks of you. Not certainty, but trust. Trust that you can keep moving forward, even when you can't see the whole path.
This next chapter can feel steady, hopeful, and wide open, and you don't have to find your way alone. I'd love to hear where you're growing right now. Let's start that conversation.`;
// The last card's feedback, exactly as the chat wrote it (740 characters).
const FEEDBACK_2448 = `Use this script exactly as written, keeping the user's own wording: ${SCRIPT.replace(/\s+/g, ' ')} Make it 60 seconds.`;

// Video 9's brief: 30 seconds, voiceover on.
const BRIEF = {
    message: 'A 30-second video that opens with "What if you could grow the way a kudzu vine does?"', purpose: 'tip', lengthS: 30, cta: '',
    voiceover: true, voice: 'en_us_hope', captions: true, shape: '9:16', allowAi: 'stock_only', musicMood: 'ambient',
} as any;

async function main() {
    console.log('repro #129 — the owner\'s script is kept word for word');

    await check('the replan / rewrite actions no longer cut notes at 600 characters', () => {
        const src = read('netlify/functions/video-projects.ts');
        assert.ok(!/body\.feedback\.trim\(\)\.slice\(0,\s*600\)/.test(src), 'video-projects.ts still slices body.feedback to 600');
        assert.ok(FEEDBACK_2448.length > 600, 'fixture is the over-600 card');
    });

    await check('the chat cards no longer cut what they show and send at 600 characters', () => {
        const src = read('src/components/disruptive-ui-registry.js');
        const replan = src.slice(src.indexOf('function renderVideoReplanProposalCard'), src.indexOf("register('video_replan_proposal'"));
        const script = src.slice(src.indexOf('function renderVideoScriptProposalCard'), src.indexOf('function renderVideoOptionsProposalCard'));
        for (const [name, body] of [['replan', replan], ['script', script]] as const) {
            assert.ok(body.length > 100, `${name} renderer found`);
            assert.ok(!/feedback[^\n]*slice\(0,\s*600\)/.test(body), `${name} card still cuts feedback at 600`);
        }
        assert.ok(/videoWordsBody\(ui\)/.test(replan) && /videoWordsBody\(ui\)/.test(script), 'both cards send the words through videoWordsBody (feedback, script, lengthS)');
        assert.ok(/'Your script, word for word'/.test(src), 'the card shows the script in full under its own label');
    });

    const vs = await import('../src/lib/video-script').catch(() => null);

    await check('a 740-character card arrives whole; a script makes the 30-second video 60 seconds', () => {
        assert.ok(vs, 'src/lib/video-script.ts exists');
        const asNotes = vs!.readWordsChange({ feedback: FEEDBACK_2448 }, BRIEF);
        assert.ok(asNotes.ok && asNotes.feedback === FEEDBACK_2448, 'the notes reach the planner uncut');
        const asScript = vs!.readWordsChange({ script: SCRIPT }, BRIEF);
        assert.ok(asScript.ok, 'a script is accepted');
        if (!asScript.ok) return;
        assert.strictEqual(asScript.script, SCRIPT.replace(/\s+/g, ' ').trim());
        assert.strictEqual(asScript.lengthS, 60, 'the length grows to speak ~125 words');
        const asked = vs!.readWordsChange({ script: SCRIPT, lengthS: 60 }, BRIEF);
        assert.ok(asked.ok && asked.lengthS === 60);
    });

    await check('too long is refused with a reason, never cut', () => {
        assert.ok(vs);
        const notes = vs!.readWordsChange({ feedback: 'x'.repeat(2001) }, BRIEF);
        assert.ok(!notes.ok && /2,000/.test(notes.error));
        const long = Array.from({ length: 200 }, () => "go").join(' ') + '.';
        const script = vs!.readWordsChange({ script: long }, BRIEF);
        assert.ok(!script.ok && /60-second/.test(script.error), 'a script longer than 60 seconds says so');
    });

    await check('whatever the planner writes, the scenes speak exactly the owner\'s words', () => {
        assert.ok(vs);
        // What the planner did on prod: reworded and shortened lines to fit the budget.
        const planned = { title: 'Grow Like a Kudzu Vine', caption: '', scenes: [
            { id: 's1', beat: 'hook', source: 'stock_video', keywords: 'vine', targetS: 4, voiceover: 'Imagine growing like kudzu.' },
            { id: 's2', beat: 'value', source: 'stock_video', keywords: 'tendril', targetS: 8, voiceover: 'It never waits. It keeps reaching.' },
            { id: 's3', beat: 'value', source: 'stock_video', keywords: 'light', targetS: 8, voiceover: 'It climbs toward the light.' },
            { id: 's4', beat: 'value', source: 'stock_video', keywords: 'path', targetS: 8, voiceover: 'This season asks for trust.' },
            { id: 's5', beat: 'cta', source: 'brand_card', targetS: 4, voiceover: 'Let\'s talk.', onScreenText: 'Let\'s talk' },
        ] } as any;
        const brief = { ...BRIEF, lengthS: 60 };
        const { storyboard, replaced } = vs!.withOwnScript(planned, SCRIPT, brief);
        assert.ok(replaced);
        const spoken = storyboard.scenes.map((s: any) => s.voiceover).join(' ');
        assert.strictEqual(spoken, SCRIPT.replace(/\s+/g, ' ').trim(), 'the voiceover is the script, word for word');
        assert.strictEqual(storyboard.scenes.length, 5, 'every scene keeps its picture');
        assert.deepStrictEqual(storyboard.scenes.map((s: any) => s.keywords ?? null), ['vine', 'tendril', 'light', 'path', null]);
        for (const s of storyboard.scenes) {
            assert.ok(s.voiceover.length <= 240, `line within 240 characters: ${s.voiceover.length}`);
            assert.ok(/[.?!]$/.test(s.voiceover), `breaks at a sentence end: "${s.voiceover.slice(-20)}"`);
        }
        // Already exact → untouched.
        const same = vs!.withOwnScript(storyboard, SCRIPT, brief);
        assert.ok(!same.replaced && same.storyboard === storyboard);
    });

    await check('no line is ever longer than a scene allows, so a later edit cannot cut the script (review of #1094)', () => {
        assert.ok(vs);
        // Like the reviewer's case (169 words, 948 characters, 4 scenes → a 291-character last line): 157 words, 782 characters.
        const sentence = 'Every season of life asks us to grow in a new direction and trust the roots we have.';
        const long = Array.from({ length: 9 }, () => sentence).join(' ') + ' Let us talk soon.';
        const brief60 = { ...BRIEF, lengthS: 60 };
        // 782 characters can't go into 3 lines of 240: a rewrite with 3 scenes is refused, not cut.
        assert.ok(!vs!.scriptFitsScenes(long, 3, brief60));
        for (const n of [4, 5, 8]) {
            const lines = vs!.splitOwnScript(long, n, 240);
            assert.strictEqual(lines.join(' '), long, `${n} lines keep every word`);
            assert.ok(lines.every((l: string) => l.length <= 240), `${n} lines: ${lines.map((l: string) => l.length).join('/')}`);
        }
        // A rewrite keeps its scenes: one that can't hold the script is refused, not cut.
        const two = vs!.readWordsChange({ script: long }, BRIEF, { keepScenes: 3 });
        assert.ok(!two.ok && /3 scenes/.test(two.error) && /Plan it again/.test(two.error), 'a rewrite with too few scenes says so');
        assert.ok(vs!.readWordsChange({ script: long }, BRIEF, { keepScenes: 5 }).ok);
        // A fresh plan with too few scenes grows them (same picture shown twice), ids renumbered.
        const three = { title: 't', caption: '', scenes: [1, 2, 3].map((i) => ({ id: `s${i}`, beat: 'value', source: 'stock_video', keywords: `k${i}`, targetS: 5, voiceover: 'x' })) } as any;
        const grown = vs!.withOwnScript(three, long, brief60, { canAddScenes: true }).storyboard;
        assert.ok(grown.scenes.length >= 4 && grown.scenes.every((s: any) => s.voiceover.length <= 240), grown.scenes.map((s: any) => s.voiceover.length).join('/'));
        assert.strictEqual(grown.scenes.map((s: any) => s.voiceover).join(' '), long);
        assert.deepStrictEqual(grown.scenes.map((s: any) => s.id), grown.scenes.map((_: any, i: number) => `s${i + 1}`));
    });

    await check('a countdown never shows an item twice or loses one for a script (review of #1094)', () => {
        assert.ok(vs);
        const sentence = 'Every season of life asks us to grow in a new direction and trust the roots we have.';
        const long = Array.from({ length: 9 }, () => sentence).join(' ') + ' Let us talk soon.';
        const cd = { title: 'Top 3', caption: '', scenes: ['Top 3', '#3 Roots', '#2 Light', '#1 Growth'].map((t, i) => ({ id: `s${i + 1}`, beat: 'value', source: 'stock_video', keywords: `k${i}`, targetS: 5, voiceover: 'x', onScreenText: t })) } as any;
        const brief = { ...BRIEF, lengthS: 60, countdown: true };
        const tooLong = Array.from({ length: 12 }, () => sentence).join(' ').slice(0, 1150);
        const r = vs!.withOwnScript(cd, tooLong, brief, { canAddScenes: true });
        assert.deepStrictEqual(r.storyboard.scenes.map((s: any) => s.onScreenText), ['Top 3', '#3 Roots', '#2 Light', '#1 Growth'], 'no item repeated or dropped');
        assert.strictEqual(r.fits, false, 'too long for 4 scenes is reported, so planProject refuses it');
        const ok = vs!.withOwnScript(cd, long, brief, { canAddScenes: true });
        assert.ok(ok.fits && ok.storyboard.scenes.length === 4 && ok.storyboard.scenes.map((s: any) => s.voiceover).join(' ') === long);
        const producer = read('src/utils/video-producer.ts');
        assert.ok(/if \(!own\.fits\) throw new Error\(`Your script doesn't fit/.test(producer), 'planProject refuses a script that does not fit');
        const ep = read('netlify/functions/video-projects.ts');
        assert.ok(/countdown && row\.storyboard \? \{ keepScenes:/.test(ep), 'a countdown re-plan checks the script against its scenes first');
    });

    await check('a script with fewer words than scenes is refused with the real reason (review of #1094)', () => {
        assert.ok(vs);
        const tiny = vs!.readWordsChange({ script: 'Grow.' }, BRIEF);
        assert.ok(!tiny.ok && /at least 3/.test(tiny.error));
        const fewer = vs!.readWordsChange({ script: 'Grow like kudzu now.' }, BRIEF, { keepScenes: 5 });
        assert.ok(!fewer.ok && /at least 5/.test(fewer.error));
    });

    await check('the planner is told it is a script to keep, and no word budget trims it', async () => {
        const sb = await import('../src/lib/storyboard');
        const prompt = sb.storyboardUserPrompt({ brief: { ...BRIEF, lengthS: 60 }, businessName: 'Kudzu', businessFacts: '', library: [], today: '2026-12-10', feedback: FEEDBACK_2448, ownScript: SCRIPT.replace(/\s+/g, ' ') } as any);
        assert.ok(prompt.includes(FEEDBACK_2448), 'the notes are in the prompt whole');
        assert.ok(prompt.includes("Let's start that conversation."), 'the script\'s last sentence reaches the planner');
        assert.ok(/WORD FOR WORD/.test(prompt));
        const producer = read('src/utils/video-producer.ts');
        assert.ok(/const over = ownScript \? null : scriptOverBudget/.test(producer), 'the over-budget re-plan is skipped for an owner\'s script');
        assert.ok(/withOwnScript\(storyboard, ownScript, brief, \{ canAddScenes: !mode \}\)/.test(producer), 'planProject lays the script over the scenes');
    });

    await check('the chat puts the owner\'s words in "script", and the Videos tab can send them too', () => {
        const orch = read('netlify/functions/chat-orchestrator.ts');
        assert.ok(/THEIR OWN WORDS\./.test(orch) && /"script": "<only their exact words/.test(orch));
        const tab = read('src/components/assistant-videos.js');
        assert.ok(/name="ownScript"/.test(tab) && /fd\.get\('ownScript'\) \? \{ script: text \}/.test(tab));
        assert.ok(!/name="feedback" rows="2" maxlength="600"/.test(tab), 'the tab\'s boxes no longer stop at 600');
        const chat = read('src/components/chat-session.js');
        assert.ok(/action: 'replan', id: d\.projectId[^\n]*d\.script/.test(chat), 'the replan card\'s script reaches video-projects');
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
}
main();
