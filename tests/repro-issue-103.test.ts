// tests/repro-issue-103.test.ts
// Issue #103 (prod, org 40, 2026-11-30): "Blog drafting failed — the assistant's answer could not be read",
// six times in a row from Blog Studio's "Add pictures" (jobs 2487, 2488). BLOG_MODEL is claude-haiku-5-5,
// which thinks before answering: its reply is [thinking, text]. blog-add-images.ts read content[0] — the
// thinking block — so the answer was always '' and never parsed. Replayed against the live model on
// 2026-12-01 with the same article: blocks "thinking,text", first-block text "". The same reading broke
// blog "Shorter / Longer / Revise" (blog-resize.ts) and newsletter subject suggestions (newsletter-suggest.ts).
//
// Run:  npx tsx tests/repro-issue-103.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';

process.env.ANTHROPIC_API_KEY ||= 'test-key';
process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/none';   // logAiUsage swallows its own failure

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

// What the 5.5 model really sends back: a thinking block, THEN the answer.
const sent: any[] = [];
let answer = '{"placements":[]}';
(Anthropic as any).Messages.prototype.create = async function (params: any) {
    sent.push(params);
    return {
        content: [{ type: 'thinking', thinking: 'Where would a picture help…', signature: 'x' }, { type: 'text', text: answer }],
        usage: { input_tokens: 2598, output_tokens: 511 }, stop_reason: 'end_turn',
    };
};

const body = [
    'Change is hard. Staying put is hard too. You get to choose your hard.',
    'Most women in their fifties know the feeling of standing at a fork.',
    'Walking with friends is one of the simplest ways to think it through.',
].join('\n\n');
function fakeDb() {
    const chain: any = {
        from: () => chain, where: () => chain, limit: () => chain,
        then: (res: any, rej: any) => Promise.resolve([{ id: 163, title: 'Choosing Your Hard', body, assistantId: 14 }]).then(res, rej),
    };
    return { select: () => chain } as any;
}

(async () => {
    console.log('\nIssue #103 — a 5.5 reply that starts with thinking is still read\n');
    const { addImagesToBlog } = await import('../src/utils/blog-add-images');

    await check('"Add pictures" reads the answer after the thinking block (was: "could not be read")', async () => {
        const res = await addImagesToBlog(fakeDb(), {
            blogPostId: 163, organisationId: 40, userId: 41, source: 'stock',
            instruction: 'A diverse group of women in their fifties and sixties walking together outdoors and chatting',
        });
        assert.strictEqual(res.added, 0);
        assert.match(String(res.note), /did not find a good place|already has the pictures/);
    });

    await check('the request leaves room to think (thinking counts against max_tokens)', () => {
        const p = sent[sent.length - 1];
        assert.ok(p, 'no model call was made');
        assert.deepStrictEqual(p.thinking, { type: 'adaptive' });
        assert.ok(p.max_tokens > 1500, `max_tokens ${p.max_tokens}: the 1,500 asked for would be shared with the thinking`);
    });

    await check('no code reads only the first block of a reply', () => {
        for (const f of ['src/utils/blog-add-images.ts', 'src/utils/blog-resize.ts', 'src/utils/newsletter-suggest.ts']) {
            const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
            assert.ok(!/\.content\[0\]/.test(src), `${f} still reads content[0]`);
            assert.ok(src.includes('replyText(') && src.includes('adaptForModel('), `${f} must adapt the request and read replyText`);
        }
    });

    console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}.`);
})();
