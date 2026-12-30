// netlify/functions/process-discovery-jobs.ts
// Drains the discovery_jobs queue. Mirrors process-content-jobs.ts: FOR UPDATE SKIP
// LOCKED claim, stuck-job reset, exponential backoff. The difference is each tick runs
// only a BOUNDED SLICE of a run and persists progress on discovery_jobs.cursor, so a
// logical run spans many 1-minute ticks and never hits a function timeout.
// Design: docs/lead-generator-discovery-plan.md §2.
//
// Slice model:
//   stage query_gen  → generate search queries once, cache on cursor.flat, resume
//   stage searching  → process a few queries/tick: search → dedupe → store → score
//   stage promoting  → mirror qualified discovered_leads into assistant_records
//   stage enriching  → scrape each hot/warm lead's own site for a contact address
//
// Guardrails (discovery_guardrails) are enforced BEFORE each unit of work; tripping a
// cap ends the run cleanly and promotes whatever qualified so far.

import { Handler } from '@netlify/functions';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { loadAssistantRulesBlock } from '../../src/utils/assistant-rules-prompt';
import {
    discoveryCampaigns, discoveryGuardrails, discoveredLeads, discoveryJobs,
    aiAssistants, assistantRecords,
} from '../../db/schema';
import { generateQueries, QUERY_GEN_MODEL, type DiscoveryStrategy } from '../../src/lib/discovery-query-gen';
import { scoreCandidates, discardReason, type LeadScoringCard, type ScoreCandidate, type ScoringSearchContext } from '../../src/lib/discovery-scoring';
import { resolveSearchArea } from '../../src/lib/discovery-search-area';
import { loadSenderIdentity } from '../../src/utils/sender-identity';
import { search, isSearchConfigured, normaliseDomain, fetchSiteIdentity, SearchNotConfiguredError } from '../../src/lib/discovery-search';
import { cleanCompanyName } from '../../src/lib/company-name';
import { ENRICH_ELIGIBLE_SQL, PAID_ENRICH_ELIGIBLE_SQL, isPaidEnrichEligible } from '../../src/config/lead-contact-state';
import { recordEnrichment, runContactWaterfall, researchAndName, websiteFromDomain, ownSiteDomain, mergeRefoundLead, type ContactWaterfallResult } from '../../src/utils/lead-enrichment';
import type { SenderIdentity } from '../../src/config/sender-identity';
import {
    isEnrichProviderConfigured,
} from '../../src/lib/discovery-enrich-provider';
import { classifyCandidate, resolveCandidateDomain } from '../../src/lib/discovery-domain-filter';
import { logAiUsage } from '../../src/utils/ai-usage';
import { loadRoleModel } from '../../src/utils/assistant-model';
import { enqueueScenarioTrigger } from '../../src/utils/scenario-engine';
import { recordEvent } from '../../src/utils/revenue-ledger';
import { getBlueprintVersion } from '../../src/utils/blueprint-version';
import { getIcpSnapshot } from '../../src/utils/icp-snapshot';
import { campaignExclusionsForSearch } from '../../src/utils/customer-exclusion';
import {
    companiesPhrase, coverageSentence, outcomeSentence, isComplete,
    type RunStopReason,
} from '../../src/config/discovery-run-summary';
import { createNotification } from '../../src/utils/notify';
import { savedSearchLabel } from '../../src/config/signal-sources';
// ⚠️ Shared with the brief-approval planner so the two cannot disagree about what a run can read.
import { RESULTS_PER_QUERY, MAX_PAGES_PER_QUERY, YIELD_TO_PAGINATE } from '../../src/config/plan-reach';
import { readTerritoryPlan, nextSlice, territoriesWorked, type TerritoryPlan } from '../../src/config/territory-plan';
import { expandQueryAcrossTerritories } from '../../src/lib/territory-split';
import {
    DEFAULT_MAX_LEADS_PER_RUN, DEFAULT_MAX_LEADS_PER_MONTH, DEFAULT_MAX_SEARCH_CALLS_PER_RUN,
    DEFAULT_MAX_TOKENS_PER_RUN,
} from '../../src/config/discovery-limits';
import { withLambda } from '@netlify/aws-lambda-compat';
import { hasTaskCapacity, recordCompletedWork } from '../../src/utils/work-metering';
import { claimTrialSearch, trialSearchLimitMessage } from '../../src/utils/trial-lead-searches';
import { recordPlatformIncident } from '../../src/utils/platform-incident';

type Db = ReturnType<typeof getDb>;

const BACKOFF_SECS = [10, 30, 90];
// How long a run waits when its assistant is paused. Long enough that a pause lasting weeks costs
// one cheap query an hour rather than one per drain tick, short enough that resuming an assistant
// gets its search moving again without the user wondering whether it is broken.
const PAUSED_RETRY_SECS = 15 * 60;
// Queries processed per tick — ONE search + one scoring call per slice keeps a tick well
// under Netlify's ~10s function limit (3/tick was hitting 504 Inactivity Timeouts). The
// cursor resumes the next query on the next tick, so total coverage is unchanged.
const QUERIES_PER_SLICE = 1;
// Leads promoted into assistant_records per tick — bounded so promotion can't exceed the
// function timeout even when a run discovered dozens of leads.
const PROMOTE_BATCH = 20;
// Leads whose site is scraped for a contact address per tick. Each one costs up to 4
// sequential HTTPS fetches (2.5s timeout each), so the batch runs CONCURRENTLY and stays
// small — the tick budget is ~10s and 3 searches/tick already caused 504s.
const ENRICH_BATCH = 5;
// Whole-slice budget for reading candidates' home pages for their real name. Rewritten hits and
// new hits whose title names nothing need one (domains the campaign already has are skipped);
// they run concurrently, and the slice already spends ~10s on a search plus a scoring call — so
// this is deliberately smaller than the per-lead enrichment budget.
const IDENTITY_BUDGET_MS = 4000;
// Whole-slice budget for ONE batch of the contact waterfall (docs/lead-search-one-pass-plan.md §2).
// The leads run concurrently and each one's steps run in order inside this deadline — website (its
// own 6s LEAD_BUDGET_MS), Companies House (≤3s), then Hunter (≤5s per call) — so the slice costs the
// slowest lead. Below the 26s synchronous ceiling with room for the writes.
const ENRICH_LEAD_BUDGET_MS = 16000;
// Leads researched per slice once every lead's contact step is done (§5.6): four searches, the team
// pages and one model call each. Two at a time keeps a slice under the same ceiling as the waterfall.
const RESEARCH_BATCH = 2;
const RESEARCH_LEAD_BUDGET_MS = 14000;

/** What the research pass needs that the contact pass does not — the identity and ICP the re-score reads. */
interface ResearchContext {
    sender: SenderIdentity;
    icp: Record<string, unknown>;
    blueprintVersion: string | null;
}

type JobRow = {
    id: number; job_id: string; organisation_id: number; campaign_id: number;
    attempt: number; max_attempts: number;
};

/**
 * Why searching ended. The distinction between "we worked the whole plan" and "we stopped early
 * because a cap tripped" was already computed and then thrown away — `stopped` was collapsed into
 * `done` and never persisted, so a run that read 9 of 15 searches reported identically to one that
 * read all 15. That is what let a 175-lead sample of ~4,500 schools present itself as a finished
 * search. See COVERAGE below.
 */
type StopReason = 'plan_complete' | 'lead_cap' | 'search_cap' | 'cost_cap' | 'token_cap' | 'month_cap';

/**
 * ── COVERAGE ────────────────────────────────────────────────────────────────
 * Evidence about whether this run saw the market or a corner of it. Three cheap numbers, all
 * already flowing through the loop below and all previously discarded:
 *
 *   queriesRun / (queriesRun + queries left)  — did the plan finish?
 *   inserted / resolved                       — the NEWNESS rate. A run whose every result is a
 *                                               domain we had never seen is nowhere near
 *                                               exhausting its market; one returning mostly
 *                                               duplicates is close to saturating it.
 *
 * ⚠️ Lives on the `cursor` jsonb, NOT in new columns. The cursor is already the worker's own bag
 * of run state ({ queries, queryIndex, leadsFound, … }), and adding columns would mean a DDL that
 * has to land on staging AND prod BEFORE the code that names them — every db.select() lists every
 * column, so the deploy would break reads of this table in the window between push and migration.
 * A jsonb key costs nothing and cannot half-apply.
 */
interface Coverage {
    /** Queries actually searched, across every slice of this run. */
    queriesRun: number;
    /** Candidates that survived resolution and the exclusion filters. */
    resolved: number;
    /** Of those, the ones that were NEW domains for this campaign (the rest deduped away). */
    inserted: number;
}

/**
 * One unit of work: a query, and WHICH PAGE of it.
 *
 * ⚠️ `page` is optional so cursors written before pagination existed keep working — an entry
 * without one is page 1. A required field here would strand every in-flight run at the moment of
 * deploy, which is a needless outage for a purely additive feature.
 */
interface PlannedQuery {
    query: string;
    strategy: DiscoveryStrategy;
    page?: number;
}

interface Cursor {
    flat: PlannedQuery[];
    queryIndex: number;
    /** Accumulated across slices; absent on runs that predate this. */
    coverage?: Coverage;
    /** Set once searching is over. Absent while a run is still in progress. */
    stopReason?: StopReason;
    /**
     * Territories this run took on, when it is continuing an area sweep.
     *
     * ⚠️ Marked covered only when SEARCHING FINISHES, never at claim time. A run cut short by a
     * lead cap has not worked the territories it never reached, and recording them would skip
     * them forever — the campaign would report progress it had not made.
     */
    territorySlice?: string[];
}

interface Guardrails {
    maxLeadsPerRun: number; maxLeadsPerMonth: number; maxSearchCallsPerRun: number;
    maxEnrichmentCallsPerRun: number;
    maxTokensPerRun: number; maxCostGbpPerRun: number;
    negativeKeywords: string[]; excludedDomains: string[]; requireHumanApproval: boolean;
}

