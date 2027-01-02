// tests/connect-zoom.test.ts — the page Zoom's Marketplace sends people to (connect-zoom.html).
// Zoom's reviewer refused a help article here (30 Nov 2026): signed in must reach Connect Zoom, signed out must log in first.
// Run:  npx tsx tests/connect-zoom.test.ts
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { connectFailedUrl } from '../netlify/functions/oauth-integrations';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const PAGE = read('connect-zoom.html');
const OAUTH = read('netlify/functions/oauth-integrations.ts');
const SCRIPT = PAGE.match(/<script>([\s\S]*?)<\/script>/)![1];

type El = { textContent: string; href: string; children: El[]; appendChild(c: El): void; style: Record<string, string>; className: string };
const el = (): El => {
    const e = { href: '', children: [] as El[], style: {}, className: '', _t: '', appendChild(c: El) { e.children.push(c); } } as unknown as El & { _t: string };
    Object.defineProperty(e, 'textContent', { get: () => e._t, set: (v: string) => { e._t = v; e.children = []; } });
    return e;
};
async function open(status: number, zoom: object | null, search = '') {
    const box = el(); let went = '';
    runInNewContext(SCRIPT, {
        document: { getElementById: () => box, createElement: el }, URLSearchParams, encodeURIComponent, console: { error() {} },
        window: { location: { search, replace: (u: string) => { went = u; } } },
        fetch: async () => ({ status, ok: status < 400, json: async () => ({ providers: { zoom } }) }),
    });
    await new Promise((r) => setTimeout(r, 5));
    return { went, text: box.children.map((c) => c.textContent).join(' '), link: box.children.find((c) => c.href)?.href };
}
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; }
}

async function main() {
await check('signed out goes to log in, and comes back here', async () => {
    assert.equal((await open(401, null)).went, '/login.html?redirect=%2Fconnect-zoom.html');
});
await check('signed in can connect Zoom, and returns here', async () => {
    const r = await open(200, { available: true, connected: false });
    assert.equal(r.went, '');
    assert.equal(r.link, '/api/oauth/zoom/connect?returnTo=connect_zoom');
    assert.match(OAUTH, /connect_zoom: '\/connect-zoom\.html'/);
});
await check('connected names the account and offers no second connect', async () => {
    const r = await open(200, { available: true, connected: true, accountName: 'a@b.test' });
    assert.match(r.text, /connected as a@b\.test/); assert.equal(r.link, undefined);
});
await check('pressing Cancel on Zoom comes back with a way to try again', async () => {
    assert.match((await open(200, { available: true, connected: false }, '?oauth_error=access_denied')).text, /wasn’t connected/);
    assert.match((await open(200, { available: true, connected: false }, '?oauth_error=scope_missing')).text, /allow every permission/);
});
await check('a failed connect returns here only when it began here', () => {
    assert.equal(connectFailedUrl('zoom', 'connect_zoom', 'scope_missing'), '/connect-zoom.html?oauth_error=scope_missing');
    assert.equal(connectFailedUrl('zoom', 'calendar', 'csrf_fail'), '/integrations.html?oauth_error=csrf_fail&provider=zoom');
    assert.equal(connectFailedUrl('hubspot', 'connect_zoom', 'csrf_fail'), '/integrations.html?oauth_error=csrf_fail&provider=hubspot');
});
await check('the server says whether Zoom is switched on', () => {
    assert.match(OAUTH, /provider === 'zoom' \? \{ available: await isFeatureEnabled\(ctx\.organisationId, MEETING_BOT_ZOOM_FLAG\)/);
});
await check('an account with no workspace is told what to do, not sent round in a loop', async () => {
    const r = await open(403, null); assert.match(r.text, /Finish setting up/); assert.equal(r.link, undefined);
});
await check('a workspace without Zoom is told so, with no dead button', async () => {
    const r = await open(200, { available: false, connected: false });
    assert.match(r.text, /isn’t switched on/); assert.equal(r.link, undefined);
});
await check('a failed check offers a retry', async () => assert.equal((await open(500, null)).link, '/connect-zoom.html'));
await check('reviewer sign-in only ever sends on to this one page', () => {
    assert.match(read('review-login.html'), /get\('next'\) === 'connect-zoom' \? '\/connect-zoom\.html' : data\.redirect/);
});
console.log(`\n${passed} checks passed`);
}
main();
