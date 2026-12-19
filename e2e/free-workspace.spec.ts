// Admin → Workspaces → "Create a free workspace": the button, the dialog, the email preview, the
// confirm-before-send, and the invite list's Resend / Cancel. Functions are stubbed (fixtures.ts).
import { test, expect } from './fixtures';

const FW = 'admin-free-workspaces';
const TIERS = [
    { tierKey: 'saver', name: 'The Workflow Saver', monthlyPriceGbp: 29 },
    { tierKey: 'buster', name: 'The Busywork Buster', monthlyPriceGbp: 79 },
];
const INVITE = {
    id: 3, email: 'sam@acme.test', companyName: 'Acme Bakery', contactFirstName: 'Sam', plan: 'The Workflow Saver',
    code: 'FREE-ACMEBAKERY-AB12', summary: '100% off forever', createdAt: '2026-12-18T10:00:00Z',
    lastSentAt: '2026-12-18T10:00:00Z', registeredAt: null, cancelledAt: null, status: 'invited',
};

async function openWorkspaces(page: any, api: any, perms = ['view_workspaces', 'manage_coupons']) {
    api.set('admin-api', (route: any) => (route.request().url().includes('workspaces-summary')
        ? { workspaces: [], inactiveDays: 30, stripeChecked: true }
        : { permissions: perms }));
    await page.goto('/admin.html');
    await page.waitForFunction(() => typeof (window as any).adminNav === 'function');
    await page.evaluate(() => (window as any).adminNav('workspaces'));
}

test.describe('Admin → Workspaces → Create a free workspace', () => {
    test('fill in, preview, confirm, and the request carries exactly what was typed', async ({ page, signedIn, api, pageErrors }) => {
        let created = false;
        api.set(FW, (route: any) => {
            if (route.request().method() === 'GET') return { invites: created ? [INVITE] : [], tiers: TIERS, livemode: false };
            const body = JSON.parse(route.request().postData() || '{}');
            if (body.action === 'preview') return { to: body.email, subject: 'Your free Be More Swan workspace for Acme Bakery', html: '<p>Hi Sam</p>' };
            created = true;
            return { ok: true, id: 3, code: INVITE.code, emailSent: true };
        });
        await openWorkspaces(page, api);

        const open = page.locator('#fw-open');
        await expect(open).toBeVisible();
        await open.click();
        const modal = page.locator('#fw-modal');
        await expect(modal).toBeVisible();
        await expect(page.locator('#fw-tier option')).toHaveCount(2);

        await page.locator('#fw-company').fill('Acme Bakery');
        await page.locator('#fw-first').fill('Sam');
        await page.locator('#fw-email').fill('sam@acme.test');
        await page.locator('#fw-tier').selectOption('buster');
        await expect(page.locator('#fw-months-wrap')).toBeHidden();
        await page.locator('#fw-for').selectOption('months');
        await expect(page.locator('#fw-months-wrap')).toBeVisible();
        await page.locator('#fw-months').fill('6');

        await page.locator('#fw-preview-btn').click();
        await expect(page.locator('#fw-preview-head')).toContainText('sam@acme.test');
        await expect(page.locator('#fw-preview-head')).toContainText('Your free Be More Swan workspace for Acme Bakery');
        expect(api.called(FW).filter((c) => c.method === 'POST')).toHaveLength(1);   // preview made nothing

        await page.locator('#fw-save').click();
        const confirm = page.locator('#aura-confirm-modal');
        await expect(confirm).toContainText('free for 6 months');
        await expect(confirm).toContainText('sam@acme.test');
        await confirm.locator('#acm-confirm').click();

        await expect(modal).toBeHidden();
        const post = api.called(FW).filter((c) => c.method === 'POST').pop()!;
        expect(post.body).toEqual({
            companyName: 'Acme Bakery', contactFirstName: 'Sam', email: 'sam@acme.test',
            tierKey: 'buster', freeFor: 'months', freeMonths: '6', notes: '',
        });
        await expect(page.locator('#fw-invites')).toContainText('Acme Bakery');
        await expect(page.locator('#fw-invites')).toContainText('Invited');
        expect(pageErrors).toEqual([]);
    });

    test('backing out of the confirm sends nothing', async ({ page, signedIn, api }) => {
        api.set(FW, { invites: [], tiers: TIERS, livemode: false });
        await openWorkspaces(page, api);
        await page.locator('#fw-open').click();
        await page.locator('#fw-company').fill('Acme Bakery');
        await page.locator('#fw-email').fill('sam@acme.test');
        await page.locator('#fw-save').click();
        await page.locator('#aura-confirm-modal #acm-cancel').click();
        await expect(page.locator('#fw-modal')).toBeVisible();
        expect(api.called(FW).filter((c) => c.method === 'POST')).toHaveLength(0);
    });

    test('a refusal is shown in the dialog, which stays open', async ({ page, signedIn, api }) => {
        api.set(FW, async (route: any) => {
            if (route.request().method() === 'GET') return { invites: [], tiers: TIERS, livemode: false };
            await route.fulfill({ status: 409, json: { error: 'That email already has a Be More Swan account.' } });
            return undefined;
        });
        await openWorkspaces(page, api);
        await page.locator('#fw-open').click();
        await page.locator('#fw-company').fill('Acme Bakery');
        await page.locator('#fw-email').fill('sam@acme.test');
        await page.locator('#fw-save').click();
        await page.locator('#aura-confirm-modal #acm-confirm').click();
        await expect(page.locator('#fw-error')).toContainText('already has a Be More Swan account');
        await expect(page.locator('#fw-modal')).toBeVisible();
    });

    test('Resend and Cancel from the invite list', async ({ page, signedIn, api, pageErrors }) => {
        api.set(FW, (route: any) => (route.request().method() === 'GET' ? { invites: [INVITE], tiers: TIERS, livemode: false } : { ok: true }));
        await openWorkspaces(page, api);
        const list = page.locator('#fw-invites');
        await expect(list).toContainText('FREE-ACMEBAKERY-AB12');
        await list.getByRole('button', { name: 'Resend' }).click();
        await page.locator('#aura-confirm-modal #acm-confirm').click();
        await expect.poll(() => api.called(FW).filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ action: 'resend', id: 3 }]);
        await list.getByRole('button', { name: 'Cancel' }).click();
        await page.locator('#aura-confirm-modal #acm-confirm').click();
        await expect.poll(() => api.called(FW).filter((c) => c.method === 'POST').map((c) => c.body).pop()).toEqual({ action: 'cancel', id: 3 });
        expect(pageErrors).toEqual([]);
    });

    test('without manage_coupons there is no button and no call', async ({ page, signedIn, api }) => {
        api.set(FW, { invites: [], tiers: TIERS, livemode: false });
        await openWorkspaces(page, api, ['view_workspaces']);
        await expect(page.locator('#fw-open')).toBeHidden();
        expect(api.called(FW)).toHaveLength(0);
    });

    test('opening Workspaces from a direct link shows the button once permissions arrive', async ({ page, signedIn, api }) => {
        api.set(FW, { invites: [], tiers: TIERS, livemode: false });
        api.set('admin-api', async (route: any) => {
            if (route.request().url().includes('workspaces-summary')) return { workspaces: [], inactiveDays: 30, stripeChecked: true };
            await new Promise((r) => setTimeout(r, 500));   // after the page has opened the view
            return { permissions: ['view_workspaces', 'manage_coupons'] };
        });
        await page.goto('/admin.html?view=workspaces');
        await expect(page.locator('#fw-open')).toBeVisible();
    });
});

