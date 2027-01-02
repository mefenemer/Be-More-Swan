// The Clients page's monthly income goal: set, shown on Today and Reports, changed and removed.
import { test, expect, openWorkspace } from './fixtures';

const SHOTS = process.env.CLIENTS_SHOTS;

test('set a monthly income goal, see it on Today and Reports, then remove it', async ({ page, api, signedIn, pageErrors }) => {
    let goal: number | null = null;
    const today = new Date().toISOString().slice(0, 10); const month = today.slice(0, 7);
    const income = () => ({ month, goalPence: goal, paidPence: 120_000, duePence: 90_000, overduePence: 45_000, laterPence: 60_000, toFindPence: Math.max(0, (goal ?? 0) - 210_000) });
    const task = { id: 7, clientId: 1, projectId: null, title: 'Send menu proofs', owedBy: 'me', waitingOn: null, priority: 'high', dueDate: today, dueNote: null, status: 'open', source: 'manual', boardColumn: null };
    const totals = { tasks: 6, received: 1, hours: 31.5, hoursLogged: true, inPence: 120_000, owedPence: 150_000, overduePence: 45_000 };
    api.set('client-work', (route: any) => {
        const req = route.request(); const q = new URL(req.url()).searchParams;
        if (req.method() === 'POST') { const b = req.postDataJSON(); if (b.action === 'save_goal') goal = b.amount ? Number(b.amount.replace(/,/g, '')) * 100 : null; return { ok: true }; }
        if (q.get('check')) return { on: true };
        if (q.get('calendar')) return { state: 'none', today: [], week: [] };
        if (q.get('report')) return { month, months: [month], total: totals, before: { ...totals, tasks: 4 }, clients: [], assistants: [], income: income() };
        return {
            clients: [{ id: 1, name: 'Harbour Bakery', status: 'active' }], projects: [], tasks: [task], invoices: [], contacts: [], linked: [], board: [{ id: 'todo', name: 'To do' }, { id: 'done', name: 'Done' }],
            today: { date: today, overdue: [], today: [task], week: [], waiting: [], toSend: [], toChase: [] }, email: { state: 'off' }, feedback: null, mentor: null, canEdit: true, income: income(),
            invoicing: { ready: true, vat: false, canSetUp: true, settings: {}, card: { on: false, connected: false, canTake: false } },
        };
    });
    await openWorkspace(page);
    await page.locator('#nav-clients').click();
    const root = page.locator('#cw-root');
    await root.getByRole('button', { name: 'Set a goal' }).click();
    const dialog = page.getByRole('dialog', { name: 'Monthly income goal' });
    await dialog.getByLabel('Goal for each month (£)').fill('3,000');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/goal-set.png` });
    await dialog.getByRole('button', { name: 'Save' }).click();

    const card = root.locator('.cw-goal');
    await expect(card).toContainText('£1,200 paid of £3,000');
    await expect(card).toContainText('Invoiced and due: £900');
    await expect(card).toContainText('Still to find: £900');
    await expect(card).toContainText('£450 of what’s due is overdue.');
    await expect(card).toContainText('£600 more is invoiced, but due after this month.');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/goal-today.png` });
    await page.getByRole('tab', { name: 'Reports' }).click();
    await expect(root.locator('.cw-goal')).toContainText('Still to find: £900');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/goal-reports.png` });

    await root.getByRole('button', { name: 'Change goal' }).click();
    await page.getByRole('button', { name: 'Remove goal' }).click();
    await expect(root.getByRole('button', { name: 'Set a goal' })).toBeVisible();
    const saved = api.called('client-work').filter((c: any) => c.method === 'POST').map((c: any) => c.body.amount);
    expect(saved).toEqual(['3,000', '']);
});