const DEFAULT_GUARDRAILS: Guardrails = {
    maxLeadsPerRun: DEFAULT_MAX_LEADS_PER_RUN,
    maxLeadsPerMonth: DEFAULT_MAX_LEADS_PER_MONTH,
    maxSearchCallsPerRun: DEFAULT_MAX_SEARCH_CALLS_PER_RUN,
    // Matches db/discovery-enrichment-cap.sql's default. A campaign row predating that migration
    // reads NULL, and Number(null) is 0 — which would silently disable paid enrichment rather
    // than cap it — so loadGuardrails coalesces to this instead.
    //
    // ⚠️ RAISED 25 → 200 for §5 (db/discovery-enrichment-cap-raise.sql). At 25 the cap was the new
    // gate: prod job 23 found 120 leads and made 9 paid lookups, because so little was eligible.
    // With rating out of the rule, a 500-lead run where most are companies needs a few hundred, and
    // 25 would have silently rationed it back to where it started. 200 × £0.008 ≈ £1.60 a run.
    maxEnrichmentCallsPerRun: 200,
    maxTokensPerRun: DEFAULT_MAX_TOKENS_PER_RUN, maxCostGbpPerRun: 2.0,
    negativeKeywords: [], excludedDomains: [], requireHumanApproval: true,
};

// ── Queue drain (public — driven by native cron AND run-discovery-jobs.ts) ─────

export async function drainDiscoveryJobs(): Promise<number> {
    const db = getDb();

    // Reset jobs stuck in 'processing' for >3 minutes (function timed out mid-slice). A slice runs
    // in ~10s and bumps updated_at, so a run making progress is never caught by this — including
    // one being driven in a tight loop by run-discovery-jobs-background.
    await db.execute(
        `UPDATE discovery_jobs SET status = 'queued', next_retry_at = now()
         WHERE status = 'processing' AND updated_at < now() - interval '3 minutes' AND attempt < max_attempts`
    );

    // Claim and select in ONE statement. This used to be a SELECT ... FOR UPDATE SKIP LOCKED
    // followed by a separate UPDATE inside processJob, which left a window where two drainers
    // could return the same row: the row lock is released when the SELECT statement ends, because
    // db.execute does not wrap it in a transaction. That window was tolerable while the only
    // drainer was a ten-minute cron. It is not, now that run-discovery-jobs-background loops the
    // drain for minutes at a time and can overlap a cron tick — and a double-claimed slice means
    // the same search query billed twice and its leads inserted twice.
    const jobs = await db.execute<JobRow>(
        `UPDATE discovery_jobs SET status = 'processing', updated_at = now()
         WHERE id IN (
             SELECT id FROM discovery_jobs
             WHERE status = 'queued'
               AND (next_retry_at IS NULL OR next_retry_at <= now())
             ORDER BY created_at
             LIMIT 5
             FOR UPDATE SKIP LOCKED
         )
         RETURNING id, job_id, organisation_id, campaign_id, attempt, max_attempts`
    );
    if (!jobs.length) return 0;

    await Promise.allSettled(jobs.map((job) => processJob(db, job)));
    return jobs.length;
}

export default withLambda(async () => {
    const processed = await drainDiscoveryJobs();
    return { statusCode: 200, body: processed ? `processed ${processed} discovery jobs` : 'no jobs' };
});

// ── One bounded slice of one job ───────────────────────────────────────────────

