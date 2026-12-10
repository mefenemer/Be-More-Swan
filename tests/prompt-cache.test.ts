// tests/prompt-cache.test.ts
// Owner, 2026-12-10: cache the chat's unchanging opening WITHOUT changing a word of the prompt, so the model's
// behaviour cannot change. Held here: the text sent is identical with caching on or off, the marker never
// reaches the model, nothing live sits above the cut, and cached tokens are priced at their own rates.
// Run:  npx tsx tests/prompt-cache.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { CACHE_CUT, MIN_CACHE_CHARS, backgroundCacheOnFor, cacheTokensOf, messagesForCall, stripCacheCut, systemForCall } from '../src/utils/prompt-cache';
import { costUsdFor, LIST_PRICE_PER_1K } from '../src/utils/ai-usage';
import { ROUTES } from '../netlify/functions/chat-orchestrator';
import { resolveTaskCosts } from '../src/utils/task-costs';

let passed = 0;
function check(name: string, fn: () => void) { fn(); console.log(`  ✓ ${name}`); passed++; }
const joined = (v: ReturnType<typeof systemForCall>) => typeof v === 'string' ? v : v.map((b) => b.text).join('');

const head = 'H'.repeat(MIN_CACHE_CHARS + 10);
const prompt = [head, CACHE_CUT, 'LIVE DATA', 'MORE RULES'].join('\n\n');
const expected = [head, 'LIVE DATA', 'MORE RULES'].join('\n\n');

console.log('Chat prompt caching: same words, cached opening');

check('off: one plain string, marker removed, otherwise unchanged', () => {
    assert.strictEqual(systemForCall(prompt, false), expected);
});

check('on: two blocks whose text is exactly the uncached prompt; the opening AND the whole prompt are cached', () => {
    const v = systemForCall(prompt, true);
    assert.ok(Array.isArray(v) && v.length === 2, 'two blocks');
    assert.strictEqual(joined(v), expected);
    assert.strictEqual(v[0].text, head);
    assert.deepStrictEqual(v[0].cache_control, { type: 'ephemeral' });
    assert.deepStrictEqual(v[1].cache_control, { type: 'ephemeral' }, 'whole prompt, for a turn where nothing changed');
    assert.ok(!joined(v).includes(CACHE_CUT));
});

check('on, opening too short to split but the prompt long enough: one cached block, same text', () => {
    const v = systemForCall(['short', CACHE_CUT, 'L'.repeat(MIN_CACHE_CHARS)].join('\n\n'), true);
    assert.ok(Array.isArray(v) && v.length === 1);
    assert.strictEqual(v[0].text, `short\n\n${'L'.repeat(MIN_CACHE_CHARS)}`);
    assert.deepStrictEqual(v[0].cache_control, { type: 'ephemeral' });
});

check('on, but the whole prompt is too short to cache: plain string', () => {
    const short = ['short', CACHE_CUT, 'LIVE'].join('\n\n');
    assert.strictEqual(systemForCall(short, true), 'short\n\nLIVE');
});

check('no marker (every other role): off = unchanged; on = one cached block of the same text', () => {
    assert.strictEqual(systemForCall(expected, false), expected);
    const v = systemForCall(expected, true);
    assert.ok(Array.isArray(v) && v.length === 1 && v[0].text === expected);
    assert.strictEqual(stripCacheCut(expected), expected);
});

check('conversation: off = the same array; on = only the last message marked, same words, input untouched', () => {
    const msgs = [{ role: 'user' as const, content: 'hi' }, { role: 'assistant' as const, content: 'hello' }, { role: 'user' as const, content: 'how many leads?' }];
    assert.strictEqual(messagesForCall(msgs, false), msgs);
    const on = messagesForCall(msgs, true);
    assert.deepStrictEqual(on.slice(0, 2), msgs.slice(0, 2));
    assert.deepStrictEqual(on[2].content, [{ type: 'text', text: 'how many leads?', cache_control: { type: 'ephemeral' } }]);
    assert.strictEqual(msgs[2].content, 'how many leads?', 'input not mutated');
    const blocks = messagesForCall([{ role: 'user' as const, content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }], true);
    assert.deepStrictEqual(blocks[0].content, [{ type: 'text', text: 'a' }, { type: 'text', text: 'b', cache_control: { type: 'ephemeral' } }]);
});

const rc = (live: string) => ({
    assistantName: 'A', jobRole: null, baseSystemPrompt: null, onboardingContext: { primary_platforms: ['linkedin'] },
    business: { name: 'Juniper & Co', industry: null, description: null }, taskCosts: resolveTaskCosts([]),
    contentSnapshot: `POSTS-${live}`, commentsBlock: `COMMENTS-${live}`, messagesBlock: `MESSAGES-${live}`, inspoBlock: `INSPO-${live}`,
}) as Parameters<(typeof ROUTES)[string]['buildRolePrompt']>[0];

