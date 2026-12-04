// Issues #107–#110 (prod, org 37, 2026-12-01): four reports from one look at the Mystery Shopper's Website tab.
//   #107 "Why your score isn't higher" showed its count but no reasons.
//   #108 the competitor changes each weekly check finds were no longer shown anywhere.
//   #109 the page that gets scored could not be changed from Settings, as the assistant said it could.
//   #110 the score chart joined two different pages into one line (home page 90 → /how-it-works 55).

import { test, expect, openWorkspace, type ApiStub } from './fixtures';
import type { Page } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 1000 } });

const HOME = 'https://bemoreswan.com/';
const HOW = 'https://bemoreswan.com/how-it-works';
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

function stubShopper(api: ApiStub) {
    const saves: Record<string, unknown>[] = [];
    const latest = {
        id: 39, kind: 'baseline', status: 'done', overallScore: 55, createdAt: day(0), finishedAt: day(0),
        scores: {
            lenses: { first: { score: 50 }, trust: { score: 60 }, compete: { score: 55 } },
            outcomes: [
                { id: 'h1-benefit', lens: 'first', weight: 3, result: 'fail', label: 'The headline says what the buyer gets' },
                { id: 'proof-near-cta', lens: 'trust', weight: 2, result: 'fail', label: 'Proof sits beside the main button' },
                { id: 'price-visible', lens: 'compete', weight: 1, result: 'fail', label: 'A price or starting price is shown' },
                { id: 'https', lens: 'trust', weight: 1, result: 'pass', label: 'The page is served over HTTPS' },
            ],
        },
        report: {
            summary: 'A clear page, but the headline talks about you rather than the buyer.',
            competitorChanges: [
                { url: 'https://rival.example', changes: ['Headline now: "Hire an AI team in a day"', 'Starting price dropped to £19'] },
                { url: 'https://other.example', changes: [] },
            ],
            competitorsUnread: [], handoffs: [],
        },
    };
    const data = {
        audit: { id: 1, url: HOW, icp: 'Founders', conversionGoal: '', competitorUrls: ['https://rival.example', 'https://other.example', 'https://new.example'], checkWeekday: 1, targetScore: 85, status: 'active', currentScore: 55, baselineScore: 55 },
        latest,
        runs: [{ id: 39, kind: 'baseline', status: 'done', overallScore: 55, createdAt: day(0), finishedAt: day(0) }, { id: 37, kind: 'weekly', status: 'done', overallScore: 90, createdAt: day(1), finishedAt: day(1) }],
        fixes: [], checkWork: [], checkWorkAvailable: true, briefs: [], team: [],
        vocab: { conversionGoals: ['Book a call'], weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], maxCompetitors: 3 },
        scoreHistory: [
            { at: day(15), score: 80, page: HOME }, { at: day(8), score: 90, page: HOME }, { at: day(1), score: 90, page: HOME },
            { at: day(0), score: 55, page: HOW },
        ],
    };
    api.set('get-assistant-context', { id: 9, name: 'Sherlock', role: 'Mystery Shopper', roleKey: 'mystery_shopper', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('site-audits', (_route, body) => {
        const b = (body || {}) as Record<string, unknown>;
        if (b.action === 'save') { saves.push(b); return { audit: { ...data.audit, url: b.url }, started: false }; }
        if (b.action === 'performance') return { hasData: true, score: 55, waiting: 0, done: 0, competitorChanges: 2, competitorCount: 2 };
        // The Results tab's "Your competitors" card (2026-12-04): 30 days of changes and the side by side.
        const facts = (headline: string, prices: string[]) => ({ headline, button: 'Book a call', priceCount: prices.length, prices, proofCount: 0, proof: [] });
        return {
            ...data,
            competitors: {
                days: 30, readAt: day(0), you: facts('Your AI team', []),
                competitors: [
                    { url: 'https://rival.example', changeCount: 2, weekCount: 1, changes: [{ at: day(0), text: 'Starting price dropped to £19' }, { at: day(9), text: 'Headline now: "Hire an AI team in a day"' }], facts: facts('Hire an AI team in a day', ['From £19']) },
                    { url: 'https://other.example', changeCount: 0, weekCount: 0, changes: [], facts: facts('Other things', []) },
                    { url: 'https://new.example', changeCount: 0, weekCount: 0, changes: [], facts: null },
                ],
            },
        };
    });
    return { saves };
}

async function openWebsiteTab(page: Page) {
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#site-audit-host [data-sa-run]')).toBeVisible();
}

test('#107: opening "Why your score isn\'t higher" shows every reason with its buttons', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.getByText('Why your score isn\'t higher').click();
    for (const reason of ['The headline says what the buyer gets', 'Proof sits beside the main button', 'A price or starting price is shown']) {
        await expect(host.getByText(reason)).toBeVisible();
    }
    await expect(host.getByRole('button', { name: 'I\'ll work on this' }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/repro-issue-107.png' });
    expect(pageErrors).toEqual([]);
});

test('#108: the competitor changes are on the Results tab, with the side by side and a pointer from the Website tab', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    const site = page.locator('#site-audit-host');
    // Moved off the foot of the Website tab (2026-12-04); a line at the top points to it when one changed this week.
    await expect(site.locator('h3', { hasText: 'Your competitors' })).toHaveCount(0);
    await expect(site.locator('[data-sa-competitor-note]')).toContainText('rival.example made 1 change this week');
    await site.locator('[data-sa-goto-competitors]').click();
    await expect(page.locator('#maintab-btn-goals')).toHaveAttribute('aria-selected', 'true');
    const res = page.locator('#site-audit-results-host');
    await expect(res.getByText('Starting price dropped to £19')).toBeVisible();   // opened by the link
    await expect(res.getByText('Headline now: "Hire an AI team in a day"')).toBeVisible();   // 9 days ago: still listed
    const table = res.locator('[data-sa-competitor-table]');
    await expect(table).toContainText('Your AI team');
    await expect(table).toContainText('From £19');
    const item = (name: string) => res.locator('[data-sa-competitor-changes] > div', { hasText: name }).first();
    await expect(item('other.example')).toContainText('no change in the last 30 days');
    await expect(item('new.example')).toContainText('added since the last check');   // not read yet (review of #987)
    await res.locator('[data-sa-competitors]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/repro-issue-108.png' });
    // A check they're ahead on opens its card on the Website tab.
    await expect(res.locator('[data-sa-competitor-behind]')).toContainText('A price or starting price is shown');
    await res.locator('[data-sa-competitor-behind] button').first().click();
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(site.locator('[data-sa-item^="failed:"][data-sa-item$="|price-visible"]')).toBeVisible();
    expect(pageErrors).toEqual([]);
});

