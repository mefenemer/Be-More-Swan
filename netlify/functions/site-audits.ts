// netlify/functions/site-audits.ts
// The Mystery Shopper's API — the ONE server path both surfaces use: the assistant's screens and the
// chat cards (docs/mystery-shopper-plan.md §4.6). Chat proposes; only a human click on either
// surface saves settings, starts a check (which can spend a task) or changes a fix.
//
// POST { action, … }
//   get        { assistantId }                       → the audit, recent runs, the latest report, fixes, and
//                                                      `pages`: each page's latest check (site-audit-pages.ts)
//   save       { assistantId, url?, icp?, conversionGoal?, competitorUrls?, checkWeekday?, extraPages? }
//                                                    → fields not sent keep their value; writes the
//                                                      set-up answers too (site-audit-setup.ts)
//   performance { assistantId }                      → the four KPI cards
//   calendar   { assistantId, from, to }             → checks that ran in the window (calendar.js)
//   run        { assistantId, pageUrl? }             → queue a check (baseline the first time); returns runId.
//                                                      With pageUrl: that page only ("Check this page now")
//   run_status { runId }                             → poll a check
//   fix        { fixId, status: 'accepted'|'dismissed'|'open'|'done' }
//   brief      { assistantId, source: 'idea', runId, handoffIndex }   → a "Brief <name>" click: the
//              { assistantId, source: 'stalled_fix', fixId }            suggestion is actioned and moves
//              { assistantId, source: 'chat', target, title?, brief }   to History (site_audit_briefs)
//   unbrief    { briefId }                           → undo a brief that was clicked by mistake
//   check_work { assistantId, checkId, status: 'accepted'|'done'|'dismissed'|'open', pageUrl? } → "I'll work on this"
//   check_item { assistantId, kind: 'fix'|'check', itemId } → "Check if this is done" (starts a check)
//   ask_website { assistantId, kind, itemId }        → the brief for "Ask <Website Assistant> to make this change"
//   suggest_pages { assistantId, url?, listed? }           → pages of their own site worth scoring, from the main page's
//                                                      links (site-audit-suggest.ts); free, nothing saved
//   suggest_competitors { assistantId, url?, icp?, listed? } → competitors from ONE grounded web search, each a
//                                                      site the search returned; free, nothing saved
//
// A check marks a fix done when the old text has gone or the suggested text is on the page
// (site-audit.ts fixesNowDone) and records which run proved it (verified_run_id). The user can also
// say "I've made this change" (status 'done', verified_run_id NULL): a check can't always see the
// change — a long testimonial is read only in part — and the next check that can see it confirms it.

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { aiAssistants, contentRules, siteAuditBriefs, siteAuditCheckWork, siteAuditFixes, siteAuditItemChecks, siteAuditRuns, siteAudits } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { enforcePromptModeration } from '../../src/utils/moderation';
import { MYSTERY_SHOPPER_ROLE_KEY } from '../../src/constants/roles';
import { auditPageList, failAuditRun, SITE_KEY, fetchSitePageLive, keyHistoryPages, latestRunPerPage, MAX_COMPETITORS, MAX_EXTRA_PAGES, normaliseSiteUrl, requestAuditRun, samePage, sameSite, sweepStuckAuditRuns } from '../../src/utils/site-audit';
import { CONVERSION_GOALS, saveSiteAuditSettings, WEEKDAYS } from '../../src/utils/site-audit-setup';
import { asUtcDate, nextCheckDate } from '../../src/utils/site-audit-schedule';
import { HANDOFF_TARGETS, type Handoff } from '../../src/utils/site-audit-prompts';
import { plainLocation, type CheckOutcome } from '../../src/utils/site-score';
import { CHECK_WORK_STALLED_DAYS, CHECK_WORK_STATUSES, decideCheckWork, isCheckWorkTableMissing, ITEM_KINDS, itemVerdict, loadItemChecks, websiteChangeBrief, type CheckWorkStatus } from '../../src/utils/site-audit-check-work';
import { loadLiveWording } from '../../src/utils/site-audit-live-text';
import { websiteHelperFor } from '../../src/utils/site-audit-recheck';
import { listedPage, pageViews } from '../../src/utils/site-audit-pages';
import { pickSecondaryPages, type SitePage } from '../../src/utils/site-extract';

/** A fix the user said they'd make that a check has not found on the site for this long. */
const STALLED_DAYS = 7;
import { triggerSiteAudit } from '../../src/utils/trigger-site-audit';
import { CHECK_ADVICE } from '../../src/utils/site-audit-advice';
import { COMPETITOR_HISTORY_DAYS, competitorsPayload } from '../../src/utils/site-audit-competitors';
import { checkRateLimit } from '../../src/utils/rate-limit';
import { competitorSearchPrompt, groundCompetitors, suggestPagesFrom } from '../../src/utils/site-audit-suggest';
import { gatewayGenerateGrounded } from '../../src/lib/ai-gateway';
import { parseModelJson } from '../../src/utils/model-json';
import { stalledFixBrief } from '../../src/utils/site-audit-briefs';

// 'rejected_idea' is not a brief: it records an idea the user turned down, so it leaves To review for
// Archived and later checks are told not to suggest it again (site-audit-covered.ts). Needs
// db/z-mystery-shopper-rejected-ideas.sql (the table's CHECK lists the sources).
const BRIEF_SOURCES = ['idea', 'stalled_fix', 'chat', 'rejected_idea'] as const;
/** Postgres: relation does not exist — db/z-mystery-shopper-briefs.sql not applied yet. */
const isMissingTable = (err: unknown) => (err as { code?: string })?.code === '42P01'
    || /site_audit_briefs/.test(String((err as Error)?.message ?? '')) && /does not exist/.test(String((err as Error)?.message ?? ''));

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const USER_FIX_STATUSES = ['accepted', 'dismissed', 'open', 'done'] as const;

