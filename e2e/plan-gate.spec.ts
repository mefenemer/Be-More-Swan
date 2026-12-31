// The plan picker that covers a workspace with no plan (workspace.html initPlanGate), and the free
// workspace invite opened in a browser that is already signed in (register.html?free=1).
// 2026-12-31: the founder, signed in as admin, opened an invite they had just sent. The page led to their own
// plan-less admin account, which demanded a plan, and choosing one appeared to do nothing: checkout
// refuses admins and the message was painted underneath the picker.
import { test, expect, openWorkspace } from './fixtures';

const PLANS = { plans: [{ id: 4, name: 'The Busywork Buster', monthlyPriceGbp: 69, features: {} }], featureCatalog: [] };
const NO_PLAN = { noPlan: true, assistantCount: 0 };

test('no plan: the picker shows, a click anywhere on a card starts checkout, and a refusal is readable', async ({ page, signedIn, api, pageErrors }) => {
    api.set('check-capacity', NO_PLAN);
    api.set('get-plans', PLANS);
    api.set('create-plan-checkout-intent', { status: 403, json: { error: 'Checkout is not for you.' } });
    await openWorkspace(page);
    await expect(page.locator('#plan-gate-modal')).toBeVisible();
    await page.locator('#plan-gate-cards .plan-card h3').click();   // the card, not its button
    const error = page.locator('#plan-gate-error');
    await expect(error).toHaveText('Checkout is not for you.');
    // Really on top, not painted under the picker.
    expect(await error.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })).toBe(true);
    await page.locator('.choose-plan-btn').click();   // enabled again, and the button asks once, not twice
    await expect.poll(() => api.called('create-plan-checkout-intent').length).toBe(2);
    expect(pageErrors).toEqual([]);
});

test('an admin account with no plan is not asked to choose one', async ({ page, signedIn, api }) => {
    api.set('check-capacity', { ...NO_PLAN, planGateExempt: true });
    api.set('get-plans', PLANS);
    await openWorkspace(page);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#plan-gate-modal')).toBeHidden();
    expect(api.called('check-capacity').length).toBeGreaterThan(0);
});

test('a free invite opened while signed in offers to log out, then shows the sign-up form', async ({ page, signedIn, context, api }) => {
    api.set('check-capacity', async (route: any) => {
        const cookies = await context.cookies();
        const on = cookies.some((c) => c.name === 'aura_session' && c.value);
        await route.fulfill({ status: on ? 200 : 401, json: {} });
        return undefined;
    });
    await page.goto('/register.html?free=1');
    await expect(page.locator('#signedInFreePanel')).toBeVisible();
    await expect(page.locator('#signedInPanel')).toBeHidden();
    await expect(page.locator('#registrationForm')).toBeHidden();
    expect((await context.cookies()).some((c) => c.name === 'aura_session')).toBe(true);   // opening it logs nobody out
    await page.locator('#signedInFreeLogout').click();
    await expect(page.locator('#registrationForm')).toBeVisible();
    await expect(page).toHaveURL(/free=1/);
});
