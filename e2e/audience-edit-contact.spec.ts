// Audience ▸ a contact ▸ Edit: every detail, segment and tag can be changed, and only what changed is sent.
import { test, expect } from './fixtures';

const CONTACT = {
    id: 7, email: 'jo@exmaple.com', firstName: 'Jo', lastName: 'Bell', company: 'Bell & Co', phone: '',
    status: 'subscribed', source: 'manual', createdAt: '2026-12-01T10:00:00Z', customFields: { city: 'Leeds', plan: 'Gold' }, segmentIds: [1, 3],
};
const SEGMENTS = [
    { id: 1, name: 'Weekly newsletter', kind: 'manual' },
    { id: 2, name: 'Opened lately', kind: 'dynamic' },
    { id: 3, name: 'VIP', kind: 'tag' },
    { id: 4, name: 'Trade', kind: 'tag' },
];

test.use({ viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page, api, signedIn }) => {
    let contact = { ...CONTACT };
    let ids = [1, 3];
    const segments = [...SEGMENTS];
    const fields = [{ id: 1, key: 'city', label: 'City' }, { id: 2, key: 'plan', label: 'Plan' }];
    api.set('audience-segments', (_r, body) => {
        const b = body as any;
        if (b?.action !== 'create') return { segments, sources: ['manual', 'Podcast'] };
        segments.push({ id: 5, name: b.name, kind: b.kind });
        return { segment: segments[segments.length - 1] };
    });
    api.set('audience-custom-fields', (_r, body) => {
        const b = body as any;
        if (b?.action !== 'create') return { fields };
        fields.push({ id: 3, key: 'met', label: b.label });
        return { field: fields[2] };
    });
    api.set('audience-contacts', (route, body) => {
        const req = route.request();
        const b = body as any;
        if (req.method() === 'POST') {
            if (b.email === 'taken@example.com') { return route.fulfill({ status: 409, json: { error: 'Someone else in your audience already has that email address. Nothing was saved.' } }) as never; }
            if (b.action === 'update') { const { action, id, custom, emails, ...f } = b; contact = { ...contact, ...f, customFields: { ...contact.customFields, ...custom } }; }
            if (b.action === 'status') contact = { ...contact, status: b.status };
            if (b.action === 'segment') ids = b.remove ? ids.filter((x) => x !== b.segmentId) : [...ids, b.segmentId];
            return {};
        }
        if (new URL(req.url()).searchParams.get('id')) {
            return { contact, segments: segments.filter((s) => ids.includes(s.id)), timeline: [], newsletters: [] };
        }
        return { contacts: [{ ...contact, segmentIds: ids }], counts: { subscribed: 1 }, total: 1 };
    });
    await page.goto('/workspace.html?view=audience');
    await page.locator('#aud-rows [data-open="7"]').first().click();
    await page.locator('#aud-edit').click();
});

const writes = (api: any) => api.called('audience-contacts').filter((c: any) => c.method === 'POST').map((c: any) => c.body);

test('saves the changed details, fields and tags, and nothing else', async ({ page, api, pageErrors }) => {
    await expect(page.locator('#aud-edit-form')).not.toContainText('Opened lately');
    await page.locator('#aud-edit-form').getByLabel('Email', { exact: true }).fill('jo@example.com');
    await page.locator('#aud-edit-form').getByLabel('Phone', { exact: true }).fill('07700 900123');
    await page.locator('#aud-edit-form').getByLabel('Company', { exact: true }).fill('');
    await page.locator('#aud-edit-form').getByLabel('City', { exact: true }).fill('');
    await page.locator('#aud-edit-form').getByLabel('VIP').uncheck();
    await page.locator('#aud-edit-form').getByLabel('Trade').check();
    await page.locator('#aud-edit-form').getByLabel('Phone', { exact: true }).press('Enter');

    await expect(page.locator('#aud-edit')).toBeVisible();
    await expect(page.locator('#aud-detail-body')).toContainText('jo@example.com');
    await expect(page.locator('#aud-detail-body')).toContainText('Trade');
    await expect(page.locator('#aud-rows')).toContainText('jo@example.com');
    expect(writes(api)).toEqual([
        { action: 'update', id: 7, email: 'jo@example.com', phone: '07700 900123', company: '', custom: { city: '' } },
        { action: 'segment', segmentId: 3, contactIds: [7], remove: true },
        { action: 'segment', segmentId: 4, contactIds: [7], remove: false },
    ]);
    expect(pageErrors).toEqual([]);
});

test('a refused address says why and keeps what was typed', async ({ page }) => {
    await page.locator('#aud-edit-form').getByLabel('Email', { exact: true }).fill('taken@example.com');
    await page.locator('#aud-edit-save').click();
    await expect(page.locator('#aud-edit-error')).toContainText('already has that email address');
    await expect(page.locator('#aud-edit-form').getByLabel('Email', { exact: true })).toHaveValue('taken@example.com');
    await expect(page.locator('#aud-edit-save')).toBeEnabled();
});