/** Run fields the screens need — never `pages`, which is large and for the server's own comparisons. */
const RUN_SUMMARY = {
    id: siteAuditRuns.id, kind: siteAuditRuns.kind, status: siteAuditRuns.status, overallScore: siteAuditRuns.overallScore,
    error: siteAuditRuns.error, createdAt: siteAuditRuns.createdAt, finishedAt: siteAuditRuns.finishedAt,
    // The page it read (FR#76). Older checks have none: the page then was the audit's page, scores.url says which.
    pageUrl: sql<string | null>`coalesce(${siteAuditRuns.pageUrl}, ${siteAuditRuns.scores} ->> 'url')`,
    // Why the score moved (Fix pipeline #63) — every past check says it, not only the latest summary.
    scoreChanges: sql<unknown>`${siteAuditRuns.report} -> 'scoreChanges'`,
};

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    let body: Record<string, unknown>;
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
    const action = String(body.action || '');

    /** IDOR + role guard: only THIS organisation's Mystery Shopper. */
    async function requireShopper(raw: unknown) {
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0) return null;
        const [a] = await db.select({ id: aiAssistants.id }).from(aiAssistants).where(and(
            eq(aiAssistants.id, id),
            eq(aiAssistants.organisationId, orgId),
            sql`(${aiAssistants.configuration} ->> 'type') = ${MYSTERY_SHOPPER_ROLE_KEY}`,
        )).limit(1);
        return a ?? null;
    }

    /**
     * Competitor changes from the last 30 days, for the "Your competitors" card AND the "Changes spotted" tile — one
     * read, so the tile and the card it links to can't disagree (review of #1067: the tile summed every run,
     * including competitors since removed). Only runs that recorded a change: extra pages' checks record none and
     * would otherwise use up the limit.
     */
    async function competitorChangeRows(auditId: number) {
        return db.select({ at: siteAuditRuns.createdAt, changes: siteAuditRuns.changes }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, auditId),
            eq(siteAuditRuns.status, 'done'),
            sql`${siteAuditRuns.changes} IS NOT NULL AND jsonb_typeof(${siteAuditRuns.changes}) = 'array'`,
            sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${siteAuditRuns.changes}) c WHERE jsonb_typeof(c->'changes') = 'array' AND jsonb_array_length(c->'changes') > 0)`,
            sql`${siteAuditRuns.createdAt} > now() - make_interval(days => ${COMPETITOR_HISTORY_DAYS})`,
        )).orderBy(desc(siteAuditRuns.id)).limit(60);
    }

    async function auditFor(assistantId: number) {
        const [a] = await db.select().from(siteAudits)
            .where(and(eq(siteAudits.aiAssistantId, assistantId), eq(siteAudits.organisationId, orgId))).limit(1);
        return a ?? null;
    }

    if (action === 'get') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        // checkAdvice: how to put each score check right (site-audit-advice.ts), shown beside a missed check.
        const vocab = { conversionGoals: CONVERSION_GOALS.map((g) => g.label), weekdays: WEEKDAYS, maxCompetitors: MAX_COMPETITORS, maxExtraPages: MAX_EXTRA_PAGES, checkAdvice: CHECK_ADVICE };
        if (!audit) return json(200, { audit: null, runs: [], latest: null, fixes: [], vocab });

        await sweepStuckAuditRuns(db, audit.id);
        // Three rounds of every page (9 pages since 2026-12-03): a page's newest check must not fall out of this window
        // after a few "Check this page now" clicks on another page (review of #1055) — the tab reads each page's from it.
        const runs = await db.select(RUN_SUMMARY).from(siteAuditRuns)
            .where(eq(siteAuditRuns.auditId, audit.id)).orderBy(desc(siteAuditRuns.id)).limit((MAX_EXTRA_PAGES + 1) * 3);
        // The latest scored check of the MAIN page: its summary, reasons and competitor changes lead the tab.
        // An extra page's check (FR#76) follows within minutes and would otherwise replace it.
        const [latest] = await db.select({ ...RUN_SUMMARY, scores: siteAuditRuns.scores, report: siteAuditRuns.report })
            .from(siteAuditRuns)
            .where(and(eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'),
                sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${audit.url})`))
            .orderBy(desc(siteAuditRuns.id)).limit(1);

        // The score over the last year, oldest first, for the Results tab's line chart — every check
        // that scored ('done') or kept its score ('unchanged'). And the three parts from the check
        // before the latest, so each bar can say whether it went up or down.
        const history = (await db.select({
            id: siteAuditRuns.id, status: siteAuditRuns.status, score: siteAuditRuns.overallScore,
            at: sql<Date>`coalesce(${siteAuditRuns.finishedAt}, ${siteAuditRuns.createdAt})`,
            lenses: sql<Record<string, { score: number | null }> | null>`${siteAuditRuns.scores} -> 'lenses'`,
            // The page this check scored (#110). One audit keeps its history when "The page it scores" changes,
            // so the chart joined two pages into one line (home page 90 → /how-it-works 55, read as a drop).
            // The address the owner TYPED (scores.url, = audit.url at the time), never pages.site.url: that one is
            // the address after redirects, and a bare domain that redirects to /home would match nothing.
            // FR#76: page_url when the check recorded it; an unchanged check has no scores.url but has page_url.
            page: sql<string | null>`coalesce(${siteAuditRuns.pageUrl}, ${siteAuditRuns.scores} ->> 'url')`,
            readPage: sql<string | null>`${siteAuditRuns.pages} -> 'site' ->> 'url'`,
        }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, audit.id),
            inArray(siteAuditRuns.status, ['done', 'unchanged']),
            sql`${siteAuditRuns.overallScore} IS NOT NULL`,
            sql`${siteAuditRuns.createdAt} > now() - interval '366 days'`,
        // The NEWEST 400, oldest first: a week's check is up to five runs now (FR#76), and the oldest 400 would
        // freeze the chart and the per-page scores within a year (review of #998).
        )).orderBy(desc(siteAuditRuns.id)).limit(400)).reverse();
        keyHistoryPages(history);
        const scored = history.filter((h) => h.status === 'done' && h.lenses);
        const scoreHistory = history.map((h) => ({ at: h.at, score: h.score, page: h.page ?? null }));
        // Each page's newest scored check: their ideas wait on To review, older checks' ideas are Archived. The main
        // page's is `latest` itself (same page filter); the others come from the history above, newest first.
        const latestRunIds = latestRunPerPage(auditPageList(audit), [...scored].reverse().map((h) => ({ id: h.id, page: h.page ?? null })))
            .filter((p) => p.url !== audit.url);
        if (latest) latestRunIds.unshift({ url: audit.url, runId: latest.id });
        // Each page's latest check in full — summary, three parts, failed checks, ideas — for the pages-first
        // Website tab (docs/mystery-shopper-pages-first-plan.md). At most one row per page; never `pages`.
        const extraIds = latestRunIds.filter((p) => p.url !== audit.url).map((p) => p.runId);
        const extraRows = extraIds.length
            ? await db.select({ id: siteAuditRuns.id, at: sql<Date>`coalesce(${siteAuditRuns.finishedAt}, ${siteAuditRuns.createdAt})`, scores: siteAuditRuns.scores, report: siteAuditRuns.report })
                .from(siteAuditRuns).where(and(eq(siteAuditRuns.auditId, audit.id), inArray(siteAuditRuns.id, extraIds)))
            : [];
        const pages = pageViews({
            pages: auditPageList(audit),
            mainScore: audit.currentScore,
            latest: [
                ...(latest ? [{ url: audit.url, id: latest.id, at: latest.finishedAt ?? latest.createdAt, scores: latest.scores, report: latest.report }] : []),
                ...extraRows.map((r) => ({ ...r, url: latestRunIds.find((p) => p.runId === r.id)!.url })),
            ],
            history,
            runs,
        });
        // Fixes from runs that finished. A run swept as stuck after writing its fixes never showed
        // its report, so its fixes must not appear either.
        // plainLocation: rows saved before 2026-10-18 can carry a field name ("pricingAndGuarantees").
        const fixRows = (await db.select({
            id: siteAuditFixes.id, runId: siteAuditFixes.runId, lens: siteAuditFixes.lens, location: siteAuditFixes.location,
            problem: siteAuditFixes.problem, beforeText: siteAuditFixes.beforeText, afterText: siteAuditFixes.afterText,
            whyItMatters: siteAuditFixes.whyItMatters, impact: siteAuditFixes.impact, status: siteAuditFixes.status,
            verifiedRunId: siteAuditFixes.verifiedRunId, createdAt: siteAuditFixes.createdAt, updatedAt: siteAuditFixes.updatedAt,
            pageUrl: siteAuditFixes.pageUrl, checkId: siteAuditFixes.checkId,
        }).from(siteAuditFixes)
            .innerJoin(siteAuditRuns, eq(siteAuditRuns.id, siteAuditFixes.runId))
            .where(and(eq(siteAuditFixes.auditId, audit.id), eq(siteAuditRuns.status, 'done')))
            // Every fix, not the latest few: History lists the done and dismissed ones (paged in the tab).
            .orderBy(desc(siteAuditFixes.id)).limit(1000))
            .map((f) => ({ ...f, location: f.location ? plainLocation(f.location) : f.location }));
        // Done says what the site says now, not the suggestion with its [placeholders] still in it.
        const liveWording = await loadLiveWording(db, audit.id, fixRows);
        const fixes = fixRows.map((f) => ({ ...f, liveText: liveWording.get(f.id) ?? null }));

        // Who can take a hand-off brief: this workspace's working Social / Blog / Campaign assistants.
        // The Website tab opens their chat with the brief typed in — the user sends it.
        const team = await db.select({
            id: aiAssistants.id, name: aiAssistants.name, roleKey: sql<string>`${aiAssistants.configuration} ->> 'type'`,
        }).from(aiAssistants).where(and(
            eq(aiAssistants.organisationId, orgId),
            eq(aiAssistants.isActive, true),
            sql`(${aiAssistants.configuration} ->> 'type') IN (${sql.join(HANDOFF_TARGETS.map((t) => sql`${t}`), sql`, `)})`,
            sql`${aiAssistants.lifecycleStatus} <> 'archived'`,
        ));

        // Accepted a week or more ago and still not on the page — the tab offers to say it elsewhere
        // in the meantime (plan §4.5, "implementation stall").
        const stalledBefore = Date.now() - STALLED_DAYS * 86_400_000;
        const stalled = fixes
            .filter((f) => f.status === 'accepted' && new Date(f.updatedAt).getTime() < stalledBefore)
            .map((f) => f.id);

        // The next weekly check, from the last check that completed or is running.
        const [last] = await db.select({ at: sql<Date | string | null>`max(${siteAuditRuns.createdAt})` }).from(siteAuditRuns)
            .where(and(eq(siteAuditRuns.auditId, audit.id), sql`${siteAuditRuns.status} <> 'failed'`));
        const nextCheck = audit.status === 'paused' ? null
            : nextCheckDate({ checkWeekday: audit.checkWeekday, lastCheckAt: asUtcDate(last?.at ?? null) }, new Date());

        // Target reached: suggest the next page worth working on, from the links on the page itself.
        let nextPages: string[] = [];
        if (audit.status === 'goal_met' && latest) {
            const [pagesRow] = await db.select({ pages: siteAuditRuns.pages }).from(siteAuditRuns).where(eq(siteAuditRuns.id, latest.id)).limit(1);
            const sitePage = (pagesRow?.pages as Record<string, SitePage> | null)?.site;
            if (sitePage) nextPages = pickSecondaryPages(sitePage, 2);
        }

        // History: every check's ideas for the other assistants (the latest check's are also shown on
        // their own until briefed), and what was briefed. The ideas stay in each run's report — the
        // record of what the check said; site_audit_briefs is the record of what the user did.
        const pastIdeas = (await db.select({
            runId: siteAuditRuns.id, at: siteAuditRuns.createdAt,
            handoffs: sql<Handoff[] | null>`${siteAuditRuns.report} -> 'handoffs'`,
            // The page the check read (FR#76), so an idea can say where it came from.
            page: sql<string | null>`coalesce(${siteAuditRuns.pageUrl}, ${siteAuditRuns.scores} ->> 'url')`,
        }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'),
            sql`jsonb_typeof(${siteAuditRuns.report} -> 'handoffs') = 'array'`,
        )).orderBy(desc(siteAuditRuns.id)).limit(500))
            .filter((r) => Array.isArray(r.handoffs) && r.handoffs.length);

        // Read apart from everything else: before db/z-mystery-shopper-briefs.sql is applied the tab
        // still works, it just has no record of briefs (and `briefsAvailable` says so).
        let briefs: Array<typeof siteAuditBriefs.$inferSelect> = [];
        let briefsAvailable = true;
        try {
            briefs = await db.select().from(siteAuditBriefs)
                .where(and(eq(siteAuditBriefs.auditId, audit.id), eq(siteAuditBriefs.organisationId, orgId)))
                .orderBy(desc(siteAuditBriefs.id)).limit(1000);
        } catch (err) {
            if (!isMissingTable(err)) throw err;
            briefsAvailable = false;
        }

        // Read apart too: before db/z-mystery-shopper-check-work.sql the tab hides "I'll work on this".
        let checkWork: Array<typeof siteAuditCheckWork.$inferSelect> = [];
        let checkWorkAvailable = true;
        try {
            checkWork = await db.select().from(siteAuditCheckWork)
                .where(and(eq(siteAuditCheckWork.auditId, audit.id), eq(siteAuditCheckWork.organisationId, orgId)))
                .orderBy(desc(siteAuditCheckWork.id)).limit(500);
        } catch (err) {
            if (!isCheckWorkTableMissing(err)) throw err;
            checkWorkAvailable = false;
        }
        let itemChecks: Array<{ kind: string; itemId: number; runId: number | null; verdict: ReturnType<typeof itemVerdict>; websiteAskedAt: Date | null }> = [];
        try {
            // Each answered by a check of the item's OWN page (FR#76, loadItemChecks).
            itemChecks = (await loadItemChecks(db, audit.id, audit.url, orgId))
                .map(({ runStatus, ...c }) => ({ ...c, verdict: itemVerdict(runStatus) }));
        } catch (err) {
            if (!isCheckWorkTableMissing(err)) throw err;
            checkWorkAvailable = false;
        }
        const websiteHelper = checkWorkAvailable ? await websiteHelperFor(db, orgId, audit.url) : null;
        const checksStalledBefore = Date.now() - CHECK_WORK_STALLED_DAYS * 86_400_000;
        const stalledChecks = checkWork
            .filter((w) => w.status === 'accepted' && new Date(w.updatedAt).getTime() < checksStalledBefore)
            .map((w) => w.id);

        // The Results tab's "Your competitors" card (site-audit-competitors.ts): every change the main page's checks
        // recorded in the last 30 days — the same window as the "Changes spotted" tile — and a side-by-side from the
        // latest main-page check's reading of each page. One small read each; `pages` for one run only.
        const competitorUrls = Array.isArray(audit.competitorUrls) ? (audit.competitorUrls as string[]) : [];
        let competitors = null;
        if (competitorUrls.length) {
            const changeRows = await competitorChangeRows(audit.id);
            const [read] = latest
                ? await db.select({ pages: siteAuditRuns.pages }).from(siteAuditRuns).where(eq(siteAuditRuns.id, latest.id)).limit(1)
                : [];
            competitors = competitorsPayload({
                urls: competitorUrls, rows: changeRows, siteKey: SITE_KEY,
                pages: (read?.pages ?? null) as Record<string, SitePage> | null,
                readAt: latest ? (latest.finishedAt ?? latest.createdAt) : null, now: new Date(),
            });
        }

        const { lastHashes: _h, pageHashes: _p, ...auditOut } = audit;
        return json(200, {
            audit: auditOut, runs, latest: latest ?? null, fixes, vocab, team, stalled, nextCheck, nextPages,
            pastIdeas, latestRunIds, pages, briefs, briefsAvailable, scoreHistory,
            checkWork, checkWorkAvailable, stalledChecks, itemChecks, websiteHelper, competitors,
        });
    }

    if (action === 'save') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });

        // Free text that goes into every model prompt this assistant makes.
        const words = [body.icp, body.conversionGoal].filter((x) => typeof x === 'string' && x.trim()).join('\n');
        if (words) {
            const blocked = await enforcePromptModeration({ text: words, userId, organisationId: orgId, source: 'site-audits' });
            if (blocked) return blocked;
        }

        const raw: Record<string, unknown> = {};
        for (const k of ['url', 'icp', 'conversionGoal', 'competitorUrls', 'checkWeekday', 'extraPages']) {
            if (Object.prototype.hasOwnProperty.call(body, k)) raw[k] = body[k];
        }
        const result = await saveSiteAuditSettings(db, { assistantId: shopper.id, orgId, userId, raw });
        if (!result.ok) return json(400, { error: result.error });
        const saved = result.audit;
        const { lastHashes: _h, pageHashes: _p, ...auditOut } = saved;
        // `started`: this save was the first time the site was known, so the first check began.
        return json(200, { audit: auditOut, started: result.started });
    }

    // "Suggest pages" (Settings): fills the empty "Other pages" boxes on the form. Read from the links on the main page
    // as its last check read it — or, before any check, read now. Free; nothing is saved here.
    if (action === 'suggest_pages') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(400, { error: 'Add your website first.' });
        // A click may read a page live (another site's server): cap it like Suggest competitors (review of #1061).
        const burst = await checkRateLimit(db, 'site_audit_suggest_pages', `assistant:${shopper.id}`, { maxAttempts: 6, windowSecs: 60 });
        const daily = burst.allowed ? await checkRateLimit(db, 'site_audit_suggest_pages_day', `assistant:${shopper.id}`, { maxAttempts: 60, windowSecs: 86_400 }) : burst;
        if (!burst.allowed || !daily.allowed) return json(429, { error: burst.allowed ? 'That\'s enough page suggestions for today. Try again tomorrow, or type the pages in.' : 'Give it a minute before asking again.' });
        // The main page typed on the form (it may not be saved yet), else the saved one (review of #1061).
        const mainPage = normaliseSiteUrl(body.url) ?? audit.url;
        let links: SitePage['structure']['internalLinks'] | null = null;
        if (samePage(mainPage, audit.url)) {
            const [row] = await db.select({ site: sql<SitePage | null>`${siteAuditRuns.pages} -> 'site'` }).from(siteAuditRuns)
                .where(and(eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'),
                    sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${audit.url})`,
                    sql`${siteAuditRuns.pages} -> 'site' IS NOT NULL`))
                .orderBy(desc(siteAuditRuns.id)).limit(1);
            const stored = row?.site?.structure?.internalLinks;
            if (Array.isArray(stored)) links = stored;
        }
        if (!links) {
            // Read now, inside the 26s request cap: past 15s say so in words rather than time out (review of #1061).
            const live = await Promise.race([
                fetchSitePageLive(mainPage),
                new Promise<{ ok: false; message: string }>((r) => setTimeout(() => r({ ok: false, message: 'it took too long to load' }), 15_000)),
            ]);
            if (!live.ok) return json(200, { pages: [], message: `Couldn't read ${mainPage} to find its pages: ${live.message}. Type any page of your site in a box.` });
            links = live.page.structure.internalLinks;
        }
        // The boxes as they are on the form now (typed, not yet saved), so a page they just typed isn't offered again.
        const listed = [...(Array.isArray(audit.extraPages) ? audit.extraPages as string[] : []), ...(Array.isArray(body.listed) ? body.listed.filter((x): x is string => typeof x === 'string').slice(0, 20) : [])];
        const pages = suggestPagesFrom(links, mainPage, listed, MAX_EXTRA_PAGES);
        return json(200, { pages, message: pages.length ? null : 'No more pages worth scoring were linked from your main page. Type any page of your site in a box.' });
    }

    // "Suggest competitors" (Settings): fills the empty competitor boxes. One grounded web search; a suggestion is kept
    // only when the search itself returned that site (groundCompetitors). Free, like the chat; nothing is saved here.
    if (action === 'suggest_competitors') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        // The site typed on the form when it is sent (it may not be saved yet), else the saved one (review of #1061).
        const url = normaliseSiteUrl(body.url) ?? audit?.url ?? null;
        if (!url) return json(400, { error: 'Add your website address first, so it knows what to compare.' });
        // Each search is model calls plus web-search fees we pay: a few a minute, a fair number a day, per assistant.
        const burst = await checkRateLimit(db, 'site_audit_suggest_competitors', `assistant:${shopper.id}`, { maxAttempts: 3, windowSecs: 60 });
        const daily = burst.allowed ? await checkRateLimit(db, 'site_audit_suggest_competitors_day', `assistant:${shopper.id}`, { maxAttempts: 20, windowSecs: 86_400 }) : burst;
        if (!burst.allowed || !daily.allowed) return json(429, { error: burst.allowed ? 'That\'s enough competitor searches for today. Try again tomorrow, or type them in.' : 'Give it a minute before searching again.' });
        const listed = [...(Array.isArray(audit?.competitorUrls) ? audit!.competitorUrls as string[] : []), ...(Array.isArray(body.listed) ? body.listed.filter((x): x is string => typeof x === 'string').slice(0, 20) : [])];
        const want = Math.max(1, Math.min(MAX_COMPETITORS, Number(body.want) || MAX_COMPETITORS));
        const icp = (typeof body.icp === 'string' && body.icp.trim() ? body.icp.trim() : audit?.icp ?? '').slice(0, 500);
        if (icp) {
            const blocked = await enforcePromptModeration({ text: icp, userId, organisationId: orgId, source: 'site-audits' });
            if (blocked) return blocked;
        }
        let site: SitePage | null = null;
        if (audit && sameSite(url, audit.url)) {
            const [row] = await db.select({ site: sql<SitePage | null>`${siteAuditRuns.pages} -> 'site'` }).from(siteAuditRuns)
                .where(and(eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'), sql`${siteAuditRuns.pages} -> 'site' IS NOT NULL`,
                    sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${audit.url})`))
                .orderBy(desc(siteAuditRuns.id)).limit(1);
            site = row?.site ?? null;
        }
        const prompt = competitorSearchPrompt({
            url, icp, existing: listed, want: want + 2,
            title: site?.seo?.title ?? null, h1: site?.hero?.h1?.[0] ?? null, description: site?.seo?.description ?? null,
        });
        try {
            // A request path: 26s platform cap, so the whole search (failover and resumes included) gets 20s.
            const gw = await gatewayGenerateGrounded({
                system: prompt.system, messages: [{ role: 'user', content: prompt.user }], maxTokens: 1200, deadlineMs: 20_000,
                usage: { workspaceId: orgId, userId, assistantId: shopper.id },
            });
            const competitors = groundCompetitors(parseModelJson(gw.text), gw.searchedUrls, url, listed, want);
            return json(200, { competitors, message: competitors.length ? null : 'It couldn\'t find competitors it could be sure of. Type the websites of businesses your buyers compare you with.' });
        } catch (err) {
            console.error('[site-audits] suggest_competitors failed:', err);
            return json(200, { competitors: [], message: 'The search didn\'t finish this time. Nothing was charged — try again, or type them in.' });
        }
    }

    if (action === 'run') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(400, { error: 'Add your website first.' });

        // "Check this page now" (pages-first plan, Slice 1): one page only, same cost and free-if-unchanged rule
        // as "Check if this is done". Without a page, every page in turn, as before.
        const onePage = body.pageUrl == null || body.pageUrl === '' ? null : listedPage(auditPageList(audit), body.pageUrl);
        if (onePage === null && !(body.pageUrl == null || body.pageUrl === '')) return json(400, { error: 'That page isn\'t one of the pages it scores.' });
        await sweepStuckAuditRuns(db, audit.id);
        const kind = audit.currentScore === null && audit.lastRunId === null ? 'baseline' : 'manual';
        const { runId, alreadyRunning } = await requestAuditRun(db, onePage === null
            ? { auditId: audit.id, organisationId: orgId, kind, userId }
            // The main page keeps pageUrl null, as check_item does: its runs have always recorded none.
            : { auditId: audit.id, organisationId: orgId, kind: 'manual', userId, pageUrl: onePage === audit.url ? null : onePage, singlePage: true });
        if (!alreadyRunning && !(await triggerSiteAudit(runId))) {
            await failAuditRun(db, runId, 'The check couldn\'t be started. Nothing was charged — try again.');
            return json(503, { error: 'The check couldn\'t be started. Nothing was charged — try again.', runId });
        }
        return json(202, { runId, alreadyRunning });
    }

    if (action === 'performance') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit || audit.lastRunId === null) return json(200, { hasData: false });
        const [counts] = await db.select({
            done: sql<number>`count(*) FILTER (WHERE ${siteAuditFixes.status} = 'done')::int`,
            waiting: sql<number>`count(*) FILTER (WHERE ${siteAuditFixes.status} IN ('open', 'accepted'))::int`,
        }).from(siteAuditFixes)
            .innerJoin(siteAuditRuns, eq(siteAuditRuns.id, siteAuditFixes.runId))
            .where(and(eq(siteAuditFixes.auditId, audit.id), eq(siteAuditRuns.status, 'done')));
        // Competitor changes in the last 30 days, for the competitors saved now — the same count the "Your competitors"
        // card shows (competitorsPayload), so the tile and the card it links to agree.
        const competitorUrls = Array.isArray(audit.competitorUrls) ? (audit.competitorUrls as string[]) : [];
        const competitorChanges = competitorUrls.length
            ? competitorsPayload({ urls: competitorUrls, rows: await competitorChangeRows(audit.id), pages: null, readAt: null, siteKey: SITE_KEY })
                .competitors.reduce((n, c) => n + c.changeCount, 0)
            : 0;
        return json(200, {
            hasData: true,
            metrics: {
                score: audit.overallScore ?? audit.currentScore,
                baseline: audit.baselineScore,
                target: audit.targetScore,
                fixesDone: Number(counts?.done ?? 0),
                fixesWaiting: Number(counts?.waiting ?? 0),
                competitorChanges,
                competitorCount: competitorUrls.length,
            },
        });
    }

    if (action === 'calendar') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const from = new Date(String(body.from || ''));
        const to = new Date(String(body.to || ''));
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return json(400, { error: 'from and to required.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(200, { items: [] });
        const runs = await db.select({ id: siteAuditRuns.id, status: siteAuditRuns.status, score: siteAuditRuns.overallScore, at: siteAuditRuns.createdAt })
            .from(siteAuditRuns).where(and(
                eq(siteAuditRuns.auditId, audit.id),
                inArray(siteAuditRuns.status, ['done', 'unchanged', 'unreadable', 'failed']),
                sql`${siteAuditRuns.createdAt} >= ${from.toISOString()} AND ${siteAuditRuns.createdAt} < ${to.toISOString()}`,
            )).orderBy(siteAuditRuns.id).limit(200);
        const title = (r: typeof runs[number]) => r.status === 'done' ? `Scored ${r.score ?? '—'}/100`
            : r.status === 'unchanged' ? 'Nothing had changed' : r.status === 'unreadable' ? 'Could not read the page' : 'Did not complete';
        const items: Array<{ id: number | string; at: Date | string; title: string; done: boolean }> =
            runs.map((r) => ({ id: r.id, at: r.at, title: title(r), done: r.status === 'done' || r.status === 'unchanged' }));
        // The next weekly check (dispatch-site-audits.ts), when it falls in the window. Only the next
        // one: a paused audit, or a page change, would make any further dates a promise we can't keep.
        if (audit.status !== 'paused') {
            const [last] = await db.select({ at: sql<Date | string | null>`max(${siteAuditRuns.createdAt})` }).from(siteAuditRuns)
                .where(and(eq(siteAuditRuns.auditId, audit.id), sql`${siteAuditRuns.status} <> 'failed'`));
            const next = nextCheckDate({ checkWeekday: audit.checkWeekday, lastCheckAt: asUtcDate(last?.at ?? null) }, new Date());
            const at = new Date(`${next}T12:00:00Z`);
            if (at >= from && at < to) items.push({ id: `next-${next}`, at, title: 'Weekly check due', done: false });
        }
        return json(200, { items });
    }

    if (action === 'run_status') {
        const runId = Number(body.runId);
        if (!Number.isInteger(runId) || runId <= 0) return json(400, { error: 'runId required.' });
        const [run] = await db.select({ ...RUN_SUMMARY, scores: siteAuditRuns.scores, report: siteAuditRuns.report })
            .from(siteAuditRuns)
            .where(and(eq(siteAuditRuns.id, runId), eq(siteAuditRuns.organisationId, orgId))).limit(1);
        if (!run) return json(404, { error: 'Check not found.' });
        return json(200, { run });
    }

    if (action === 'fix') {
        const fixId = Number(body.fixId);
        const status = String(body.status || '');
        if (!Number.isInteger(fixId) || fixId <= 0) return json(400, { error: 'fixId required.' });
        if (!(USER_FIX_STATUSES as readonly string[]).includes(status)) return json(400, { error: 'Unknown status.' });
        const [updated] = await db.update(siteAuditFixes)
            .set({ status, updatedAt: new Date() })
            .where(and(
                eq(siteAuditFixes.id, fixId),
                eq(siteAuditFixes.organisationId, orgId),
                // A fix a check verified stays done — the page proved it. One the user marked done can be undone.
                sql`(${siteAuditFixes.status} IN ('open', 'accepted', 'dismissed') OR (${siteAuditFixes.status} = 'done' AND ${siteAuditFixes.verifiedRunId} IS NULL))`,
            ))
            .returning({ id: siteAuditFixes.id, status: siteAuditFixes.status, auditId: siteAuditFixes.auditId, afterText: siteAuditFixes.afterText });
        if (!updated) return json(404, { error: 'Fix not found, or a check has already confirmed it.' });

        // Rejecting with a reason teaches the assistant: the reason becomes one of its Rules, which every
        // check reads (loadAssistantRulesBlock → brief.rulesBlock), so it stops the whole kind of
        // suggestion. Rejected fixes themselves are also listed to every later check (site-audit.ts).
        // Best-effort: the rejection stands even if the rule can't be saved.
        let ruleId: number | null = null;
        const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
        if (status === 'dismissed' && reason) {
            try {
                const [audit] = await db.select({ assistantId: siteAudits.aiAssistantId }).from(siteAudits)
                    .where(and(eq(siteAudits.id, updated.auditId), eq(siteAudits.organisationId, orgId))).limit(1);
                if (audit) {
                    const [rule] = await db.insert(contentRules).values({
                        assistantId: audit.assistantId, workspaceId: orgId,
                        ruleText: `Website suggestions: ${reason}`,
                        note: `Said when rejecting the suggestion "${updated.afterText.slice(0, 200)}"`,
                        createdByUserId: userId, isActive: true, origin: 'rejection_feedback',
                    }).returning({ id: contentRules.id });
                    ruleId = rule?.id ?? null;
                }
            } catch (err) {
                console.error('[site-audits] rejection reason not saved as a rule', err instanceof Error ? err.message : err);
            }
        }
        return json(200, { fix: { id: updated.id, status: updated.status }, ruleId });
    }

    // "I'll work on this" on "Why your score isn't higher": the tab and the chat card both land here.
    // What the line says comes from the server's own latest check, never the browser's copy.
    if (action === 'check_work') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(400, { error: 'Add your website first.' });
        const checkId = String(body.checkId || '');
        const status = String(body.status || '');
        if (!checkId) return json(400, { error: 'checkId required.' });
        if (!(CHECK_WORK_STATUSES as readonly string[]).includes(status)) return json(400, { error: 'Unknown status.' });

        // The line's own page (FR#76): one of the pages it scores, the main page when none is given.
        const pageUrl = listedPage(auditPageList(audit), body.pageUrl);
        if (pageUrl === null) return json(400, { error: 'That page isn\'t one of the pages it scores.' });
        // That page's latest scored check. A week's check runs the main page and then each extra page, so the
        // newest check of ANY page is usually an extra page's: a main-page line was then refused ("isn't on the
        // list") or saved with the other page's wording. Same page filter as `get`'s `latest`.
        const [latest] = await db.select({ scores: siteAuditRuns.scores }).from(siteAuditRuns)
            .where(and(eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'),
                pageUrl === audit.url
                    ? sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${pageUrl})`
                    : eq(siteAuditRuns.pageUrl, pageUrl)))
            .orderBy(desc(siteAuditRuns.id)).limit(1);
        const outcome = ((latest?.scores as { outcomes?: CheckOutcome[] } | null)?.outcomes ?? []).find((o) => o.id === checkId);
        const row = and(
            eq(siteAuditCheckWork.auditId, audit.id), eq(siteAuditCheckWork.organisationId, orgId),
            eq(siteAuditCheckWork.pageUrl, pageUrl), eq(siteAuditCheckWork.checkId, checkId),
        );
        try {
            const [existing] = await db.select().from(siteAuditCheckWork).where(row).limit(1);
            const decision = decideCheckWork(existing, status as CheckWorkStatus, outcome);
            if (decision.op === 'refuse') return json(decision.statusCode, { error: decision.error });
            if (decision.op === 'none') return json(200, { work: existing ?? null, label: existing?.label ?? outcome?.label ?? null });
            if (decision.op === 'delete') {
                await db.delete(siteAuditCheckWork).where(row);
                return json(200, { work: null, label: existing?.label ?? null });
            }
            const [saved] = existing
                ? await db.update(siteAuditCheckWork)
                    .set({ status: decision.status, verifiedRunId: null, updatedAt: new Date() })
                    .where(row).returning()
                : await db.insert(siteAuditCheckWork).values({
                    auditId: audit.id, organisationId: orgId, pageUrl, checkId, lens: outcome!.lens,
                    weight: outcome!.weight, label: outcome!.label, status: decision.status, createdBy: userId,
                }).onConflictDoUpdate({
                    target: [siteAuditCheckWork.auditId, siteAuditCheckWork.pageUrl, siteAuditCheckWork.checkId],
                    set: { status: decision.status, verifiedRunId: null, updatedAt: new Date() },
                }).returning();
            return json(200, { work: saved, label: saved.label });
        } catch (err) {
            // Reject before db/z-mystery-shopper-check-reject.sql: the status CHECK still allows accepted/done only.
            const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
            if (status === 'dismissed' && code === '23514') return json(503, { error: 'Rejecting a score check isn\'t switched on yet — it needs a database update.', code: 'CHECK_WORK_UNAVAILABLE' });
            if (!isCheckWorkTableMissing(err)) throw err;
            return json(503, { error: 'This isn\'t switched on yet — it needs a database update.', code: 'CHECK_WORK_UNAVAILABLE' });
        }
    }

    // "Check if this is done" and "Ask <Website Assistant> to make this change", on anything in In
    // progress. Same run as "Check my site now": one that re-scores uses 1 task, and one that finds
    // nothing changed is free. Whatever else it finds on the page moves on too.
    if (action === 'check_item' || action === 'ask_website') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(400, { error: 'Add your website first.' });
        const kind = String(body.kind || '');
        const itemId = Number(body.itemId);
        if (!(ITEM_KINDS as readonly string[]).includes(kind) || !Number.isInteger(itemId) || itemId <= 0) return json(400, { error: 'kind and itemId required.' });

        try {
            let brief: string | null = null;
            let itemPage: string | null = null;
            if (kind === 'fix') {
                const [f] = await db.select({ location: siteAuditFixes.location, beforeText: siteAuditFixes.beforeText, afterText: siteAuditFixes.afterText, pageUrl: siteAuditFixes.pageUrl }).from(siteAuditFixes)
                    .where(and(eq(siteAuditFixes.id, itemId), eq(siteAuditFixes.auditId, audit.id), eq(siteAuditFixes.status, 'accepted'))).limit(1);
                if (f) { brief = websiteChangeBrief({ kind: 'fix', ...f, location: f.location ? plainLocation(f.location) : null }); itemPage = f.pageUrl; }
            } else {
                const [w] = await db.select({ label: siteAuditCheckWork.label, pageUrl: siteAuditCheckWork.pageUrl }).from(siteAuditCheckWork)
                    .where(and(eq(siteAuditCheckWork.id, itemId), eq(siteAuditCheckWork.auditId, audit.id), eq(siteAuditCheckWork.status, 'accepted'))).limit(1);
                if (w) { brief = websiteChangeBrief({ kind: 'check', label: w.label }); itemPage = w.pageUrl; }
            }
            if (!brief) return json(404, { error: 'That isn\'t in progress any more.' });
            const conflict = { target: [siteAuditItemChecks.auditId, siteAuditItemChecks.itemKind, siteAuditItemChecks.itemId] };

            if (action === 'ask_website') {
                const helper = await websiteHelperFor(db, orgId, audit.url);
                if (!helper) return json(400, { error: 'Your website isn\'t hosted by your Website Assistant, so this change needs making wherever your site is built.' });
                const now = new Date();
                await db.insert(siteAuditItemChecks).values({ auditId: audit.id, organisationId: orgId, itemKind: kind, itemId, websiteAskedAt: now })
                    .onConflictDoUpdate({ ...conflict, set: { websiteAskedAt: now, updatedAt: now } });
                return json(200, { assistantId: helper.id, assistantName: helper.name, draft: brief });
            }

            await sweepStuckAuditRuns(db, audit.id);
            // The item's own page (FR#76): a fix for an extra page is checked on that page, not the main one.
            const pageUrl = itemPage && itemPage !== audit.url && auditPageList(audit).includes(itemPage) ? itemPage : null;
            // One page only: "Check if this is done" re-checks that item's page, not every page after it (review of #998).
            const { runId, alreadyRunning } = await requestAuditRun(db, { auditId: audit.id, organisationId: orgId, kind: 'manual', userId, pageUrl, singlePage: true });
            if (!alreadyRunning && !(await triggerSiteAudit(runId))) {
                await failAuditRun(db, runId, 'The check couldn\'t be started. Nothing was charged — try again.');
                return json(503, { error: 'The check couldn\'t be started. Nothing was charged — try again.', runId });
            }
            await db.insert(siteAuditItemChecks).values({ auditId: audit.id, organisationId: orgId, itemKind: kind, itemId, runId })
                .onConflictDoUpdate({ ...conflict, set: { runId, updatedAt: new Date() } });
            return json(202, { runId, alreadyRunning });
        } catch (err) {
            if (!isCheckWorkTableMissing(err)) throw err;
            return json(503, { error: 'This isn\'t switched on yet — it needs a database update.', code: 'CHECK_WORK_UNAVAILABLE' });
        }
    }

    if (action === 'brief') {
        const shopper = await requireShopper(body.assistantId);
        if (!shopper) return json(404, { error: 'Assistant not found.' });
        const audit = await auditFor(shopper.id);
        if (!audit) return json(400, { error: 'Add your website first.' });
        const source = String(body.source || '');
        if (!(BRIEF_SOURCES as readonly string[]).includes(source)) return json(400, { error: 'Unknown brief.' });

        // What was briefed, read from the server's own rows wherever there are some — never the
        // browser's copy of a check's idea or a fix's wording.
        let target = '';
        let title: string | null = null;
        let brief = '';
        let runId: number | null = null;
        let handoffIndex: number | null = null;
        let fixId: number | null = null;
        if (source === 'idea' || source === 'rejected_idea') {
            runId = Number(body.runId);
            handoffIndex = Number(body.handoffIndex);
            if (!Number.isInteger(runId) || runId <= 0 || !Number.isInteger(handoffIndex) || handoffIndex < 0) return json(400, { error: 'runId and handoffIndex required.' });
            const [run] = await db.select({ report: siteAuditRuns.report }).from(siteAuditRuns)
                .where(and(eq(siteAuditRuns.id, runId), eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.status, 'done'))).limit(1);
            const h = ((run?.report as { handoffs?: Handoff[] } | null)?.handoffs ?? [])[handoffIndex];
            if (!h) return json(404, { error: 'That idea was not found.' });
            target = h.target; title = h.title || null; brief = h.brief;
        } else if (source === 'stalled_fix') {
            fixId = Number(body.fixId);
            if (!Number.isInteger(fixId) || fixId <= 0) return json(400, { error: 'fixId required.' });
            const [fix] = await db.select({ location: siteAuditFixes.location, afterText: siteAuditFixes.afterText }).from(siteAuditFixes)
                .where(and(eq(siteAuditFixes.id, fixId), eq(siteAuditFixes.auditId, audit.id))).limit(1);
            if (!fix) return json(404, { error: 'Fix not found.' });
            target = 'social_media_manager';
            title = `A post with the new wording${fix.location ? ` (${plainLocation(fix.location)})` : ''}`;
            brief = stalledFixBrief(fix.afterText);
        } else {
            target = String(body.target || '');
            brief = String(body.brief || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
            title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
            if (!brief) return json(400, { error: 'brief required.' });
        }
        if (!(HANDOFF_TARGETS as readonly string[]).includes(target)) return json(400, { error: 'Unknown assistant.' });

        // Who it went to: this workspace's working assistant in that role (as the tab's `team` lists).
        const [who] = await db.select({ id: aiAssistants.id, name: aiAssistants.name }).from(aiAssistants).where(and(
            eq(aiAssistants.organisationId, orgId),
            eq(aiAssistants.isActive, true),
            sql`(${aiAssistants.configuration} ->> 'type') = ${target}`,
            sql`${aiAssistants.lifecycleStatus} <> 'archived'`,
        )).orderBy(aiAssistants.id).limit(1);
        // A rejection goes to nobody, so it needs no assistant in that role.
        if (!who && source !== 'rejected_idea') return json(400, { error: 'You don\'t have that assistant yet.' });

        try {
            const [row] = await db.insert(siteAuditBriefs).values({
                auditId: audit.id, organisationId: orgId, source, runId, handoffIndex, fixId,
                targetRole: target, targetAssistantId: who?.id ?? null, targetName: who?.name ?? null, title, brief, briefedBy: userId,
            }).onConflictDoNothing().returning();
            // Already actioned (a second click, or the other surface got there first) — not an error.
            return json(200, { brief: row ?? null, already: !row, assistantId: who?.id ?? null });
        } catch (err) {
            // Before db/z-mystery-shopper-rejected-ideas.sql the table's CHECK refuses the new source.
            if ((err as { code?: string })?.code === '23514' && source === 'rejected_idea') {
                return json(503, { error: 'Rejecting ideas isn\'t switched on yet — it needs a database update.', code: 'REJECT_UNAVAILABLE' });
            }
            if (!isMissingTable(err)) throw err;
            return json(503, { error: 'Briefs can\'t be recorded yet — the chat still opened.', code: 'BRIEFS_UNAVAILABLE' });
        }
    }

    if (action === 'unbrief') {
        const briefId = Number(body.briefId);
        if (!Number.isInteger(briefId) || briefId <= 0) return json(400, { error: 'briefId required.' });
        try {
            const [gone] = await db.delete(siteAuditBriefs)
                .where(and(eq(siteAuditBriefs.id, briefId), eq(siteAuditBriefs.organisationId, orgId)))
                .returning({ id: siteAuditBriefs.id });
            if (!gone) return json(404, { error: 'Brief not found.' });
            return json(200, { ok: true });
        } catch (err) {
            if (!isMissingTable(err)) throw err;
            return json(404, { error: 'Brief not found.' });
        }
    }

    return json(400, { error: 'Unknown action.' });
});
