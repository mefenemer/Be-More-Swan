// tests/repro-issue-97.test.ts
// Fix pipeline #97 (prod 2026-11-29, org 37): "Video Producer can't open a YouTube link". The chat reads linked pages
// with one plain fetch of the page (chat-links.ts). From the server, YouTube's watch page answered with an error
// status, safe-fetch said "That link returned an error (…)", and the assistant told the owner it couldn't open the
// video. Even when the page does load, the plain reader only gets the title, a cut-off description and footer text.
//
// After the fix a YouTube link (watch, youtu.be, shorts, embed, live) is read through YouTube's own oEmbed address
// (title and channel, which answers servers) plus, when the watch page loads, its full description and length. It
// says plainly that the spoken words (transcript) are not read from a link, so the model asks for a paste.
//
// Run:  npx tsx tests/repro-issue-97.test.ts

import assert from 'node:assert';
import { readLink, linkedPagesBlock } from '../src/utils/chat-links';
import { SafeFetchError } from '../src/utils/safe-fetch';

const URL_ = 'https://www.youtube.com/watch?v=Zksf5xKOo-s';
const oembed = JSON.stringify({ title: 'NVIDIA Auto Ontology: Give Your AI a Map of Your Database (Free)', author_name: 'Example Channel', type: 'video' });
const watchHtml = `<html><head><title>NVIDIA Auto Ontology - YouTube</title></head><body><script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"Zksf5xKOo-s","title":"NVIDIA Auto Ontology","lengthSeconds":"754","shortDescription":"AI agents guess what your database means.\\nThis video shows the free tool step by step.\\n\\nChapters:\\n0:00 Intro","author":"Example Channel"}};</script><footer>© 2026 Google LLC</footer></body></html>`;

type Fetch = (u: string, o?: unknown) => Promise<{ finalUrl: string; contentType: string; body: string }>;
const route = (watch: 'error' | 'ok', oe: 'ok' | 'error'): Fetch => async (u) => {
    if (u.includes('/oembed')) {
        if (oe === 'error') throw new SafeFetchError('That link returned an error (404).', 'http_error');
        return { finalUrl: u, contentType: 'application/json', body: oembed };
    }
    if (watch === 'error') throw new SafeFetchError('That link returned an error (429).', 'http_error');
    return { finalUrl: u, contentType: 'text/html; charset=utf-8', body: watchHtml };
};

(async () => {
    // 1. Prod: the watch page refuses the server. The video is still read (title + channel).
    const a = await readLink(URL_, route('error', 'ok') as any);
    assert.ok(a.ok, 'a YouTube link the watch page refuses is still read: ' + JSON.stringify(a));
    if (a.ok) {
        assert.match(a.title, /NVIDIA Auto Ontology/);
        assert.match(a.text, /Example Channel/);
        assert.match(a.text, /transcript/i, 'says the spoken words are not read from a link');
    }

    // 2. The watch page loads: the FULL description and the length, no footer text.
    const b = await readLink(URL_, route('ok', 'ok') as any);
    assert.ok(b.ok);
    if (b.ok) {
        assert.match(b.text, /step by step/);
        assert.match(b.text, /0:00 Intro/);
        assert.match(b.text, /12:34/, 'length 754 s → 12:34');
        assert.ok(!b.text.includes('Google LLC'), 'no footer text');
    }

    // 2b. Review of #954: oEmbed refuses (not embeddable) but the page loads → the page's own title and channel;
    // and the watch page is fetched with truncate, so a page over the size cap still gives its player data.
    const seen: unknown[] = [];
    const d = await readLink(URL_, (async (u: string, o: unknown) => { seen.push(o); return route('ok', 'error')(u); }) as any);
    assert.ok(d.ok);
    if (d.ok) { assert.strictEqual(d.title, 'NVIDIA Auto Ontology'); assert.match(d.text, /Example Channel/); }
    assert.ok(seen.some((o) => (o as { truncate?: boolean })?.truncate === true), 'watch page fetched with truncate');

    // 3. Private or removed (oEmbed refuses too): unreadable, and says why.
    const c = await readLink(URL_, route('error', 'error') as any);
    assert.ok(!c.ok);
    if (!c.ok) assert.match(c.why, /private|removed|YouTube/i);

    // 4. Every YouTube address form, and the rendered block for the model.
    for (const u of ['https://youtu.be/Zksf5xKOo-s', 'https://www.youtube.com/shorts/Zksf5xKOo-s', 'https://m.youtube.com/watch?v=Zksf5xKOo-s&t=30', 'https://www.youtube.com/embed/Zksf5xKOo-s', 'https://www.youtube.com/live/Zksf5xKOo-s']) {
        const r = await readLink(u, route('error', 'ok') as any);
        assert.ok(r.ok, `${u} is read as a YouTube video`);
    }
    const block = await linkedPagesBlock(`Use this as a reference ${URL_}`, route('error', 'ok') as any);
    assert.match(block, /<linked_page url="https:\/\/www\.youtube\.com\/watch\?v=Zksf5xKOo-s"/);
    assert.ok(!/unreadable="true"/.test(block));

    // 5. A non-YouTube page is read exactly as before.
    const other = await readLink('https://cafe.test/menu', (async (u: string) => ({ finalUrl: u, contentType: 'text/html', body: '<html><head><title>Menu</title></head><body><main><p>Eggs</p></main></body></html>' })) as any);
    assert.ok(other.ok && other.title === 'Menu');

    console.log('repro-issue-97: ok');
})().catch((err) => { console.error(err); process.exit(1); });