async function processJob(db: Db, job: JobRow): Promise<void> {
    // The slice is ALREADY claimed — drainDiscoveryJobs set status='processing' in the same
    // statement that selected this row, so there is no second claim to make here.
    // NOTE: attempt is bumped only on failure (handleFailure), not per slice — a legit run spans
    // many slices and must not exhaust its retry budget just by making progress.
    try {
        // Load the campaign. The scoring prompt's identity comes from the ORG, not from here.
        const [campaign] = await db
            .select({
                id: discoveryCampaigns.id,
                aiAssistantId: discoveryCampaigns.aiAssistantId,
                idea: discoveryCampaigns.idea,
                targetPersona: discoveryCampaigns.targetPersona,
                icpSnapshot: discoveryCampaigns.icpSnapshot,
                approvedBrief: discoveryCampaigns.approvedBrief,
            })
            .from(discoveryCampaigns)
            .where(eq(discoveryCampaigns.id, job.campaign_id))
            .limit(1);
        if (!campaign) {
            await finishJob(db, job.id, 'failed', 'Campaign no longer exists.');
            return;
        }

        // ── A paused assistant must not spend ────────────────────────────────────
        //
        // ⚠️ This worker had NO reference to lifecycleStatus, isActive or archivedAt, so an
        // assistant `system_paused` for exceeding its plan limit still ran paid searches and model
        // calls. Observed 2026-08-23: assistant 21 was paused from 2026-08-19 and ran 8 search
        // calls on 2026-08-23 while its own dashboard read "This assistant is paused because your
        // plan's assistant limit was exceeded". The pause gated the kick-off card and nothing else.
        //
        // The gate itself is not new — lead-enrichment-sweep.ts has carried it all along, with the
        // reasoning spelled out: "Archived or deactivated assistants are not working, and spending
        // their owner's money ... is the definition of waste." Discovery spends more per run than
        // that sweep does. `archivedAt` is checked alongside `isActive` for the same reason it is
        // there: an archived assistant sits in its reinstate window still flagged active.
        //
        // SKIPPED, not failed. A pause is a fixable configuration state, not a verdict about this
        // campaign — failing would kill a run the user can resume in one click, and a failed job is
        // not resumable. Same choice process-sequence-sends.ts makes for a missing postal address.
        const [owner] = await db
            .select({ isActive: aiAssistants.isActive, archivedAt: aiAssistants.archivedAt })
            .from(aiAssistants)
            .where(eq(aiAssistants.id, campaign.aiAssistantId))
            .limit(1);
        if (!owner || owner.isActive !== true || owner.archivedAt !== null) {
            // Backed off rather than left to spin: the job returns to the queue but is not
            // re-claimed on every drain tick while the assistant stays paused.
            await db.update(discoveryJobs)
                .set({
                    status: 'queued',
                    nextRetryAt: new Date(Date.now() + PAUSED_RETRY_SECS * 1000),
                    errorMessage: 'Paused — this assistant is not active, so the search is waiting rather than spending.',
                    updatedAt: new Date(),
                })
                .where(eq(discoveryJobs.id, job.id));
            console.log(`[process-discovery-jobs] job ${job.job_id} deferred: assistant ${campaign.aiAssistantId} is not active`);
            return;
        }
        // WHO the outreach comes from. The scoring pass writes the outreach draft, so this is the
        // identity that ends up in the sign-off of every email approved out of this run — it must be
        // the tenant's business, never the assistant's name and never ours. See
        // src/config/sender-identity.ts for what went out before this was passed.
        const sender = await loadSenderIdentity(db, job.organisation_id, campaign.aiAssistantId);
        const icp = (campaign.icpSnapshot && typeof campaign.icpSnapshot === 'object' ? campaign.icpSnapshot : {}) as Record<string, unknown>;
        // The other half of the attribution key (§7.2). Read ONCE per job rather than per lead:
        // one job is one campaign is one assistant, and a recompile mid-run should not split a
        // single run's events across two versions.
        const blueprintVersion = await getBlueprintVersion(db, campaign.aiAssistantId);
        const loadedGuardrails = await loadGuardrails(db, job.campaign_id);
        // A search a Campaign Assistant order points at also skips the campaign's existing
        // customers and its "also leave out" list — resolved fresh each run, so a deal marked won
        // yesterday is not hunted today (src/utils/customer-exclusion.ts). Hand-built searches are
        // untouched: this returns [] for them.
        // ⚠️ A COPY, never an assignment: with no guardrail row loadGuardrails returns the shared
        // module-level DEFAULT_GUARDRAILS, and mutating it would leak this campaign's customer list
        // into every later run in the same warm function — another tenant's included.
        const campaignExclusions = await campaignExclusionsForSearch(db, job.campaign_id);
        const guardrails: Guardrails = campaignExclusions.length
            ? { ...loadedGuardrails, excludedDomains: [...new Set([...loadedGuardrails.excludedDomains, ...campaignExclusions])] }
            : loadedGuardrails;

        // Current run counters (persisted on the job row).
        const [state] = await db
            .select({
                cursor: discoveryJobs.cursor,
                stage: discoveryJobs.stage,
                leadsFound: discoveryJobs.leadsFound,
                searchCallsMade: discoveryJobs.searchCallsMade,
                tokensUsed: discoveryJobs.tokensUsed,
                costGbp: discoveryJobs.costGbp,
            })
            .from(discoveryJobs)
            .where(eq(discoveryJobs.id, job.id))
            .limit(1);
        let leadsFound = state?.leadsFound ?? 0;
        let searchCallsMade = state?.searchCallsMade ?? 0;
        let tokensUsed = state?.tokensUsed ?? 0;
        let costGbp = Number(state?.costGbp ?? 0);
        const cursor = (state?.cursor && typeof state.cursor === 'object' ? state.cursor : null) as Cursor | null;

        // ── Monthly task allowance (src/utils/work-metering.ts) ───────────────────
        // Asked only as a run STARTS (no cursor yet): a run already under way finishes — stopping
        // halfway would bank half a search and still have spent the paid lookups. Deferred, not
        // failed, for the same reason as the pause above: the search starts by itself on the 1st,
        // when the allowance comes back. The run is charged once, when it publishes its results.
        if ((!cursor || !Array.isArray(cursor.flat)) && !(await hasTaskCapacity(db, job.organisation_id))) {
            const now = new Date();
            const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 30));
            await db.update(discoveryJobs)
                .set({
                    status: 'queued',
                    nextRetryAt: nextMonth,
                    errorMessage: 'Waiting — your monthly task allowance is used up. This search starts by itself on the 1st, when it resets.',
                    updatedAt: new Date(),
                })
                .where(eq(discoveryJobs.id, job.id));
            console.log(`[process-discovery-jobs] job ${job.job_id} deferred to ${nextMonth.toISOString()}: org ${job.organisation_id} is out of tasks`);
            return;
        }

        // ── A free trial's lead searches (src/utils/trial-lead-searches.ts) ───────
        // Asked until the run has made its first web search. NOT "no cursor yet", as above: an approved
        // plan arrives with its cursor already filled in. Held rather than failed, on the pause's timer,
        // so it starts by itself if the workspace chooses a plan.
        if (searchCallsMade === 0 && state?.stage !== 'promoting' && state?.stage !== 'enriching'
            && !(await claimTrialSearch(db, { organisationId: job.organisation_id, assistantId: campaign.aiAssistantId, jobId: job.job_id }))) {
            await db.update(discoveryJobs)
                .set({
                    status: 'queued',
                    nextRetryAt: new Date(Date.now() + PAUSED_RETRY_SECS * 1000),
                    errorMessage: trialSearchLimitMessage(),
                    updatedAt: new Date(),
                })
                .where(eq(discoveryJobs.id, job.id));
            console.log(`[process-discovery-jobs] job ${job.job_id} held: org ${job.organisation_id} has used its trial searches`);
            return;
        }

        // ── STAGE query_gen: generate queries once, cache, resume next tick ──────
        if (!cursor || !Array.isArray(cursor.flat)) {
            // ── Re-queue the leads a BROKEN provider lookup stranded on earlier runs ────────────
            //
            // `paidLookupFailedAt` marks a lead whose paid lookup never got an answer — the
            // account was dry, rate limited, or the response did not parse. Those leads still
            // carry `enrichAttemptedAt` (the free scrape really did run, and the worker's
            // "anything left to enrich?" count needs every row to settle or a run with a dead
            // provider would never reach `remaining === 0` and never complete). So the retry has
            // to come from somewhere else, and this is it.
            //
            // ⚠️ IT LIVES HERE, IN query_gen, FOR A REASON: this branch executes EXACTLY ONCE per
            // job — the very next thing it does is write `cursor.flat`, and every later tick takes
            // one of the stage branches below instead. Clearing the stamp anywhere inside the
            // enriching stage would un-settle rows that the same stage is trying to settle, and
            // `remaining` would never reach zero: the job would loop until the cron gave up.
            // Once per RUN is the correct cadence anyway — if the provider is still down, these
            // are simply re-marked and the run after that tries again.
            //
            // Record first, discovery row second: the second statement deletes the very key the
            // first one selects on.
            //
            // ⚠️ `->> ... IS NOT NULL` rather than the jsonb `?` containment operator, which would
            // read more naturally here. `?` is the placeholder character for several Postgres
            // drivers, and nothing else in this codebase puts one in a raw SQL string — so this
            // would be the first, with no precedent proving it survives the driver. The stamp is
            // always a timestamp string, so the two forms are equivalent, and this one matches the
            // `signals ->> 'paidLookupAt' IS NOT NULL` idiom the cap query already uses.
            await db.execute(
                `UPDATE assistant_records r
                    SET data = COALESCE(r.data, '{}'::jsonb) - 'enrichAttemptedAt',
                        updated_at = now()
                   FROM discovered_leads dl
                  WHERE dl.assistant_record_id = r.id
                    AND dl.campaign_id = ${job.campaign_id}
                    AND dl.contact_email IS NULL
                    AND dl.signals ->> 'paidLookupFailedAt' IS NOT NULL`
            );
            const requeued = await db.execute<{ id: number }>(
                `UPDATE discovered_leads dl
                    SET signals = COALESCE(dl.signals, '{}'::jsonb)
                                    - 'enrichAttemptedAt' - 'paidLookupFailedAt' - 'paidLookupFailedReason',
                        updated_at = now()
                  WHERE dl.campaign_id = ${job.campaign_id}
                    AND dl.contact_email IS NULL
                    AND dl.signals ->> 'paidLookupFailedAt' IS NOT NULL
                  RETURNING dl.id`
            );
            if (requeued.length > 0) {
                console.log(`[discovery] job ${job.job_id} re-queued ${requeued.length} lead(s) whose paid lookup previously failed`);
            }

            // ── Continue an area sweep, if this campaign is running one ──────────────
            //
            // ⚠️ Deterministic, and it makes NO model call. The territories and the query templates
            // were approved by a human; expanding one across the other is substitution, and asking
            // a model to re-derive it would reintroduce the non-determinism the stored plan exists
            // to remove — the same idea has returned 9, 10, 12, 13 and 18 areas on different calls.
            //
            // This is what makes a market larger than one run reachable at all: without it every
            // run re-planned from scratch, so the same few territories were worked repeatedly and
            // the rest never once.
            const tPlan = readTerritoryPlan(campaign.approvedBrief);
            const slice = tPlan ? nextSlice(tPlan, {
                maxSearchCalls: guardrails.maxSearchCallsPerRun,
                maxPagesPerQuery: MAX_PAGES_PER_QUERY,
            }) : [];

            if (tPlan && slice.length > 0) {
                const flat: PlannedQuery[] = [];
                for (const strategy of ['niche_scrape', 'intent_signal', 'footprint'] as const) {
                    const template = tPlan.templates[strategy];
                    if (!template) continue;
                    // Parents included: later runs expand the same county-level templates and need
                    // the same vocabulary the first run had.
                    for (const query of expandQueryAcrossTerritories(template, tPlan.area, slice, tPlan.parents)) {
                        flat.push({ query, strategy });
                    }
                }
                if (flat.length > 0) {
                    await db.update(discoveryJobs)
                        .set({
                            cursor: { flat, queryIndex: 0, territorySlice: slice } satisfies Cursor,
                            stage: 'searching', status: 'queued', updatedAt: new Date(),
                        })
                        .where(eq(discoveryJobs.id, job.id));
                    return;
                }
            }

            const gen = await generateQueries({
                idea: campaign.idea,
                targetPersona: (campaign.targetPersona ?? null) as Record<string, unknown> | null,
                icpSnapshot: icp,
                negativeKeywords: guardrails.negativeKeywords,
                // A brief the user approved steers this REGENERATION (Phase 0). Reaching this
                // branch at all means the cursor was not seeded, i.e. this is a scheduled re-run
                // rather than the approved first run — and re-issuing the approved strings
                // verbatim would return the same domains, which the (campaign_id, domain) dedupe
                // then discards wholesale. So the plan is shown to the model as the shape the user
                // signed off, and fresh queries are written within it.
                approvedQueries: approvedQueriesOf(campaign.approvedBrief),
            });
            tokensUsed += gen.inputTokens + gen.outputTokens;
            await logAiUsage({
                workspaceId: job.organisation_id, assistantId: campaign.aiAssistantId,
                model: QUERY_GEN_MODEL, inputTokens: gen.inputTokens, outputTokens: gen.outputTokens,
                sessionId: `discovery:${job.job_id}:query_gen`, dataCategories: ['business_context'],
            });
            if (gen.flat.length === 0) {
                await finishJob(db, job.id, 'failed', 'Could not generate search queries for this idea.');
                return;
            }
            const newCursor: Cursor = { flat: gen.flat, queryIndex: 0 };
            await db.update(discoveryJobs)
                .set({ cursor: newCursor, stage: 'searching', status: 'queued', tokensUsed, updatedAt: new Date() })
                .where(eq(discoveryJobs.id, job.id));
            return; // resume on the next tick in the searching stage
        }

        // ── STAGE promoting: mirror qualified leads into the Leads tab, a BOUNDED batch
        // per tick (promoting 60+ leads in one slice was itself blowing the function timeout). ──
        if (state?.stage === 'promoting') {
            await promoteBatch(db, job, campaign.aiAssistantId, guardrails, { leadsFound, searchCallsMade, tokensUsed, costGbp });
            return;
        }

        // ── STAGE enriching: find a contact address for each promoted hot/warm lead ──
        if (state?.stage === 'enriching') {
            const ukSearch = resolveSearchArea([campaign.idea, readTerritoryPlan(campaign.approvedBrief)?.area])?.country === 'gb';
            await enrichBatch(db, job, guardrails, { leadsFound, searchCallsMade, tokensUsed, costGbp }, ukSearch, { sender, icp, blueprintVersion });
            return;
        }

        // ── Monthly volume cap (across all this campaign's runs this month) ──────
        const [{ monthTotal } = { monthTotal: 0 }] = await db.execute<{ monthTotal: number }>(
            `SELECT COALESCE(SUM(leads_found), 0)::int AS "monthTotal"
             FROM discovery_jobs
             WHERE campaign_id = ${job.campaign_id} AND created_at >= date_trunc('month', now())`
        );
        if (monthTotal >= guardrails.maxLeadsPerMonth) {
            // Distinct from every per-run cap: the user's own monthly budget is spent, so re-running
            // today changes nothing. Saying "stopped early" without saying THIS would send them to
            // raise a per-run limit that is not what stopped them.
            await db.update(discoveryJobs)
                .set({ cursor: { ...cursor, stopReason: 'month_cap' } satisfies Cursor })
                .where(eq(discoveryJobs.id, job.id));
            await enterPromoting(db, job.id, { leadsFound, searchCallsMade, tokensUsed, costGbp });
            return;
        }

        // ── STAGE searching: process the next slice of queries ──────────────────
        const slice = cursor.flat.slice(cursor.queryIndex, cursor.queryIndex + QUERIES_PER_SLICE);
        // Each qualified lead is mirrored into the Leads tab AS IT'S FOUND (not just in the
        // end-of-run promoting stage), so the tab fills live during a run. The promoting stage
        // below stays as a safety net for any lead whose inline promotion failed.
        const approvalStatus = guardrails.requireHumanApproval ? 'pending_approval' : 'approved';
        // Which cap tripped, not merely that one did. "Stopped early" is not actionable on its
        // own — the user's next move differs entirely depending on whether they hit a lead cap
        // they can raise or a cost cap they cannot.
        let stopReason: StopReason | null = null;

        // Carried forward across slices: one run spans many ticks, and coverage is a fact about
        // the RUN, not the tick.
        const coverage: Coverage = cursor.coverage ?? { queriesRun: 0, resolved: 0, inserted: 0 };

        // Depth earned during this slice, appended to the plan below. Collected rather than written
        // immediately so one database write still covers the whole slice.
        const extraPages: PlannedQuery[] = [];

        // Where the search asked for businesses. Sent to the search provider as its country, and to
        // the scorer with the search's own words — before this, neither knew, so a UK search was
        // answered by US Google and scored on fit alone. Derived per slice from what the user
        // approved (the idea, plus a territory sweep's area); never stored, so it cannot go stale.
        const searchArea = resolveSearchArea([campaign.idea, readTerritoryPlan(campaign.approvedBrief)?.area]);
        const searchContext: ScoringSearchContext = { idea: campaign.idea, area: searchArea };

        for (const { query, strategy, page: plannedPage } of slice) {
            // Enforce per-run caps BEFORE spending anything.
            if (searchCallsMade >= guardrails.maxSearchCallsPerRun) { stopReason = 'search_cap'; break; }
            if (costGbp >= guardrails.maxCostGbpPerRun) { stopReason = 'cost_cap'; break; }
            if (tokensUsed >= guardrails.maxTokensPerRun) { stopReason = 'token_cap'; break; }
            if (leadsFound >= guardrails.maxLeadsPerRun) { stopReason = 'lead_cap'; break; }

            if (!isSearchConfigured()) throw new SearchNotConfiguredError();

            const page = Math.max(1, plannedPage ?? 1);
            const { results, costGbp: callCost } = await search(query, { limit: RESULTS_PER_QUERY, page, country: searchArea?.country, usage: { workspaceId: job.organisation_id, assistantId: campaign.aiAssistantId } });
            searchCallsMade += 1;
            costGbp += callCost;
            coverage.queriesRun += 1;

            // Resolve each hit to the company it is about, then dedupe, then apply guardrails.
            //
            // ⚠️ The resolve step MUST come before the dedupe. It can rewrite blog.foo.co.uk to
            // foo.co.uk, so two hits that look distinct at this point (a company's blog post and
            // its home page) collapse to one domain — dedupe after the rewrite or they survive as
            // duplicates and only collide at the (campaign_id, domain) unique index.
            //
            // resolveCandidateDomain subsumes the old classifyCandidate test: it drops everything
            // that was dropped before, except the two shapes where the company is real and only
            // the PAGE was wrong (its own blog post, a blog./careers. subdomain). Those it keeps,
            // pointing at the root domain. See docs/discovery-candidate-resolution-plan.md.
            const seen = new Set<string>();
            const resolved = results
                .map((r) => ({ ...r, domain: normaliseDomain(r.domain || r.url) }))
                .map((r) => {
                    const res = resolveCandidateDomain({ domain: r.domain, url: r.url, title: r.title });
                    if (!res) {
                        const verdict = classifyCandidate({ domain: r.domain, url: r.url, title: r.title });
                        console.log(`[discovery] job ${job.job_id} dropped ${r.domain} (${verdict.category}): ${verdict.reason}`);
                        return null;
                    }
                    if (res.rewritten) {
                        console.log(`[discovery] job ${job.job_id} resolved ${r.domain} → ${res.domain}: ${res.reason}`);
                    }
                    return { ...r, domain: res.domain, rewrittenFrom: res.rewritten ? r.domain : null };
                })
                .filter((r): r is NonNullable<typeof r> => r !== null)
                .filter((r) => r.domain && !seen.has(r.domain) && (seen.add(r.domain), true))
                .filter((r) => !isExcluded(r.domain!, `${r.title} ${r.snippet}`, guardrails));

            // A rewritten candidate's title and snippet describe the ARTICLE that surfaced it, not
            // the company — and `companyName` is taken straight from the title. An ordinary hit's
            // title is its PAGE's ("All Stationery | Smythson United Kingdom"), so it is cleaned and,
            // if still unsure, looked up the same way (see resolveIdentities). Read the company's
            // own home page for an honest name before scoring. Budgeted across the whole slice and
            // run concurrently: enrichment learned the hard way that four slow-but-not-timing-out
            // fetches compound past the function tick (LEAD_BUDGET_MS in discovery-enrich.ts).
            // On timeout or failure the lead is kept with its domain as the name — never dropped.
            // Domains this campaign already has are thrown away by the insert below, so do not
            // spend the identity budget reading their home pages.
            const known = await knownCampaignDomains(db, job.campaign_id, resolved.map((r) => r.domain!));
            const candidates = await resolveIdentities(resolved, job.job_id, known);
            coverage.resolved += candidates.length;

            if (candidates.length === 0) continue;

            // Insert new domains only (dedupe against prior runs via the unique index).
            const inserted = await db.insert(discoveredLeads)
                .values(candidates.map((c) => ({
                    organisationId: job.organisation_id,
                    campaignId: job.campaign_id,
                    jobId: job.id,
                    companyName: c.title || c.domain!,
                    domain: c.domain,
                    sourceUrl: c.url,
                    discoveredVia: strategy,
                    matchedQuery: query,
                    // rewrittenFrom records that this lead is the ROOT of the page that actually
                    // ranked — the company is right, the URL that found it was its blog post or a
                    // publishing subdomain. Without it, a lead whose sourceUrl is an article looks
                    // like a filter failure rather than a deliberate resolution. jsonb, no migration.
                    signals: c.rewrittenFrom
                        ? { snippet: c.snippet, rewrittenFrom: c.rewrittenFrom }
                        : { snippet: c.snippet },
                    status: 'discovered' as const,
                })))
                // Match the PARTIAL unique index (…) WHERE domain IS NOT NULL — Postgres won't
                // infer a partial index from a bare ON CONFLICT target, so the predicate is required.
                .onConflictDoNothing({ target: [discoveredLeads.campaignId, discoveredLeads.domain], where: sql`${discoveredLeads.domain} IS NOT NULL` })
                .returning({ id: discoveredLeads.id, companyName: discoveredLeads.companyName, domain: discoveredLeads.domain, snippet: sql<string>`(${discoveredLeads.signals} ->> 'snippet')` });

            coverage.inserted += inserted.length;

            // ── Buy another page, but only if this one paid ──────────────────────────
            //
            // The yield of THIS page decides whether the next exists. A query still turning up
            // mostly-new companies has more to give and is the cheapest coverage available; one
            // returning names already on the list is charging full price to re-read them.
            //
            // ⚠️ Appended to the END of cursor.flat, never spliced in after the current entry. The
            // plan is interleaved across the three strategies precisely so a budget cut still
            // samples all of them (see flattenQueries) — inserting depth mid-plan would let one
            // productive niche_scrape query eat the run before footprint was ever tried.
            const yieldRate = candidates.length ? inserted.length / candidates.length : 0;
            if (page < MAX_PAGES_PER_QUERY && yieldRate >= YIELD_TO_PAGINATE) {
                extraPages.push({ query, strategy, page: page + 1 });
            }

            if (inserted.length === 0) continue;

            // Score the newly-discovered candidates (one batched call).
            const toScore: ScoreCandidate[] = inserted.map((r) => ({ companyName: r.companyName, domain: r.domain, snippet: r.snippet }));
            // The assistant's Rules reach its outreach emails (never its scores). Read per scoring call:
            // cheap, never throws (null on failure), and a rule added mid-run applies to the next page.
            const rulesBlock = campaign.aiAssistantId
                ? await loadAssistantRulesBlock(db, { assistantId: campaign.aiAssistantId, organisationId: job.organisation_id })
                : null;
            // The Lead Generator role's model (Admin ▸ Assistants ▸ Model & rules): this call writes the
            // outreach emails. Cached for a minute; null = SCORING_MODEL. Measured 2026-10-25 on a
            // ten-company page: Opus 5.5 at low thinking 22–23s, Haiku 4.5 24–25s.
            const scored = await scoreCandidates(toScore, icp, sender, rulesBlock, searchContext, await loadRoleModel(db, 'lead_qualifier'));
            tokensUsed += scored.inputTokens + (scored.cacheReadTokens ?? 0) + (scored.cacheWriteTokens ?? 0) + scored.outputTokens;
            await logAiUsage({
                workspaceId: job.organisation_id, assistantId: campaign.aiAssistantId,
                model: scored.model, inputTokens: scored.inputTokens, outputTokens: scored.outputTokens,
                cacheReadTokens: scored.cacheReadTokens ?? 0, cacheWriteTokens: scored.cacheWriteTokens ?? 0,
                sessionId: `discovery:${job.job_id}:scoring`, dataCategories: ['business_context'],
            });

            for (let i = 0; i < inserted.length; i++) {
                const card = scored.cards[i];
                // ⚠️ NULL, not 'cold', for a lead the scorer never judged. `discovered_leads.rating`
                // is nullable and unrated is an existing, supported state (see the rating chips) —
                // whereas 'cold' is a VERDICT, and writing one nobody made is the whole defect this
                // section closes. The card carries `scoringFailed` so every surface can tell.
                const unscored = card.scoringFailed === true;

                // ⚠️ Not a lead: a blog post, directory, publisher or supplier, or a business outside
                // the search's area. Kept at 'discarded' with its card — so the (campaign, domain)
                // index stops the same search re-finding it, and the verdict stays auditable — but
                // never mirrored into the Leads tab and never counted against the lead cap. These
                // used to arrive as cold leads, which is how a customer came to report "blog posts"
                // and "US leads on a UK search".
                const discard = discardReason(card);
                if (discard) {
                    await db.update(discoveredLeads)
                        .set({ score: card.score, rating: card.rating, scoringCard: card, status: 'discarded', updatedAt: new Date() })
                        .where(eq(discoveredLeads.id, inserted[i].id));
                    console.log(`[discovery] job ${job.job_id} discarded ${inserted[i].domain}: ${discard}`);
                    continue;
                }

                await db.update(discoveredLeads)
                    .set({
                        score: unscored ? null : card.score,
                        rating: unscored ? null : card.rating,
                        scoringCard: card, status: 'qualified', updatedAt: new Date(),
                    })
                    .where(eq(discoveredLeads.id, inserted[i].id));
                // Mirror into the Leads tab immediately (item 4). promoteOne flips the row to
                // 'promoted' + links the assistant_record, so the promoting stage skips it later.
                const recordId = await promoteOne(db, job.organisation_id, campaign.aiAssistantId, {
                    id: inserted[i].id, companyName: inserted[i].companyName, rating: card.rating, scoringCard: card,
                    domain: inserted[i].domain,
                }, approvalStatus);

                // Revenue ledger (Phase 0). Emitted AFTER promoteOne so both events carry the
                // assistant_record link. `icp` is the campaign's activation-time snapshot, which is
                // exactly the attribution key the Strategy Agent needs — it says which ICP was live
                // when this lead was found, not which one is live when the aggregate runs.
                // recordEvent never throws, so no try/catch here by design.
                const ledgerBase = {
                    organisationId: job.organisation_id,
                    aiAssistantId: campaign.aiAssistantId,
                    discoveredLeadId: inserted[i].id,
                    assistantRecordId: recordId,
                    actor: 'agent' as const,
                    icpSnapshot: icp,
                    blueprintVersion,
                };
                await recordEvent(db, 'lead_discovered', {
                    ...ledgerBase,
                    payload: { domain: inserted[i].domain, matchedQuery: query, discoveredVia: strategy },
                });
                await recordEvent(db, 'lead_scored', {
                    ...ledgerBase,
                    payload: { score: card.score, rating: card.rating },
                });
                leadsFound += 1;
            }
        }

        const nextIndex = cursor.queryIndex + slice.length;
        // The plan can GROW mid-run: a productive query earns its next page. So "have we reached
        // the end" is asked of the grown list, not the one we started the slice with.
        const flat = extraPages.length ? [...cursor.flat, ...extraPages] : cursor.flat;
        const planExhausted = nextIndex >= flat.length;
        const done = stopReason !== null || planExhausted;

        // ⚠️ Reaching the end of the plan is 'plan_complete' — a run that worked every query it was
        // given. That is NOT the same as "there was nothing more to find", which is what the
        // newness rate in `coverage` speaks to. Keep the two separate: one is about our plan, the
        // other is about the market.
        const finalStopReason: StopReason | null = stopReason ?? (planExhausted ? 'plan_complete' : null);

        if (done) {
            // ── Bank the territories this run actually worked ────────────────────────
            //
            // ⚠️ NOT gated on plan_complete, though that was the first instinct. A district sweep
            // plans ~99 queries per run and a 200-lead cap stops it around the 44th, so
            // plan_complete would never fire — nothing would ever be banked and the sweep would
            // re-work its first territories forever while the rest were never reached.
            //
            // territoriesWorked() answers the narrower, honest question instead: which territories
            // had every one of their base queries executed. Ground the cursor never reached is
            // still not retired.
            if (Array.isArray(cursor.territorySlice) && cursor.territorySlice.length) {
                const worked = territoriesWorked(flat, nextIndex, cursor.territorySlice);
                if (worked.length) await markTerritoriesCovered(db, job.campaign_id, worked);
            }

            // Searching finished — hand off to the resumable promoting stage. The cursor is written
            // HERE rather than inside enterPromoting: that helper is shared with the monthly-cap
            // path above, which stops for a different reason and must not be relabelled.
            await db.update(discoveryJobs)
                .set({ cursor: { ...cursor, flat, coverage, stopReason: finalStopReason ?? 'plan_complete' } satisfies Cursor })
                .where(eq(discoveryJobs.id, job.id));
            await enterPromoting(db, job.id, { leadsFound, searchCallsMade, tokensUsed, costGbp });
        } else {
            // Persist progress and resume next tick.
            //
            // ⚠️ Spread `cursor`, never rebuild it from its two known keys. This object used to be
            // written as `{ flat, queryIndex }`, which silently dropped anything else on it — so a
            // coverage tally accumulated over five slices would be erased by the sixth.
            await db.update(discoveryJobs)
                .set({
                    cursor: { ...cursor, flat, queryIndex: nextIndex, coverage } satisfies Cursor,
                    status: 'queued', stage: 'searching', errorMessage: null,
                    leadsFound, searchCallsMade, tokensUsed, costGbp: String(costGbp), updatedAt: new Date(),
                })
                .where(eq(discoveryJobs.id, job.id));
        }
    } catch (err) {
        await handleFailure(db, job, err);
    }
}