test('closing with unsaved changes asks first; without any it just closes', async ({ page, api }) => {
    await page.locator('#aud-edit-form').getByLabel('First name').fill('Joanna');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.locator('#aud-edit-form').getByLabel('First name')).toHaveValue('Joanna');
    await page.locator('#aud-edit-cancel').click();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.locator('#aud-edit')).toBeVisible();
    await page.locator('#aud-edit').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#aud-detail')).toBeHidden();
    expect(writes(api)).toEqual([]);
});

test('status, email frequency and timezone save, with the unsubscribe before any tag', async ({ page, api, pageErrors }) => {
    const form = page.locator('#aud-edit-form');
    await form.getByLabel('Status').selectOption('unsubscribed');
    await form.getByLabel('Email frequency').selectOption('pause_30');
    await form.getByLabel('Timezone').selectOption('Europe/London');
    await form.getByLabel('Trade').check();
    if (process.env.SHOT) { await page.setViewportSize({ width: 1280, height: 1420 }); await page.screenshot({ path: process.env.SHOT }); }
    await page.locator('#aud-edit-save').click();
    await expect(page.locator('#aud-edit')).toBeVisible();
    await expect(page.locator('#aud-detail-body')).toContainText('Europe/London');
    expect(writes(api)).toEqual([
        { action: 'update', id: 7, timezone: 'Europe/London', emails: 'pause_30' },
        { action: 'status', emails: ['jo@exmaple.com'], status: 'unsubscribed' },
        { action: 'segment', segmentId: 4, contactIds: [7], remove: false },
    ]);

    // Going back to subscribed asks first, and saying no saves nothing.
    await page.locator('#aud-edit').click();
    await form.getByLabel('Status').selectOption('subscribed');
    await page.locator('#aud-edit-save').click();
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(page.locator('#aud-edit-save')).toBeEnabled();
    expect(writes(api)).toHaveLength(3);
    await page.locator('#aud-edit-save').click();
    await page.getByRole('button', { name: 'Mark as subscribed' }).last().click();
    await expect(page.locator('#aud-edit')).toBeVisible();
    expect(writes(api)[3]).toEqual({ action: 'status', emails: ['jo@exmaple.com'], status: 'subscribed' });
    expect(pageErrors).toEqual([]);
});

test('a new tag and a new field can be made from the form without losing what was typed', async ({ page, api }) => {
    const form = page.locator('#aud-edit-form');
    await form.getByLabel('Phone', { exact: true }).fill('123');
    await page.locator('#aud-edit-new-tag').click();
    await page.getByPlaceholder('Bought something').fill('Speaker');
    await page.getByRole('button', { name: 'Create tag' }).click();
    await expect(form.getByLabel('Speaker')).toBeChecked();
    await page.locator('#aud-edit-new-field').click();
    await page.getByPlaceholder('City').fill('Where we met');
    await page.getByRole('button', { name: 'Add field' }).click();
    await form.getByLabel('Where we met').fill('Expo');
    await page.locator('#aud-edit-save').click();
    await expect(page.locator('#aud-edit')).toBeVisible();
    expect(writes(api)).toEqual([
        { action: 'update', id: 7, phone: '123', custom: { met: 'Expo' } },
        { action: 'segment', segmentId: 5, contactIds: [7], remove: false },
    ]);
});

test('where they came from can be picked or named, when editing and when adding', async ({ page, api, pageErrors }) => {
    const source = page.locator('#aud-edit-form').getByLabel('Source');
    await expect(source).toHaveValue('manual');
    await expect(source.locator('option')).toContainText(['Added by hand', 'Web form', 'Instagram', 'Facebook', 'Podcast']);
    // Backing out of "Something else…" keeps what was chosen before.
    await source.selectOption('Instagram');
    await source.selectOption('Something else…');
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(source).toHaveValue('Instagram');
    await source.selectOption('Something else…');
    await page.getByPlaceholder('Leeds Business Expo').fill('Trade show');
    await page.getByRole('button', { name: 'Use this' }).click();
    await expect(source).toHaveValue('Trade show');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.locator('#aud-edit-save').click();
    await expect(page.locator('#aud-edit')).toBeVisible();
    await expect(page.locator('#aud-rows')).toContainText('Trade show');
    expect(writes(api)).toEqual([{ action: 'update', id: 7, source: 'Trade show' }]);
    await expect(page.locator('#aud-source')).toContainText('Podcast');

    await page.keyboard.press('Escape');
    await page.locator('#aud-add-btn').click();
    await page.locator('#aud-add-email').fill('new@example.com');
    await page.locator('#aud-add-source').selectOption('Facebook');
    await page.locator('#aud-add-save').click();
    await expect(page.locator('#aud-add-modal')).toBeHidden();
    expect(writes(api)[1]).toMatchObject({ action: 'create', email: 'new@example.com', source: 'Facebook' });
    expect(pageErrors).toEqual([]);
});
