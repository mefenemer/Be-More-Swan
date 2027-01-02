// The side-menu Inbox: the person's own email, and its links with the Clients page.
import { test, expect, openWorkspace } from './fixtures';

const at = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const MESSAGES = () => [
    { id: 11, mailboxId: 1, clientId: 5, fromName: 'Jo Bell', fromAddress: 'jo@acme.test', subject: 'Can we change the logo?', receivedAt: at(1), isRead: false, webLink: 'https://mail.google.com/x', category: 'customers', priority: 'now', summary: 'Jo wants a different logo before Friday.', reason: 'A client is waiting', sortedBy: 'ai' },
    { id: 12, mailboxId: 1, clientId: null, fromName: 'Sam New', fromAddress: 'sam@new.test', subject: 'Do you build websites?', receivedAt: at(5), isRead: false, webLink: null, category: 'enquiries', priority: 'today', summary: 'Sam asks for a price.', reason: null, sortedBy: 'ai' },
    { id: 13, mailboxId: 1, clientId: null, fromName: 'Shop News', fromAddress: 'news@shop.test', subject: '20% off paper', receivedAt: at(30), isRead: true, webLink: null, category: 'newsletters', priority: 'whenever', summary: null, reason: null, sortedBy: 'headers' },
];

function stubMail(api: any, state: { messages: any[]; actions: any[] }) {
    api.set('mailboxes', (route: any) => {
        const req = route.request(); const q = new URL(req.url()).searchParams;
        if (req.method() === 'GET') {
            if (q.get('nav')) return { available: true, needsYou: 2 };
            if (q.get('actions')) return { actions: state.actions, cleanup: [], undoDays: 30, cleanupChunk: 25, archiveRules: [], labelsOn: true };
            if (q.get('messageId')) return { text: 'Hi,\n\nCould we try the blue version?\n\nJo', to: ['me@biz.test'], attachments: ['brief.pdf'], hasAttachments: true };
            const open = state.messages;
            return {
                available: true, access: 'owner', providers: { outlook: true, gmail: true }, messages: open, privateSenders: { 1: [] },
                mailboxes: [{ id: 1, provider: 'gmail', address: 'me@biz.test', kind: 'business', status: 'active', lastSyncAt: new Date().toISOString(), lastError: null, total: open.length, pending: 0, needsYou: 2 }],
                stats: { needsYou: open.filter((m) => m.priority === 'now' || m.priority === 'today').length },
                categories: [{ key: 'customers', label: 'Customers' }, { key: 'enquiries', label: 'New enquiries' }, { key: 'newsletters', label: 'Newsletters & offers' }, { key: 'private', label: 'Private' }],
                priorities: { now: 'Now', today: 'Today', week: 'This week', whenever: 'Whenever' },
                clients: [{ id: 5, name: 'Acme', email: 'jo@acme.test' }],
            };
        }
        const b = req.postDataJSON();
        if (b.action === 'start_reply') { state.actions = [{ id: 90, kind: 'reply', status: 'waiting', messageId: b.messageId, to: 'jo@acme.test', subject: 'Re: Can we change the logo?', body: '' }]; return { ok: true, actionId: 90 }; }
        if (b.action === 'cleanup') { state.messages = state.messages.filter((m) => !b.messageIds.includes(m.id)); return { ok: true, actionId: 91, moved: 1, failed: 0 }; }
        if (b.action === 'send_reply') { state.messages.find((m) => m.id === 11).priority = 'whenever'; state.actions = []; return { ok: true, message: 'Sent to jo@acme.test, in the same conversation.' }; }
        return { ok: true, message: 'Done.' };
    });
}
const posts = (api: any, action: string) => api.called('mailboxes').filter((c: any) => c.method === 'POST' && c.body?.action === action).map((c: any) => c.body);

