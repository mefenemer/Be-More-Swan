// The Dashboard as the person's day: what needs them, their meetings and tasks, for a client or not. Every function stubbed.
import { test, expect, openWorkspace } from './fixtures';

const SHOTS = process.env.PANEL_SHOTS;
const ukDay = (n = 0) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const at = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
const task = (id: number, title: string, dueDate: string, client: string | null, over = {}) => ({ id, title, dueDate, client, project: null, priority: 'normal', fromMeeting: false, ...over });
const ev = (title: string, date: string, over = {}) => ({ title, date, start: at(-90), end: at(-60), place: null, joinUrl: null, source: 'calendar', ...over });

function stub(api: any) {
    const nora = { id: 21, name: 'Nora', role: 'Meeting Note Taker', roleKey: 'meeting_note_taker', lifecycleStatus: 'active', opSignals: { pendingReview: 1 } };
    const felix = { id: 17, name: 'Felix', role: 'Social Media', roleKey: 'social_media', lifecycleStatus: 'active', opSignals: { pendingReview: 2 } };
    api.set('get-assistants', () => ({ assistants: [nora, felix] }));
    api.set('review-waiting', () => ({ total: 1, groups: [{ key: 'meeting-21', assistantId: 21, assistantName: 'Nora', label: 'Meeting notes to approve', tab: 'review-queue', count: 1, items: [{ id: 9, title: 'Menu <b>review</b>', at: null }] }] }));
    api.set('client-work', (route: any) => {
        if (route.request().method() === 'POST') return { ok: true };
        const q = new URL(route.request().url()).searchParams;
        if (q.get('check')) return { on: true };
        if (q.get('calendar')) return { state: 'ok',
            today: [ev('Menu review', ukDay(), { clientId: 1, visit: { botId: 5, status: 'done', recordId: 9, waiting: true } }), ev('Team catch-up', ukDay(), { clientId: null, noteTaker: true, start: at(1), end: at(40), joinUrl: 'https://meet.google.com/abc-defg-hij' })],
            week: [ev('Website planning with Northside Physio', ukDay(3))] };
        if (q.get('day')) return { canEdit: true, clients: [{ id: 1, name: 'Harbour Bakery' }, { id: 2, name: 'Northside Physio' }],
            tasks: { date: ukDay(), overdue: [task(1, 'Write the About page', ukDay(-4), 'Northside Physio')], today: [task(2, 'Renew <i>insurance</i>', ukDay(), null)], week: [task(3, 'Call the printer', ukDay(4), 'Harbour Bakery')], undated: 2 },
            email: { state: 'ok', total: 1, items: [{ id: 4, from: 'Priya Shah', subject: 'Question about the homepage', mailboxId: 3, priority: 'now', receivedAt: null, clientId: 2 }] } };
        return {};
    });
}

for (const [name, viewport] of [['wide', { width: 1440, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
    test.describe(name, () => {
        test.use({ viewport });
        test('what needs them, and today or this week, client or not', async ({ page, api, signedIn, pageErrors }) => {
            stub(api);
            await openWorkspace(page, 'dashboard');
            const needs = page.locator('#needs-you'); const day = page.locator('#dash-day');
            // 1 set of minutes, 1 email, and Felix's 2: the minutes are not counted again for Nora.
            await expect(needs).toContainText('4 things waiting for you');
            await expect(needs).toContainText('Menu <b>review</b>');
            await expect(needs.locator('[data-ny-id]')).toHaveCount(1);
            await expect(day).toContainText('Harbour Bakery · Minutes ready to approve');
            await expect(day).toContainText('No client · Note Taker is joining');
            await expect(day.getByRole('link', { name: 'Join: Team catch-up' })).toBeVisible();
            await expect(day).toContainText('Renew <i>insurance</i>');
            await expect(day).not.toContainText('Call the printer');
            if (SHOTS) await page.screenshot({ path: `${SHOTS}/day-${name}.png` });
            await day.getByRole('button', { name: 'This week' }).click();
            await expect(day.getByRole('button', { name: 'This week' })).toBeFocused();
            await expect(day).toContainText('Call the printer');
            // A client only named in an event is found here, in the browser.
            await expect(day).toContainText(/Northside Physio\n?.*· Northside Physio/);
            if (SHOTS) await day.screenshot({ path: `${SHOTS}/week-${name}.png` });
            await day.getByRole('checkbox', { name: 'Done: Call the printer' }).check();
            await expect(day.locator('.dd-done')).toContainText('Call the printer');
            expect(api.called('client-work').map((c: any) => c.body).filter((b: any) => b?.action)).toEqual([{ action: 'task_done', id: 3, done: true }]);
            await day.getByRole('button', { name: 'Team catch-up', exact: true }).click();
            await expect(page.getByRole('dialog', { name: 'Team catch-up' })).toBeVisible();
            await page.keyboard.press('Escape');
            await needs.getByRole('button', { name: /^Review minutes/ }).click();
            await expect.poll(() => api.called('meeting-panel').length).toBeGreaterThan(1);
            expect(pageErrors).toEqual([]);
        });
    });
}

test('with the Clients page off, the Dashboard is as it was', async ({ page, api, signedIn, pageErrors }) => {
    stub(api);
    api.set('client-work', () => ({ status: 404, json: { code: 'off' } }));
    await openWorkspace(page, 'dashboard');
    await expect(page.locator('#needs-you')).toContainText('3 things waiting for you');
    await expect(page.locator('#dash-day')).toBeHidden();
    await expect(page.locator('.dash-sub-team')).toContainText('while you were away');
    expect(pageErrors).toEqual([]);
});
