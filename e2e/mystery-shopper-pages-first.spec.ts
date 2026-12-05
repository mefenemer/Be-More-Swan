// Mystery Shopper "pages first" (owner, 2026-12-03; docs/mystery-shopper-pages-first-plan.md Slice 2): the
// Website tab leads with a card per page, "All pages" compares them, and a page shows its own score, what the
// shopper said about it and its findings under the status filters.

import { test, expect, openWorkspace, type ApiStub } from './fixtures';
import type { Page } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 1000 } });

const HOME = 'https://bemoreswan.com/';
const PRICING = 'https://bemoreswan.com/pricing';
const CONTACT = 'https://bemoreswan.com/contact';
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
const lenses = (a: number, b: number, c: number) => ({ clarity: { score: a }, compete: { score: b }, ai: { score: c } });
const fail = (id: string, label: string, weight: number) => ({ id, lens: 'compete', weight, label, source: 'rubric', result: 'fail' });

function stubShopper(api: ApiStub, tweak?: (data: any) => void) {
    const posts: Record<string, unknown>[] = [];
    const data = {
        audit: {
            id: 1, url: HOME, icp: 'Founders', conversionGoal: '', competitorUrls: [], checkWeekday: 1, targetScore: 75, status: 'active',
            currentScore: 82, baselineScore: 70, overallScore: 62, extraPages: [PRICING, CONTACT],
        },
        latest: {
            id: 40, kind: 'weekly', status: 'done', overallScore: 82, createdAt: day(1), finishedAt: day(1), pageUrl: HOME,
            scores: { lenses: lenses(88, 76, 81), outcomes: [fail('proof', 'No proof near the main button', 3)] },
            report: { summary: 'Home is clear.', competitorChanges: [], competitorsUnread: [], handoffs: [] },
        },
        runs: [
            { id: 42, kind: 'weekly', status: 'done', overallScore: 55, createdAt: day(1), finishedAt: day(1), pageUrl: PRICING },
            { id: 40, kind: 'weekly', status: 'done', overallScore: 82, createdAt: day(1), finishedAt: day(1), pageUrl: HOME },
        ],
        fixes: [{
            id: 7, runId: 42, lens: 'compete', location: 'Top of the page', problem: 'Buried', beforeText: 'Our pricing depends on your needs.', afterText: 'Three plans, one monthly price.',
            whyItMatters: 'Buyers compare prices first.', impact: 'high', status: 'open', verifiedRunId: null, createdAt: day(1), updatedAt: day(1), pageUrl: PRICING,
        }, {
            id: 8, runId: 30, lens: 'clarity', location: 'Heading', problem: 'Vague', beforeText: 'Welcome.', afterText: 'IT support for small firms.',
            whyItMatters: 'Says what you do.', impact: 'medium', status: 'open', verifiedRunId: null, createdAt: day(20), updatedAt: day(20), pageUrl: 'https://bemoreswan.com/old-page',
        }],
        // Passed a check once (confirmed), and the latest check found it failing again: waiting again (review of #1039).
        checkWork: [
            { id: 3, checkId: 'vat', pageUrl: PRICING, status: 'done', verifiedRunId: 30, updatedAt: day(10) },
            // Taken on for the home page; and marked done on a page it no longer scores (Slice 4 review notes).
            { id: 4, checkId: 'proof', pageUrl: HOME, status: 'accepted', verifiedRunId: null, updatedAt: day(2), label: 'No proof near the main button', lens: 'compete', weight: 3 },
            { id: 5, checkId: 'faq', pageUrl: 'https://bemoreswan.com/old', status: 'done', verifiedRunId: null, updatedAt: day(3), label: 'No answers to common questions', lens: 'ai', weight: 2 },
        ], checkWorkAvailable: true, briefs: [], team: [], stalled: [], stalledChecks: [], itemChecks: [],
        pastIdeas: [{ runId: 42, at: day(1), page: PRICING, handoffs: [{ target: 'blog_writer', title: 'What does IT support cost?', brief: 'An article on prices.' }] }],
        latestRunIds: [{ url: HOME, runId: 40 }, { url: PRICING, runId: 42 }],
        vocab: { conversionGoals: ['Book a call'], weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], maxCompetitors: 3, maxExtraPages: 4 },
        // Four weeks of each page, plus a page it no longer scores (Slice 3's chart).
        scoreHistory: [
            { at: day(29), score: 68, page: 'https://bemoreswan.com/old' },
            { at: day(22), score: 72, page: HOME }, { at: day(22), score: 60, page: PRICING }, { at: day(21), score: 70, page: 'https://bemoreswan.com/old' },
            { at: day(15), score: 76, page: HOME }, { at: day(15), score: 62, page: PRICING },
            { at: day(8), score: 79, page: HOME }, { at: day(8), score: 58, page: PRICING },
            { at: day(1), score: 82, page: HOME }, { at: day(1), score: 55, page: PRICING },
        ],
        pageScores: [{ url: HOME, main: true, score: 82, at: day(1) }, { url: PRICING, main: false, score: 55, at: day(1) }, { url: CONTACT, main: false, score: null, at: null }],
        pages: [
            { url: HOME, main: true, latestRunId: 40, at: day(1), score: 82, previousScore: 79, lenses: lenses(88, 76, 81), previousLenses: lenses(85, 74, 79),
                failed: [fail('proof', 'No proof near the main button', 3)], summary: 'Home is clear.', partialLenses: [], handoffs: [], newestStatus: 'done' },
            { url: PRICING, main: false, latestRunId: 42, at: day(1), score: 55, previousScore: 58, lenses: lenses(61, 42, 63), previousLenses: lenses(62, 45, 63),
                failed: [fail('table', 'No side-by-side plan table', 3), fail('vat', 'Prices do not say if VAT is included', 1)], summary: 'Prices are buried.', partialLenses: [],
                handoffs: [{ target: 'blog_writer', title: 'What does IT support cost?', brief: 'An article on prices.' }], newestStatus: 'done' },
            { url: CONTACT, main: false, latestRunId: null, at: null, score: null, previousScore: null, lenses: null, previousLenses: null, failed: [], summary: null, partialLenses: [], handoffs: [], newestStatus: null },
        ],
    };
    if (tweak) tweak(data);
    api.set('get-assistant-context', { id: 9, name: 'Sherlock', role: 'Mystery Shopper', roleKey: 'mystery_shopper', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('site-audits', (_route, body) => {
        const b = (body || {}) as Record<string, unknown>;
        if (b.action && b.action !== 'get' && b.action !== 'performance') posts.push(b);
        if (b.action === 'performance') return { hasData: true, metrics: { score: 62, baseline: 70, target: 75, fixesDone: 0, fixesWaiting: 1, competitorChanges: 0, competitorCount: 0 } };
        if (b.action === 'run') return { runId: 50, alreadyRunning: false };
        if (b.action === 'check_work') return { work: null, label: null };
        return data;
    });
    return { posts };
}

async function openWebsiteTab(page: Page) {
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#site-audit-host [data-sa-run]')).toBeVisible();
}

test('pages first: a card per page, "All pages" compares them and names the weakest', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await expect(host.locator('[data-sa-run]')).toHaveText('Check all pages now');
    const cards = host.locator('[data-sa-pages] > button, [data-sa-pages] > [data-sa-overall-card]');
    await expect(cards).toHaveCount(5);   // Overall Website Score, three pages, Add a page
    await expect(cards.nth(0)).toContainText('Overall Website Score');
    await expect(cards.nth(0)).toContainText('Average of 2 pages · Target');
    await expect(cards.nth(0).locator('[data-sa-page="all"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(cards.nth(1)).toContainText('Main page');
    await expect(cards.nth(2)).toContainText('/pricing');   // by its path: they know their own site (owner, 2026-12-04)
    await expect(cards.nth(2)).not.toContainText('bemoreswan.com');
    await expect(cards.nth(2)).toContainText('Needs work');
    await expect(cards.nth(2)).toContainText('▼ 3');
    await expect(cards.nth(2)).toContainText('4 to review');   // 2 failed checks, the open fix, the idea from its check
    await expect(cards.nth(3)).toContainText('Not checked yet');
    await expect(cards.nth(4)).toContainText('Add a page');
    await expect(host.locator('[data-sa-overall-line]')).toContainText('Weakest: /pricing (55)');
    await host.locator('[data-sa-overall-card]').screenshot({ path: 'test-results/overall-card.png' });
    // The weakest page's name opens that page; anywhere else on the card opens all pages (review of #1061).
    await host.locator('[data-sa-weakest]').click();
    await expect(host.locator(`[data-sa-pages] > [data-sa-page="${PRICING}"]`)).toHaveAttribute('aria-pressed', 'true');
    await host.locator('[data-sa-overall-card]').click({ position: { x: 40, y: 70 } });   // on the ring: the card's own layer takes it
    await expect(host.locator('[data-sa-overall-card] [data-sa-page="all"]')).toHaveAttribute('aria-pressed', 'true');
    // Weakest first; the page that has no score yet last.
    const rows = host.locator('[data-sa-compare] tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('pricing');
    await expect(rows.nth(2)).toContainText('contact');
    // "All pages" has the overall ring and score, like the page cards (owner, 2026-12-03).
    await expect(cards.nth(0).locator('[data-sa-all-score]')).toContainText('62');
    await expect(cards.nth(0).locator('svg')).toHaveCount(1);
    // To review, page by page: only pages with something waiting, plus pages it no longer scores.
    const groups = host.locator('[data-sa-group]');
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toContainText('/pricing');
    await expect(groups.nth(0)).toContainText('4 items');
    await expect(groups.nth(1)).toContainText('Pages it no longer scores');
    await expect(host.getByText('No side-by-side plan table')).toBeVisible();
    await page.screenshot({ path: 'test-results/pages-first-all.png', fullPage: true });
    expect(pageErrors).toEqual([]);
});

test('pages first: a page shows its own score, what the shopper said, and its findings', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const { posts } = stubShopper(api);
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.locator(`[data-sa-pages] > [data-sa-page="${PRICING}"]`).click();   // the weakest page's card
    await expect(host.locator('[data-sa-page-score]')).toContainText('55');
    await expect(host.getByText('Prices are buried.')).toBeVisible();
    await expect(host.getByText('Why this page’s score isn’t higher')).toBeVisible();
    await expect(host.getByText('No side-by-side plan table')).toBeVisible();
    await expect(host.locator('[data-sa-fix-card="7"]')).toBeVisible();
    await expect(host.getByText('No proof near the main button')).toHaveCount(0);   // the home page's, not this one's
    await page.screenshot({ path: 'test-results/pages-first-page.png', fullPage: true });

    // "I'll work on this" names the page the line is on.
    await host.locator('[data-sa-check="table"][data-status="accepted"]').click();
    await expect.poll(() => posts.find((p) => p.action === 'check_work')).toMatchObject({ checkId: 'table', status: 'accepted', pageUrl: PRICING });
    // "Check this page now" checks that page alone.
    await host.locator(`[data-sa-run-page="${PRICING}"]`).click();
    await expect.poll(() => posts.find((p) => p.action === 'run')).toMatchObject({ pageUrl: PRICING });
    expect(pageErrors).toEqual([]);
});

test('pages first: the status filters stay on the page; "All pages" goes back', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.locator(`[data-sa-pages] > [data-sa-page="${PRICING}"]`).click();
    await host.locator('[data-sa-subtab="archived"]').click();
    // An empty filter still opens, with its own words (review of #1039).
    await expect(host.locator('[data-sa-subtab="archived"]')).toHaveAttribute('aria-selected', 'true');
    await expect(host.locator('[role="tabpanel"]')).toContainText('Nothing archived.');
    await expect(host.locator(`[data-sa-pages] > [data-sa-page="${PRICING}"]`)).toHaveAttribute('aria-pressed', 'true');
    await host.locator('[data-sa-overall-card] [data-sa-page="all"]').click();
    await expect(host.getByText('How your pages compare')).toBeVisible();
    // "All pages" has the whole site's filters: a fix for a page it no longer scores, and Done.
    await expect(host.locator('[data-sa-group="gone"]')).toContainText('Pages it no longer scores');
    await expect(host.locator('[data-sa-fix-card="8"]')).toBeVisible();
    await host.locator('[data-sa-all-filters] [data-sa-subtab="done"]').click();
    await expect(host.locator('[data-sa-subtab="done"]')).toHaveAttribute('aria-selected', 'true');
    // Done on "All pages": each score check names its page, and one for a page it no longer scores has no
    // "Not done after all" (the server would refuse it).
    const doneCard = host.locator('[role="tabpanel"]');
    if (!(await doneCard.getByText('No answers to common questions').isVisible())) await doneCard.locator('summary').first().click();
    const old = doneCard.locator('li', { hasText: 'No answers to common questions' });
    await expect(old.locator('[data-sa-work-page]')).toHaveText('/old');
    await expect(old.getByText('Not done after all')).toHaveCount(0);
    // In progress on "All pages": the home page's score check says it is the home page's.
    await host.locator('[data-sa-all-filters] [data-sa-subtab="progress"]').click();
    const prog = host.locator('[role="tabpanel"]');
    if (!(await prog.getByText('No proof near the main button').isVisible())) await prog.locator('summary').first().click();
    await expect(prog.locator('[data-sa-work-page]').first()).toHaveText('Homepage');
    expect(pageErrors).toEqual([]);
});

test('Results tab: "Your pages" weakest first, and the chart starts with the overall and adds a page per button', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    await page.locator('#maintab-btn-goals').click();
    const results = page.locator('#site-audit-results-host');
    const bars = results.locator('[data-sa-results-page]');
    if (!(await bars.first().isVisible())) await results.locator('summary').first().click();   // cards start closed (fold.js)
    await expect(bars).toHaveCount(3);
    await expect(bars.nth(0)).toContainText('Not scored yet');   // weakest first: the unscored page leads
    await expect(bars.nth(1)).toContainText('55/100');
    await expect(bars.nth(1)).toContainText('Needs work');
    await expect(bars.nth(1)).toContainText('▼ 3');
    await results.locator('[data-sa-page-scores]').screenshot({ path: 'test-results/pages-first-results-bars.png' });
    const legend = results.locator('[data-sa-chart-legend]');
    if (!(await legend.isVisible())) await results.getByText('Website score over time').click();
    const chips = legend.locator('[data-sa-line]');
    await expect(chips).toHaveCount(4);   // Overall, two pages, the old page
    await expect(legend).toContainText('/old (no longer scored)');
    // Only the overall line at first; each page's button adds its line.
    await expect(results.locator('[data-sa-chart] svg path[stroke-width="3"]')).toHaveCount(1);
    await expect(results.locator('[data-sa-chart] svg path[stroke-width="2"]')).toHaveCount(0);
    for (const i of [1, 2, 3]) {
        await results.locator('[data-sa-chart-legend] [data-sa-line]').nth(i).click();
        await expect(results.locator('[data-sa-chart-legend] [data-sa-line]').nth(i)).toHaveAttribute('aria-pressed', 'true');
    }
    // A line per page with more than one check, and the overall in bold; the old page dashed.
    await expect(results.locator('[data-sa-chart] svg path[stroke-width="3"]')).toHaveCount(1);
    await expect(results.locator('[data-sa-chart] svg path[stroke-dasharray]')).toHaveCount(1);
    await expect(results.locator('[data-sa-chart] svg path[stroke-width="2"]')).toHaveCount(3);
    await results.locator('[data-sa-chart]').hover({ position: { x: 400, y: 100 } });
    await expect(results.locator('[data-sa-chart] [data-tip]')).toBeVisible();
    await results.locator('[data-sa-chart]').locator('..').screenshot({ path: 'test-results/pages-first-results-chart.png' });
    expect(pageErrors).toEqual([]);
});