test('read, answer by hand, archive, add a task and write a new email', async ({ page, api, signedIn, pageErrors }) => {
    const state = { messages: MESSAGES(), actions: [] as any[] };
    stubMail(api, state);
    api.set('client-work', (route: any) => (route.request().method() === 'POST' ? { id: 77 } : { ok: true }));
    await openWorkspace(page);
    const nav = page.locator('#nav-mail');
    await expect(nav).toBeVisible();
    await expect(nav.locator('#nav-mail-badge')).toHaveText('2');
    await nav.click();
    const list = page.locator('#inbox-list');
    await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
    // One list of everything, with what needs them on top.
    await expect(list.locator('[data-mbx-row]')).toHaveCount(3);
    await expect(list.locator('.mbx-group')).toHaveText([/Needs you\s*2/, /Everything else\s*1/]);
    await expect(list.locator('[data-mbx-row="11"]')).toContainText('Client: Acme');
    const pane = page.locator('[data-mbx-pane]');
    await expect(pane).toHaveCount(0);

    // Opening reads it in the mailbox too.
    await list.locator('[data-mbx-open="11"]').click();
    await expect(pane).toContainText('Could we try the blue version?');
    await expect(pane).toContainText('Attached: brief.pdf');
    await expect(pane).toBeInViewport();
    // Someone part-way through setup has a floating button that would cover the pane's own.
    await page.evaluate(() => { document.getElementById('setup-wizard-fab')!.style.display = 'inline-flex'; });
    await expect(page.locator('#setup-wizard-fab')).toBeHidden();
    await expect.poll(() => posts(api, 'mark_read').length).toBe(1);
    if (process.env.INBOX_SHOTS) await page.screenshot({ path: `${process.env.INBOX_SHOTS}/inbox-open.png`, animations: 'disabled' });

    // Next and previous without going back to the list; Esc closes it, on the email it came from.
    await pane.getByRole('button', { name: 'Next email' }).click();
    await expect(pane.getByRole('heading', { name: 'Do you build websites?' })).toBeVisible();
    // Esc in a box they have typed in is not "close".
    await pane.getByPlaceholder('What should it say? (optional)').fill('Say yes');
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(1);
    await pane.getByPlaceholder('What should it say? (optional)').fill('');
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
    await expect(list.locator('[data-mbx-open="12"]')).toBeFocused();
    await expect(page.locator('#setup-wizard-fab')).toBeVisible();
    await page.evaluate(() => { document.getElementById('setup-wizard-fab')!.style.display = 'none'; });
    await list.locator('[data-mbx-open="11"]').click();

    // A reply in their own words: no AI draft is asked for.
    await list.getByRole('button', { name: 'Write a reply' }).click();
    await list.locator('[data-mbx-draft="90"]').fill('Yes, blue it is.');
    await list.locator('[data-mbx-send="90"]').click();
    await page.locator('#aura-confirm-modal').getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => posts(api, 'send_reply')[0]?.body).toBe('Yes, blue it is.');
    expect(posts(api, 'draft_reply')).toHaveLength(0);
    await expect(nav.locator('#nav-mail-badge')).toHaveText('1');
    await expect(pane).toHaveCount(0);
    await expect(list.locator('.mbx-group')).toHaveText([/Needs you\s*1/, /Everything else\s*2/]);

    // A task from an email that is from no client.
    await list.locator('[data-mbx-open="12"]').click();
    await list.getByRole('button', { name: 'Add a task' }).click();
    await expect(page.locator('#apm-input')).toHaveValue('Reply: Do you build websites?');
    await page.locator('#apm-confirm').click();
    await expect.poll(() => api.called('client-work').find((c: any) => c.method === 'POST')?.body).toMatchObject({ action: 'save_task', title: 'Reply: Do you build websites?' });

    await pane.locator('[data-mbx-move="archive"]').click();
    await expect(page.locator('#aura-toast-container')).toContainText('Archived.');
    await expect(list).toContainText('Nothing needs you right now');
    expect(posts(api, 'cleanup')[0]).toMatchObject({ op: 'archive', messageIds: [12] });

    // Filters and groups, all on the one list.
    await list.getByLabel('Group by').selectOption('category');
    await expect(list.locator('.mbx-group')).toHaveText([/Customers\s*1/, /Newsletters & offers\s*1/]);
    await list.getByRole('button', { name: /^Customers/ }).click();
    await expect(list.locator('[data-mbx-row]')).toHaveCount(1);
    await list.getByRole('button', { name: /^Clients/ }).click();
    await expect(list.getByRole('button', { name: /^Clients/ })).toHaveAttribute('aria-pressed', 'true');
    await list.getByRole('button', { name: /^All/ }).click();
    await list.getByLabel('Group by').selectOption('needs');
    await expect(list.locator('[data-mbx-row]')).toHaveCount(2);

    // Search keeps its box while typing.
    await list.getByLabel('Search these emails').pressSequentially('acme');
    await expect(list.getByLabel('Search these emails')).toHaveValue('acme');
    await expect(list.locator('[data-mbx-row]')).toHaveCount(1);

    await page.locator('#inbox-toolbar').getByRole('button', { name: 'New email' }).click();
    const form = list.locator('[data-mbx-compose]');
    await form.getByLabel('To').fill('jo@acme.test');
    await form.getByLabel('Subject').fill('Your new logo');
    await form.getByLabel('Message').fill('Here it is.');
    if (process.env.INBOX_SHOTS) await page.screenshot({ path: `${process.env.INBOX_SHOTS}/inbox-new.png`, animations: 'disabled' });
    await form.getByRole('button', { name: 'Send', exact: true }).click();
    expect(posts(api, 'send_new')).toHaveLength(0); // not before they confirm
    await page.locator('#aura-confirm-modal').getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => posts(api, 'send_new')[0]).toMatchObject({ to: 'jo@acme.test', subject: 'Your new logo', body: 'Here it is.', how: 'send' });
    await expect(form).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});