// ── Promotion: mirror qualified discovered_leads into assistant_records ─────────
// Bounded + resumable: each tick promotes at most PROMOTE_BATCH leads, then either stays
// in the promoting stage (more remain) or marks the job completed. This keeps promotion
// within the function timeout even for runs that discovered many leads.

type Counters = { leadsFound: number; searchCallsMade: number; tokensUsed: number; costGbp: number };

function counterCols(c: Counters) {
    return { leadsFound: c.leadsFound, searchCallsMade: c.searchCallsMade, tokensUsed: c.tokensUsed, costGbp: String(c.costGbp) };
}

/** Flip a finished searching run into the promoting stage; the next tick promotes. */
async function enterPromoting(db: Db, jobId: number, counters: Counters): Promise<void> {
    await db.update(discoveryJobs)
        .set({ status: 'queued', stage: 'promoting', errorMessage: null, ...counterCols(counters), updatedAt: new Date() })
        .where(eq(discoveryJobs.id, jobId));
}

async function promoteBatch(db: Db, job: JobRow, assistantId: number, guardrails: Guardrails, counters: Counters): Promise<void> {
    const batch = await db
        .select({ id: discoveredLeads.id, companyName: discoveredLeads.companyName, rating: discoveredLeads.rating, scoringCard: discoveredLeads.scoringCard, domain: discoveredLeads.domain })
        .from(discoveredLeads)
        .where(and(
            eq(discoveredLeads.campaignId, job.campaign_id),
            eq(discoveredLeads.status, 'qualified'),
            isNull(discoveredLeads.assistantRecordId),
        ))
        .limit(PROMOTE_BATCH);

    const approvalStatus = guardrails.requireHumanApproval ? 'pending_approval' : 'approved';
    for (const lead of batch) {
        // The same gate as the inline path. A row left at 'qualified' by an earlier run (or by a
        // deploy that predates the gate) must not reach the Leads tab through the safety net.
        const card = lead.scoringCard as LeadScoringCard | null;
        const discard = card ? discardReason(card) : null;
        if (discard) {
            await db.update(discoveredLeads)
                .set({ status: 'discarded', updatedAt: new Date() })
                .where(eq(discoveredLeads.id, lead.id));
            console.log(`[discovery] job ${job.job_id} discarded lead ${lead.id} at promotion: ${discard}`);
            continue;
        }
        await promoteOne(db, job.organisation_id, assistantId, lead, approvalStatus);
    }

    // Anything left to promote? If so, stay in the promoting stage; else move on to
    // enriching (leads are already visible in the Leads tab by now — enrichment only
    // backfills the contact address, so it deliberately runs last).
    const [{ remaining } = { remaining: 0 }] = await db.execute<{ remaining: number }>(
        `SELECT count(*)::int AS remaining FROM discovered_leads
         WHERE campaign_id = ${job.campaign_id} AND status = 'qualified' AND assistant_record_id IS NULL`
    );
    await db.update(discoveryJobs)
        .set({
            status: 'queued', stage: remaining > 0 ? 'promoting' : 'enriching', errorMessage: null,
            ...counterCols(counters), updatedAt: new Date(),
        })
        .where(eq(discoveryJobs.id, job.id));
}

