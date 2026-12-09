// tests/help-articles-rerun-guard.test.ts
// Help-article SQL must be safe to run again. Files are often re-run, by hand or by `db-migrate apply`.
// On 30 Nov 2026 a re-run of an older file with `ON CONFLICT (title) DO UPDATE SET content_md = ...`
// put back its old text and wiped about 20 later sections from two Video Producer articles, on
// both databases.
//
// The rule: an upsert may rewrite an existing article only if nothing has changed it since the file
// was written. Each `ON CONFLICT (title) DO UPDATE` therefore carries
//   WHERE help_articles.updated_at < TIMESTAMPTZ '<when the file was written>'
// or the file uses `ON CONFLICT (title) DO NOTHING`. Once a file has run, the article's updated_at is
// later than that time, so every re-run leaves it alone.
// No network, no database.
//
// Run:  npx tsx tests/help-articles-rerun-guard.test.ts

import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbDir = join(root, 'db');
let passed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { console.error(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

// Statements with comments and quoted bodies blanked, so text inside an article can't match.
function statements(src: string): string[] {
    const out: string[] = []; let cur = ''; let i = 0;
    while (i < src.length) {
        const c = src[i], n = src[i + 1];
        if (c === '-' && n === '-') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue; }
        if (c === "'") { let j = i + 1; while (j < src.length) { if (src[j] === "'" && src[j + 1] === "'") j += 2; else if (src[j] === "'") break; else j++; } cur += `'${src.slice(i + 1, j).length > 40 ? '…' : src.slice(i + 1, j)}'`; i = j + 1; continue; }
        if (c === '$') { const m = src.slice(i).match(/^\$[A-Za-z_]*\$/); if (m) { const e = src.indexOf(m[0], i + m[0].length); cur += '$$…$$'; i = e + m[0].length; continue; } }
        if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
        cur += c; i++;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

const files = readdirSync(dbDir).filter((f) => f.endsWith('.sql'));
const upserts = files.flatMap((f) => statements(readFileSync(join(dbDir, f), 'utf8'))
    .filter((s) => /^insert\s+into\s+help_articles\b/i.test(s) && /on\s+conflict/i.test(s))
    .map((s) => ({ f, s })));

console.log('\n──── help-article upserts are safe to re-run ────');

check('there are help-article upserts to check (the scan is not blind)', () => {
    assert.ok(upserts.length >= 40, `found only ${upserts.length}`);
});

check('every ON CONFLICT (title) DO UPDATE only rewrites an article older than the file', () => {
    const bad = upserts.filter(({ s }) => /do\s+update/i.test(s)
        && !/\bwhere\s+help_articles\.updated_at\s*<\s*timestamptz\s+'\d{4}-\d{2}-\d{2}T[\d:]+(Z|[+-]\d{2}:\d{2})'/i.test(s));
    assert.deepStrictEqual(bad.map((b) => b.f), [], 'add  WHERE help_articles.updated_at < TIMESTAMPTZ \'<now>\'  after the SET list, or use DO NOTHING');
});

check('the conflict target is the title, so the guard compares the same article', () => {
    const bad = upserts.filter(({ s }) => !/on\s+conflict\s*\(\s*title\s*\)/i.test(s));
    assert.deepStrictEqual(bad.map((b) => b.f), []);
});

check('a guard date is not in the future (it would let re-runs rewrite until then)', () => {
    const now = Date.now();
    for (const { f, s } of upserts) {
        const m = s.match(/updated_at\s*<\s*timestamptz\s+'([^']+)'/i);
        if (m) assert.ok(Date.parse(m[1]) <= now, `${f}: ${m[1]}`);
    }
});

check('the two files that insert renamed titles remove a re-run copy of the old title', () => {
    for (const [f, oldTitle, newTitle] of [
        ['help-articles-2026-10.sql', 'The Assistant Profile Pane', 'Assistant Settings'],
        ['_retired-seed-help-articles.sql', 'The Found Leads Tab: Working a Lead Up', 'The All Leads Tab: Working a Lead Up'],
    ]) {
        const src = readFileSync(join(dbDir, f), 'utf8');
        const del = src.indexOf(`DELETE FROM help_articles\n WHERE title = '${oldTitle}'\n   AND created_at = now()`);
        assert.ok(del > 0, `${f}: cleanup for '${oldTitle}' missing`);
        assert.ok(src.indexOf(`WHERE title = '${newTitle}'`, del) > del, `${f}: cleanup must check '${newTitle}' exists`);
        assert.ok(del < src.lastIndexOf('COMMIT;'), `${f}: cleanup must run inside the transaction`);
    }
});

console.log(`\n${passed} checks passed`);