test('the Clients page opens one email, or one client\'s email, in the Inbox', async ({ page, api, signedIn, pageErrors }) => {
    stubMail(api, { messages: MESSAGES(), actions: [] });
    api.set('client-work', (route: any) => (new URL(route.request().url()).searchParams.get('calendar') ? { state: 'ok', today: [], week: [] } : {
        clients: [{ id: 5, name: 'Acme', contactName: 'Jo Bell', email: 'jo@acme.test', notes: null, status: 'active' }], projects: [], tasks: [], invoices: [], contacts: [], linked: [], board: [],
        today: { date: '2027-01-02', overdue: [], today: [], week: [], waiting: [], toSend: [], toChase: [] },
        email: { state: 'ok', total: 1, items: [{ id: 11, mailboxId: 1, clientId: 5, from: 'Jo Bell', subject: 'Can we change the logo?', priority: 'now', receivedAt: null }] },
        invoicing: { ready: false, card: {} }, feedback: null, mentor: null, canEdit: true,
    }));
    await openWorkspace(page, 'clients');
    if (process.env.INBOX_SHOTS) await page.screenshot({ path: `${process.env.INBOX_SHOTS}/clients-today.png`, animations: 'disabled' });
    await page.getByRole('button', { name: 'Can we change the logo?' }).click();
    await expect(page.locator('#inbox-list')).toContainText('Could we try the blue version?');

    await page.evaluate(() => (window as any).loadView('clients'));
    await page.locator('#cw-tab-clients, [data-cw-tab="clients"]').first().click();
    await page.getByRole('button', { name: 'Emails from Acme' }).click();
    await expect(page.locator('#inbox-list')).toContainText('Emails from Acme');
    await expect(page.locator('#inbox-list [data-mbx-row]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Show all email' }).click();
    await expect(page.locator('#inbox-list [data-mbx-row]')).toHaveCount(3);
    await page.locator('#inbox-list [data-mbx-open="11"]').click();
    await page.getByRole('button', { name: 'Open client: Acme' }).click();
    await expect(page.locator('#cw-client-5')).toBeVisible();
    expect(pageErrors).toEqual([]);
});

