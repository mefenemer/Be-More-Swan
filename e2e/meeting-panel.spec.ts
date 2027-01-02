// The meeting panel: opened from the Calendar before a call and from Review after it, every function stubbed.
import { test, expect, openWorkspace } from './fixtures';

const SHOTS = process.env.PANEL_SHOTS;
const ukDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const clients = [{ id: 1, name: 'Harbour Bakery' }, { id: 2, name: 'Northside Physio' }];
const noteTaker = { id: 21, name: 'Nora', zoom: true, tasksPer5Min: 1, nextTasksPer5Min: null, why: '' };
const link = 'https://meet.google.com/abc-defg-hij';
const minutes = {
    id: 9, assistantId: 21, title: 'Spring menu planning', approvalStatus: 'pending_approval', at: new Date().toISOString(), summary: 'The spring menu goes to print on Friday, with two new dishes.',
    decisions: ['Print 200 copies'], risks: [], tasks: [{ description: 'Send the final proofs', assignee: 'Mark', dueDate: '2027-01-08' }, { description: 'Book the photographer', assignee: 'Unassigned', dueDate: null }, { description: 'Talk about the weather', assignee: 'Unassigned', dueDate: null }],
    attendees: [{ name: 'Sam', email: 'sam@harbour.test' }], followup: { on: true, mailbox: true, sent: false, subject: 'Spring menu', body: 'Hi Sam, thanks for today.' }, sendsTo: [],
};

for (const [name, viewport] of [['wide', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
    test.describe(name, () => {
        test.use({ viewport });

        test('before a call: who it is for, and the Note Taker on and off', async ({ page, api, signedIn, pageErrors }) => {
            const start = new Date(Date.now() + 20 * 60_000); let bot: any = null;
            const item = { title: 'Menu chat with Harbour Bakery', start: start.toISOString(), end: new Date(+start + 3_600_000).toISOString(), date: ukDay(start), place: null, joinUrl: link, source: 'calendar', noteTaker: false };
            api.set('client-work', (route: any) => { const q = new URL(route.request().url()).searchParams; return q.get('check') ? { on: true } : q.get('calendar') ? { state: 'ok', items: [item] } : q.get('dates') ? { items: [] } : {}; });
            api.set('meeting-panel', (route: any) => (route.request().method() === 'POST' ? { ok: true } : { canEdit: true, clients, clientId: bot ? 2 : null, chosen: !!bot, noteTaker, bot, minutes: null }));
            api.set('meeting-bots', (route: any) => {
                const b = route.request().postDataJSON();
                bot = b.action === 'remove' ? null : { id: 5, assistantId: 21, title: null, meetingUrl: link, joinAt: start.toISOString(), status: 'scheduled', statusReason: null, writeUp: 'none' };
                return { bot: bot ?? { id: 5 } };
            });
            await openWorkspace(page, 'calendar');
            await page.locator('[data-cal-own^="event:"]').first().click();
            const panel = page.getByRole('dialog', { name: item.title });
            await expect(panel.getByRole('link', { name: 'Join call' })).toHaveAttribute('href', link);
            // Read from the name, and only kept once there is something to keep it with.
            const who = panel.getByLabel('Belongs to');
            await expect(who).toHaveValue('1');
            await who.selectOption('2');
            await panel.getByRole('switch', { name: 'Take notes' }).check();
            await expect(panel).toContainText(/The Note Taker joins at \d\d:\d\d/);
            await expect(panel.getByRole('button', { name: 'Send it now' })).toBeVisible();
            if (SHOTS) await page.screenshot({ path: `${SHOTS}/before-${name}.png` });
            const sent = api.called('meeting-bots').map((c: any) => c.body).filter((b: any) => b?.action === 'send');
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ assistantId: 21, meetingUrl: link, clientId: 2 });
            expect(JSON.stringify(sent[0])).not.toContain('Menu chat');
            expect(api.called('meeting-panel').filter((c) => c.method === 'POST')).toHaveLength(0);
            await panel.getByRole('switch', { name: 'Take notes' }).uncheck();
            await expect(panel.getByRole('switch', { name: 'Take notes' })).not.toBeChecked();
            await page.keyboard.press('Escape');
            await expect(panel).toHaveCount(0);
            expect(pageErrors).toEqual([]);
        });

        test('after a call: read, untick, choose no client, approve; nobody is emailed', async ({ page, api, signedIn, pageErrors }) => {
            let status = 'pending_approval';
            api.set('review-waiting', () => ({ total: 1, groups: [{ key: 'meeting-21', assistantId: 21, assistantName: 'Nora', label: 'Meeting notes to approve', tab: 'review-queue', count: 1, items: [{ id: 9, title: minutes.title, at: null }] }] }));
            api.set('meeting-panel', (route: any) => (route.request().method() === 'POST' ? { ok: true } : { canEdit: true, clients, clientId: 1, chosen: true, noteTaker: null, bot: null, minutes: { ...minutes, approvalStatus: status } }));
            api.set('assistant-records', (route: any) => { if (route.request().postDataJSON()?.approvalStatus) status = 'approved'; return { record: { id: 9 } }; });
            await openWorkspace(page, 'review-queue');
            await page.locator('[data-rq-waiting="meeting-21"]').click();
            const panel = page.getByRole('dialog', { name: minutes.title });
            await expect(panel).toContainText('Waiting for your approval');
            await expect(panel.getByRole('button', { name: 'Approve and add 3 tasks' })).toBeVisible();
            if (SHOTS) await page.screenshot({ path: `${SHOTS}/after-${name}.png` });
            await panel.getByLabel('Talk about the weather').uncheck();
            await panel.getByLabel('Belongs to').selectOption('');
            await expect(panel).toContainText('The tasks go on your own list');
            // Changing a word keeps the ticks.
            await panel.getByRole('button', { name: 'Edit' }).click();
            if (SHOTS) await page.screenshot({ path: `${SHOTS}/edit-${name}.png` });
            await panel.getByLabel('Name', { exact: true }).fill('Spring menu');
            await panel.getByRole('button', { name: 'Save changes' }).click();
            await panel.getByRole('button', { name: 'Approve and add 2 tasks' }).click();
            await expect(panel).toHaveCount(0);
            const patches = api.called('assistant-records').filter((c) => c.method === 'PATCH').map((c: any) => c.body);
            expect(patches[0]).toMatchObject({ id: 9, title: 'Spring menu' });
            expect(patches[0].approvalStatus).toBeUndefined();
            expect(patches[1]).toMatchObject({ id: 9, approvalStatus: 'approved', holdFollowup: true });
            expect(patches[1].dataMerge).toEqual({ tasks: minutes.tasks.slice(0, 2) });
            expect(api.called('meeting-panel').filter((c) => c.method === 'POST').map((c: any) => c.body.clientId)).toEqual([null, null]);
            expect(pageErrors).toEqual([]);
        });
    });
}

