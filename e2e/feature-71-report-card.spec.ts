// Feature request #71 (owner, prod 2026-11-29): "When you ask me to confirm the raising of a bug, I would like a button
// to appear for me to confirm or reject." The report card is that: its own two buttons, "Send report" (or "Send
// idea") and "Don't send" — the owner never saw it because the Video Producer wrote the card as prose (#99, PR #951).
// Pins the card in the Video Producer's chat: both buttons; "Send report" files the issue; "Don't send" sends nothing,
// says "Not sent", and records that for the assistant's next turn.

import { test, expect, openWorkspace } from './fixtures';
import type { Page } from '@playwright/test';

const card = {
    type: 'mentor_support_request', destination: 'issue', from: 'Video Producer',
    summary: 'Report that the Video Producer couldn’t open a YouTube link.',
    subject: 'Video Producer can’t open a YouTube link', description: 'I shared a YouTube link and it said it couldn’t open it.',
};

async function askForReport(page: Page, api: any) {
    api.set('get-assistant-context', { id: 9, name: 'Jones', role: 'Video Producer', roleKey: 'video_producer', status: 'working', lifecycleStatus: 'active', context: {}, goals: [], configuration: {} });
    api.set('chat-orchestrator', { chatSessionId: 9, message: { id: 41, role: 'assistant', content: 'Here it is — nothing is sent until you press Send report.', uiElement: card } });
    api.set('issue-reports', { ok: true, id: 100 });
    api.set('mentor', { ok: true });
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#assistant-detail-content')).toBeVisible();
    if (!(await page.locator('[data-chat-input]:visible').count())) await page.locator('#rm-chat').click();
    const input = page.locator('[data-chat-input]:visible').first();
    await input.fill('Raise a bug that you cannot open that video');
    await input.press('Enter');
    await expect(page.getByText('Report a problem to Be More Swan')).toBeVisible();
}

test.use({ viewport: { width: 1600, height: 1000 } });

test('the report card offers Send report and Don’t send; Send report files the issue', async ({ page, api, signedIn, pageErrors }) => {
    await askForReport(page, api);
    await expect(page.getByRole('button', { name: 'Send report' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Don’t send' })).toBeVisible();
    await page.getByRole('button', { name: 'Send report' }).click();
    await expect(page.getByText(/^Sent — follow it under Help & Support/)).toBeVisible();
    const sent = api.called('issue-reports').at(-1)?.body as { description: string; sourceLocation: string };
    expect(sent.description).toContain('Video Producer can’t open a YouTube link');
    expect(sent.sourceLocation).toBe('Video Producer chat');
    expect(pageErrors).toEqual([]);
});

test('Don’t send sends nothing, says so, and tells the assistant', async ({ page, api, signedIn, pageErrors }) => {
    await askForReport(page, api);
    await page.getByRole('button', { name: 'Don’t send' }).click();
    await expect(page.getByText('Not sent — nothing went to Be More Swan.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send report' })).toBeDisabled();
    expect(api.called('issue-reports').length).toBe(0);
    await expect.poll(() => api.called('mentor').length).toBeGreaterThan(0);
    const outcome = api.called('mentor').at(-1)?.body as { action: string; messageId: number; outcome: string; note?: string };
    expect(outcome).toMatchObject({ action: 'card_outcome', messageId: 41, outcome: 'not_now', note: 'Not sent — nothing went to Be More Swan.' });
    expect(pageErrors).toEqual([]);
});
