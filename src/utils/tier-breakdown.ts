// src/utils/tier-breakdown.ts
//
// Admin dashboard → Subscription Tier Breakdown, split into prod and beta workspaces.
//
// A BETA workspace is one that is, or ever was, on the free beta plan: it has a plans row with
// plan_type 'beta' (BETA_PLAN_TYPE) in any status. That row stays after the beta ends, so a tester
// who went on to pay still counts as beta — which is the point: it shows which plans testers chose.
// Every other workspace is PROD. Same rule as loadBetaWorkspaces (src/utils/beta-ending.ts).

export interface TierCount { planName: string; c: number }
export interface TierBreakdownSplit { prod: TierCount[]; beta: TierCount[] }

/** Count active plans by plan name, split by whether the workspace is a beta workspace.
 *  Most-used plan first; ties by name so the order is stable. */
export function splitTierBreakdown(
    activePlans: Array<{ organisationId: number; planName: string | null }>,
    betaOrgIds: Iterable<number>,
): TierBreakdownSplit {
    const beta = new Set(betaOrgIds);
    const prodCounts = new Map<string, number>();
    const betaCounts = new Map<string, number>();
    for (const p of activePlans) {
        const name = p.planName || 'Unknown';
        const bucket = beta.has(p.organisationId) ? betaCounts : prodCounts;
        bucket.set(name, (bucket.get(name) ?? 0) + 1);
    }
    const sorted = (m: Map<string, number>): TierCount[] =>
        [...m].map(([planName, c]) => ({ planName, c }))
            .sort((a, b) => b.c - a.c || a.planName.localeCompare(b.planName));
    return { prod: sorted(prodCounts), beta: sorted(betaCounts) };
}
