// The blog's default feature image (FR#83): Blog setup ▸ Default feature image, an article's Feature image
// card showing it (and offering "use this picture on every article"), and the chat card. Real modules on a
// bare page, every function stubbed, with an in-memory setting standing in for blog_settings.

import { test, expect } from './fixtures';
import type { ApiStub } from './fixtures';
import type { Page } from '@playwright/test';

const POST_ID = 61;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/components/disruptive-ui-registry.js"></script><script src="/src/components/chat-session.js"></script><script src="/src/components/chat-pane.js"></script>
  <script src="/src/public/marked-bms-directives.js"></script><script src="/src/components/markdown-editor.js"></script>
  <script src="/src/generated/platform-constants.js"></script><script src="/src/components/blog-studio-modal.js"></script>
  <div id="card-host" style="padding:16px;max-width:480px"></div>
</body></html>`;

const svg = (fill: string, text: string) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><rect width="800" height="300" fill="${fill}"/><text x="400" y="170" font-size="48" text-anchor="middle" fill="white" font-family="sans-serif">${text}</text></svg>`);
const LIBRARY = [
    { id: 77, name: 'Logo banner', assetType: 'image', storageUrl: svg('#ec4899', 'Logo banner') },
    { id: 78, name: 'Harbour at dawn', assetType: 'image', storageUrl: svg('#3b82f6', 'Harbour at dawn') },
];

function stubBlog(api: ApiStub, opts: { ownFeature?: number | null; defaultId?: number | null } = {}) {
    const s = { def: opts.defaultId ?? null as number | null, posts: [] as Array<{ assetId: number | null }> };
    const pic = (id: number | null) => { const a = LIBRARY.find((x) => x.id === id); return a ? { assetId: a.id, name: a.name, url: a.storageUrl } : null; };
    api.set('get-assistants', { assistants: [{ id: 7, name: 'Quill', role: 'Blog Writer', roleKey: 'blog_writer', isActive: true, status: 'active' }] });
    api.set('blog-posts', () => ({ post: { id: POST_ID, assistantId: 7, title: 'Planning your first year of retirement', status: 'draft', bodyMarkdown: '## A new chapter\n\nSome words.', tags: [] } }));
    api.set('save-widget-config', { config: { publicKey: 'e2e-key' } });
    api.set('blog-keywords', { keywords: [] });
    api.set('content-assets', { assets: { pending: LIBRARY, scheduled: [], posted: [] } });
    api.set('blog-media', () => {
        const own = pic(opts.ownFeature ?? null);
        return { feature: own, inline: [], defaultFeature: own ? null : pic(s.def) };
    });
    api.set('blog-default-picture', (_r, body) => {
        const b = body as { assetId?: number | null } | null;
        if (b && 'assetId' in b) { s.posts.push({ assetId: b.assetId ?? null }); s.def = b.assetId ?? null; return { ok: true, default: pic(s.def), refreshed: 3, failed: 0, articles: 5, published: 3 }; }
        return { default: pic(s.def), articles: 5, published: 3 };
    });
    return s;
}

