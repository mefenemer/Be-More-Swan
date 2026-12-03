// tests/mystery-shopper-tab-tidy.test.ts — the owner's Mystery Shopper tidy-up (2026-12-03): the "All pages" card has
// the overall ring and score, no "Website" heading, Settings with a way back, and the status filters listed page by
// page with tick boxes and bulk actions. The behaviour is in e2e/mystery-shopper-pages-first.spec.ts; this keeps the
// words the help article and the chat use the same as the tab's.
//
// Run:  npx tsx tests/mystery-shopper-tab-tidy.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const tab = read('src/components/assistant-site-audit.js');
const prompt = read('netlify/functions/chat-orchestrator.ts');
const sql = read('db/z-mystery-shopper-tab-tidy-help-2026-12-03.sql');

console.log('mystery-shopper-tab-tidy');

const WORDS = ['← Back to the review', 'Back without saving', "I'll work on these", "I've done these", 'Not done after all', 'Bring back', 'Pages it no longer scores', 'Select all'];

check('the tab says every word the help and the chat quote', () => {
    for (const w of WORDS) assert.ok(tab.includes(w), `the tab says "${w}"`);
});

check('the help article: upserts the same title, no semicolon in the body, names every control', () => {
    assert.match(sql, /'Mystery Shopper: Each Page''s Score and Findings', \$\$/);
    assert.match(sql, /ON CONFLICT \(title\) DO UPDATE SET/);
    const from = sql.indexOf('$$', sql.indexOf('INSERT INTO help_articles'));
    const body = sql.slice(from + 2, sql.lastIndexOf('$$'));
    assert.ok(from > -1 && body.length > 1000);
    assert.ok(!body.includes(';'), 'the Neon editor splits pasted scripts on semicolons');
    for (const w of WORDS) assert.ok(body.includes(w), `help names "${w}"`);
    assert.ok(!body.includes('Waiting for you, page by page'), 'that card is gone');
});

check('the chat describes the page groups, the bulk bar and the way back from Settings', () => {
    for (const w of WORDS) assert.ok(prompt.includes(w), `the chat says "${w}"`);
    assert.ok(!prompt.includes('Waiting for you, page by page'), 'that card is gone');
});

check('no "Website" heading in the tab: the tab header says it', () => {
    assert.ok(!/<h2[^>]*>Website<\/h2>/.test(tab));
});

check('a bulk action sends the same request each item\'s own button sends', () => {
    assert.match(tab, /const fixAct = \(f, status\) => \(\{ action: 'fix', fixId: f\.id, status/);
    assert.match(tab, /const checkAct = \(checkId, page, status\) => \(\{ action: 'check_work', assistantId: state\.assistantId, checkId, status/);
    assert.match(tab, /for \(const x of todo\) \{\n\s*try \{ for \(const body of \[\]\.concat\(x\.acts\[action\]\)\) await post\(body\); \}/);
});

console.log(`\n${passed}/${total} passed`);