test('tidy-up: tick items and act on them together, fold a page, Settings has a way back', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const { posts } = stubShopper(api);
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    // No "Website" heading: the tab's own header says it.
    await expect(host.locator('h2', { hasText: 'Website' })).toHaveCount(0);

    // Fold the pricing page's group shut and open again; the button keeps focus.
    const fold = host.locator('[data-sa-fold="bemoreswan.com/pricing"]');
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await fold.click();
    await expect(host.getByText('No side-by-side plan table')).toHaveCount(0);
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toBeFocused();
    // A real chevron, not a text arrow too small to read (owner, 2026-12-03): right when folded, down when open.
    await expect(fold.locator('[data-sa-fold-chevron]')).toHaveAttribute('style', /rotate\(-90deg\)/);
    expect((await fold.locator('[data-sa-fold-chevron]').boundingBox())!.width).toBeGreaterThanOrEqual(16);
    await host.locator('[data-sa-group="bemoreswan.com/pricing"]').screenshot({ path: 'test-results/tidy-fold-closed.png' });
    await fold.click();
    await expect(host.getByText('No side-by-side plan table')).toBeVisible();
    await expect(fold.locator('[data-sa-fold-chevron]')).toHaveAttribute('style', /rotate\(0deg\)/);

    // Tick everything on the pricing page: two missed checks and the fix take "I'll work on these"; all four take
    // "Reject" (a missed check can be rejected since 2026-12-03).
    await host.locator('[data-sa-sel-group="bemoreswan.com/pricing"]').check();
    await expect(host.locator('[data-sa-bulk="accept"]')).toHaveText("I'll work on these (3)");
    await expect(host.locator('[data-sa-bulk="reject"]')).toHaveText('Reject (4)');
    await expect(host.locator('[data-sa-bulk-bar]')).toContainText('4 selected');
    // Untick one: the page's box shows part-ticked.
    await host.locator('[data-sa-sel="fix:7"]').uncheck();
    await expect(host.locator('[data-sa-bulk="accept"]')).toHaveText("I'll work on these (2)");
    expect(await host.locator('[data-sa-sel-group="bemoreswan.com/pricing"]').evaluate((x) => (x as HTMLInputElement).indeterminate)).toBe(true);
    await host.locator('[data-sa-bulk-bar]').screenshot({ path: 'test-results/tidy-bulk-bar.png' });
    await host.locator('[data-sa-bulk="accept"]').click();
    await expect.poll(() => posts.filter((p) => p.action === 'check_work').length).toBe(2);
    expect(posts.filter((p) => p.action === 'check_work')).toEqual([
        { action: 'check_work', assistantId: 9, checkId: 'table', status: 'accepted', pageUrl: PRICING },
        { action: 'check_work', assistantId: 9, checkId: 'vat', status: 'accepted', pageUrl: PRICING },
    ]);
    await expect(host.locator('[data-sa-bulk-bar]')).toContainText('Select all');   // nothing ticked after

    // Settings replaces the review, with a plain way back.
    await host.locator('[data-sa-settings-open]').click();
    await expect(host.locator('[data-sa-overall-line]')).toHaveCount(0);
    await expect(host.locator('[data-sa-settings]')).toBeVisible();
    await page.screenshot({ path: 'test-results/tidy-settings.png' });
    await host.getByRole('button', { name: '← Back to the review' }).click();
    await expect(host.locator('[data-sa-overall-line]')).toBeVisible();
    await expect(host.locator('[data-sa-settings]')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/tidy-all-pages.png', fullPage: true });
    expect(pageErrors).toEqual([]);
});