async function load(page: Page) {
    await page.route('**/e2e-blog-default-picture.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.goto('/e2e-blog-default-picture.html');
}

test('Blog setup: choose a default feature image, then remove it', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1200, height: 950 });
    const s = stubBlog(api);
    await load(page);
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ mode: 'setup', assistantId: 7 }));
    const sec = page.locator('[data-bs-sec="default-picture"]');
    await expect(sec).toBeVisible();
    await expect(sec.locator('.bs-sec-title')).toHaveText('Default feature image');
    if (!(await sec.evaluate((d) => (d as HTMLDetailsElement).open))) await sec.locator('summary').click();
    await expect(page.locator('#bs-dfp-current')).toContainText('No default yet');
    await expect(page.locator('#bs-dfp-count')).toHaveText('5 articles have no feature image of their own (3 live).');
    await expect(page.locator('#bs-dfp-clear')).toBeHidden();

    await page.locator('#bs-dfp-choose').click();
    await expect(page.locator('#bs-dfp-picker .bs-tile')).toHaveCount(2);
    await page.locator('#bs-dfp-picker img[alt="Harbour at dawn"]').click();
    await expect(page.locator('#bs-dfp-status')).toContainText('Saved — articles without their own feature image now use this picture. 3 live articles updated.');
    expect(s.posts).toEqual([{ assetId: 78 }]);
    await expect(page.locator('#bs-dfp-current img')).toHaveAttribute('alt', 'Harbour at dawn');
    await expect(page.locator('#bs-dfp-picker')).toBeHidden();
    await expect(page.locator('#bs-dfp-clear')).toBeVisible();
    await sec.screenshot({ path: 'test-results/blog-default-picture-setup.png' });

    await page.locator('#bs-dfp-clear').click();
    await expect(page.locator('#bs-dfp-status')).toContainText('Default removed');
    expect(s.posts[1]).toEqual({ assetId: null });
    await expect(page.locator('#bs-dfp-current')).toContainText('No default yet');
    // Inside an article's editor the section is not shown — it is a whole-blog setting.
    expect(pageErrors).toEqual([]);
});

test('an article with no picture of its own shows the default in its Feature image card', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1400, height: 950 });
    stubBlog(api, { defaultId: 77 });
    await load(page);
    await page.evaluate((id) => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: id, assistantId: 7 }), POST_ID);
    await expect(page.locator('[data-bs-sec="default-picture"]')).toBeHidden();
    const sec = page.locator('[data-bs-sec="feature"]');
    await sec.locator('summary').click();
    await expect(page.locator('#bs-feature-preview')).toHaveClass(/bs-feature-default/);
    await expect(page.locator('#bs-feature-default-note')).toContainText('default feature image');
    await expect(page.locator('#bs-feature-remove')).toBeHidden();
    await expect(page.locator('#bs-feature-make-default')).toBeHidden();
    await sec.screenshot({ path: 'test-results/blog-default-picture-article.png' });
    expect(pageErrors).toEqual([]);
});

test('an article\'s own picture can become every article\'s default', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1400, height: 950 });
    const s = stubBlog(api, { ownFeature: 78 });
    await load(page);
    await page.evaluate((id) => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: id, assistantId: 7 }), POST_ID);
    const sec = page.locator('[data-bs-sec="feature"]');
    await sec.locator('summary').click();
    await expect(page.locator('#bs-feature-default-note')).toBeHidden();
    await page.locator('#bs-feature-make-default').click();
    await expect(page.locator('#bs-feature-status')).toContainText('Saved — articles without their own feature image now use this picture.');
    expect(s.posts).toEqual([{ assetId: 78 }]);
    expect(pageErrors).toEqual([]);
});

test('the chat card shows the picture and sends the choice on a click', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    stubBlog(api);
    await load(page);
    const sent = await page.evaluate((url) => new Promise<unknown>((resolve) => {
        const host = document.getElementById('card-host')!;
        const reg = (window as unknown as { DisruptiveUIRegistry: { render(u: object): HTMLElement | null } }).DisruptiveUIRegistry;
        const card = reg.render({ type: 'blog_default_picture_proposal', op: 'set', assetId: 77, name: 'Logo banner', url, current: null, articles: 5, published: 3, blocked: null });
        host.appendChild(card!);
        host.addEventListener('blog:defaultPicture', (e) => {
            const d = (e as CustomEvent).detail;
            d.respond({ ok: true, message: 'Done — articles without their own feature image now use this picture.' });
            resolve({ op: d.op, assetId: d.assetId });
        });
        (card!.querySelector('[data-bdp-go]') as HTMLButtonElement).click();
    }), LIBRARY[0].storageUrl);
    expect(sent).toEqual({ op: 'set', assetId: 77 });
    const card = page.locator('#card-host > div');
    await expect(card).toContainText('Picture #77 “Logo banner” becomes the banner on every article without its own feature image — 5 articles (3 live) today');
    await expect(card).toContainText('Done — articles without their own feature image now use this picture.');
    await card.screenshot({ path: 'test-results/blog-default-picture-chat-card.png' });
    expect(pageErrors).toEqual([]);
});

