// The switch, the tappable examples and "Who sees this" in the website editor (owner, 2026-12-31):
// opening a section's form and saving it unchanged must send back exactly what was there.

import { test, expect } from './fixtures';
import { applySiteOperation, normaliseSiteDefinition, SECTION_TYPES } from '../src/utils/site-definition';

const definition = normaliseSiteDefinition({
    settings: { siteName: 'Syros' },
    pages: [{ id: 'home', slug: '', title: 'Home', sections: [
        { id: 'sw', type: 'switch', props: { label: 'Who are you?', options: [{ id: 'maker', label: 'A maker' }, { id: 'shop', label: 'A shop', color: '#2a20e8' }] } },
        { id: 'hero', type: 'hero', props: { layout: 'split', headline: 'For makers' }, look: { background: 'brand', audiences: ['maker'] } },
        { id: 'cards', type: 'tap_cards', props: { heading: '', besideHero: true, items: [{ title: '£150', body: 'One Reel' }], noLabel: 'No', yesLabel: 'Yes', yesTitle: 'Yes!', yesBody: 'Told them.', noTitle: 'Why?', noBody: 'One tap.', reasons: [{ label: 'Too low', reply: 'Noted low' }], replyTitle: 'Noted.', nextLabel: 'Next', caption: 'Examples' }, look: { audiences: ['maker'] } },
        { id: 'results', type: 'tap_results', props: { count: 7, countAfter: 10, countLabel: 'said yes', items: [{ label: 'Low', before: 5, after: 2 }, { label: 'None', before: 0, after: 0 }], tip: 'Ask again?', buttonLabel: 'Raise it', tipAfter: 'Better.', buttonAfterLabel: 'Again', caption: 'Example' }, look: { audiences: ['shop'] } },
        { id: 'cmp', type: 'comparison', props: { heading: 'Straight offers.', headingAccent: 'Straight answers.', intro: null, leftLabel: 'Before', rightLabel: 'With us', items: [{ left: 'Silence', right: 'A reason' }] }, look: { background: 'dark' } },
        { id: 'pick', type: 'choice_buttons', props: { heading: 'Niche', items: [{ label: 'Beauty' }, { label: 'Pets' }] } },
    ] }],
}).definition;
const siteView = {
    import: null, importSuggestUrl: null,
    site: { id: 1, status: 'draft', credit: true, drafting: false, draftNote: null, slug: null, url: null, domain: 'bemoreswan.site', freeUrl: null, suggestedSlug: 'syros', publishedVersion: 1, publishedAt: null, unpublishedChanges: false, customDomain: null, canSplit: false, suspendedReason: null, publishBlocker: null },
    definition, warnings: [], maxPages: null, placeholders: [], assetUrls: {}, forms: [], catalogue: [],
    reviews: { summary: null, list: [] }, social: { platforms: [], published: [] }, blog: { published: 0 },
    payments: { connected: false, chargesEnabled: false, detailsSubmitted: false, canConnect: true },
    booking: { ready: false, hours: [], mode: 'request', visitAddress: null, whatsapp: null, services: [], resources: [], waiting: 0 },
    newOrders: 0, newEnquiries: 0, templates: [],
    vocab: { sectionTypes: SECTION_TYPES, fonts: [], features: [], limits: {} },
};
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"></head><body class="bg-gray-50">
  <div class="page-wide p-4"><div data-site-host="website"></div></div>
  <script src="/src/components/scroll-lock.js"></script><script src="/dialogs.js"></script>
  <script src="/src/components/disruptive-ui-registry.js"></script><script src="/src/components/chat-session.js"></script><script src="/src/components/tab-head.js"></script><script src="/src/components/chat-pane.js"></script>
  <script src="/src/components/media-picker.js"></script><script src="/src/components/assistant-site-editor.js"></script>
  <script>AssistantSiteEditor.init({ assistantId: 7, assistantName: 'Wren' }); AssistantSiteEditor.activate('website');</script>
</body></html>`;

for (const id of ['sw', 'hero', 'cards', 'results', 'cmp', 'pick']) {
    test(`the "${id}" section opens in the editor and saves what was there`, async ({ page, api, pageErrors }) => {
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.route('**/e2e-switch-taps.html', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
        api.set('sites', siteView);
        api.set('site-preview', async (route) => { await route.fulfill({ contentType: 'text/html', body: '<p>Preview</p>' }); });
        await page.goto('/e2e-switch-taps.html');
        await page.locator('#site-subtab-pages').click();
        await page.locator(`[data-site-edit="${id}"]`).first().click();
        await page.screenshot({ path: `test-results/website-switch-taps-${id}.png`, fullPage: true });
        await page.locator('[data-site-section-save]').click();
        await expect.poll(() => api.called('sites').some((c) => c.method === 'POST' && (c.body as { action: string }).action === 'apply')).toBe(true);
        const op = (api.called('sites').find((c) => (c.body as { action?: string })?.action === 'apply')!.body as { ops: never[] }).ops[0];
        const r = applySiteOperation(definition, op, { maxPages: 5 });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.definition.pages[0].sections).toEqual(definition.pages[0].sections);
        expect(pageErrors).toEqual([]);
    });
}
