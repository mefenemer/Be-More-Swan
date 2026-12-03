// netlify/functions/check-fixes-live.ts — scheduled (netlify.toml): Issues live check + auto-close.
//
// Confirms merged fixes are inside the commit this deploy was built from, tells each reporter once
// their fix is live, and closes issues nobody replied to 7 days later. The same tick closes support
// tickets left waiting on the customer for 7 days (src/utils/ticket-auto-close.ts), and moves merged feature
// requests to Released once this deploy contains them (src/utils/feature-proof.ts), and records every merged PR in
// the approval record (src/utils/pr-approvals.ts). All the logic and its safety
// notes are in src/utils/issue-fix-live.ts.
//
// ⚠️ Netlify fires scheduled functions ONLY on the production deploy. Staging is a branch deploy, so
// this never runs there — .github/workflows/staging-crons.yml pokes run-fix-live-check instead,
// which calls the same function. The two must stay in step.
//
// Needs GITHUB_FIX_CHECK_TOKEN (fine-grained, this repo only, read-only Contents + Pull requests).
// Without it the live check is skipped and logged; auto-close still runs.

import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { runFixLiveCheck, type FixLiveResult } from '../../src/utils/issue-fix-live';
import { syncOpenCloudMerges } from '../../src/utils/issue-cloud-merge';
import { autoCloseQuietTickets } from '../../src/utils/ticket-auto-close';
import { runFeatureLiveCheck, type FeatureLiveResult } from '../../src/utils/feature-proof';
import { BUILD_COMMIT } from '../../src/generated/build-commit';
import { sweepMergedPrs, type SweepResult } from '../../src/utils/pr-approvals';
import { startFeatureEmails } from '../../src/utils/feature-status-email';

/**
 * `base` is where the feature emails' background job runs: this site. The staging poke (run-fix-live-check.ts)
 * passes its own address; the scheduled run has no request, and Netlify runs scheduled functions only on the
 * production deploy, so it is bemoreswan.com there. The job also checks the card's title, so a job sent to the
 * wrong site's database sends nothing.
 */
export async function runFixesLiveCheck(opts: { base?: string | null } = {}): Promise<FixLiveResult & { mergesSynced?: number; ticketsAutoClosed: number; features: FeatureLiveResult; approvals: SweepResult }> {
    const db = getDb();
    // Merges to staging running in GitHub Actions first, so one that just landed is checked below.
    const mergesSynced = await syncOpenCloudMerges(db);
    const result = { ...(await runFixLiveCheck(db)), mergesSynced };
    if (result.skipped) console.warn(`[check-fixes-live] live check skipped: ${result.skipped}`);
    // Support tickets follow the same 7-quiet-days rule (src/utils/ticket-auto-close.ts) on the same tick.
    const ticketsAutoClosed = await autoCloseQuietTickets(db);
    // Feature requests: staging CI/deploy for merged features, and Released only once THIS deploy contains
    // them (src/utils/feature-proof.ts). Their submitters and voters are told (bell there, email below). Never throws.
    const features = await runFeatureLiveCheck(db, { deployedSha: BUILD_COMMIT, token: process.env.GITHUB_FIX_CHECK_TOKEN || undefined });
    if (features.skipped) console.warn(`[check-fixes-live] feature live check skipped: ${features.skipped}`);
    // Each one just released: its submitter and voters got the bell above; now the "it's ready" email.
    for (const f of features.releasedFeatures) {
        await startFeatureEmails(opts.base ?? null, { featureId: f.id, status: 'released', settle: false, expectTitle: f.title });
    }
    // The approval record (docs/review-tiers-plan.md, Phase 3): every PR merged into staging/main, its tier and
    // second-opinion verdict, however it was merged. Never throws.
    const approvals = await sweepMergedPrs(db);
    if (approvals.skipped) console.warn(`[check-fixes-live] approval sweep skipped: ${approvals.skipped}`);
    return { ...result, ticketsAutoClosed, features, approvals };
}

export default withLambda(async () => {
    try {
        // Scheduled: production only (see runFixesLiveCheck).
        const result = await runFixesLiveCheck({ base: process.env.BASE_URL || 'https://bemoreswan.com' });
        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, ...result }),
        };
    } catch (err) {
        console.error('[check-fixes-live]', err);
        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'error' }),
        };
    }
});