check('Social prompt: one marker, nothing live above it, and the opening is the same whatever the live data', () => {
    const a = ROUTES.social_media_manager.buildRolePrompt(rc('one'));
    const b = ROUTES.social_media_manager.buildRolePrompt(rc('two'));
    assert.strictEqual(a.split(CACHE_CUT).length, 2, 'exactly one marker');
    const [aHead, aTail] = a.split(CACHE_CUT);
    for (const live of ['POSTS-one', 'COMMENTS-one', 'MESSAGES-one', 'INSPO-one']) {
        assert.ok(!aHead.includes(live), `${live} is above the cut`);
        assert.ok(aTail.includes(live), `${live} is missing below the cut`);
    }
    assert.strictEqual(aHead, b.split(CACHE_CUT)[0]);
});

check('chat-orchestrator: every chat call sends systemParam, the handoff strips the marker', () => {
    const src = readFileSync(new URL('../netlify/functions/chat-orchestrator.ts', import.meta.url), 'utf8');
    assert.strictEqual(src.indexOf('sanitizeForModel(system)'), -1, 'a call still sends the raw system string');
    assert.ok(src.includes('system: sanitizeForModel(stripCacheCut(shadowSystem))'), 'handoff must strip the marker');
    assert.strictEqual(src.split('system: sanitizeForModel(systemParam)').length - 1, 2, 'reply + card retry');
    assert.ok(src.includes('messages: sanitizeForModel(messagesForCall(llmMessages, markConversation)),'), 'reply marks the conversation');
    // Only while the window is not sliding (a full window drops the oldest two each turn) and never for the newsletter.
    assert.ok(src.includes('const markConversation = cacheOn && history.length + 2 <= HISTORY_LIMIT && route !== ROUTES.newsletter_editor;'));
    assert.ok(src.includes('messages: sanitizeForModel([...messagesForCall(llmMessages, markConversation), { role:'), 'card retry reads it, marks nothing new');
});

check('background jobs: each cached call site sends the same text through systemForCall, behind its own switch', () => {
    const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const gw = read('src/lib/ai-gateway.ts');
    assert.ok(gw.includes('const cacheOn = await backgroundCacheOnFor(req.cacheJob);'));
    assert.strictEqual(gw.split(', req, cacheOn)').length - 1, 3, 'role model, primary retry and fallback all send the same cached prompt');
    assert.ok(gw.includes('cacheTokensOf(response.usage)'), 'cached tokens priced at their own rates');
    assert.ok(read('src/utils/site-audit.ts').includes("cacheJob: 'mystery_shopper',"));
    const triage = read('src/lib/discussion-triage.ts');
    assert.ok(triage.includes("const cacheOn = await backgroundCacheOnFor('discussion_triage');") && triage.includes('system: systemForCall(`${systemPrompt(sender)}\\n\\n${ARRAY_SHAPE}`, cacheOn),'));
    const scoring = read('src/lib/discovery-scoring.ts');
    assert.ok(scoring.includes("const cacheOn = await backgroundCacheOnFor('lead_scoring');") && scoring.includes('system: systemForCall(rulesBlock'));
    assert.ok(read('netlify/functions/process-discovery-jobs.ts').includes('cacheReadTokens: scored.cacheReadTokens ?? 0, cacheWriteTokens: scored.cacheWriteTokens ?? 0,'));
    // Not cached, because their system prompts change from call to call (reordering is not allowed).
    assert.ok(!read('netlify/functions/process-content-jobs.ts').includes('cacheJob'), 'drafting opens with the post date');
    assert.ok(!scoring.slice(scoring.indexOf('export async function rescoreWithIntel')).includes('systemForCall'), 'research opens with the lead score');
});

check('background switch: no job name = off, without reading anything', async () => {
    assert.strictEqual(await backgroundCacheOnFor(null), false);
    assert.deepStrictEqual(cacheTokensOf({ cache_read_input_tokens: 5, cache_creation_input_tokens: 7 }), { cacheReadTokens: 5, cacheWriteTokens: 7 });
    assert.deepStrictEqual(cacheTokensOf(undefined), { cacheReadTokens: 0, cacheWriteTokens: 0 });
});

check('cost: cached reads at a tenth, writes at 1.25×, uncached input at full price', () => {
    const r = LIST_PRICE_PER_1K['claude-opus-5-5'];
    assert.strictEqual(costUsdFor(1000, 0, r), '0.004000');
    assert.strictEqual(costUsdFor(1000, 0, r, { readTokens: 10_000 }), '0.008000');   // 1000 + 10000×0.1
    assert.strictEqual(costUsdFor(0, 0, r, { writeTokens: 1000 }), '0.005000');
    assert.strictEqual(costUsdFor(1000, 1000, { input: 0.003, output: 0.015 }), '0.018000'); // unchanged without cache
});

console.log(`\n${passed} checks passed`);
