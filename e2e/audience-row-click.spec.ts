// Audience ▸ People: the whole row opens the contact (there is no View link), except around its tick box.
import { test, expect } from './fixtures';

const CONTACT = {
    id: 7, email: 'jo@example.com', firstName: 'Jo', lastName: 'Bell', company: 'Bell & Co', phone: '',
    status: 'subscribed', source: 'manual', createdAt: '2026-12-01T10:00:00Z', customFields: {}, segmentIds: [1],
};

test.use({ viewport: { width: 1280, height: 900 } });

test('clicking anywhere on a row opens the contact, but ticking or selecting text does not', async ({ page, api, signedIn, pageErrors }) => {
    api.set('audience-segments', { segments: [{ id: 1, name: 'Weekly newsletter', kind: 'manual' }], sources: ['manual'] });
    api.set('audience-custom-fields', { fields: [] });
    api.set('audience-contacts', (route) => (new URL(route.request().url()).searchParams.get('id')
        ? { contact: CONTACT, segments: [], timeline: [], newsletters: [] }
        : { contacts: [CONTACT], counts: { subscribed: 1 }, total: 1 }));
    await page.goto('/workspace.html?view=audience');

    const row = page.locator('#aud-rows tr[data-open="7"]');
    const panel = page.locator('#aud-detail');
    await expect(row).toBeVisible();
    await expect(row).not.toContainText('View');
    expect(await row.locator('td').count()).toBe(await page.locator('#aud-head th').count());

    await row.locator('[data-select]').check();
    await row.locator('td').first().click({ position: { x: 3, y: 3 } });
    await expect(row.locator('[data-select]')).toBeChecked();
    await expect(panel).toBeHidden();

    const box = (await row.getByText('jo@example.com').boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await page.evaluate(() => String(window.getSelection()))).not.toBe('');
    await expect(panel).toBeHidden();

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await row.locator('td').last().click();
    await expect(panel).toContainText('Bell & Co');
    expect(pageErrors).toEqual([]);
});
