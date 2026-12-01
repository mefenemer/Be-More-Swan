// Issue #106 (prod, 2026-12-01): "Mystery Shopper chat opens as centred pop-up, not docked on the right". The
// Mystery Shopper had no `tabChat` in the registry, so its page had no docked chat and the right-hand menu's
// Chat opened the pop-up. Every other working role docks its chat beside its main tab (same fix as #70).

import { test, expect, openWorkspace } from './fixtures';

test.use({ viewport: { width: 1600, height: 1000 } });

test('Mystery Shopper: the chat is docked beside the Website tab, and Chat never opens the pop-up', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    api.set('get-assistant-context', { id: 9, name: 'Sherlock', role: 'Mystery Shopper', roleKey: 'mystery_shopper', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');

    const input = page.locator('#tabchat-chat-host [data-chat-input]');
    await expect(input).toBeVisible();
    const tab = await page.locator('#maintab-website').boundingBox();
    const chat = await page.locator('#tabchat-chat-col').boundingBox();
    expect(tab!.x + tab!.width).toBeLessThanOrEqual(chat!.x);           // on the right, beside the tab

    // ✕ closes it; the right-hand menu's Chat brings it back, docked — no centred pop-up.
    await page.locator('#tabchat-chat-host [data-chatpane-close]').click();
    await expect(input).toBeHidden();
    await page.locator('#rm-chat').click();
    await expect(input).toBeVisible();
    await expect(page.locator('#assistant-chat-modal')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/repro-issue-106.png' });
    expect(pageErrors).toEqual([]);
});
