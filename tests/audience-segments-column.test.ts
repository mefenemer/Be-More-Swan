// tests/audience-segments-column.test.ts
// The Audience list's Segments column: shown by default, before Tags; Tags off until ticked.
//
// Three ways it could mislead:
//   1. A RULE-BASED segment has no membership rows, so a column fed from the join table would say a
//      person is in no segment while the newsletter goes to them.
//   2. Somebody who already customised their columns has a saved list with no "segments" in it, and
//      would never see the new column.
//   3. "Could not load" shown as "—" reads as "in no segment".
//
// audience.js is RUN here (in a vm with a stand-in page), not read as text.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { dynamicSegmentIdsByContact } from '../src/utils/audience-segment-membership';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(root, 'audience.js'), 'utf8');

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (err) { console.error(`  ✗ ${name}\n    ${(err as Error).message}`); process.exitCode = 1; }
}

const SEGMENTS = [
    { id: 1, name: 'Weekly newsletter', kind: 'manual' },
    { id: 2, name: 'Opened lately', kind: 'dynamic' },
    { id: 3, name: 'VIP', kind: 'tag' },
];
const CONTACTS = [
    { id: 10, email: 'a@example.com', status: 'subscribed', source: 'manual', createdAt: '2026-12-01', segmentIds: [1, 3], ruleSegmentIds: [2] },
    { id: 11, email: 'b@example.com', status: 'subscribed', source: 'manual', createdAt: '2026-12-02', segmentIds: [], ruleSegmentIds: [] },
];

/** Loads the page with these saved choices and answers, and returns what the table and menu say. */
async function page(opts: { saved?: Record<string, string>; contacts?: object; segmentsDelay?: number; segmentsFail?: boolean } = {}) {
    const store = new Map(Object.entries(opts.saved || {}));
    const els = new Map<string, any>();
    const el = (id: string) => {
        if (!els.has(id)) {
            const handlers: Record<string, any> = {};
            els.set(id, {
                id, innerHTML: '', textContent: '', value: '', dataset: {}, style: { display: 'none' }, handlers,
                classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
                addEventListener: (t: string, f: any) => { handlers[t] = f; },
                setAttribute() {}, getAttribute: () => null, removeAttribute() {}, appendChild() {},
                querySelector: () => null, querySelectorAll: () => [], closest: () => null,
            });
        }
        return els.get(id);
    };
    const window: any = {
        ListPager: { page: (items: unknown[]) => ({ items, page: 1 }), controlsHtml: () => '', bind() {} },
        showToast() {}, addEventListener() {},
    };
    const ctx = vm.createContext({
        window, console: { ...console, error() {} }, URLSearchParams, setTimeout, clearTimeout,
        location: { origin: 'https://example.com', search: '', hash: '', href: 'https://example.com/' },
        document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => el('x'), body: el('body') },
        localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
        fetch: async (url: string) => {
            const ok = (body: object) => ({ ok: true, json: async () => body });
            if (url.includes('audience-segments')) {
                await new Promise((r) => setTimeout(r, opts.segmentsDelay || 0));
                return opts.segmentsFail ? { ok: false, status: 500, json: async () => ({}) } : ok({ segments: SEGMENTS });
            }
            if (url.includes('audience-contacts')) return ok({ contacts: CONTACTS, counts: {}, total: 2, ...opts.contacts });
            return ok({ fields: [], keys: [] });
        },
    });
    vm.runInContext(SRC, ctx);
    await window.initAudience();
    const headers = () => [...el('aud-head').innerHTML.matchAll(/<th[^>]*>([^<]+)/g)].map((m: any) => m[1].trim()).filter(Boolean);
    const rows = () => el('aud-rows').innerHTML.split('<tr').slice(1) as string[];
    const menu = el('aud-columns-menu');
    return {
        headers, rows, store,
        openMenu: () => { menu.style.display = 'none'; el('aud-columns-btn').handlers.click({ stopPropagation() {} }); return menu.innerHTML as string; },
        tick: (key: string, checked: boolean) => menu.handlers.change({ target: { closest: () => ({ checked, getAttribute: () => key }) } }),
        reset: () => menu.handlers.click({ stopPropagation() {}, target: { closest: () => ({}) } }),
    };
}

