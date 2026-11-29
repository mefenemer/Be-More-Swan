// Fix pipeline #98 (prod 2026-11-29, org 37): "Chat box cuts off a long paste". The owner pasted a video transcript
// into the Video Producer chat and the box silently kept only the first 4,000 characters (maxlength), with nothing
// said. The chat now takes up to 20,000 characters (the size the server already reads from an attached document),
// and a paste over that stays whole in the box with a clear message instead of being cut.

import { test, expect, openWorkspace } from './fixtures';
import type { Page } from '@playwright/test';

async function openVideoChat(page: Page) {
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#assistant-detail-content')).toBeVisible();
    const input = page.locator('[data-chat-input]:visible').first();
    if (!(await input.count())) await page.locator('#rm-chat').click();
    await expect(page.locator('[data-chat-input]:visible').first()).toBeVisible();
    return page.locator('[data-chat-input]:visible').first();
}
const transcript = (n: number) => Array.from({ length: Math.ceil(n / 50) }, (_, i) => `Line ${String(i).padStart(4, '0')}: the presenter explains it.`.padEnd(49, '.') + '\n').join('').slice(0, n - 1) + '.';   // ends in a word: the chat trims trailing space

test.use({ viewport: { width: 1600, height: 1000 } });

test('a 10,000-character transcript pasted into the Video Producer chat is sent whole', async ({ page, api, signedIn, pageErrors }) => {
    api.set('get-assistant-context', { id: 9, name: 'Jones', role: 'Video Producer', roleKey: 'video_producer', status: 'working', lifecycleStatus: 'active', context: {}, goals: [], configuration: {} });
    api.set('chat-orchestrator', { chatSessionId: 9, message: { id: 1, role: 'assistant', content: 'Got the transcript.', uiElement: null } });
    const input = await openVideoChat(page);
    const text = transcript(10_000);
    await input.focus();
    await page.keyboard.insertText(text);   // as a paste: the browser applies maxlength to typed or pasted text
    expect((await input.inputValue()).length).toBe(10_000);
    await input.press('Enter');
    await expect(page.getByText('Got the transcript.')).toBeVisible();
    const sent = (api.called('chat-orchestrator')[0].body as { message: string }).message;
    expect(sent.length).toBe(10_000);
    expect(pageErrors).toEqual([]);
});

test('a paste over the limit stays whole in the box and says why it can’t be sent yet', async ({ page, api, signedIn, pageErrors }) => {
    api.set('get-assistant-context', { id: 9, name: 'Jones', role: 'Video Producer', roleKey: 'video_producer', status: 'working', lifecycleStatus: 'active', context: {}, goals: [], configuration: {} });
    api.set('chat-orchestrator', { chatSessionId: 9, message: { id: 1, role: 'assistant', content: 'unexpected', uiElement: null } });
    const input = await openVideoChat(page);
    await input.focus();
    await page.keyboard.insertText(transcript(25_000));
    expect((await input.inputValue()).length).toBe(25_000);
    await expect(page.getByText(/25,000 characters/)).toBeVisible();
    await input.press('Enter');
    expect(api.called('chat-orchestrator').length).toBe(0);
    expect((await input.inputValue()).length).toBe(25_000);
    expect(pageErrors).toEqual([]);
});