test('#109: Settings changes the page that gets scored', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const { saves } = stubShopper(api);
    page.on('dialog', (d) => d.accept());
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.locator('[data-sa-settings-open]').click();
    const url = host.locator('[data-sa-settings] input[name="url"]');
    await expect(url).toBeVisible();
    // Named for what it is — the PAGE that gets scored, not "Your website" — and the chat names it the same way.
    await expect(host.locator('[data-sa-settings] label', { hasText: 'Main page' })).toBeVisible();   // in "Pages it scores" (2026-12-04)
    await expect(host.locator('[data-sa-settings]').getByText(/any other page/)).toBeVisible();
    await url.fill('https://bemoreswan.com/pricing');
    await host.locator('[data-sa-settings] button[type="submit"]').click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].url).toBe('https://bemoreswan.com/pricing');
    await page.screenshot({ path: 'test-results/repro-issue-109.png' });
    expect(pageErrors).toEqual([]);
});

test('#110: the score chart never joins two pages into one line, and names each', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api);
    await openWebsiteTab(page);
    await page.locator('#maintab-btn-goals').click();
    const card = page.locator('#site-audit-results-host');
    await card.getByText('Website score over time').click();             // cards start closed (fold.js)
    await card.locator('[data-sa-range="month"]').click();
    // A line per page (pages first, Slice 3): the page scored now, and the page it used to score, faded.
    const legend = card.locator('[data-sa-chart-legend]');
    await expect(legend).toContainText('how-it-works');
    await expect(legend).toContainText('Homepage (no longer scored)');   // their own pages by path (2026-12-04)
    await expect(card.locator('select[data-sa-chart-page]')).toHaveCount(0);   // the drop-down went
    // The home page's three checks make its own line; the new page's one check is a point, not a drop from 90.
    await expect(card.locator('[data-sa-chart] svg path')).toHaveCount(1);
    await expect(card.locator('[data-sa-chart] svg path')).toHaveAttribute('stroke-dasharray', '4 3');
    await card.getByText('Show as a table').click();
    await expect(card.locator('table:not([data-sa-competitor-table]) tbody tr')).toHaveCount(4);   // not the competitors' table
    await expect(card.locator('table:not([data-sa-competitor-table]) tbody tr').first()).toContainText('how-it-works');
    await page.screenshot({ path: 'test-results/repro-issue-110.png' });
    expect(pageErrors).toEqual([]);
});

