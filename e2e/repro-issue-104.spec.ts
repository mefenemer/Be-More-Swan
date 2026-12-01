// Issue #104 (prod, org 40, 2026-11-30): "Picture replacement in a blog article not completing". The owner asked
// the Blog Writing Assistant to replace picture #2802 in article #163. The first job (2485) swapped it at
// 21:27:43, yet the article kept showing #2802 and later held it again.
//
// What happened: the card was pressed a second time (job 2486, 21:27:40) while the first job was still running
// and the article was closed. Blog Studio only refused a second rewrite when the article was OPEN, and it kept
// one flag per article. The second job failed fast ("no longer in the article"), its "finished" event released
// the lock on the reopened editor, and the first job's "done" then found nothing locked and skipped the reload.
// The editor sat unlocked on the old words and its autosave put #2802 back over the swap.
//
// The real modules on a bare page; every function is stubbed. The chat card's events (chat-session.js) are
// dispatched exactly as it sends them.

import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const POST_ID = 163;
const OLD = 'Change is hard.\n\n:::media{asset=2802 type=image alt="Women walking, in masks"}\n\nStaying put is hard too.';
const NEW = 'Change is hard.\n\n:::media{asset=2809 type=image alt="Women walking and chatting"}\n\nStaying put is hard too.';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/components/disruptive-ui-registry.js"></script><script src="/src/components/chat-session.js"></script><script src="/src/components/chat-pane.js"></script>
  <script src="/src/public/marked-bms-directives.js"></script><script src="/src/components/markdown-editor.js"></script>
  <script src="/src/generated/platform-constants.js"></script><script src="/src/components/blog-studio-modal.js"></script>
</body></html>`;

/** Fire a chat card's rewrite event the way chat-session.js does, and hand back its detail. */
const start = (page: Page) => page.evaluate((postId) => {
    const d = { postId, open: false, busy: false, ready: null };
    document.dispatchEvent(new CustomEvent('blog:rewriteStarting', { detail: d }));
    return { open: d.open, busy: d.busy };
}, POST_ID);
const finish = (page: Page, outcome: string) => page.evaluate(([postId, o]) => {
    document.dispatchEvent(new CustomEvent('blog:rewriteFinished', { detail: { postId, outcome: o } }));
}, [POST_ID, outcome] as const);

async function setup(page: Page, api: import('./fixtures').ApiStub) {
    await page.setViewportSize({ width: 1500, height: 900 });
    const store = { saved: OLD };
    api.set('get-assistants', { assistants: [{ id: 14, name: 'Quill', role: 'Blog Writer', roleKey: 'blog_writer', isActive: true, status: 'active' }] });
    api.set('blog-posts', () => ({ post: { id: POST_ID, assistantId: 14, title: 'Choosing Your Hard', status: 'pending_approval', bodyMarkdown: store.saved } }));
    api.set('save-widget-config', { config: { publicKey: 'e2e-key' } });
    api.set('save-blog-draft', (_route, body) => {
        const md = (body as { bodyMarkdown?: string }).bodyMarkdown;
        if (typeof md === 'string') store.saved = md;
        return { ok: true, updatedAt: new Date().toISOString() };
    });
    await page.route('**/e2e-blog-studio.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.goto('/e2e-blog-studio.html');
    return store;
}
const openArticle = async (page: Page) => {
    await page.evaluate((id) => (window as any).openBlogStudio({ postId: id, assistantId: 14 }), POST_ID);
    await expect(page.locator('#bs-editor .bmsme-block').first()).toBeVisible();
};
const closeArticle = (page: Page) => page.evaluate(() => (window as any).closeBlogStudio());

test('a second picture job on the same article is refused while the first runs, so the swap is kept', async ({ page, api, pageErrors }) => {
    const store = await setup(page, api);

    // Job 1 ("replace #2802") starts with the article closed.
    expect(await start(page)).toEqual({ open: false, busy: false });
    // The same card pressed again before job 1 has finished: refused, as it already is with the article open.
    expect((await start(page)).busy).toBe(true);

    // The article is opened mid-job: locked, on the words from before the swap.
    await page.evaluate((id) => (window as any).openBlogStudio({ postId: id, assistantId: 14 }), POST_ID);
    await expect(page.locator('#bs-editor .bmsme-block').first()).toBeVisible();

    // Job 1 swaps the picture on the server and finishes: the editor reloads the new version.
    store.saved = NEW;
    await finish(page, 'done');
    await expect.poll(() => page.evaluate(() => (window as any).BlogStudio?.getMarkdown?.() ?? document.querySelector('#bs-editor')?.textContent ?? ''))
        .not.toContain('Women walking, in masks');
    // An edit and the autosave keep the swap: the old picture never comes back.
    await page.locator('#bs-editor .bmsme-block', { hasText: 'Staying put' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Really.');
    await expect.poll(() => store.saved, { timeout: 5000 }).toContain('Really.');
    expect(store.saved).toContain('asset=2809');
    expect(store.saved).not.toContain('asset=2802');
    expect(pageErrors).toEqual([]);
});

test('started with the article OPEN, then closed: a second press is still refused (review of #983)', async ({ page, api, pageErrors }) => {
    await setup(page, api);
    await openArticle(page);
    expect(await start(page)).toEqual({ open: true, busy: false });   // job 1, article open and locked
    await closeArticle(page);
    expect((await start(page)).busy).toBe(true);                      // the same card again, article closed
    expect(pageErrors).toEqual([]);
});

test('a job the chat stopped waiting for is still treated as running (review of #983)', async ({ page, api, pageErrors }) => {
    await setup(page, api);
    expect((await start(page)).busy).toBe(false);
    await finish(page, 'running');                                    // the chat's 3-minute wait ran out
    expect((await start(page)).busy).toBe(true);
    await finish(page, 'done');                                       // reported later: free again
    expect((await start(page)).busy).toBe(false);
    expect(pageErrors).toEqual([]);
});