// ── Enrichment: scrape each promoted lead's own site for a contact address ──────
// Discovery surfaces companies, not people, so a promoted lead has no email and
// `send_outreach` bails with reason 'no_recipient'. This backfills the address the
// company already publishes. EXTRACTION ONLY — never inferred, never LLM-generated;
// see src/lib/discovery-enrich.ts for why that rule is absolute.
//
// Runs after promoting so the Leads tab still fills live during the run. Leads that
// yield nothing are stamped attempted so they're never re-scraped by a later tick.

async function enrichBatch(db: Db, job: JobRow, guardrails: Guardrails, counters: Counters, ukSearch: boolean, research: ResearchContext): Promise<void> {
    // WHICH leads are worth a fetch is defined once, in src/config/lead-contact-state.ts, because
    // the Searches tab's "never checked" count and the Leads tab's Contact chip both assert what
    // this query does. Hot/warm, plus any lead the scorer called a `target_business` whatever its
    // rating — a cold rating is a fit judgement made off a search snippet, and it is not a reason
    // to refuse to learn how to contact a real company.
    // ai_assistant_id is joined in (rather than fetched separately) purely so the ledger event can
    // be attributed to the assistant — this stage has the job, not the campaign row.
    // `website` / `website_removed`: what the user did to the lead's Website in Edit lead (see
    // siteToRead below). LEFT JOIN — the WHERE clause is unchanged, so the run's "anything left?"
    // count still matches exactly the rows this batch can visit.
    const batch = await db.execute<{ id: number; domain: string | null; company_name: string; assistant_record_id: number | null; ai_assistant_id: number; prospect_type: string | null; website: string | null; website_removed: boolean }>(
        `SELECT dl.id, dl.domain, dl.company_name, dl.assistant_record_id, dc.ai_assistant_id,
                dl.scoring_card ->> 'prospectType' AS prospect_type,
                ar.data ->> 'website' AS website,
                (ar.data ->> 'websiteCleared') IS NOT NULL AND COALESCE(ar.data ->> 'website', '') = '' AS website_removed
           FROM discovered_leads dl
           JOIN discovery_campaigns dc ON dc.id = dl.campaign_id
           LEFT JOIN assistant_records ar ON ar.id = dl.assistant_record_id
         WHERE dl.campaign_id = ${job.campaign_id}
           AND dl.status = 'promoted'
           AND dl.domain IS NOT NULL
           AND dl.contact_email IS NULL
           AND ${ENRICH_ELIGIBLE_SQL}
           AND dl.signals ->> 'enrichAttemptedAt' IS NULL
         LIMIT ${ENRICH_BATCH}`
    );

    // Attribution (§7.2), resolved BEFORE the parallel map: every row here shares one campaign and
    // therefore one assistant, so this is a single lookup. Doing it inside the map would issue one
    // query per lead — a memo cache does not help, since concurrent callers all miss together.
    const blueprintVersion = await getBlueprintVersion(db, batch[0]?.ai_assistant_id);
    // Same one-lookup reasoning: the batch is filtered to `job.campaign_id`, so every row resolves
    // to the same campaign snapshot. Going via a lead rather than the campaign id keeps this on the
    // one resolver, so the "campaign first, onboarding second" rule lives in a single place.
    const icpSnapshot = await getIcpSnapshot(db, {
        discoveredLeadId: batch[0]?.id ?? null,
        aiAssistantId: batch[0]?.ai_assistant_id ?? null,
    });

    // ── The contact waterfall (docs/lead-search-one-pass-plan.md §2): website fully → Companies
    // House → Hunter Email Finder → Hunter Domain Search, LAST. One order, shared with the per-lead
    // buttons through runContactWaterfall (src/utils/lead-enrichment.ts).
    //
    // ⚠️ TWO GATES, and the paid one is narrow. The free steps read anything that might be a
    // company, including leads with no prospect type. Buying costs money, and `paidLookupAt` is
    // stamped on a MISS too, so it counts money SPENT rather than addresses found — only a confirmed
    // `target_business` may buy (PAID_ENRICH_ELIGIBLE_SQL in src/config/lead-contact-state.ts).
    //
    // ⚠️ The per-run cap is ALLOCATED BEFORE the concurrent map: decrementing a shared counter inside
    // parallel callbacks would let a batch overrun the cap by however many run at once.
    const paidEligible = batch.filter((l) => !l.website_removed && isPaidEnrichEligible({ prospectType: l.prospect_type }));
    let allowed = 0;
    if (paidEligible.length > 0 && isEnrichProviderConfigured()) {
        const [{ spent } = { spent: 0 }] = await db.execute<{ spent: number }>(
            `SELECT count(*)::int AS spent FROM discovered_leads
             WHERE job_id = ${job.id} AND signals ->> 'paidLookupAt' IS NOT NULL`
        );
        allowed = Math.max(0, Math.min(paidEligible.length, guardrails.maxEnrichmentCallsPerRun - spent));
        if (allowed < paidEligible.length) {
            console.log(`[discovery] job ${job.job_id} paid-enrichment cap reached (${spent}/${guardrails.maxEnrichmentCallsPerRun}) — ${paidEligible.length - allowed} lead(s) left to the free steps`);
        }
    }
    const mayBuy = new Set(paidEligible.slice(0, allowed).map((l) => l.id));
    const deadline = Date.now() + ENRICH_LEAD_BUDGET_MS;

    // Concurrent: each lead's waterfall is sequential inside, bounded by `deadline`, so the slice
    // costs the slowest lead, not the sum.
    const results = await Promise.all(batch.map(async (lead) => ({
        lead,
        // A lead whose Website the user removed is stamped as looked-at and NOT read: that site
        // was rejected, and its number or email must not fill the lead's empty boxes.
        r: lead.website_removed ? NOTHING_READ : await runContactWaterfall({
            domain: siteToRead(lead.website, lead.domain as string),
            companyName: lead.company_name,
            ukSearch,
            allowPaid: mayBuy.has(lead.id),
            deadline,
            usage: { workspaceId: job.organisation_id, assistantId: lead.ai_assistant_id },
        }),
    })));

    // ── Say it out loud when the provider is the thing that failed ──────────────────────────
    //
    // ⚠️ A run that buys nothing because the account is dry looks EXACTLY like a run whose
    // companies publish nothing — until someone counts. `error` means the provider never answered
    // us — out of credits, rate limited, timed out — so nothing was spent and nothing was learned.
    // Charging it and stamping it as a purchase is precisely how the 2026-08-27 outage disguised
    // itself as 172 schools with no published address. See src/lib/discovery-enrich-provider.ts.
    const failed = results.filter((x) => x.r.paidFailedReason);
    if (failed.length > 0) {
        const reasons = [...new Set(failed.map((x) => x.r.paidFailedReason))].join(', ');
        console.warn(
            `[discovery] job ${job.job_id} paid enrichment FAILED for ${failed.length}/${allowed} lookup(s) — ${reasons}. ` +
            `Nothing was charged and these leads are NOT settled; the next run on campaign ${job.campaign_id} will retry them.`,
        );
    }
    for (const x of results) counters.costGbp += x.r.costGbp;

    await Promise.all(results.map(({ lead, r }) => recordEnrichment(
        db, lead.id, lead.assistant_record_id, r.found,
        { organisationId: job.organisation_id, aiAssistantId: lead.ai_assistant_id, blueprintVersion, icpSnapshot },
        r.paidAttempted,
        r.paidFailedReason,
        r.named,
    )));

    const [{ remaining } = { remaining: 0 }] = await db.execute<{ remaining: number }>(
        // Aliased `dl` because ENRICH_ELIGIBLE_SQL is written against that alias — it is the same
        // predicate the batch query above selects on, and the two disagreeing would loop the job
        // forever or end it early.
        `SELECT count(*)::int AS remaining FROM discovered_leads dl
         WHERE dl.campaign_id = ${job.campaign_id} AND dl.status = 'promoted' AND dl.domain IS NOT NULL
           AND dl.contact_email IS NULL AND ${ENRICH_ELIGIBLE_SQL}
           AND dl.signals ->> 'enrichAttemptedAt' IS NULL`
    );
    // Contacts first, for every lead; THEN research (§5.6). Research is the slower, model-backed
    // half, and a run that ran out of time should have every lead reachable before any is re-read.
    const researchLeft = remaining === 0
        ? await researchBatch(db, job, guardrails, counters, research)
        : 1;
    const done = remaining === 0 && researchLeft === 0;
    await db.update(discoveryJobs)
        .set({
            status: done ? 'completed' : 'queued', stage: 'enriching', errorMessage: null,
            ...counterCols(counters), updatedAt: new Date(),
        })
        .where(eq(discoveryJobs.id, job.id));

    if (done) await publishSignals(db, job);
}

