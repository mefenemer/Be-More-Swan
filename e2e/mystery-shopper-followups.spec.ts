// Mystery Shopper follow-ups (2026-12-05), in the browser:
//   1. a goal whose deadline has gone by says "Deadline Passed" / "Target Reached", not a pace verdict;
//   2. a competitor change names the check that compares its field ("Compared in …") and opens it;
//   3. "Fixes and competitors" is framed as a card on the Results tab.

import { test, expect, openWorkspace, type ApiStub } from './fixtures';

test.use({ viewport: { width: 1600, height: 1000 } });

const HOME = 'https://shop.example/';
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

function stub(api: ApiStub) {
    const latest = {
        id: 39, kind: 'baseline', status: 'done', overallScore: 55, createdAt: day(0), finishedAt: day(0),
        scores: {
            lenses: { first: { score: 50 }, trust: { score: 60 }, compete: { score: 55 } },
            outcomes: [
                { id: 'pricing_vs', lens: 'compete', weight: 2, result: 'fail', label: 'Competitors show prices or a guarantee and you don\'t' },
                { id: 'h1-benefit', lens: 'first', weight: 3, result: 'fail', label: 'The headline says what the buyer gets' },
            ],
        },
        report: { summary: 'A clear page.', competitorChanges: [{ url: 'https://rival.example', changes: ['Pricing added: "From £19"'] }], competitorsUnread: [], handoffs: [] },
    };
    const facts = (headline: string) => ({ headline, button: 'Book a call', priceCount: 0, prices: [], proofCount: 0, proof: [] });
    api.set('get-assistant-context', { id: 9, name: 'Sherlock', role: 'Mystery Shopper', roleKey: 'mystery_shopper', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('manage-goals', {
        goals: [
            { id: 1, title: 'Increase Website Score', metricKey: 'site_health_score', metricLabel: 'Website score', unit: 'points', targetValue: 80, latestValue: 64, targetDate: day(8), status: 'on_track', deadlineOutcome: 'missed', isActive: true },
            { id: 2, title: 'Keep the score up', metricKey: 'site_health_score', metricLabel: 'Website score', unit: 'points', targetValue: 50, latestValue: 64, targetDate: day(8), status: 'on_track', deadlineOutcome: 'reached', isActive: true },
        ],
        availableMetrics: [],
    });
    api.set('site-audits', (_route, body) => {
        const b = (body || {}) as Record<string, unknown>;
        if (b.action === 'performance') return { hasData: true, score: 55, waiting: 0, done: 0, competitorChanges: 2, competitorCount: 1 };
        return {
            audit: { id: 1, url: HOME, icp: 'Founders', conversionGoal: '', competitorUrls: ['https://rival.example'], checkWeekday: 1, targetScore: 85, status: 'active', currentScore: 55, baselineScore: 55 },
            latest,
            runs: [{ id: 39, kind: 'baseline', status: 'done', overallScore: 55, createdAt: day(0), finishedAt: day(0) }],
            fixes: [], checkWork: [], checkWorkAvailable: true, briefs: [], team: [],
            vocab: { conversionGoals: ['Book a call'], weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], maxCompetitors: 5 },
            scoreHistory: [{ at: day(0), score: 55, page: HOME }],
            competitors: {
                days: 30, readAt: day(0), you: facts('Your shop'),
                competitors: [{
                    url: 'https://rival.example', changeCount: 2, weekCount: 2, facts: facts('Their shop'),
                    changes: [
                        { at: day(0), text: 'Pricing added: "From £19"', checkId: 'pricing_vs' },
                        { at: day(1), text: 'Headline changed from "a" to "b"' },
                    ],
                }],
            },
        };
    });
}

async function openResults(page: import('@playwright/test').Page) {
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#site-audit-host [data-sa-run]')).toBeVisible();
    await page.locator('#maintab-btn-goals').click();
    await expect(page.locator('#results-goals-metrics')).toBeVisible();
}

test('follow-ups: deadline outcome on goals, "Compared in" link on a change, Fixes and competitors framed', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stub(api);
    await openResults(page);

    // 1. Goals: how it ended, not "On Track".
    const goals = page.locator('#goals-list');
    await expect(goals.locator('[data-goal-card="1"]')).toContainText('Deadline Passed');
    await expect(goals.locator('[data-goal-card="2"]')).toContainText('Target Reached');
    await expect(goals).not.toContainText('On Track');

    // 3. The metrics block is a card like its neighbours.
    const metrics = page.locator('#performance-metrics-card');
    await expect(metrics).toHaveClass(/\bbg-white\b/);
    await expect(metrics).toHaveClass(/\brounded-2xl\b/);
    await expect(metrics).toHaveClass(/\bborder\b/);

    // 2. A pricing change names the pricing check the page misses; a headline change names none.
    const res = page.locator('#site-audit-results-host');
    const comp = res.locator('[data-sa-competitors]');
    await comp.scrollIntoViewIfNeeded();
    if (!(await res.locator('[data-sa-competitor-changes]').isVisible())) await comp.click();   // cards start closed (fold.js)
    const changes = res.locator('[data-sa-competitor-changes]');
    const link = changes.locator('[data-sa-change-check="pricing_vs"]');
    await expect(link).toHaveCount(1);
    await expect(link).toContainText('Compared in “Competitors show prices or a guarantee and you don\'t”');
    await expect(changes.locator('li', { hasText: 'Headline changed' }).locator('[data-sa-change-check]')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/mystery-shopper-followups.png' });
    await link.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/mystery-shopper-followups-link.png' });
    await metrics.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/mystery-shopper-followups-metrics.png' });
    await link.click();
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#site-audit-host [data-sa-item^="failed:"][data-sa-item$="|pricing_vs"]')).toBeVisible();
    expect(pageErrors).toEqual([]);
});