test.describe('The free workspace sign-up page', () => {
    test('its button does not say trial, and an uninvited email is told so on the page', async ({ page, api }) => {
        api.set('check-capacity', { status: 401 });   // signed out: the page shows its form
        api.set('register', async (route: any) => {
            await route.fulfill({ status: 400, json: { error: 'No invite', notInvited: true } });
            return undefined;
        });
        await page.goto('/register.html?free=1');
        const button = page.locator('#submitBtn');
        await expect(button).toHaveText('Verify Email & Set Up My Workspace');
        await page.locator('#firstName').fill('Sam');
        await page.locator('#lastName').fill('Lee');
        await page.locator('#email').fill('other@acme.test');
        await button.click();
        await expect(page.locator('#errorMessage')).toContainText('use the address your invite was sent to');
        await expect(button).toHaveText('Verify Email & Set Up My Workspace');
        await expect(button).toBeEnabled();
        expect((api.called('register').pop()!.body as any).freeInvite).toBe(true);
    });

    test('the ordinary sign-up page keeps its trial button and sends no invite flag', async ({ page, api }) => {
        api.set('check-capacity', { status: 401 });   // signed out: the page shows its form
        api.set('register', async (route: any) => {
            await route.fulfill({ status: 400, json: { error: 'Nope' } });
            return undefined;
        });
        await page.goto('/register.html');
        await expect(page.locator('#submitBtn')).toHaveText('Verify Email & Start My Free Trial');
        await page.locator('#firstName').fill('Sam');
        await page.locator('#lastName').fill('Lee');
        await page.locator('#email').fill('sam@acme.test');
        await page.locator('#submitBtn').click();
        await expect(page.locator('#errorMessage')).toContainText('Nope');
        expect((api.called('register').pop()!.body as any).freeInvite).toBeUndefined();
    });
});