/**
 * The research pass (docs/lead-search-one-pass-plan.md §5.6): for each lead worth it, the four
 * signal searches, the team pages and the re-score the "Research this lead" button runs — inside
 * the search, so the lead arrives rated on evidence and addressed to a named person.
 *
 * Who is worth it: hot or warm, or a company the scorer called a `target_business` — the same
 * companies a paid lookup is allowed for. A cold, unclassified lead is a targeting problem that a
 * model call will not fix. Erased leads are never researched: it would re-collect the person.
 *
 * Returns how many such leads are still waiting, so the caller can tell a finished run from a
 * paused one. `researchedAt` is stamped on every attempt, success or not, so no lead is paid for twice.
 */
async function researchBatch(db: Db, job: JobRow, guardrails: Guardrails, counters: Counters, ctx: ResearchContext): Promise<number> {
    const ELIGIBLE = `dl.campaign_id = ${job.campaign_id}
           AND dl.status = 'promoted'
           AND dl.domain IS NOT NULL
           AND dl.assistant_record_id IS NOT NULL
           AND dl.signals ->> 'enrichAttemptedAt' IS NOT NULL
           AND dl.signals ->> 'researchedAt' IS NULL
           AND (dl.rating IN ('hot', 'warm') OR ${PAID_ENRICH_ELIGIBLE_SQL})
           AND COALESCE(ar.data ->> 'erasedAt', '') = ''`;
    const batch = await db.execute<{ id: number; domain: string; assistant_record_id: number; ai_assistant_id: number; prospect_type: string | null; paid: boolean; website: string | null; website_removed: boolean }>(
        `SELECT dl.id, dl.domain, dl.assistant_record_id, dc.ai_assistant_id,
                dl.scoring_card ->> 'prospectType' AS prospect_type,
                (dl.signals ->> 'paidLookupAt') IS NOT NULL AS paid,
                ar.data ->> 'website' AS website,
                (ar.data ->> 'websiteCleared') IS NOT NULL AND COALESCE(ar.data ->> 'website', '') = '' AS website_removed
           FROM discovered_leads dl
           JOIN discovery_campaigns dc ON dc.id = dl.campaign_id
           JOIN assistant_records ar ON ar.id = dl.assistant_record_id
          WHERE ${ELIGIBLE}
          LIMIT ${RESEARCH_BATCH}`
    );
    if (batch.length === 0) return 0;

    // A run's spend guardrails hold here too: past either cap, the rest of the leads are left as
    // they are (stamped, so the run can finish) rather than researched over budget.
    const overBudget = counters.costGbp >= guardrails.maxCostGbpPerRun || counters.searchCallsMade >= guardrails.maxSearchCallsPerRun;
    const [{ spent } = { spent: 0 }] = await db.execute<{ spent: number }>(
        `SELECT count(*)::int AS spent FROM discovered_leads
         WHERE job_id = ${job.id} AND signals ->> 'paidLookupAt' IS NOT NULL`
    );
    let paidSlots = Math.max(0, guardrails.maxEnrichmentCallsPerRun - spent);
    const deadline = Date.now() + RESEARCH_LEAD_BUDGET_MS;

    await Promise.all(batch.map(async (lead) => {
        let paidAnswered = false;
        // A removed Website is not read (see enrichBatch); the lead is still stamped below.
        if (!overBudget && !lead.website_removed) {
            // A lead already bought for holds its cap slot; a new one takes a slot only if one is left.
            const mayBuy = isPaidEnrichEligible({ prospectType: lead.prospect_type }) && (lead.paid || paidSlots-- > 0);
            try {
                const r = await researchAndName(db, {
                    assistantRecordId: lead.assistant_record_id,
                    discoveredLeadId: lead.id,
                    domain: siteToRead(lead.website, lead.domain),
                    sender: ctx.sender,
                    icp: ctx.icp,
                    ledger: { organisationId: job.organisation_id, aiAssistantId: lead.ai_assistant_id, blueprintVersion: ctx.blueprintVersion },
                    allowPaid: mayBuy,
                    deadline,
                });
                counters.costGbp += r.costGbp;
                counters.searchCallsMade += r.deep.searchCallsMade;
                paidAnswered = r.paidAttempted && !lead.paid;
            } catch (err) {
                // One lead's failure must not fail the run; it is stamped below and not retried.
                console.warn(`[discovery] job ${job.job_id} research failed for lead ${lead.id}:`, err instanceof Error ? err.message : err);
            }
        }
        const stamp: Record<string, string> = { researchedAt: new Date().toISOString() };
        if (paidAnswered) stamp.paidLookupAt = stamp.researchedAt;
        await db.update(discoveredLeads)
            .set({ signals: sql`COALESCE(${discoveredLeads.signals}, '{}'::jsonb) || ${JSON.stringify(stamp)}::jsonb`, updatedAt: new Date() })
            .where(eq(discoveredLeads.id, lead.id));
    }));

    const [{ left } = { left: 0 }] = await db.execute<{ left: number }>(
        `SELECT count(*)::int AS left FROM discovered_leads dl
           JOIN assistant_records ar ON ar.id = dl.assistant_record_id
          WHERE ${ELIGIBLE}`
    );
    return left;
}

/**
 * Publish a finished run's results to the Signal Inbox: stamp the job and raise ONE notification.
 *
 * Idempotency is the whole point of `signals_published_at`. A discovery run is cursor-resumable
 * across ticks and is retried on failure, so "the run finished" can be observed more than once for
 * a single logical run. The conditional UPDATE below claims the right to notify — only the update
 * that actually flips NULL → now() returns a row, so exactly one caller notifies even if two ticks
 * race. Notifying per lead instead of per run would mean 50 notifications for one action, which is
 * how a notification centre becomes something users mute.
 *
 * Best-effort by contract: a failure here must not fail the run, which has already completed
 * successfully and whose leads are already in the inbox.
 */
