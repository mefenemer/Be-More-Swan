// FR#80 (docs/blog-to-video-plan.md): a video made from one of the workspace's published articles — the Videos tab's
// "Start from one of your articles" picker, and Blog Studio's "Make a video of this article". The real modules on bare
// pages, every function stubbed.

import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import type { ApiStub } from './fixtures';

const VIDEOS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <div class="page-wide p-4"><div id="maintab-videos"><div id="videos-host"></div></div></div>
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script><script src="/src/components/tab-head.js"></script>
  <script src="/src/components/assistant-videos.js"></script>
  <script>AssistantVideos.init({ assistantId: 6, assistantName: 'Cleo', setup: {} }); setTimeout(() => AssistantVideos.activate(), 50);</script>
</body></html>`;

const ARTICLE = { id: 31, title: 'Plant garlic now', summary: 'When and how to plant garlic.', url: 'https://shop.test/blog/garlic', publishedAt: '2026-11-30T10:00:00.000Z' };

function stubVideos(api: ApiStub, articles: unknown[]) {
    api.set('video-projects', (route) => {
        const url = route.request().url();
        if (route.request().method() === 'GET') {
            if (url.includes('articles=1')) return { articles };
            return { projects: [] };
        }
        return { project: { id: 90, aiAssistantId: 6, title: 'Plant garlic now', status: 'planning', origin: 'user', brief: { lengthS: 30, sourceArticle: { blogPostId: 31 } }, sceneThumbs: {}, storyboard: null } };
    });
}

async function openVideos(page: Page) {
    await page.route('**/e2e-videos-article.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: VIDEOS_PAGE }));
    await page.goto('/e2e-videos-article.html');
    await page.locator('[data-vid-act="new"]').first().click();
    await expect(page.locator('[data-vid-form]')).toBeVisible();
}

test('New video: choosing an article fills the brief, and the article goes with it', async ({ page, api, pageErrors }) => {
    stubVideos(api, [ARTICLE]);
    await openVideos(page);
    const pick = page.locator('select[name="sourceArticleId"]');
    await expect(pick).toBeVisible();
    await expect(pick.locator('option')).toHaveCount(2);
    await pick.selectOption(String(ARTICLE.id));
    await expect(page.locator('textarea[name="message"]')).toHaveValue('A video of my article “Plant garlic now”: When and how to plant garlic.');
    await expect(page.locator('input[name="cta"]')).toHaveValue('Read the full article: https://shop.test/blog/garlic');
    await expect(page.locator('[data-vid-article-note]')).toBeVisible();
    await page.screenshot({ path: 'test-results/video-from-article-picker.png' });

    await page.getByRole('button', { name: 'Plan this video' }).click();
    await expect.poll(() => api.called('video-projects').filter((c) => (c.body as { action?: string })?.action === 'create').length).toBe(1);
    const create = api.called('video-projects').find((c) => (c.body as { action?: string })?.action === 'create')!.body as { brief: Record<string, unknown> };
    expect(create.brief.sourceArticle).toEqual({ blogPostId: 31 });
    expect(create.brief.message).toContain('Plant garlic now');
    expect(pageErrors).toEqual([]);
});

test('New video: no published articles → no picker, and no article is sent', async ({ page, api, pageErrors }) => {
    stubVideos(api, []);
    await openVideos(page);
    await expect.poll(() => api.called('video-projects').filter((c) => c.url.includes('articles=1')).length).toBeGreaterThan(0);
    await expect(page.locator('select[name="sourceArticleId"]')).toHaveCount(0);
    await page.locator('textarea[name="message"]').fill('Our autumn menu is here, this week only.');
    await page.getByRole('button', { name: 'Plan this video' }).click();
    await expect.poll(() => api.called('video-projects').filter((c) => (c.body as { action?: string })?.action === 'create').length).toBe(1);
    const create = api.called('video-projects').find((c) => (c.body as { action?: string })?.action === 'create')!.body as { brief: Record<string, unknown> };
    expect(create.brief.sourceArticle).toBeUndefined();
    expect(pageErrors).toEqual([]);
});

// ── Blog Studio ──

const STUDIO_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/public/marked-bms-directives.js"></script><script src="/src/components/markdown-editor.js"></script>
  <script src="/src/generated/platform-constants.js"></script><script src="/src/components/blog-studio-modal.js"></script>
</body></html>`;

test.beforeEach(({ api }) => { api.set('save-widget-config', { config: { publicKey: 'e2e-key' } }); });

async function openStudio(page: Page) {
    await page.route('**/e2e-blog-video.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: STUDIO_PAGE }));
    await page.goto('/e2e-blog-video.html');
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: 31 }));
    await expect(page.locator('#bs-workspace')).toBeVisible();
}

