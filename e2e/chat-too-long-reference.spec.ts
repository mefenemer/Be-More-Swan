// The "too long" warning follows the selected part of the page (review of #953, Fix pipeline #98). The chat counts the
// selected part (the 🎯 chip) with what was typed. Removing the chip used to leave "That's N characters" on screen
// until the next key press, and adding one never said the message was now too long. The real chat on a bare page.

import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"></head><body>
  <div id="host" style="width:600px;height:700px"></div>
  <script src="/dialogs.js"></script><script src="/src/components/disruptive-ui-registry.js"></script>
  <script src="/src/components/chat-session.js"></script>
  <script>window.chat = ChatSession.mount({ container: document.getElementById('host'), assistantId: 9, assistantName: 'Jones', roleKey: 'video_producer' });</script>
</body></html>`;

async function open(page: Page) {
    await page.route('**/e2e-chat-too-long.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.goto('/e2e-chat-too-long.html');
    const input = page.locator('[data-chat-input]');
    await expect(input).toBeVisible();
    return input;
}
const words = (n: number) => 'word '.repeat(Math.ceil(n / 5)).slice(0, n - 1) + 'x';

test('removing the selected part clears the warning at once, and adding one shows it', async ({ page, api, pageErrors }) => {
    api.set('chat-orchestrator', { chatSessionId: 9, message: { id: 1, role: 'assistant', content: 'Got it.', uiElement: null } });
    const input = await open(page);
    await input.focus();
    await page.keyboard.insertText(words(19_000));
    await expect(page.getByText(/characters — the chat takes up to 20,000/)).toHaveCount(0);

    // Adding a 2,000-character selected part puts it over: the warning shows without another key press.
    await page.evaluate((m) => (window as any).chat.setReference({ label: 'Scene 3', message: m }), words(2_000));
    await expect(page.getByText(/21,002 characters — the chat takes up to 20,000/)).toBeVisible();

    // × on the chip: back under, and the warning goes at once.
    await page.locator('[data-chat-ref-clear]').click();
    await expect(page.getByText(/characters — the chat takes up to 20,000/)).toHaveCount(0);

    await input.press('Enter');
    await expect(page.getByText('Got it.')).toBeVisible();
    expect((api.called('chat-orchestrator')[0].body as { message: string }).message.length).toBe(19_000);
    expect(pageErrors).toEqual([]);
});

test('a warning from sending with the chip set clears when the chip is removed', async ({ page, api, pageErrors }) => {
    api.set('chat-orchestrator', { chatSessionId: 9, message: { id: 1, role: 'assistant', content: 'Got it.', uiElement: null } });
    await open(page);
    await page.evaluate((m) => (window as any).chat.setReference({ label: 'Scene 3', message: m }), words(2_000));
    // Sent by the page itself (as a card's button does), over the limit with the chip: the warning shows, nothing goes.
    await page.evaluate((t) => (window as any).chat.sendMessage(t), words(19_000));
    await expect(page.getByText(/21,002 characters — the chat takes up to 20,000/)).toBeVisible();
    expect(api.called('chat-orchestrator').length).toBe(0);
    await page.locator('[data-chat-ref-clear]').click();
    await expect(page.getByText(/characters — the chat takes up to 20,000/)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});