async function publishSignals(db: Db, job: JobRow): Promise<void> {
    try {
        const claimed = await db.update(discoveryJobs)
            .set({ signalsPublishedAt: new Date() })
            .where(and(eq(discoveryJobs.id, job.id), isNull(discoveryJobs.signalsPublishedAt)))
            .returning({ id: discoveryJobs.id, leadsFound: discoveryJobs.leadsFound, cursor: discoveryJobs.cursor });
        if (claimed.length === 0) return; // already published by an earlier tick
        // One task per finished search run — counted here because this claim happens exactly once
        // per logical run, however many slices and retries it took (never throws).
        // A failed lookup must not lose the charge or stop the signals below: it is then just unattributed.
        const owner = (await db.select({ assistantId: discoveryCampaigns.aiAssistantId }).from(discoveryCampaigns)
            .where(eq(discoveryCampaigns.id, job.campaign_id)).limit(1).catch(() => []))[0];
        await recordCompletedWork(db, job.organisation_id, 'lead_search', { ref: job.job_id, assistantId: owner?.assistantId ?? null });

        const found = claimed[0].leadsFound ?? 0;
        // ⚠️ A ZERO-LEAD RUN USED TO NOTIFY NOBODY — `if (found === 0) return`. The user started a
        // search and waited; silence reads as "still running" or "broken", and it is the single
        // cheapest support message this product can generate. A search that found nothing is a
        // RESULT, and the coverage sentence below is what makes it an actionable one.

        const [campaign] = await db
            .select({
                name: discoveryCampaigns.name,
                idea: discoveryCampaigns.idea,
                aiAssistantId: discoveryCampaigns.aiAssistantId,
                createdBy: discoveryCampaigns.createdBy,
            })
            .from(discoveryCampaigns)
            .where(eq(discoveryCampaigns.id, job.campaign_id))
            .limit(1);
        if (!campaign?.createdBy) return; // no one to notify

        const [assistant] = await db.select({ name: aiAssistants.name })
            .from(aiAssistants).where(eq(aiAssistants.id, campaign.aiAssistantId)).limit(1);

        // ── The evidence this run already collected, finally said out loud ──────────────────────
        //
        // Both were computed slice by slice, persisted on `cursor`, and read by NOTHING. The
        // stopReason exists because "a 175-lead sample of ~4,500 schools presented itself as a
        // finished search"; the coverage answers "did it see my market?". Neither reached the one
        // place a user actually looks.
        //
        // ⚠️ `remaining` is derived here rather than stored: the cursor already knows the plan
        // (`flat`) and how far it got (`queryIndex`), and a second persisted copy is a number that
        // can disagree with the plan it describes.
        const cursor = (claimed[0].cursor ?? {}) as Partial<Cursor>;
        const planned = Array.isArray(cursor.flat) ? cursor.flat.length : 0;
        const coverage = cursor.coverage
            ? { ...cursor.coverage, remaining: Math.max(0, planned - (cursor.queryIndex ?? 0)) }
            : null;
        const stopReason = (cursor.stopReason ?? null) as RunStopReason | null;
        // Quoted back to the user in the cap sentences — "your limit of 50 leads" is actionable
        // where "a limit" is not.
        const caps = await loadGuardrails(db, job.campaign_id);
        // What the one-pass search found to write TO (docs/lead-search-one-pass-plan.md §3), told in
        // the same notification so nobody has to open every lead to learn it. Appended to the
        // existing `outcome` sentence rather than a new merge variable: a stored template override
        // that never heard of a new variable would print it blank.
        const [reach] = await db.execute<{ named: number; emails: number }>(
            `SELECT count(*) FILTER (WHERE COALESCE(contact_name, '') <> '')::int AS named,
                    count(*) FILTER (WHERE contact_email IS NOT NULL)::int AS emails
               FROM discovered_leads WHERE job_id = ${job.id} AND status = 'promoted'`
        );
        const reachLine = found > 0 && reach
            ? ` ${reach.named} with a named contact, ${reach.emails} with an email address.`
            : '';

        await createNotification(db, 'search_signals_published', {
            userId: campaign.createdBy,
            context: {
                assistant: { name: assistant?.name ?? 'Your assistant' },
                search: {
                    name: savedSearchLabel(campaign.name, campaign.idea),
                    // Pluralisation lives at the call site by convention — the merge engine has no
                    // plural rules (see notification-templates-catalog.ts).
                    companies: companiesPhrase(found),
                    // "finished" vs "stopped early" — the word the whole message turns on.
                    ending: isComplete(stopReason) ? 'finished running' : 'stopped early',
                    coverage: coverageSentence(coverage),
                    outcome: outcomeSentence(stopReason, found, caps) + reachLine,
                },
            },
            metadata: { assistantId: campaign.aiAssistantId, campaignId: job.campaign_id, jobId: job.id },
        });
    } catch (err) {
        console.error('[process-discovery-jobs] publishSignals failed (non-fatal):', err);
    }
}

// `recordEnrichment` used to live here — it is now src/utils/lead-enrichment.ts, imported above.
// It moved when "Send back for enrichment" gained the ability to enrich a single lead outside any
// job: copying the persistence would have made a second writer of `enrichAttemptedAt`,
// `contactEmail`, `emailKind`, `emailSource` and `socialHandles` across two tables that must
// agree. One writer, per the notify.ts rule. The behaviour is unchanged — the function moved
// whole, gaining only a nullable `leadId` for leads that have no discovery row at all.

