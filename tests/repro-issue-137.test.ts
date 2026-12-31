// tests/repro-issue-137.test.ts
// Prod #137 (2026-12-29): "Research found no sources." The Business Mentor was asked which companies sell
// online murder mystery games to UK players and what they charge. It searched 4 times, wrote a reply, and
// the user got "I searched 4 times but found no source I can show you" (mentor_jobs row 5).
//
// The raw reply isn't stored, so which check emptied it can't be read back. Every way it can happen is
// covered here: the research prompt steered to official sources and gave no way to answer in part; one
// pass with nothing to show was final; a link differing only by "www." was dropped; a reply that didn't
// parse as JSON lost its good sources too. The rule that only searched pages are shown is unchanged.

import assert from 'node:assert';
import * as jobs from '../src/utils/mentor-jobs';
import { matchesSearchedUrl } from '../src/utils/compliance-verification';
import { MENTOR_RESEARCH_CRAFT } from '../src/constants/mentor-craft';

let passed = 0, total = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

const Q = 'Which companies sell online murder mystery games to UK players, and what do they charge?';
const PAGE = 'https://www.example-mysteries.co.uk/games';
const good = { text: JSON.stringify({ answer: 'Example Mysteries sells games from £20.', sources: [{ url: PAGE, title: 'Games' }] }), searchedUrls: [PAGE], searchCount: 4 };
const empty = { text: JSON.stringify({ answer: 'The results do not give a full price list.', sources: [] }), searchedUrls: ['https://other.example/a'], searchCount: 4 };
function asker(...replies: Array<typeof good | Error>) {
    const asked: string[] = [];
    return { asked, ask: async (c: string) => { asked.push(c); const r = replies[asked.length - 1]; if (!r) throw new Error('asked too often'); if (r instanceof Error) throw r; return r; } };
}

(async () => {
await check('a first pass with nothing to show is followed by one narrower pass, and its answer is given', async () => {
    const a = asker(empty, good);
    const r = await jobs.researchQuestion(Q, a.ask);
    assert.strictEqual(r.outcome, 'answered');
    assert.deepStrictEqual(r.sources.map((s) => s.url), [PAGE]);
    assert.strictEqual(r.searchCount, 8);
    assert.ok(a.asked.length === 2 && a.asked.every((c) => c.includes(Q)) && a.asked[1].includes(jobs.RESEARCH_SECOND_PASS));
});

await check('an answer first time, or no search at all, is not asked again', async () => {
    const a = asker(good);
    assert.strictEqual((await jobs.researchQuestion(Q, a.ask)).outcome, 'answered');
    const b = asker({ ...empty, searchCount: 0 });
    assert.strictEqual((await jobs.researchQuestion(Q, b.ask)).outcome, 'no_search');
    assert.ok(a.asked.length === 1 && b.asked.length === 1);
});

await check('two passes at most, and a failed second pass still ends plainly', async () => {
    const a = asker(empty, empty);
    const r = await jobs.researchQuestion(Q, a.ask);
    assert.ok(r.outcome === 'nothing_found' && /searched 8 times/.test(r.answer) && a.asked.length === 2);
    const f = await jobs.researchQuestion(Q, asker(empty, new Error('timeout')).ask);
    assert.ok(f.outcome === 'nothing_found' && f.searchCount === 4);
});

await check('a page cited with or without "www." is the page the search returned; another page is not', () => {
    assert.strictEqual(matchesSearchedUrl('https://example-mysteries.co.uk/games/', [PAGE]), PAGE);
    assert.strictEqual(matchesSearchedUrl('https://example-mysteries.co.uk/other', [PAGE]), null);
    assert.strictEqual(matchesSearchedUrl('https://shop.example-mysteries.co.uk/games', [PAGE]), null);
});

await check('a reply cut off part-way keeps its answer and the sources that closed, and only searched ones', () => {
    const cut = `{"answer": "Example Mysteries sells games from £20.", "sources": [{"url": "${PAGE}", "title": "Games"}, {"url": "https://invented.example/x", "title": "No"}, {"url": "https://oth`;
    const r = jobs.parseResearchReply(cut, [PAGE], 4);
    assert.strictEqual(r.outcome, 'answered');
    assert.deepStrictEqual(r.sources.map((s) => s.url), [PAGE]);
});

await check('the prompt points product and price questions at sellers’ own sites, and allows a part answer', () => {
    assert.match(MENTOR_RESEARCH_CRAFT, /Companies, products, prices, competitors: the companies' own websites/);
    assert.match(MENTOR_RESEARCH_CRAFT, /A part answer is useful/);
});

console.log(`\n${passed}/${total} passed`);
})();
