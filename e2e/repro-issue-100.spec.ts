// Issue #100 (prod, org 40): on the Social Media Assistant's page, the button in the "Needs you" box
// (top right, beside the chat) did not open the post. With one post waiting it read "Open Posts →" and only
// scrolled to the Posts list already on screen. It now opens that post; with several waiting it still goes
// to the list. Clicking a post's own row in the box opened it before and still does.

import { test, expect, openWorkspace } from './fixtures';

test.use({ viewport: { width: 1600, height: 1000 } });

test('a post named in "Needs you" opens in the post editor', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const slot = new Date(Date.now() + 2 * 86400_000).toISOString();
    const drafts = [{
        id: 5939, assistantId: 9, assistantName: 'Mira', platform: 'instagram', status: 'pending_approval',
        caption: 'Your money plan is only half a retirement plan.', publishDate: slot, generatedAt: slot,
    }];
    api.set('get-assistant-context', { id: 9, name: 'Mira', role: 'Social Media Assistant', roleKey: 'social_media_manager', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('get-assistants', { assistants: [{ id: 9, name: 'Mira', role: 'Social Media Assistant', roleKey: 'social_media_manager', isActive: true, status: 'active' }] });
    api.set('check-capacity', { connectedPlatforms: ['instagram', 'facebook', 'linkedin'] });
    api.set('get-social-drafts', (route) => (
        new URL(route.request().url()).searchParams.get('status') === 'pending_approval'
            ? { drafts, total: 1, hasMore: false }
            : { drafts: [], total: 0, hasMore: false }
    ));

    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    const item = page.locator('#needs-you-list .ny-item[data-ny-id="5939"]');
    await expect(item).toBeVisible({ timeout: 10_000 });
    await page.screenshot({ path: 'test-results/repro-issue-100-before-click.png' });

    const go = page.locator('#needs-you-go');
    await expect(go).toHaveText(/Open the post/);
    await go.click();
    await expect(page.locator('#post-review-modal')).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: 'test-results/repro-issue-100-after-click.png' });
    expect(pageErrors).toEqual([]);
});

test('with several posts waiting, the button still goes to the list', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const slot = (d: number) => new Date(Date.now() + d * 86400_000).toISOString();
    const drafts = [5939, 5940].map((id, i) => ({
        id, assistantId: 9, assistantName: 'Mira', platform: 'instagram', status: 'pending_approval',
        caption: `Waiting post ${i + 1}`, publishDate: slot(i + 2), generatedAt: slot(i + 2),
    }));
    api.set('get-assistant-context', { id: 9, name: 'Mira', role: 'Social Media Assistant', roleKey: 'social_media_manager', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('get-social-drafts', (route) => (
        new URL(route.request().url()).searchParams.get('status') === 'pending_approval'
            ? { drafts, total: 2, hasMore: false }
            : { drafts: [], total: 0, hasMore: false }
    ));
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    const go = page.locator('#needs-you-go');
    await expect(go).toHaveText(/Open Posts/, { timeout: 10_000 });
    await go.click();
    await expect(page.locator('#post-review-modal')).toBeHidden();
    expect(pageErrors).toEqual([]);
});