/** Upsert one qualified lead into assistant_records on (org, assistant, 'lead', title). */
/** Returns the assistant_records id the lead was mirrored onto — the ledger links its events to it. */
async function promoteOne(
    db: Db, organisationId: number, assistantId: number,
    lead: { id: number; companyName: string; rating: string | null; scoringCard: unknown; domain?: string | null },
    approvalStatus: string,
): Promise<number> {
    // The Website field is filled the moment the lead is filed, from the domain the search found
    // it on — before the contact search has run, and whether or not that search finds anything.
    // A website already on the card (it never is today) is left alone.
    const cardObj = (lead.scoringCard && typeof lead.scoringCard === 'object') ? lead.scoringCard as Record<string, unknown> : {};
    const site = websiteFromDomain(lead.domain);
    // `domain` rides along too: the scoring card never carried one, yet the panel, erasure, the
    // hand-off and the site watch all read `data.domain`, and the same-company check below needs it.
    const withDomain = lead.domain && !cardObj.domain ? { ...cardObj, domain: lead.domain } : cardObj;
    const data = (site && !withDomain.website) ? { ...withDomain, website: site } : withDomain;

    const [existing] = await db
        .select({ id: assistantRecords.id, data: assistantRecords.data })
        .from(assistantRecords)
        .where(and(
            eq(assistantRecords.organisationId, organisationId),
            eq(assistantRecords.aiAssistantId, assistantId),
            eq(assistantRecords.recordType, 'lead'),
            eq(assistantRecords.title, lead.companyName),
        ))
        .limit(1);

    let recordId: number;
    if (existing) {
        // ⚠️ MERGED, not replaced — when it is the SAME company. A later search finding a company
        // already on the list used to overwrite the lead's whole `data` with the new scoring card,
        // losing everything a person had entered or the product had learned since: the contact
        // name and email typed in Edit lead, Phone and Website (including one the user removed),
        // notes, research, outreach state, even an erasure marker. The new card now refreshes the
        // scoring fields (score, rating, reasons, next step, do-not-contact), and Website is filled
        // only under the same rule as a search (empty, not removed).
        //
        // ⚠️ The lead is matched by NAME, and two companies can share one ("Acme" on acme.com and
        // on acme.co.uk). When the lead already belongs to a different site, the old behaviour —
        // replace — stays: merging would pin the first company's Website, contacts and draft onto
        // the second, and its contact search would then read the wrong site.
        const old = (existing.data && typeof existing.data === 'object') ? existing.data as Record<string, unknown> : {};
        // A lead filed before `domain` was stored has only its discovery row to say which site it was
        // found on — read it (any earlier row for this record, not the one being promoted now).
        let oldSite = (typeof old.domain === 'string' && old.domain.trim().toLowerCase().replace(/^www\./, ''))
            || ownSiteDomain(typeof old.website === 'string' ? old.website : null);
        if (!oldSite) {
            const [prior] = await db.select({ domain: discoveredLeads.domain }).from(discoveredLeads)
                .where(and(
                    eq(discoveredLeads.organisationId, organisationId),
                    eq(discoveredLeads.assistantRecordId, existing.id),
                    sql`${discoveredLeads.id} <> ${lead.id}`,
                    sql`${discoveredLeads.domain} IS NOT NULL`,
                ))
                // The newest earlier row: the one the lead's data describes now.
                .orderBy(sql`${discoveredLeads.id} DESC`)
                .limit(1);
            oldSite = prior?.domain ? prior.domain.toLowerCase().replace(/^www\./, '') : null;
        }
        const newSite = lead.domain ? lead.domain.toLowerCase().replace(/^www\./, '') : null;
        const sameCompany = !oldSite || !newSite || oldSite === newSite;
        // The merge itself is a plain function so it can be tested across two searches
        // (tests/lead-phone-website.test.ts): mergeRefoundLead in src/utils/lead-enrichment.ts.
        //
        // ⚠️ Written ONLY IF the lead is still as it was read. Between the read above and this write
        // another job's contact search or the user's Edit lead can change the same lead, and a plain
        // write would silently throw that away. A changed lead is re-read and merged again; after a
        // few tries the latest version is merged and written regardless, so promotion never stalls.
        let current: Record<string, unknown> = old;
        for (let attempt = 1; ; attempt++) {
            const next = mergeRefoundLead(current, data as Record<string, unknown>, sameCompany);
            const unchanged = attempt < 4
                ? sql`${assistantRecords.data} IS NOT DISTINCT FROM ${JSON.stringify(existing.data ?? null)}::jsonb`
                : sql`TRUE`;
            const written = await db.update(assistantRecords)
                .set({ status: lead.rating, data: next, source: 'integration', updatedAt: new Date() })
                .where(and(eq(assistantRecords.id, existing.id), unchanged))
                .returning({ id: assistantRecords.id });
            if (written.length > 0) break;
            const [fresh] = await db.select({ data: assistantRecords.data }).from(assistantRecords)
                .where(eq(assistantRecords.id, existing.id)).limit(1);
            if (!fresh) break;
            existing.data = fresh.data;
            current = (fresh.data && typeof fresh.data === 'object') ? fresh.data as Record<string, unknown> : {};
        }
        recordId = existing.id;
    } else {
        const [created] = await db.insert(assistantRecords)
            .values({
                organisationId, aiAssistantId: assistantId,
                recordType: 'lead', title: lead.companyName, status: lead.rating,
                source: 'integration', approvalStatus, data,
            })
            .returning({ id: assistantRecords.id });
        recordId = created.id;

        // Integration Scenario Library — auto-approved leads (require_human_approval=false)
        // skip the Review Queue PATCH seam, so fire the outbound handoff (QUALIFIED) here.
        // Human-approved leads insert as 'pending_approval' and fire on approval instead.
        if (approvalStatus === 'approved') {
            const card = (lead.scoringCard && typeof lead.scoringCard === 'object') ? lead.scoringCard as Record<string, unknown> : {};
            await enqueueScenarioTrigger(db, {
                organisationId, assistantId, triggerEvent: 'lead.status_changed',
                subject: {
                    recordType: 'lead', recordId, newStatus: 'QUALIFIED',
                    fields: {
                        company: lead.companyName,
                        rating: lead.rating ?? undefined,
                        score: card.score,
                        aiSummary: card.summary ?? card.reason ?? card.rationale,
                        attribution: 'Be More Swan discovery',
                        contactName: card.contactName ?? card.contact_name,
                        contactEmail: card.contactEmail ?? card.email,
                        domain: card.domain,
                    },
                },
            });
        }
    }
    await db.update(discoveredLeads)
        .set({ status: 'promoted', assistantRecordId: recordId, updatedAt: new Date() })
        .where(eq(discoveredLeads.id, lead.id));
    return recordId;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * The site the worker reads for a lead: the Website the user corrected in Edit lead when it is the
 * company's own site, else the domain the search found. The same rule as the Research and Look
 * again buttons (lead-generation.ts). A search sets Website from that domain, so they differ only
 * when someone changed it.
 */
function siteToRead(website: string | null, foundDomain: string): string {
    return ownSiteDomain(website) || foundDomain;
}

/** The outcome of a contact search that read nothing — for a lead whose Website the user removed. */
const NOTHING_READ: ContactWaterfallResult = {
    found: { contact: null, handles: {} }, named: {}, paidAttempted: false, paidFailedReason: null, costGbp: 0,
};

/** The queries from a stored approved brief, flattened. Empty when none was ever approved. */
function approvedQueriesOf(brief: unknown): string[] {
    if (!brief || typeof brief !== 'object') return [];
    const q = (brief as Record<string, unknown>).queries;
    if (!q || typeof q !== 'object') return [];
    const groups = q as Record<string, unknown>;
    return (['niche_scrape', 'intent_signal', 'footprint'] as const).flatMap((k) => {
        const list = groups[k];
        return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
    });
}

interface ResolvedHit {
    title: string;
    url: string;
    snippet: string;
    domain: string;
    /** The hit's original domain when it was rewritten to a root, else null. */
    rewrittenFrom: string | null;
}

/**
 * Give rewritten candidates an honest name before they reach the scorer.
 *
 * A rewritten hit's title and snippet describe the ARTICLE that surfaced it — "How To Host A
 * Corporate Retreat" — while `companyName` downstream is taken straight from the title. Left
 * alone, the Leads tab fills with article headlines and the scorer judges companies by prose
 * about the market. That is exactly why this rewrite was deferred when it was first considered.
 *
 * An ordinary hit carries its own PAGE's title, which is often not the company's name either:
 * smythson.com was filed as "All Stationery | Smythson United Kingdom" and lead research then
 * quoted that phrase in every search. So every title goes through cleanCompanyName first
 * (src/lib/company-name.ts), and an ordinary hit whose title still does not name its domain is
 * looked up too. Its snippet is kept — it is the company's own page — only the name changes, and
 * on failure it keeps the cleaned title it already had.
 *
 * ⚠️ On failure the lead is KEPT and named by its domain, with the article snippet cleared. The
 * filter's stated bias is false negatives over false positives, and the scorer is the second gate:
 * a cold-rated lead is recoverable, whereas one carrying a misleading name and snippet corrupts
 * both the Leads tab and the scoring decision. Never fall back to the article's own words.
 */
async function knownCampaignDomains(db: Db, campaignId: number, domains: string[]): Promise<Set<string>> {
    const list = [...new Set(domains.filter(Boolean))];
    if (list.length === 0) return new Set();
    try {
        const rows = await db.select({ domain: discoveredLeads.domain }).from(discoveredLeads)
            .where(and(eq(discoveredLeads.campaignId, campaignId), inArray(discoveredLeads.domain, list)));
        return new Set(rows.map((r) => r.domain).filter((d): d is string => !!d));
    } catch {
        // Only an optimisation: on failure, look everything up as before.
        return new Set();
    }
}

async function resolveIdentities(hits: ResolvedHit[], jobId: string, known: Set<string> = new Set()): Promise<ResolvedHit[]> {
    // Ordinary hits: take the company out of the page title. Rewritten hits are always looked up,
    // because their title is an article's.
    const unsure = new Set<ResolvedHit>();
    for (const hit of hits) {
        if (hit.rewrittenFrom) continue;
        const cleaned = cleanCompanyName(hit.title, hit.domain);
        if (cleaned.name) hit.title = cleaned.name;
        if (!cleaned.confident) unsure.add(hit);
    }
    const needing = hits.filter((h) => !known.has(h.domain) && (h.rewrittenFrom || unsure.has(h)));
    if (needing.length === 0) return hits;

    const deadline = Date.now() + IDENTITY_BUDGET_MS;
    await Promise.all(needing.map(async (hit) => {
        const rewritten = !!hit.rewrittenFrom;
        const remaining = deadline - Date.now();
        const identity = remaining > 0 ? await fetchSiteIdentity(hit.domain, { timeoutMs: remaining }) : null;
        const fromHome = identity?.title ? cleanCompanyName(identity.title, hit.domain) : null;
        if (rewritten && identity?.title) {
            hit.title = fromHome?.name || identity.title;
            hit.snippet = identity.description || '';
        } else if (!rewritten && fromHome?.confident && fromHome.name) {
            // An ordinary hit only swaps its title for one that names the domain: a home page
            // titled "Home" must never replace "Joe's Plumbing Ltd - Emergency Plumber Leeds".
            hit.title = fromHome.name;
        } else if (rewritten) {
            console.log(`[discovery] job ${jobId} could not read ${hit.domain}; naming it by domain`);
            hit.title = hit.domain;
            hit.snippet = '';
        }
        // An ordinary hit that could not be read keeps its cleaned title: never worse than before.
    }));
    return hits;
}

async function loadGuardrails(db: Db, campaignId: number): Promise<Guardrails> {
    const [g] = await db.select().from(discoveryGuardrails).where(eq(discoveryGuardrails.campaignId, campaignId)).limit(1);
    if (!g) return DEFAULT_GUARDRAILS;
    const arr = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    return {
        maxLeadsPerRun: g.maxLeadsPerRun,
        maxLeadsPerMonth: g.maxLeadsPerMonth,
        maxSearchCallsPerRun: g.maxSearchCallsPerRun,
        // ⚠️ Coalesced, not read raw. A campaign row created before
        // db/discovery-enrichment-cap.sql was applied has no value here, and letting that become
        // 0 would look like a cap of zero — paid enrichment silently off — rather than "use the
        // default". The environments this runs in are not guaranteed to be migrated in step with
        // the deploy, so the code has to survive the gap in the safe direction.
        maxEnrichmentCallsPerRun: g.maxEnrichmentCallsPerRun ?? DEFAULT_GUARDRAILS.maxEnrichmentCallsPerRun,
        maxTokensPerRun: g.maxTokensPerRun,
        maxCostGbpPerRun: Number(g.maxCostGbpPerRun),
        negativeKeywords: arr(g.negativeKeywords),
        excludedDomains: arr(g.excludedDomains).map((d) => normaliseDomain(d) ?? d.toLowerCase()),
        requireHumanApproval: g.requireHumanApproval,
    };
}

function isExcluded(domain: string, haystack: string, g: Guardrails): boolean {
    if (g.excludedDomains.includes(domain)) return true;
    const text = haystack.toLowerCase();
    return g.negativeKeywords.some((kw) => kw && text.includes(kw.toLowerCase()));
}

/**
 * Add territories to the campaign's covered list, without disturbing the rest of the brief.
 *
 * Read-modify-write on a jsonb column. Safe here because a campaign runs one job at a time (the
 * claim in drainDiscoveryJobs enforces it), so there is no second writer to race.
 */
async function markTerritoriesCovered(db: Db, campaignId: number, worked: string[]): Promise<void> {
    try {
        const [row] = await db.select({ brief: discoveryCampaigns.approvedBrief })
            .from(discoveryCampaigns).where(eq(discoveryCampaigns.id, campaignId)).limit(1);
        const plan = readTerritoryPlan(row?.brief);
        if (!plan) return;

        const seen = new Set(plan.covered.map((t) => t.toLowerCase()));
        const covered = [...plan.covered, ...worked.filter((t) => !seen.has(t.toLowerCase()))];
        const brief = (row?.brief && typeof row.brief === 'object') ? row.brief as Record<string, unknown> : {};

        await db.update(discoveryCampaigns)
            .set({
                approvedBrief: { ...brief, territoryPlan: { ...plan, covered } satisfies TerritoryPlan },
                updatedAt: new Date(),
            })
            .where(eq(discoveryCampaigns.id, campaignId));
    } catch (err) {
        // Never fails the run. Losing a progress stamp costs one repeated territory next time;
        // throwing here would lose the leads the run just banked.
        console.error('[process-discovery-jobs] could not record territory progress:', err);
    }
}

async function finishJob(db: Db, jobId: number, status: 'completed' | 'failed', message: string | null): Promise<void> {
    await db.update(discoveryJobs).set({ status, errorMessage: message, updatedAt: new Date() }).where(eq(discoveryJobs.id, jobId));
}

async function handleFailure(db: Db, job: JobRow, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[process-discovery-jobs] job ${job.job_id} slice failed:`, message);
    const newAttempt = job.attempt + 1;
    if (newAttempt >= job.max_attempts) {
        await db.update(discoveryJobs).set({ status: 'failed', attempt: newAttempt, errorMessage: message, updatedAt: new Date() }).where(eq(discoveryJobs.id, job.id));
        await recordPlatformIncident(db, { kind: 'lead_search_job', error: err, organisationId: job.organisation_id, role: 'lead_qualifier', view: 'process-discovery-jobs', ids: { jobId: job.job_id, attempt: newAttempt } });
    } else {
        const backoff = BACKOFF_SECS[Math.min(job.attempt, BACKOFF_SECS.length - 1)];
        await db.update(discoveryJobs)
            .set({ status: 'queued', attempt: newAttempt, errorMessage: message, nextRetryAt: new Date(Date.now() + backoff * 1000), updatedAt: new Date() })
            .where(eq(discoveryJobs.id, job.id));
    }
}