test('review of #1050: a brief from chat is under "Whole site"; a check marked done but still found keeps its warning', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api, (data) => {
        data.briefs = [{ id: 21, source: 'chat', targetRole: 'blog_writer', targetName: 'Lyra', title: 'A pricing article', brief: 'Write about prices.', createdAt: day(2), runId: null, handoffIndex: null, fixId: null }];
        data.briefsAvailable = true;
        // Home's "proof" marked done a day before home's latest check, which still failed it.
        data.checkWork = data.checkWork.map((w: any) => (w.id === 4 ? { ...w, status: 'done', updatedAt: day(2) } : w));
    });
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.locator('[data-sa-all-filters] [data-sa-subtab="progress"]').click();
    await expect(host.locator('[data-sa-group="site"]')).toContainText('Whole site');
    await expect(host.locator('[data-sa-group="site"]')).toContainText('A pricing article');
    await expect(host.locator('[data-sa-group="gone"]')).toHaveCount(0);
    // Its group's tick box picks it (the same rule as the heading).
    await host.locator('[data-sa-sel-group="site"]').check();
    await expect(host.locator('[data-sa-bulk="undo"]')).toHaveText('Undo (1)');
    await host.locator('[data-sa-all-filters] [data-sa-subtab="done"]').click();
    const proof = host.locator('[role="tabpanel"] li', { hasText: 'No proof near the main button' });
    await expect(proof.locator('[data-sa-still-found]')).toHaveText('You marked this done, but the last check still found it.');
    expect(pageErrors).toEqual([]);
});