test('Blog Studio: a published article offers "Make a video of this article" and starts it', async ({ page, api, pageErrors }) => {
    api.set('blog-posts', { post: { id: 31, title: 'Plant garlic now', status: 'published', bodyMarkdown: 'Garlic goes in the ground in October.' } });
    api.set('video-projects', (route, body) => {
        if (route.request().method() === 'GET') return { producer: { id: 6, name: 'Cleo' } };
        expect(body).toEqual({ action: 'from_blog', blogPostId: 31 });
        return { created: true, assistantId: 6, assistantName: 'Cleo', project: { id: 90 } };
    });
    await openStudio(page);
    const btn = page.locator('#bs-make-video');
    await expect(btn).not.toHaveClass(/bs-hidden/);
    // It sits in "Approve & publish", beside Unpublish and "Send to connected platforms" (the sections fold one at a time).
    await page.locator('[data-bs-sec="publish"] > summary').click();
    await expect(btn).toBeVisible();
    await btn.click();
    await expect(page.locator('#bs-action-status')).toContainText('Cleo is planning a video of this article');
    await expect(page.locator('#bs-action-status').getByRole('button', { name: 'Open the Videos tab' })).toBeVisible();
    await page.screenshot({ path: 'test-results/video-from-article-studio.png' });
    expect(pageErrors).toEqual([]);
});

test('Blog Studio: no button on a draft, or with no Video Producer', async ({ page, api, pageErrors }) => {
    api.set('blog-posts', { post: { id: 31, title: 'Plant garlic now', status: 'draft', bodyMarkdown: 'Garlic goes in the ground in October.' } });
    api.set('video-projects', { producer: { id: 6, name: 'Cleo' } });
    await openStudio(page);
    await page.waitForTimeout(300);
    await expect(page.locator('#bs-make-video')).toBeHidden();

    api.set('blog-posts', { post: { id: 31, title: 'Plant garlic now', status: 'published', bodyMarkdown: 'Garlic goes in the ground in October.' } });
    api.set('video-projects', { producer: null });
    await page.reload();
    await openStudio(page);
    await page.waitForTimeout(300);
    await expect(page.locator('#bs-make-video')).toBeHidden();
    expect(pageErrors).toEqual([]);
});

// The Blog Writer chat's article card, action "video" (review of #1011: nothing ran it through to from_blog).
const CHAT_STUDIO_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/components/disruptive-ui-registry.js"></script><script src="/src/components/chat-session.js"></script><script src="/src/components/chat-pane.js"></script>
  <script src="/src/public/marked-bms-directives.js"></script><script src="/src/components/markdown-editor.js"></script>
  <script src="/src/generated/platform-constants.js"></script><script src="/src/components/blog-studio-modal.js"></script>
</body></html>`;

async function chatAskForVideo(page: Page) {
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.route('**/e2e-blog-video-chat.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: CHAT_STUDIO_PAGE }));
    await page.goto('/e2e-blog-video-chat.html');
    await page.evaluate(() => (window as unknown as { openBlogStudio(o: object): void }).openBlogStudio({ postId: 31, assistantId: 7 }));
    const input = page.locator('#bs-chat-host [data-chat-input]');
    await expect(input).toBeVisible();
    await input.fill('Make a video of this article');
    await input.press('Enter');
}

function stubChatArticle(api: ApiStub) {
    api.set('get-assistants', { assistants: [{ id: 7, name: 'Quill', role: 'Blog Writer', roleKey: 'blog_writer', isActive: true, status: 'active' }] });
    api.set('blog-posts', { post: { id: 31, assistantId: 7, title: 'Plant garlic now', status: 'published', bodyMarkdown: 'Garlic goes in the ground in October.' } });
    api.set('chat-orchestrator', () => ({ chatSessionId: 9, message: { id: 1, role: 'assistant', content: 'Here you go.', uiElement: {
        type: 'blog_action_proposal', action: 'video', postId: 31, title: 'Plant garlic now', status: 'published', blocked: null,
    } } }));
}

test('Blog Writer chat: the "video" card starts the video through from_blog', async ({ page, api, pageErrors }) => {
    stubChatArticle(api);
    api.set('video-projects', (route, body) => {
        if (route.request().method() === 'GET') return { producer: { id: 6, name: 'Cleo' } };
        expect(body).toEqual({ action: 'from_blog', blogPostId: 31 });
        return { created: true, assistantId: 6, assistantName: 'Cleo', project: { id: 90 } };
    });
    await chatAskForVideo(page);
    await page.getByRole('button', { name: 'Plan the video' }).click();
    await expect(page.getByText('Cleo is planning a video of this article')).toBeVisible();
    expect(pageErrors).toEqual([]);
});

test('Blog Writer chat: a refusal shows the readable sentence, not a code', async ({ page, api, pageErrors }) => {
    stubChatArticle(api);
    api.set('video-projects', async (route) => {
        if (route.request().method() === 'GET') return { producer: { id: 6, name: 'Cleo' } };
        // The plan gate's answer (video-projects.ts): a code in `error`, the sentence in `message`.
        await route.fulfill({ status: 403, json: { error: 'video_requires_upgrade', message: 'Videos are on the Busywork Buster and Digital Employee plans.' } });
        return undefined;
    });
    await chatAskForVideo(page);
    await page.getByRole('button', { name: 'Plan the video' }).click();
    await expect(page.getByText('Videos are on the Busywork Buster and Digital Employee plans.')).toBeVisible();
    await expect(page.getByText('video_requires_upgrade')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});