test('a big blog is updated in batches until no articles are left', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1200, height: 950 });
    stubBlog(api);
    const bodies: unknown[] = [];
    let left = 250;
    api.set('blog-default-picture', (_r, body) => {
        if (!body) return { default: null, articles: 300, published: 300 };
        bodies.push(body);
        const done = Math.min(100, left); left -= done;
        return { ok: true, default: { assetId: 77, name: 'Logo banner', url: LIBRARY[0].storageUrl }, refreshed: done, failed: 0, left, articles: 300, published: 300 };
    });
    await load(page);
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ mode: 'setup', assistantId: 7 }));
    const sec = page.locator('[data-bs-sec="default-picture"]');
    if (!(await sec.evaluate((d) => (d as HTMLDetailsElement).open))) await sec.locator('summary').click();
    await page.locator('#bs-dfp-choose').click();
    await page.locator('#bs-dfp-picker img[alt="Logo banner"]').click();
    await expect(page.locator('#bs-dfp-status')).toContainText('250 live articles updated.');
    expect(bodies).toEqual([{ assetId: 77 }, { refreshOnly: true }, { refreshOnly: true }]);
    expect(pageErrors).toEqual([]);
});

test('a teammate who is not an owner or admin sees the blog-wide settings but not the controls', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1200, height: 950 });
    stubBlog(api, { defaultId: 77 });
    api.set('blog-default-picture', { default: { assetId: 77, name: 'Logo banner', url: LIBRARY[0].storageUrl }, articles: 5, published: 3, canManageBlogSettings: false });
    api.set('blog-keywords', { keywords: [{ keyword: 'wellbeing', articles: 2, published: 1 }], canManageBlogSettings: false });
    await load(page);
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ mode: 'setup', assistantId: 7 }));
    const sec = page.locator('[data-bs-sec="default-picture"]');
    if (!(await sec.evaluate((d) => (d as HTMLDetailsElement).open))) await sec.locator('summary').click();
    await expect(page.locator('#bs-dfp-current img')).toBeVisible();
    await expect(page.locator('#bs-dfp-choose')).toBeHidden();
    await expect(page.locator('#bs-dfp-upload')).toBeHidden();
    await expect(page.locator('#bs-dfp-clear')).toBeHidden();
    await expect(page.locator('#bs-dfp-count')).toContainText('Only the workspace owner or an admin can change it.');
    await sec.screenshot({ path: 'test-results/blog-default-picture-member.png' });

    const kw = page.locator('[data-bs-sec="keywords"]');
    if (!(await kw.evaluate((d) => (d as HTMLDetailsElement).open))) await kw.locator('summary').click();
    await expect(kw.locator('.bs-kw-table tr')).toHaveCount(1);
    await expect(kw.getByRole('button', { name: 'Rename wellbeing' })).toHaveCount(0);
    await expect(kw).toContainText('Only the workspace owner or an admin can rename or remove a keyword on every article.');
    expect(pageErrors).toEqual([]);
});

test('a teammate who is not an owner or admin is not offered "use on every article" on an article', async ({ page, api, pageErrors }) => {
    await page.setViewportSize({ width: 1400, height: 950 });
    stubBlog(api, { ownFeature: 78 });
    api.set('blog-media', { feature: { assetId: 78, name: 'Harbour at dawn', url: LIBRARY[1].storageUrl }, inline: [], defaultFeature: null, canManageBlogSettings: false });
    await load(page);
    await page.evaluate((id) => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: id, assistantId: 7 }), POST_ID);
    await page.locator('[data-bs-sec="feature"] summary').click();
    await expect(page.locator('#bs-feature-remove')).toBeVisible();
    await expect(page.locator('#bs-feature-make-default')).toBeHidden();
    expect(pageErrors).toEqual([]);
});
