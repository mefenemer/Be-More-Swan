/**
 * Mystery Shopper: a suggested fix names the score check it puts right (site_audit_fixes.check_id), so a missed check
 * shows its OWN fix in the same card (owner, 2026-12-03). The link is never guessed from the part of the score (review
 * of #1055): the model names it, the code keeps it only when it is a check of that lens and the page failed it.
 * Pure functions plus source scans; no network.
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractSitePage } from '../src/utils/site-extract';
import { checkIdsFor, groundFixes, linkedCheckId } from '../src/utils/site-score';
import { buildLensPrompt, failedChecksBlock } from '../src/utils/site-audit-prompts';
import { linksForWaitingFixes } from '../src/utils/site-audit';

let passed = 0;
let total = 0;
function check(name: string, fn: () => void): void {
    total++;
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const page = extractSitePage('<body><h1>Hello there all</h1><p>We help small firms. <a href="/x">Learn More</a></p></body>', 'https://x.example/');

check('a fix keeps a checkId only when it is a check of its own lens', () => {
    const clarity = checkIdsFor('clarity');
    const ai = checkIdsFor('ai');
    const own = [...clarity][0];
    const other = [...ai].find((id) => !clarity.has(id))!;
    const raw = [
        { location: 'Headline', problem: 'Vague.', currentText: 'Hello there all', suggestedText: 'Bookkeeping for small firms', checkId: own },
        { location: 'Headline', problem: 'Vague.', currentText: 'We help small firms', suggestedText: 'We do the books for small firms', checkId: other },
        { location: 'Button', problem: 'Passive.', currentText: 'Learn More', suggestedText: 'Book a call', checkId: 'made_up' },
        { location: 'Button', problem: 'Passive.', currentText: 'Learn More', suggestedText: 'Get a quote' },
    ];
    const { fixes } = groundFixes(raw, 'clarity', page);
    assert.deepStrictEqual(fixes.map((f) => f.checkId), [own, null, null, null]);
});

check('the saved link needs the page to have FAILED that check this time', () => {
    assert.strictEqual(linkedCheckId({ checkId: 'one_h1' }, new Set(['one_h1'])), 'one_h1');
    assert.strictEqual(linkedCheckId({ checkId: 'one_h1' }, new Set(['h1_length'])), null);
    assert.strictEqual(linkedCheckId({ checkId: null }, new Set(['one_h1'])), null);
    const worker = read('src/utils/site-audit.ts');
    assert.ok(worker.includes("const failedIds = new Set(outcome.score.outcomes.filter((x) => x.result === 'fail').map((x) => x.id));"));
    assert.ok(worker.includes('checkId: linkedCheckId(f, failedIds)'));
});

check('the lens prompt asks for checkId and lists the code checks the page fails', () => {
    // Two main headlines fails the one_h1 code check.
    const two = extractSitePage(`<body><h1>Hello there all</h1><h1>And a second one</h1><p>${'We look after the books for small firms across the north of England, every month, without fuss. '.repeat(12)}</p></body>`, 'https://x.example/');
    const block = failedChecksBlock('clarity', two);
    assert.match(block, /<failed_checks>[\s\S]*- one_h1: /);
    assert.strictEqual(failedChecksBlock('ai', two).includes('one_h1'), false, 'only this lens');
    const p = buildLensPrompt('clarity', { url: 'https://x.example/', icp: null, conversionGoal: null, productsBlock: null }, two);
    assert.ok(p.user.includes('"checkId":"<id of the question or failed check it puts right, or empty>"'));
    assert.ok(p.user.includes('"checkId" names the ONE question above'));
    assert.ok(p.user.includes(block));
});

check('the column is declared, read by the tab and the chat, and the SQL is additive', () => {
    assert.ok(read('db/schema.ts').includes('checkId: text("check_id"),'));
    assert.ok(read('netlify/functions/site-audits.ts').includes('checkId: siteAuditFixes.checkId'));
    assert.ok(read('src/utils/site-audit-snapshot.ts').includes('(puts right score check ${f.checkId})'));
    const sql = read('db/z-mystery-shopper-fix-check-link.sql');
    assert.ok(sql.includes('ALTER TABLE site_audit_fixes ADD COLUMN IF NOT EXISTS check_id TEXT;'));
    assert.ok(!/DROP|DELETE|UPDATE /.test(sql.replace(/^--.*$/gm, '')));
});

check('the Website tab pairs a check with a fix by check_id only — never by the part of the score', () => {
    const tab = read('src/components/assistant-site-audit.js');
    assert.ok(tab.includes("const isLinked = (f, checkId, page) => !!f.checkId && f.checkId === checkId && sameUrl(fixPage(f), page || mainUrl());"));
    const b = tab.slice(tab.indexOf('function buckets('), tab.indexOf('function counts('));
    assert.ok(b.includes('isLinked(f, x.o.id, x.page)'));
    assert.ok(!/f\.lens === x\.o\.lens|f\.lens === o\.lens/.test(tab), 'no pairing by lens');
    assert.ok(tab.includes('data-sa-reject-linked'));
    // A rejected check on a page it no longer scores has no Bring back (review of #1055).
    assert.ok(tab.includes("It no longer scores this page."));
    assert.ok(!tab.includes('data-sa-goto-fix'), 'dead jump-to-fix code is gone');
});

check('review of #1056: chat rejects the check with its fix; Archived pairs only a joint reject; Bring back skips unscored pages', () => {
    assert.ok(read('netlify/functions/chat-orchestrator.ts').includes('A fix whose line says "puts right score check <checkId>" belongs to that missed check'));
    const tab = read('src/components/assistant-site-audit.js');
    const mate = tab.slice(tab.indexOf('function rejectedMate('), tab.indexOf('function buckets('));
    assert.ok(mate.includes('< 120e3'), 'rejected together, not at different times');
    assert.ok(mate.includes("const mateToRestore = (f) => { const m = rejectedMate(f); return m && pageView(m.pageUrl || mainUrl()) ? m : null; };"));
    assert.ok(tab.includes('const mate = mateToRestore(f);\n      const acts'), 'bulk Bring back uses it');
    assert.ok(tab.includes('data-status="open"${mateToRestore(f) ?'), 'the button uses it');
    // A linked fix marked done hides its check only until the page's next check (which still failed it).
    assert.ok(tab.includes("&& !(pageView(page)?.at && new Date(pageView(page).at) > new Date(f.updatedAt)));"));
    assert.ok(tab.includes('isLinked(f, x.o.id, x.page) && handles(f, x.page)'));
});

check('review of #1055: the tab loads three rounds of every page, not 12 checks', () => {
    assert.ok(read('netlify/functions/site-audits.ts').includes('.orderBy(desc(siteAuditRuns.id)).limit((MAX_EXTRA_PAGES + 1) * 3);'));
});

check('review of #1056: a fix raised again with a link gives that link to the copy already waiting', () => {
    const known = [
        { id: 1, beforeText: 'Contact us for a quote', status: 'open', checkId: null },
        { id: 2, beforeText: 'Learn more', status: 'dismissed', checkId: null },
        { id: 3, beforeText: 'We are the best', status: 'accepted', checkId: 'old' },
        { id: 4, beforeText: 'Tier A', status: 'accepted', checkId: null },
    ];
    const rows = [
        { beforeText: 'Contact  us for a quote', checkId: 'price' },   // whitespace forgiven
        { beforeText: 'Learn more', checkId: 'cta' },                  // rejected: left alone
        { beforeText: 'We are the best', checkId: 'claim' },           // already linked: kept
        { beforeText: 'Tier A', checkId: null },                       // no link to give
    ];
    assert.deepStrictEqual(linksForWaitingFixes(known, rows), [{ id: 1, checkId: 'price' }]);
    const worker = read('src/utils/site-audit.ts');
    assert.ok(worker.includes('for (const l of linksForWaitingFixes(known, rows))'));
    assert.ok(worker.includes('.where(and(eq(siteAuditFixes.id, l.id), sql`${siteAuditFixes.checkId} IS NULL`));'));
});

console.log(`\n${passed}/${total} passed`);