test('ticking the email sends what was read, and a failed approval keeps it all', async ({ page, api, signedIn }) => {
    let fail = true;
    api.set('review-waiting', { total: 1, groups: [{ key: 'meeting-21', assistantId: 21, assistantName: 'Nora', label: 'Meeting notes to approve', tab: 'review-queue', count: 1, items: [{ id: 9, title: minutes.title, at: null }] }] });
    api.set('meeting-panel', { canEdit: true, clients: null, clientId: null, chosen: false, noteTaker: null, bot: null, minutes });
    api.set('assistant-records', async (route: any) => { if (route.request().method() === 'PATCH' && fail) { await route.fulfill({ status: 500, json: { error: 'Not just now.' } }); return undefined; } return { record: { id: 9 } }; });
    await openWorkspace(page, 'review-queue');
    await page.locator('[data-rq-waiting="meeting-21"]').click();
    const panel = page.getByRole('dialog', { name: minutes.title });
    await expect(panel.getByLabel('Belongs to')).toHaveCount(0);
    await panel.getByLabel('Email the summary to Sam').check();
    await panel.getByLabel('Message').fill('Hi Sam, see below.');
    await panel.getByRole('button', { name: 'Approve and email' }).click();
    await expect(panel.getByRole('alert')).toHaveText('Not just now.');
    await expect(panel.getByLabel('Message')).toHaveValue('Hi Sam, see below.');
    fail = false;
    await panel.getByRole('button', { name: 'Approve and email' }).click();
    await expect(panel).toHaveCount(0);
    const last = api.called('assistant-records').filter((c) => c.method === 'PATCH').at(-1)!.body as any;
    expect(last).toMatchObject({ holdFollowup: false, dataMerge: { followupEmail: { subject: 'Spring menu', body: 'Hi Sam, see below.' } } });
});