test('no menu item where email is off', async ({ page, api, signedIn }) => {
    api.set('mailboxes', { available: false, needsYou: 0 });
    await openWorkspace(page);
    await expect.poll(() => api.called('mailboxes').length).toBeGreaterThan(0);
    await expect(page.locator('#nav-mail')).toBeHidden();
});

test('the Email Assistant\'s Emails tab is the same list, and makes room for the pane', async ({ page, api, signedIn, pageErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    stubMail(api, { messages: MESSAGES(), actions: [] });
    api.set('get-assistant-context', { id: 9, name: 'Ella', role: 'Email Assistant', roleKey: 'email_assistant', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await page.locator('#maintab-btn-datahub').click();
    const list = page.locator('#datahub-table-host');
    await expect(list.locator('[data-mbx-row]')).toHaveCount(3);
    await list.locator('[data-mbx-open="11"]').click();
    const pane = page.locator('[data-mbx-pane]');
    await expect(pane).toContainText('Could we try the blue version?');
    await expect.poll(async () => { const a = (await list.locator('[data-mbx-main]').boundingBox())!; const b = (await pane.boundingBox())!; return b.x + b.width === 1440 && a.x + a.width <= b.x; }).toBe(true);
    if (process.env.INBOX_SHOTS) await page.screenshot({ path: `${process.env.INBOX_SHOTS}/emails-tab.png`, animations: 'disabled' });
    expect(pageErrors).toEqual([]);
});

test('with no email connected yet, the Inbox asks them to connect it', async ({ page, api, signedIn, pageErrors }) => {
    api.set('mailboxes', (route: any) => (new URL(route.request().url()).searchParams.get('nav')
        ? { available: true, needsYou: 0 }
        : { available: true, access: 'owner', providers: { outlook: true, gmail: true }, mailboxes: [], messages: [], privateSenders: {}, stats: {}, categories: [], priorities: {}, clients: [] }));
    await openWorkspace(page);
    await page.locator('#nav-mail').click();
    const list = page.locator('#inbox-list');
    await expect(list.getByRole('heading', { name: 'Connect your email to get started' })).toBeVisible();
    await expect(list.getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute('href', '/api/mailbox-oauth/gmail/connect?from=inbox');
    await expect(list.getByRole('link', { name: 'Connect Outlook' })).toHaveAttribute('href', '/api/mailbox-oauth/outlook/connect?from=inbox');
    // The buttons are on screen without scrolling.
    await expect(list.getByRole('link', { name: 'Connect Gmail' })).toBeInViewport();
});

test('an AI draft asks for what it does not know, and is sent once finished', async ({ page, api, signedIn, pageErrors }) => {
    const state = { messages: MESSAGES(), actions: [] as any[] };
    stubMail(api, state);
    const body = 'Hi Sam,\n\nYes, we build websites. A small one is [check: What is the price of a small website?] and takes [check: How long does it take?].\n\nBest wishes';
    state.actions = [{ id: 95, kind: 'reply', status: 'waiting', messageId: 12, to: 'sam@new.test', subject: 'Re: Do you build websites?', body }];
    const finished: any[] = [];
    await openWorkspace(page);
    await page.route('**/.netlify/functions/mailboxes', async (route) => {
        const b = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
        if (b?.action === 'draft_reply' && b.mode === 'finish') {
            finished.push(b); state.actions[0].body = 'Hi Sam,\n\nYes, we build websites. A small one is £900.\n\nBest wishes';
            return route.fulfill({ json: { ok: true, actionId: 95, to: 'sam@new.test', subject: 'x', body: state.actions[0].body, gaps: [] } });
        }
        return route.fallback();
    });
    await page.locator('#nav-mail').click();
    await page.locator('[data-mbx-open="12"]').click();
    const pane = page.locator('[data-mbx-pane]');
    await expect(pane).toContainText('2 things only you know');
    // Send is never a dead button: it takes them to the first question.
    await pane.getByRole('button', { name: 'Send', exact: true }).click();
    const price = pane.getByLabel('What is the price of a small website?');
    await expect(price).toBeFocused();
    expect(posts(api, 'send_reply')).toHaveLength(0);
    await price.fill('£900');
    await pane.getByRole('button', { name: 'Finish my reply' }).click();
    await expect(pane.locator('[data-mbx-draft]')).toHaveValue(/A small one is £900\./);
    expect(finished[0].answers).toEqual([{ gap: 'What is the price of a small website?', answer: '£900' }, { gap: 'How long does it take?', answer: '' }]);
    await expect(pane.locator('[data-mbx-answer]')).toHaveCount(0);
    // Typing a gap back in asks again; deleting it clears the question.
    await pane.locator('[data-mbx-draft]').fill('Hi [check: Name?]');
    await expect(pane.getByLabel('Name?')).toBeVisible();
    await pane.locator('[data-mbx-draft]').fill('Hi Sam');
    await expect(pane).toContainText('Nothing is sent until you press Send.');
});

test('Sent shows what was sent from the mailbox, a page at a time', async ({ page, api, signedIn, pageErrors }) => {
    const state = { messages: MESSAGES(), actions: [] as any[] };
    stubMail(api, state);
    const sent = (id: string, h: number, name: string | null, address: string, subject: string) => ({ id, to: [{ name, address }], cc: [], subject, sentAt: at(h), webLink: 'https://mail.google.com/y' });
    const pages: string[] = [];
    await openWorkspace(page);
    await page.route(/functions\/mailboxes\?.*sent/, (route) => {
        const q = new URL(route.request().url()).searchParams;
        if (q.get('sentId')) return route.fulfill({ json: { text: `Text of ${q.get('sentId')}`, attachments: ['quote.pdf'], hasAttachments: true } });
        pages.push(q.get('page') || 'first');
        return route.fulfill({ json: q.get('page') ? { messages: [sent('s2', 30, null, 'sam@new.test', 'Our prices'), sent('s3', 900, 'Pat', 'pat@old.test', 'Thanks')], next: null }
            : { messages: [sent('s1', 0, 'Jo Bell', 'jo@acme.test', 'New logo'), sent('s2', 30, null, 'sam@new.test', 'Our prices')], next: 'p2' } });
    });
    await page.locator('#nav-mail').click();
    const list = page.locator('#inbox-list');
    await list.locator('[data-mbx-pill="sent"]').click();
    await expect(list.locator('[data-mbx-sent]')).toHaveCount(2);
    await expect(list.locator('[data-mbx-open]')).toHaveCount(0);
    await expect(list.locator('[data-mbx-sent="s1"]')).toContainText('Acme'); // matched to their client
    await list.getByRole('button', { name: 'Show older' }).click();
    await expect(list.locator('[data-mbx-sent]')).toHaveCount(3);
    expect(pages).toEqual(['first', 'p2']);
    await list.locator('[data-mbx-sent="s1"]').click();
    const pane = page.locator('[data-mbx-pane]');
    await expect(pane).toContainText('Text of s1');
    await expect(pane).toContainText('jo@acme.test');
    await expect(pane).toContainText('Attached: quote.pdf');
    await pane.getByRole('button', { name: 'Next email' }).click();
    await expect(pane).toContainText('Text of s2');
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
    await expect(list.locator('[data-mbx-sent="s2"]')).toBeFocused();
    await list.locator('[data-mbx-search]').fill('pat');
    await expect(list.locator('[data-mbx-sent]')).toHaveCount(1);
    await list.locator('[data-mbx-search]').fill('');
    await list.locator('[data-mbx-pill="all"]').click();
    await expect(list.locator('[data-mbx-row]')).toHaveCount(3);
});
