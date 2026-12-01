// Prod issue #117: "Add a feature image" (asked before Approve / Publish / Schedule) takes the author
// to the Feature image card, which offered only a drop box — no way to pick or upload anything. The
// card now has Upload (straight to the hero) and Choose (opens the Images & media picker).

import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/public/marked-bms-directives.js"></script><script src="/src/components/markdown-editor.js"></script>
  <script src="/src/generated/platform-constants.js"></script><script src="/src/components/blog-studio-modal.js"></script>
</body></html>`;

// 1x1 transparent PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

async function open(page: Page) {
    await page.route('**/e2e-blog-feature.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.goto('/e2e-blog-feature.html');
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: 9 }));
    await expect(page.locator('#bs-workspace')).toBeVisible();
    // Open the card the way the "Add a feature image" answer does.
    await page.evaluate(() => { (document.querySelector('[data-bs-sec="feature"]') as HTMLDetailsElement).open = true; });
}

test.beforeEach(({ api }) => {
    api.set('blog-posts', { post: { id: 9, title: 'A post', status: 'draft', bodyMarkdown: 'Words.' } });
    api.set('blog-media', (_route, body) => (body && (body as { action?: string }).action === 'attach'
        ? { feature: { assetId: 41, url: '/images/BeMoreSwan_SwanAI.png' }, inline: [] }
        : { feature: null, inline: [] }));
});

test('Upload in the Feature image card sets the feature image', async ({ page, api }) => {
    api.set('content-upload-url', { uploadUrl: 'x', storageKey: 'k', storageUrl: '/images/BeMoreSwan_SwanAI.png', mock: true });
    api.set('content-assets', { asset: { id: 41, assetType: 'image', storageUrl: '/images/BeMoreSwan_SwanAI.png' } });
    await open(page);
    await expect(page.locator('#bs-hero-upload')).toBeVisible();
    await page.locator('#bs-hero-upload-input').setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.locator('#bs-feature-preview img')).toBeVisible();
    await expect(page.locator('#bs-feature-status')).toContainText('Set as the feature image');
    const attach = api.called('blog-media').find((c) => (c.body as { action?: string })?.action === 'attach');
    expect(attach?.body).toMatchObject({ role: 'feature', assetId: 41, blogPostId: 9 });
});

test('Choose in the Feature image card shows the library there; clicking an image sets it', async ({ page, api }) => {
    api.set('content-assets', { assets: { posted: [
        { id: 41, assetType: 'image', name: 'Swan', storageUrl: '/images/BeMoreSwan_SwanAI.png' },
        { id: 42, assetType: 'video', name: 'Clip', storageUrl: '/images/clip.mp4' },
    ] } });
    await open(page);
    await page.locator('#bs-hero-choose').click();
    // Drawn inside the Feature image card — opening Images & media would close this card.
    const tiles = page.locator('#bs-hero-picker .bs-tile');
    await expect(tiles).toHaveCount(1);               // images only: the hero cannot be a video
    await expect(page.locator('[data-bs-sec="feature"]')).toHaveAttribute('open', '');
    await tiles.first().locator('img').click();
    await expect(page.locator('#bs-feature-preview img')).toBeVisible();
    await expect(page.locator('#bs-feature-status')).toContainText('Set as the feature image');
    const attach = api.called('blog-media').find((c) => (c.body as { action?: string })?.action === 'attach');
    expect(attach?.body).toMatchObject({ role: 'feature', assetId: 41 });
});
