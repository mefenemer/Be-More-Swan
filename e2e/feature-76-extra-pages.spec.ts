// Feature request #76 (from fix pipeline #109/#110): the Mystery Shopper scores several pages each week,
// and the Results tab leads with an overall score — the average of each page's latest score.

import { test, expect, openWorkspace, type ApiStub } from './fixtures';
import type { Page } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 1000 } });

const HOME = 'https://bemoreswan.com/';
const HOW = 'https://bemoreswan.com/how-it-works';
const PRICING = 'https://bemoreswan.com/pricing';
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

function stubShopper(api: ApiStub, opts: { extraPages: string[] }) {
    const saves: Record<string, unknown>[] = [];
    const multi = opts.extraPages.length > 0;
    const data = {
        audit: {
            id: 1, url: HOME, icp: 'Founders', conversionGoal: '', competitorUrls: [], checkWeekday: 1, targetScore: 85, status: 'active',
            currentScore: 90, baselineScore: 80, overallScore: multi ? 73 : 90, extraPages: opts.extraPages,
        },
        latest: {
            id: 40, kind: 'weekly', status: 'done', overallScore: 90, createdAt: day(0), finishedAt: day(0), pageUrl: HOME,
            scores: { lenses: { clarity: { score: 92 }, compete: { score: 88 }, ai: { score: 90 } }, outcomes: [] },
            report: { summary: 'Clear and specific.', competitorChanges: [], competitorsUnread: [], handoffs: [] },
        },
        runs: [
            { id: 41, kind: 'weekly', status: 'done', overallScore: 55, createdAt: day(0), finishedAt: day(0), pageUrl: HOW },
            { id: 40, kind: 'weekly', status: 'done', overallScore: 90, createdAt: day(0), finishedAt: day(0), pageUrl: HOME },
        ],
        fixes: multi ? [{
            id: 7, runId: 41, lens: 'clarity', location: 'Headline', problem: 'Vague', beforeText: 'How it works', afterText: 'Hire an AI team in three steps',
            whyItMatters: 'Says what the buyer gets.', impact: 'high', status: 'open', verifiedRunId: null, createdAt: day(0), updatedAt: day(0), pageUrl: HOW,
        }] : [],
        checkWork: [], checkWorkAvailable: true, briefs: [], team: [],
        vocab: { conversionGoals: ['Book a call'], weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], maxCompetitors: 3, maxExtraPages: 4 },
        scoreHistory: [{ at: day(0), score: 90, page: HOME }, ...(multi ? [{ at: day(0), score: 55, page: HOW }] : [])],
        // Each page's latest check (site-audits.ts `pages`, pages-first Slice 1).
        latestRunIds: [{ url: HOME, runId: 40 }, ...(opts.extraPages.includes(HOW) ? [{ url: HOW, runId: 41 }] : [])],
        pages: [
            { url: HOME, main: true, latestRunId: 40, at: day(0), score: 90, previousScore: null, lenses: { clarity: { score: 92 }, compete: { score: 88 }, ai: { score: 90 } }, previousLenses: null, failed: [], summary: 'Clear and specific.', partialLenses: [], handoffs: [], newestStatus: 'done' },
            ...opts.extraPages.map((u) => (u === HOW
                ? { url: u, main: false, latestRunId: 41, at: day(0), score: 55, previousScore: null, lenses: { clarity: { score: 50 }, compete: { score: 55 }, ai: { score: 60 } }, previousLenses: null, failed: [], summary: 'Vague headline.', partialLenses: [], handoffs: [], newestStatus: 'done' }
                : { url: u, main: false, latestRunId: null, at: null, score: null, previousScore: null, lenses: null, previousLenses: null, failed: [], summary: null, partialLenses: [], handoffs: [], newestStatus: null })),
        ],
    };
    api.set('get-assistant-context', { id: 9, name: 'Sherlock', role: 'Mystery Shopper', roleKey: 'mystery_shopper', status: 'working', lifecycleStatus: 'working', context: {}, goals: [], configuration: {} });
    api.set('site-audits', (_route, body) => {
        const b = (body || {}) as Record<string, unknown>;
        if (b.action === 'save') { saves.push(b); return { audit: { ...data.audit, extraPages: b.extraPages }, started: true }; }
        if (b.action === 'performance') return { hasData: true, metrics: { score: data.audit.overallScore, baseline: 80, target: 85, fixesDone: 0, fixesWaiting: 1, competitorChanges: 0, competitorCount: 0 } };
        return data;
    });
    return { saves };
}

async function openWebsiteTab(page: Page) {
    await openWorkspace(page);
    await page.evaluate(() => (window as any).loadView('assistant-detail', 9));
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#site-audit-host [data-sa-run]')).toBeVisible();
}