async function main() {
    await check('by default Segments shows and Tags does not', async () => {
        const p = await page();
        assert.deepStrictEqual(p.headers(), ['Contact', 'Status', 'Source', 'Segments', 'Last emailed', 'Added']);
    });

    await check('the Columns list offers both, Segments first, and Tags unticked', async () => {
        const html = (await page()).openMenu();
        const boxes = [...html.matchAll(/data-col="([^"]+)" (checked)?/g)].map((m) => [m[1], !!m[2]]);
        const i = boxes.findIndex(([k]) => k === 'segments');
        assert.deepStrictEqual(boxes.slice(i, i + 2), [['segments', true], ['tags', false]]);
    });

    await check('ticking Tags puts it straight after Segments; Segments can be unticked; Reset undoes both', async () => {
        const p = await page();
        p.tick('tags', true);
        const h = p.headers();
        assert.strictEqual(h.indexOf('Tags'), h.indexOf('Segments') + 1);
        assert.match(p.rows().join(''), /VIP/);
        p.tick('segments', false);
        assert.ok(!p.headers().includes('Segments') && p.headers().includes('Tags'));
        p.reset();
        assert.ok(p.headers().includes('Segments') && !p.headers().includes('Tags'));
    });

    await check('a person\'s manual AND rule-based segments show, and their tags do not', async () => {
        const [b, a] = (await page()).rows();
        assert.match(a, /Weekly newsletter/);
        assert.match(a, /◆ Opened lately/);
        assert.ok(!/VIP/.test(a));
        assert.ok(!/Weekly|Opened lately/.test(b));
    });

    await check('names appear even when the segments answer after the contacts', async () => {
        assert.match((await page({ segmentsDelay: 30 })).rows().join(''), /Weekly newsletter/);
    });

    await check('a choice saved before this column existed gains Segments, loses Tags, keeps the rest', async () => {
        const p = await page({ saved: { 'bms.audience.columns': JSON.stringify(['status', 'tags', 'phone']) } });
        assert.deepStrictEqual(p.headers(), ['Contact', 'Status', 'Segments', 'Phone']);
    });

    await check('a choice made since then is left alone, even with the old one still saved', async () => {
        const p = await page({ saved: { 'bms.audience.columns': '["status"]', 'bms.audience.columns.v2': '["tags"]' } });
        assert.deepStrictEqual(p.headers(), ['Contact', 'Tags']);
    });

    await check('segments that could not be read say so instead of showing "—"', async () => {
        assert.match((await page({ segmentsFail: true })).rows()[0], /Couldn't load/);
        assert.match((await page({ contacts: { segmentsUnavailable: true } })).rows()[0], /Couldn't load/);
    });

    // ── The server side: who a rule-based segment holds ──────────────────────
    await check('each rule is asked for this organisation and these contacts only; a broken rule matches nobody', async () => {
        const wheres: { sql: string; params: unknown[] }[] = [];
        const answers = [
            [{ id: 2, rules: { match: 'all', conditions: [{ field: 'source', op: 'is', value: 'manual' }] } },
                { id: 4, rules: { match: 'all', conditions: [] } },
                { id: 5, rules: { match: 'all', conditions: [{ field: 'tag', op: 'in', value: 3 }] } }],
            [{ id: 10 }, { id: 11 }], [{ id: 10 }],
        ];
        const db = { select: () => {
            const chain: any = {
                from: () => chain, orderBy: () => chain,
                where: (w: any) => { wheres.push(new PgDialect().sqlToQuery(w)); return chain; },
                then: (ok: any, bad: any) => Promise.resolve(answers.shift()).then(ok, bad),
            };
            return chain;
        } };
        const got = await dynamicSegmentIdsByContact(db, 42, [10, 11]);
        assert.deepStrictEqual([...got], [[10, [2, 5]], [11, [2]]]);
        assert.strictEqual(wheres.length, 3, 'the empty rule is never asked — it would match everybody');
        for (const w of wheres) assert.ok(w.sql.includes('"organisation_id" =') && w.params.includes(42));
        for (const w of wheres.slice(1)) assert.match(w.sql, /"audience_contacts"\."id" in/);
    });

    await check('no contacts on the page asks nothing', async () => {
        assert.strictEqual((await dynamicSegmentIdsByContact(null, 42, [])).size, 0);
    });

    console.log(`\n${passed} passed`);
}
main();
