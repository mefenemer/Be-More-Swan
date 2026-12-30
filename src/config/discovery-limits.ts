// src/config/discovery-limits.ts
// The ceilings that stand between a tenant's Searches tab and our search bill.
//
// ── Why this file exists ─────────────────────────────────────────────────────
// The per-campaign guardrails (discovery_guardrails) were the only limits in the system, and two
// holes ran straight through them:
//
//  1. **The volume fields were taken from the request body unclamped.** `maxLeadsPerRun` and
//     `maxLeadsPerMonth` arrived as `typeof x === 'number'` and went into the column. A form that
//     posted 100000, a chat proposal that invented a big number, or anyone with the browser console
//     open, could raise a tenant's own ceiling to whatever they liked. `maxCostGbpPerRun` was
//     already protected by never being accepted at all — these two were not.
//
//  2. **Nothing limited how many campaigns an org could run.** Each is separately capped at
//     £2/run, so the real ceiling was £2 × active searches × runs per day. A tenant with twenty
//     daily searches is a £40/day search bill against a plan that meters chat turns and not one
//     search call.
//
// The numbers here are deliberately generous — they are anti-runaway limits, not a product tier. A
// user who hits one is doing something unusual and gets told so in plain words, rather than
// discovering it as a run that quietly stopped early.
//
// ⚠️ These are OUR ceilings on OUR spend, in the same family as `maxCostGbpPerRun`, which is why
// they live in code and not in a settings screen. If they ever become plan-differentiated, resolve
// them per plan HERE and keep the call sites reading one function.

/**
 * What a campaign gets when its guardrail row says nothing.
 *
 * ⚠️ These had one reader (the worker's DEFAULT_GUARDRAILS) until the brief-approval screen began
 * telling users what a plan can reach. Two readers means two chances to drift, and a planner that
 * promised 50 leads while the worker allowed 30 would be a worse lie than the silence it replaced —
 * so they are defined once, here, beside the ceilings that clamp them.
 *
 * Distinct from the CEILINGS below: a default is what you get, a ceiling is what you may not exceed.
 */
export const DEFAULT_MAX_LEADS_PER_RUN = 50;
export const DEFAULT_MAX_LEADS_PER_MONTH = 500;
export const DEFAULT_MAX_SEARCH_CALLS_PER_RUN = 500;

/** Hard ceiling on `discovery_guardrails.max_leads_per_run`, whatever the caller asks for. */
export const MAX_LEADS_PER_RUN_CEILING = 200;

/** Hard ceiling on `discovery_guardrails.max_leads_per_month`. */
export const MAX_LEADS_PER_MONTH_CEILING = 2000;

// ── The limits that actually stop a run ──────────────────────────────────────
//
// ⚠️ Measured, not guessed. A real staging run banked 200 leads from 44 searches and burned
// 140,139 tokens doing it — about 3,185 tokens per search, nearly all of it scoring. Against the
// old 200,000 ceiling that is ~63 searches, so the TOKEN cap bound before the search cap (100) and
// long before the cost cap (£2 ≈ 2,000 searches). Neither the token nor the search limit was
// exposed anywhere in the UI, so the two things that actually ended a run were invisible AND
// unchangeable, while the one the user could set (leads) was the only one they ever saw.
//
// Raised to give a territory-split sweep room to finish: ~450 base queries across a region's
// districts is roughly 1.5M tokens, which the old ceiling refused an order of magnitude short of.

/** Default token budget for a run. ~470 searches at the measured rate. */
export const DEFAULT_MAX_TOKENS_PER_RUN = 1_500_000;

/** Hard ceiling on `discovery_guardrails.max_tokens_per_run`. ~1,500 searches. */
export const MAX_TOKENS_PER_RUN_CEILING = 5_000_000;

/** Hard ceiling on `discovery_guardrails.max_search_calls_per_run`. */
export const MAX_SEARCH_CALLS_PER_RUN_CEILING = 1500;

/**
 * How many searches one organisation may have running at once (`status = 'active'`).
 *
 * Counted per ORG, not per assistant: the spend is ours and the mailbox limits downstream
 * (MAX_SENDS_PER_ORG_PER_DAY) are already per org, so a per-assistant cap would be trivially
 * sidestepped by hiring a second Lead Generator.
 *
 * Drafts and paused searches do not count — neither spends anything, and a tenant refining ten
 * ideas before starting one is exactly the behaviour we want.
 */
export const MAX_ACTIVE_CAMPAIGNS_PER_ORG = 10;

/**
 * How many lead searches a free trial includes, over the whole trial (owner decision 2026-12-30).
 * Three is one to try, one to adjust the description, one to run it again, and it keeps the paid
 * contact lookups of a workspace that has given no card to about £5. Enforced in
 * src/utils/trial-lead-searches.ts. Paid plans have no such limit.
 */
export const TRIAL_LEAD_SEARCHES = 3;

/**
 * Clamp a caller-supplied guardrail value into (0, ceiling].
 *
 * Returns undefined for anything that is not a usable positive number, which the callers spread as
 * "leave the column at its table default" — the same shape they already used. A zero or negative
 * value is dropped rather than clamped to 1: it is not a small limit, it is a mistake, and a search
 * that finds one lead per run would look broken.
 */
export function clampGuardrail(value: unknown, ceiling: number): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    const n = Math.floor(value);
    if (n < 1) return undefined;
    return Math.min(n, ceiling);
}
