// tests/site-audit-live-text.test.ts
// Done shows what the site says, not the suggestion with its [placeholders] (src/utils/site-audit-live-text.ts).
//
// Run:  npx tsx tests/site-audit-live-text.test.ts

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveWording, loadLiveWording } from '../src/utils/site-audit-live-text';
import { extractSitePage, type SitePage } from '../src/utils/site-extract';

let passed = 0, total = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
    total++;
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const FILLER = '<p>We clean offices across Leeds before your team arrives, with the same two cleaners every visit and a named manager you can call. Every clean is checked against a list you agree with us, and anything missed is put right the same day at no extra charge to you.</p>';
const page = (html: string): SitePage => extractSitePage(`<html><head><title>Brightside</title></head><body>${html}${FILLER}</body></html>`, 'https://brightside.example/');

(async () => {
    const PRICE = 'A fixed monthly price, from [your starting price] a month, agreed before we start.';

    await check('the price typed in replaces the placeholder, as written on the page', () => {
        assert.strictEqual(liveWording(PRICE, page('<h1>Office cleaning</h1><p>A fixed monthly price, from £1,180 a month, agreed before we start. Ask us today.</p>')),
            'A fixed monthly price, from £1,180 a month, agreed before we start.');
    });
    await check('any placeholder, several of them, at the start and at the end', () => {
        assert.strictEqual(liveWording('Trusted by [number] offices in [town or city] since [year]', page('<h1>Trusted by over 40 offices in West Leeds since 2009</h1>')),
            'Trusted by over 40 offices in West Leeds since 2009');
        assert.strictEqual(liveWording('[Number] Leeds offices trust us with their keys', page('<h1>Forty-two Leeds offices trust us with their keys</h1>')),
            'Forty-two Leeds offices trust us with their keys');
        assert.strictEqual(liveWording('Call our Leeds team on [phone number]', page('<h1>Hi</h1><p>Call our Leeds team on 0113 496 0000. We answer quickly.</p>')),
            'Call our Leeds team on 0113 496 0000.');
    });
    await check('a short suggestion counts only as a whole headline', () => {
        assert.strictEqual(liveWording('Cleaning from [price]', page('<h1>Cleaning from £180</h1>')), 'Cleaning from £180');
        assert.strictEqual(liveWording('Cleaning from [price]', page('<h1>Hi</h1><p>We offer cleaning from Monday to Friday in Leeds.</p>')), null);
    });
    await check('reworded, missing or unfilled: nothing is made up', () => {
        assert.strictEqual(liveWording(PRICE, page('<h1>Prices start at £180</h1>')), null);
        assert.strictEqual(liveWording(PRICE, page('<h1>A fixed monthly price, from a month, agreed before we start.</h1>')), null);
        assert.strictEqual(liveWording('[Name] [detail]', page('<h1>Office cleaning</h1>')), null);
    });

    const fakeDb = (rows: unknown[]) => {
        const calls = { n: 0 };
        return { calls, db: { select: () => ({ from: () => ({ where: async () => { calls.n++; return rows; } }) }) } as never };
    };
    const live = page('<h1>A fixed monthly price, from £180 a month, agreed before we start.</h1>');
    await check('looked up from the check that confirmed it, and only for those', async () => {
        const { db } = fakeDb([{ id: 2, page: live }, { id: 3, page: null }]);
        const fix = { status: 'done', afterText: PRICE, verifiedRunId: 2 as number | null };
        const got = await loadLiveWording(db, 1, [
            { ...fix, id: 10 }, { ...fix, id: 11, status: 'accepted' }, { ...fix, id: 12, verifiedRunId: null },
            { ...fix, id: 13, afterText: 'No brackets here' }, { ...fix, id: 14, verifiedRunId: 3 },
        ]);
        assert.deepStrictEqual([...got], [[10, 'A fixed monthly price, from £180 a month, agreed before we start.']]);
        const none = fakeDb([]);
        await loadLiveWording(none.db, 1, [{ ...fix, id: 1, afterText: 'Plain' }]);
        assert.strictEqual(none.calls.n, 0, 'no placeholder, no extra read');
    });

    await check('the tab and the chat both use it', () => {
        const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
        const tab = src('src/components/assistant-site-audit.js');
        assert.match(tab, /const nowText = live \? f\.liveText \|\| f\.afterText : f\.afterText;/);
        assert.match(tab, /\$\{isNow \? 'Now' : 'Suggested'\}/);
        assert.match(src('netlify/functions/site-audits.ts'), /liveText: liveWording\.get\(f\.id\) \?\? null/);
        assert.match(src('src/utils/site-audit-snapshot.ts'), /await loadLiveWording\(db, audit\.id/);
    });

    console.log(`\n${passed}/${total} passed`);
})();