// Owner round 3 (2026-12-04): Settings in sections with Suggest buttons that fill only empty boxes; one merged list with
// "How to fix it" and "Copy suggestion"; Results as one "Goals & Metrics" section, Goals first.
test('round 3: Suggest fills empty boxes, one merged list with how to fix it, Goals & Metrics', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const { posts } = stubShopper(api, (d) => {
        d.audit.competitorUrls = ['rival-one.example'];
        d.vocab.maxCompetitors = 5;
        d.vocab.checkAdvice = { table: 'Add a side-by-side table of your plans.', vat: 'Say whether prices include VAT.' };
    });
    let hold: Promise<void> | null = null;
    const site = async (body: Record<string, unknown>) => {
        if (String(body.action).startsWith('suggest_')) posts.push(body);
        if (String(body.action).startsWith('suggest_') && hold) await hold;
        if (body.action === 'suggest_pages') return { pages: ['https://bemoreswan.com/how-it-works', 'https://bemoreswan.com/about'], message: null };
        if (body.action === 'suggest_competitors') return { competitors: [{ url: 'https://rival-two.example', name: 'Rival Two', why: 'Same buyers' }], message: null };
        return null;
    };
    const original = (api as any).answers.get('site-audits');
    api.set('site-audits', async (route: unknown, body: unknown) => (await site((body || {}) as Record<string, unknown>)) ?? original(route, body));
    api.set('manage-goals', { goals: [{ id: 1, title: 'Increase Website Score', metricKey: 'website_score', targetValue: 80, latestValue: 62, targetDate: day(-30), status: 'active' }], availableMetrics: [] });
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');

    // The weakest page: missed checks and the suggested fix in ONE list, most important first.
    await host.locator(`[data-sa-pages] > [data-sa-page="${PRICING}"]`).click();
    const list = host.locator('[data-sa-status-list]');
    await expect(list.getByText('Other suggested fixes')).toHaveCount(0);
    const items = list.locator('[data-sa-item]');
    await expect(items).toHaveCount(4);   // table (high), the fix (high), vat (low), the idea
    await expect(items.nth(0)).toContainText('No side-by-side plan table');
    await expect(items.nth(0)).toContainText('How to fix it');
    await expect(items.nth(0)).toContainText('Add a side-by-side table of your plans.');
    await expect(items.nth(1).locator('[data-sa-fix-card="7"]')).toBeVisible();
    await expect(items.nth(2)).toContainText('Prices do not say if VAT is included');
    await expect(list.getByText(/how to fix this/i)).toHaveCount(0);
    await expect(items.nth(0).getByRole('button', { name: 'Copy suggestion' })).toBeVisible();
    await expect(items.nth(1).getByRole('button', { name: 'Copy suggestion' })).toBeVisible();
    await list.screenshot({ path: 'test-results/round3-merged-list.png' });

    // Settings: Suggest pages fills the empty page boxes only; Suggest competitors the empty competitor boxes.
    await host.locator('[data-sa-settings-open]').click();
    const pagesBox = host.locator('[data-sa-settings-pages]');
    await expect(pagesBox.locator('input[name="url"]')).toHaveValue(HOME);
    await pagesBox.getByRole('button', { name: /Suggest pages/ }).click();
    const extra = pagesBox.locator('input[name="extraPage"]');
    await expect(extra.nth(0)).toHaveValue(PRICING);   // already there: kept
    await expect(extra.nth(2)).toHaveValue('https://bemoreswan.com/how-it-works');
    await expect(extra.nth(3)).toHaveValue('https://bemoreswan.com/about');
    await expect(pagesBox).toContainText('Filled 2 boxes');
    const compBox = host.locator('[data-sa-settings-competitors]');
    await expect(compBox.locator('input[name="competitor"]')).toHaveCount(5);
    await compBox.getByRole('button', { name: /Suggest competitors/ }).click();
    await expect(compBox.locator('input[name="competitor"]').nth(0)).toHaveValue('rival-one.example');
    await expect(compBox.locator('input[name="competitor"]').nth(1)).toHaveValue('rival-two.example');
    await expect(compBox).toContainText('Rival Two — Same buyers');
    expect(posts.filter((p) => p.action === 'save')).toHaveLength(0);   // nothing saved until "Save settings"
    expect(posts.find((p) => p.action === 'suggest_competitors')).toMatchObject({ listed: ['rival-one.example'], url: HOME });
    await host.locator('[data-sa-settings]').screenshot({ path: 'test-results/round3-settings.png' });

    // Settings closed while a suggestion waits: no wrong "Nothing new to suggest" note when it's opened again
    // another way (review of #1061).
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    await pagesBox.locator('input[name="extraPage"]').nth(2).fill('');
    await pagesBox.getByRole('button', { name: /Suggest pages/ }).click();
    await expect(pagesBox.getByRole('button', { name: /Looking/ })).toBeVisible();
    await host.locator('[data-sa-settings-close]').first().click();
    const answered = page.waitForResponse((r) => r.url().includes('site-audits') && (r.request().postData() || '').includes('suggest_pages'));
    release();
    hold = null;
    await answered;
    await page.waitForTimeout(150);   // let the click handler finish with the answer
    await host.locator('[data-sa-add-page]').click();
    await expect(host.locator('[data-sa-settings-pages]')).not.toContainText('Nothing new');
    await expect(host.locator('[data-sa-settings-pages]')).not.toContainText('Filled');
    await host.locator('[data-sa-settings-close]').first().click();

    // Results: one "Goals & Metrics" section, Goals first, then Metrics with the website score cards.
    await page.locator('#maintab-btn-goals').click();
    const gm = page.locator('#results-goals-metrics');
    await expect(gm.locator('#results-gm-title')).toHaveText('Goals & Metrics');
    await expect(gm.locator('#results-gm-goals #tab-goals')).toHaveCount(1);
    await expect(gm.locator('#results-gm-metrics #site-audit-results-host')).toHaveCount(1);
    await expect(gm.locator('#results-gm-metrics #performance-metrics-card')).toHaveCount(1);
    await expect(page.locator('#goal-progress-card')).toBeHidden();
    const goalsTop = await gm.locator('#results-gm-goals').evaluate((x) => x.getBoundingClientRect().top);
    const metricsTop = await gm.locator('#results-gm-metrics').evaluate((x) => x.getBoundingClientRect().top);
    expect(goalsTop).toBeLessThan(metricsTop);
    // Tidy (2026-12-04): Goals open on arrival, its button says what it checks, no separate "Metrics" label, and the
    // metrics card is "Fixes and competitors" with three tiles — the score is not repeated.
    await expect(gm.locator('#tab-goals details[data-fold]').first()).toHaveAttribute('open', '');
    await expect(gm.getByText('Increase Website Score')).toBeVisible();
    await expect(page.locator('#btn-refresh-goals')).toHaveText('Update goal progress');
    await expect(gm.locator('h3', { hasText: /^Metrics$/ })).toHaveCount(0);
    await expect(page.locator('#metrics-title')).toHaveText('Fixes and competitors');
    await expect(page.locator('#kpi-card-value')).toBeHidden();
    await expect(page.locator('#kpi-1-label')).toHaveText('Needs You');
    await page.screenshot({ path: 'test-results/round3-results.png', fullPage: true });
    expect(pageErrors).toEqual([]);
});