test('FR#76: Settings lists the other pages it scores and saves them', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    const { saves } = stubShopper(api, { extraPages: [HOW] });
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    await host.locator('[data-sa-settings-open]').click();
    const form = host.locator('[data-sa-settings]');
    // Round 3 (2026-12-04): the main page and the other pages are one "Pages it scores" section.
    await expect(form.locator('[data-sa-settings-pages]')).toContainText('Pages it scores');
    await expect(form.locator('[data-sa-settings-pages]')).toContainText('up to 4 more pages of your own site');
    const inputs = form.locator('input[name="extraPage"]');
    await expect(inputs).toHaveCount(4);
    await expect(inputs.nth(0)).toHaveValue(HOW);
    await inputs.nth(1).fill(PRICING);
    await form.locator('button[type="submit"]').click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].extraPages).toEqual([HOW, PRICING]);
    await page.screenshot({ path: 'test-results/feature-76-settings.png' });
    expect(pageErrors).toEqual([]);
});

test('FR#76: the Results tab leads with the overall score and lists each page', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api, { extraPages: [HOW, PRICING] });
    await openWebsiteTab(page);
    await page.locator('#maintab-btn-goals').click();
    const results = page.locator('#site-audit-results-host');
    const heading = results.getByText('Overall website score');
    if (!(await heading.isVisible())) await results.locator('summary').first().click();   // cards may start closed (fold.js)
    await expect(heading).toBeVisible();
    await expect(results.locator('[data-sa-headline-score]')).toContainText('73');
    // Only 2 of the 3 pages have a score: the overall is their average, and says so (2026-12-03 layout).
    await expect(results).toContainText('The average of the 2 of your 3 pages scored so far.');
    await expect(results).toContainText('Pages on target');
    // "Your pages": weakest first — the unscored page, then 55, then the main page's 90.
    const rows = results.locator('[data-sa-page-scores] li');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Not scored yet');
    await expect(rows.nth(1)).toContainText('how-it-works');
    await expect(rows.nth(1)).toContainText('55/100');
    await expect(rows.nth(1)).toContainText('Needs work');                 // 55 against a target of 85, in words
    await expect(rows.nth(2)).toContainText('Main page');
    await expect(rows.nth(2)).toContainText('90/100');
    // The chart starts with the overall line; a button per page adds its line (2026-12-03).
    const legend = results.locator('[data-sa-chart-legend]');
    if (!(await legend.isVisible())) await results.getByText('Website score over time').click();   // cards start closed (fold.js)
    await expect(legend).toContainText('Overall');
    await expect(legend).toContainText('how-it-works');
    // One round of checks so far: the overall is a point, not a number floating by a page's dot.
    await expect(results.locator('[data-sa-chart] [data-sa-overall-point]')).toHaveCount(1);
    await results.getByText('Show as a table').click();
    await expect(results.locator('details table thead')).toContainText('Overall after it');
    // The overall after each check: the average of each page's latest score up to then (90, then (90 + 55) / 2 → 73).
    await expect(results.locator('details table tbody tr').nth(0)).toContainText('73');
    await expect(results.locator('details table tbody tr').nth(1)).toContainText('90');
    await page.screenshot({ path: 'test-results/feature-76-results.png', fullPage: true });
    // A page's bar opens that page on the Website tab (opening the chart's card may have folded the score's).
    if (!(await rows.nth(1).isVisible())) await results.locator('summary').first().click();
    await rows.nth(1).locator('[data-sa-results-page]').click();
    await expect(page.locator('#maintab-btn-website')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`#site-audit-host [data-sa-pages] > [data-sa-page="${HOW}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#site-audit-host [data-sa-page-score]')).toContainText('55');
    expect(pageErrors).toEqual([]);
});

test('FR#76: a fix for another page says which page', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api, { extraPages: [HOW] });
    await openWebsiteTab(page);
    const host = page.locator('#site-audit-host');
    // Pages first (2026-12-03): the fix is on its own page's card.
    await host.locator('[data-sa-pages] > [data-sa-page="https://bemoreswan.com/how-it-works"]').click();
    await host.locator('[data-sa-subtab="review"]').click();
    const fix = host.locator('[data-sa-fix-card="7"]');
    if (!(await fix.isVisible())) await host.locator('summary').first().click();
    await expect(fix.locator('[data-sa-fix-page]')).toHaveText('/how-it-works');   // by its path (owner, 2026-12-04)
    expect(pageErrors).toEqual([]);
});

test('FR#76: one page only — the Results tab is as before', async ({ page, api, signedIn: _signedIn, pageErrors }) => {
    stubShopper(api, { extraPages: [] });
    await openWebsiteTab(page);
    await page.locator('#maintab-btn-goals').click();
    const results = page.locator('#site-audit-results-host');
    await expect(results.getByText('Website score', { exact: true })).toBeAttached();
    await expect(results.getByText('Overall website score')).toHaveCount(0);
    await expect(results.locator('[data-sa-page-scores]')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});
