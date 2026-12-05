import { Handler } from '@netlify/functions';
import { and, eq, gte, sql, count, inArray } from 'drizzle-orm';
import { notStillGenerating } from '../../src/utils/blog-still-generating';
import { getDb, withTenant } from '../../db/client';
import { aiAssistants, assistantRecords, blogPosts, campaignDecisions, campaignOrders, campaigns, contentGenerationJobs, goals, masterAssistants, newsletterIssues, scheduledPosts, siteAuditFixes, siteAuditRuns, siteAudits, userProfiles, visualBriefOptions, visualBriefs } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { filterToAccessible } from '../../src/utils/assistant-access';
import { RETENTION_DELETED_SQL_PATH } from '../../src/config/lead-retention';
import { getTimeMultipliers } from '../../src/utils/platform-config';
import { countRoiActivityByAssistant } from '../../src/utils/roi-activity';
import { parseRoiPeriod, roiPeriodStart } from '../../src/utils/roi-period';
import { summariseGoals, pickHeadlineGoal, type GoalSummary } from '../../src/utils/goal-summary';
import { getGoalMetric } from '../../src/config/goal-metrics';
import { withLambda } from '@netlify/aws-lambda-compat';
import { ensureMentor } from '../../src/utils/mentor-provision';
import { awaitingReview, reviewCardKey } from '../../src/utils/awaiting-review';
import { goalDeadlineOutcome } from '../../src/utils/goal-deadline';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };

    const db = getDb();
    // Assistants are org-owned & member-shared — list everything in the active organisation.
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    // The Business Mentor arrives on the first load once the business_mentor flag includes this
    // workspace (src/utils/mentor-provision.ts). Never while an admin is impersonating: that view is
    // read-only. Never throws.
    if (!ctx.impersonation) await ensureMentor(db, orgId, userId);

    try {
        // RLS-enforced: tenant-data queries run under withTenant (app_user + app.current_org).
        const allAssistants = await withTenant(orgId, (tx) => tx.select({
            id: aiAssistants.id,
            // The user's chosen name for THEIR assistant (e.g. "Sam") — stable, never follows a rename.
            name: aiAssistants.name,
            // The ROLE label (e.g. "Social Media Assistant"). master_assistants.name is the live
            // source and is admin-editable; ai_assistants.ai_assistant_job_role is only a snapshot
            // copied at hire time, so on its own it goes stale the moment an admin renames the role.
            // Legacy rows with no masterAssistantId keep the snapshot as a fallback.
            role: sql<string | null>`coalesce(${masterAssistants.name}, ${aiAssistants.aiAssistantJobRole})`,
            // roleKey drives the connection-relevance map (connection-map.js).
            // Stored in configuration.type at creation (onboarding.ts).
            roleKey: sql<string | null>`(${aiAssistants.configuration} ->> 'type')`,
            // The user's chosen icon colour (assistant detail → the swatch beside the name). Null
            // when they've never picked one, in which case every surface falls back to the same
            // id-derived colour — see src/config/assistant-colors.ts / window.AssistantColors.
            avatarColor: sql<string | null>`(${aiAssistants.configuration} ->> 'avatarColor')`,
            // The user's custom icon letter (null ⇒ the name's initial), same home as the colour.
            avatarLetter: sql<string | null>`(${aiAssistants.configuration} ->> 'avatarLetter')`,
            status: aiAssistants.provisioningStatus,
            isActive: aiAssistants.isActive,
            // Canonical lifecycle state machine (assistant-lifecycle-epic).
            lifecycleStatus: aiAssistants.lifecycleStatus,
        }).from(aiAssistants)
            .leftJoin(masterAssistants, eq(aiAssistants.masterAssistantId, masterAssistants.id))
            .where(eq(aiAssistants.organisationId, orgId)));
        // A teammate given some assistants sees only those (src/utils/assistant-access.ts).
        const assistants = filterToAccessible(ctx.assistantAccess, allAssistants);

        const assistantIds = assistants.map(a => a.id);

        // Issue #110: the "~Xh saved / £Y ROI" figures on these cards must match the assistant
        // detail page's Impact & ROI tab (get-assistant-metrics.ts) and the dashboard hero
        // (roi-stats.ts). All three now count through src/utils/roi-activity.ts, so they agree by
        // construction rather than by three copies of one formula being kept in step — which they
        // were not: each priced only posts + task runs, plus an org-wide `leads` count (Be More
        // Swan's own sales pipeline, not the tenant's) folded in when the org had a single
        // assistant. Every assistant filing its work to assistant_records scored zero.
        const period = parseRoiPeriod(event.queryStringParameters?.period);
        const periodStart = roiPeriodStart(period);

        // Run goals + post metrics + hourly rate in parallel
        const [goalRows, postRows, recordRows, blogRows, newsletterRows, activeJobRows, profileRow, mult, roiByAssistant, awaitingCardRows] = await Promise.all([
            // SMART Goals AC2.1.1 — the goal block on the dashboard / My Assistants card.
            //
            // Selects the ROWS rather than a GROUP BY tally. The card shows one headline goal with a
            // real progress bar ("12,000 / 20,000 followers"), which counts alone can never supply,
            // and the summary is then derived from the same rows in JS — so this stays ONE query, not
            // two. Bounded by the org's own goals, which is a handful per assistant.
            //
            // goals has no RLS (owner-path, like content_rules), so query it on the owner connection.
            assistantIds.length > 0
                ? db.select({
                    id: goals.id,
                    assistantId: goals.assistantId,
                    metricKey: goals.metricKey,
                    title: goals.title,
                    targetValue: goals.targetValue,
                    targetDate: goals.targetDate,
                    latestValue: goals.latestValue,
                    status: goals.status,
                    isPrimary: goals.isPrimary,
                    createdAt: goals.createdAt,
                  })
                    .from(goals)
                    .where(and(eq(goals.organisationId, orgId), eq(goals.isActive, true)))
                : Promise.resolve([] as any[]),

            // Per-assistant post counts grouped by status (draft|scheduled|published|…)
            assistantIds.length > 0
                ? db.select({
                    assistantId: scheduledPosts.assistantId,
                    status: scheduledPosts.status,
                    platform: scheduledPosts.platform,
                    c: sql<number>`count(*)::int`,
                  })
                  .from(scheduledPosts)
                  .where(and(
                      eq(scheduledPosts.organisationId, orgId),
                      inArray(scheduledPosts.assistantId, assistantIds),
                  ))
                  .groupBy(scheduledPosts.assistantId, scheduledPosts.status, scheduledPosts.platform)
                : Promise.resolve([] as { assistantId: number | null; status: string; platform: string; c: number }[]),

            // Per-assistant assistant_records counts, grouped by type + approval gate.
            //
            // ── Why this query exists ────────────────────────────────────────────────────────
            // The card's activity strip is built entirely from `postMetrics`, and it is gated on
            // `totalCreated > 0`. A Lead Generator publishes nothing, so that gate never opened:
            // its card showed a name, a status pill and a goal bar, while a Social Media Assistant
            // beside it showed created/scheduled/published, per-platform pills and ~Xh saved / £Y
            // ROI. The ROI half was the worst of it — roi-activity.ts has counted assistant_records
            // since 2026-08-16, so the figures existed and were simply never rendered, because the
            // only branch that renders them asks about POSTS.
            //
            // ⚠️ LIVE records only, matching every other lead surface (assistant-records.ts
            // defaults to ?retention=live). A lead the retention sweep has moved to Deleted is not
            // in the All leads tab's count, and a card that included it would disagree with the
            // page it links to. Same predicate, built from the same constant, never retyped.
            //
            // Grouped in ONE query for every assistant in the org, like postRows above — never one
            // query per assistant.
            assistantIds.length > 0
                ? db.select({
                    assistantId: assistantRecords.aiAssistantId,
                    recordType: assistantRecords.recordType,
                    approvalStatus: assistantRecords.approvalStatus,
                    c: sql<number>`count(*)::int`,
                  })
                  .from(assistantRecords)
                  .where(and(
                      eq(assistantRecords.organisationId, orgId),
                      inArray(assistantRecords.aiAssistantId, assistantIds),
                      // Byte-for-byte the predicate assistant-records.ts uses for ?retention=live,
                      // built from the same constant. `data` is unqualified because this select
                      // has no join — the same shape that query has.
                      sql`${sql.raw(`NULLIF(BTRIM(data #>> '${RETENTION_DELETED_SQL_PATH}'), '')`)} IS NULL`,
                  ))
                  .groupBy(assistantRecords.aiAssistantId, assistantRecords.recordType, assistantRecords.approvalStatus)
                : Promise.resolve([] as { assistantId: number; recordType: string; approvalStatus: string; c: number }[]),

            // Per-assistant blog_posts counts, grouped by status.
            //
            // ── Why this query exists ────────────────────────────────────────────────────────
            // Same shape of hole the recordRows query above was written to close, one role over. A
            // Blog Writer writes to blog_posts and NEVER to scheduled_posts or assistant_records, so
            // both existing strips were empty for it — and because the "~Xh saved / £Y ROI" footer
            // is rendered INSIDE the counts strip, a card with no counts also had no ROI line. The
            // ROI half was never missing from the data: roi-activity.ts has priced blog posts and
            // newsletter issues since 2026-08-20 and countRoiActivityByAssistant below already
            // returns them per assistant. It was behind a question about posts and records.
            //
            // Grouped in ONE query for the whole org, like postRows and recordRows.
            assistantIds.length > 0
                ? db.select({
                    assistantId: blogPosts.assistantId,
                    status: blogPosts.status,
                    c: sql<number>`count(*)::int`,
                  })
                  .from(blogPosts)
                  .where(and(
                      eq(blogPosts.organisationId, orgId),
                      inArray(blogPosts.assistantId, assistantIds),
                      // A draft still being written is not awaiting anyone's review yet — the card
                      // already shows its job as running. Same rule as the Blogs list.
                      notStillGenerating(),
                  ))
                  .groupBy(blogPosts.assistantId, blogPosts.status)
                : Promise.resolve([] as { assistantId: number | null; status: string; c: number }[]),

            // Per-assistant newsletter_issues counts, grouped by status. Newsletter issues mirror
            // blog posts deliberately (db/newsletter.sql shares the status vocabulary), so this is
            // the same query one table over — the only divergence is 'sent'/'sending' where blog
            // has 'published'/'publishing'.
            assistantIds.length > 0
                ? db.select({
                    assistantId: newsletterIssues.assistantId,
                    status: newsletterIssues.status,
                    c: sql<number>`count(*)::int`,
                  })
                  .from(newsletterIssues)
                  .where(and(
                      eq(newsletterIssues.organisationId, orgId),
                      inArray(newsletterIssues.assistantId, assistantIds),
                  ))
                  .groupBy(newsletterIssues.assistantId, newsletterIssues.status)
                : Promise.resolve([] as { assistantId: number | null; status: string; c: number }[]),

            // Operational signal (Epic 1 AC1.1.2): mid-flight generation jobs per assistant, same
            // "active" statuses the detail page's Recent Activity loader uses (get-assistant-activity.ts)
            // to drive the "Executing Task" sub-state. Mirrored here so the list card matches.
            assistantIds.length > 0
                ? db.select({ assistantId: contentGenerationJobs.assistantId, c: sql<number>`count(*)::int` })
                    .from(contentGenerationJobs)
                    .where(and(
                        eq(contentGenerationJobs.organisationId, orgId),
                        inArray(contentGenerationJobs.assistantId, assistantIds),
                        inArray(contentGenerationJobs.status, ['processing', 'queued', 'pending']),
                    ))
                    .groupBy(contentGenerationJobs.assistantId)
                : Promise.resolve([] as { assistantId: number | null; c: number }[]),

            // Hourly rate from the requesting user's profile preferences
            db.select({ preferences: userProfiles.preferences })
                .from(userProfiles)
                .where(eq(userProfiles.userId, userId))
                .limit(1),

            getTimeMultipliers(),

            // Every activity source, grouped per assistant, in four queries regardless of how
            // many assistants this org has. Includes archived ones: a card is rendered for them
            // and should still show the work they did before retirement — it is the org-level
            // AGGREGATE (roi-stats.ts) that excludes archived assistants, not the individual card.
            countRoiActivityByAssistant(db, {
                organisationId: orgId,
                assistantIds,
                windowStart: periodStart,
            }),
            // Social posts waiting for review, per assistant, counted as the Review Queue counts them:
            // one per CARD, over the same statuses (src/utils/awaiting-review.ts). Was pending_approval
            // ROWS from postRows above, which put "62" on the Dashboard beside 83 in Review (SWAN-4).
            assistantIds.length > 0
                ? db.select({
                    assistantId: scheduledPosts.assistantId,
                    c: sql<number>`count(DISTINCT ${reviewCardKey})::int`,
                  })
                  .from(scheduledPosts)
                  .where(and(
                      eq(scheduledPosts.organisationId, orgId),
                      inArray(scheduledPosts.assistantId, assistantIds),
                      awaitingReview(),
                  ))
                  .groupBy(scheduledPosts.assistantId)
                : Promise.resolve([] as { assistantId: number | null; c: number }[]),
        ]);

        // --- Goals summary + headline goal ---
        //
        // ⚠️ The previous version read `else if (r.status !== 'pending') s.offTrack++`, which swept
        // every non-pending, non-on_track status into the RED bucket. That was already wrong for
        // `data_disconnected` (a lapsed token rendered as a failing goal) and would have been worse
        // for `awaiting_update` — a revenue goal merely waiting on this month's figure showing as
        // "1 Off Track". Both are measurement gaps, not verdicts; summariseGoals keeps them apart.
        const goalsByAssistant = new Map<number, typeof goalRows>();
        for (const r of goalRows) {
            const list = goalsByAssistant.get(r.assistantId) ?? [];
            list.push(r);
            goalsByAssistant.set(r.assistantId, list);
        }

        const goalBlock = new Map<number, { summary: GoalSummary; headline: any | null }>();
        for (const [assistantId, rows] of goalsByAssistant) {
            const head = pickHeadlineGoal(rows);
            const metric = head ? getGoalMetric(head.metricKey) : undefined;
            goalBlock.set(assistantId, {
                summary: summariseGoals(rows.map((r: any) => ({ ...r, deadlineOutcome: goalDeadlineOutcome(r, getGoalMetric(r.metricKey)?.direction) }))),
                // Everything the card needs to draw one bar, resolved here so the client never has to
                // look a metric up — its catalog copy is only ever the metrics you may pick TODAY.
                headline: head ? {
                    id: head.id,
                    metricKey: head.metricKey,
                    title: head.title,
                    metricLabel: metric?.label ?? head.metricKey,
                    unit: metric?.unit ?? '',
                    // 'increase' | 'decrease' — the card's "N to go" line reads it (a cost goal is
                    // met by going DOWN, and "to go" would point the wrong way).
                    direction: metric?.direction ?? 'increase',
                    targetValue: head.targetValue,
                    latestValue: head.latestValue,
                    status: head.status,
                    targetDate: head.targetDate,
                    // 'reached' | 'missed' once the deadline has gone by — shown instead of the pace verdict.
                    deadlineOutcome: goalDeadlineOutcome(head, metric?.direction),
                    isPrimary: head.isPrimary,
                    isManual: metric?.source === 'manual',
                } : null,
            });
        }

        // --- Post metrics per assistant ---
        const PUBLISHED_STATUSES = new Set(['published']);
        const SCHEDULED_STATUSES = new Set(['scheduled', 'approved', 'pending_approval', 'in_review']);

        type PlatformMetric = { created: number; scheduled: number; published: number };
        const postMetrics = new Map<number, {
            totalCreated: number;
            totalScheduled: number;
            totalPublished: number;
            byPlatform: Record<string, PlatformMetric>;
        }>();

        // Operational signal: drafts awaiting the user (same status the detail page's
        // "Awaiting Human Review" sub-state reads via get-social-drafts?status=pending_approval).
        const pendingReviewCount = new Map<number, number>();

        for (const r of postRows) {
            if (r.assistantId == null) continue;
            const aId = r.assistantId;
            if (!postMetrics.has(aId)) {
                postMetrics.set(aId, { totalCreated: 0, totalScheduled: 0, totalPublished: 0, byPlatform: {} });
            }
            const m = postMetrics.get(aId)!;
            const p = r.platform || 'unknown';
            if (!m.byPlatform[p]) m.byPlatform[p] = { created: 0, scheduled: 0, published: 0 };

            // Every row counts as "created" (all statuses represent a post that was generated)
            m.totalCreated += r.c;
            m.byPlatform[p].created += r.c;

            if (SCHEDULED_STATUSES.has(r.status)) {
                m.totalScheduled += r.c;
                m.byPlatform[p].scheduled += r.c;
            }
            if (PUBLISHED_STATUSES.has(r.status)) {
                m.totalPublished += r.c;
                m.byPlatform[p].published += r.c;
            }
        }
        for (const r of awaitingCardRows) {
            if (r.assistantId != null && r.c) pendingReviewCount.set(r.assistantId, (pendingReviewCount.get(r.assistantId) || 0) + Number(r.c));
        }

        // --- Record metrics per assistant (data-hub roles) ---
        //
        // The record-shaped equivalent of postMetrics above. `primaryType` is the record type this
        // assistant has most of, and it is what the card labels its strip from — resolved from the
        // data rather than from roleKey deliberately, because roleKey is read out of
        // `configuration->>'type'` and a legacy or hand-edited row can carry one this endpoint has
        // never heard of. Counting what is actually there cannot produce a strip for a type the
        // assistant does not have.
        //
        // ⚠️ `cleared` is approved + scheduled, NOT approved alone. A lead whose outreach email
        // actually sent rests at 'scheduled' — that state is the chase reminder, not a pending send
        // (lead-generation.ts `send_outreach`) — so counting only 'approved' would make the number
        // FALL each time the assistant succeeded. This is the same two-state rule the Outreach
        // tab's Approved column and the qualified_leads goal both apply; see
        // src/config/lead-outreach-state.ts.
        type RecordMetric = { total: number; pending: number; cleared: number; rejected: number };
        const recordMetrics = new Map<number, Map<string, RecordMetric>>();
        for (const r of recordRows) {
            if (r.assistantId == null) continue;
            if (!recordMetrics.has(r.assistantId)) recordMetrics.set(r.assistantId, new Map());
            const byType = recordMetrics.get(r.assistantId)!;
            if (!byType.has(r.recordType)) byType.set(r.recordType, { total: 0, pending: 0, cleared: 0, rejected: 0 });
            const m = byType.get(r.recordType)!;
            m.total += r.c;
            if (r.approvalStatus === 'pending_approval') m.pending += r.c;
            if (r.approvalStatus === 'approved' || r.approvalStatus === 'scheduled') m.cleared += r.c;
            if (r.approvalStatus === 'rejected') m.rejected += r.c;

            // The status pill's "Awaiting Human Review" sub-state reads opSignals.pendingReview,
            // which was populated from pending_approval POSTS only — so a Lead Generator with 162
            // leads waiting on a human read "Idle". `lead_idea` is excluded for the same reason
            // roi-activity.ts excludes it: approving one produces the leads that are already
            // counted here, so including both bills one piece of work twice.
            if (r.approvalStatus === 'pending_approval' && r.recordType !== 'lead_idea') {
                pendingReviewCount.set(r.assistantId, (pendingReviewCount.get(r.assistantId) || 0) + r.c);
            }
        }

        // --- Long-form metrics per assistant (blog posts / newsletter issues) ---
        //
        // The third shape of activity strip. Kept as ONE code path over two tables because the two
        // are the same pipeline with different verbs: a draft is written, waits for a human, then
        // either goes out to a website or to a mailing list. Only the wording differs, and that is
        // carried by `kind` rather than by a second copy of this loop.
        //
        // ⚠️ `total` counts every row, INCLUDING rejected and archived ones — deliberately the same
        // rule postMetrics applies to scheduled_posts, where a rejected draft still counts as
        // "created". The assistant did write it. The ROI footer beneath uses the narrower
        // roi-activity.ts rule (discarded statuses excluded), exactly as it already does on a
        // Social Media Assistant card, so the two lines mean what they have always meant.
        //
        // The "in flight" bucket is the social SCHEDULED_STATUSES set plus this pipeline's own
        // mid-publish state ('publishing' / 'sending'). Those are transient — a card that dropped
        // them would show a post as neither waiting nor out.
        const LONGFORM_IN_FLIGHT = new Set([...SCHEDULED_STATUSES, 'publishing', 'sending']);
        const LONGFORM_AWAITING = {
            blog: new Set(['draft', 'pending_approval', 'in_review']),
            newsletter: new Set(['pending_approval', 'in_review']),
        };
        type LongformMetric = { kind: 'blog' | 'newsletter'; total: number; inFlight: number; delivered: number };
        const longformMetrics = new Map<number, LongformMetric>();

        const foldLongform = (
            rows: { assistantId: number | null; status: string; c: number }[],
            kind: 'blog' | 'newsletter',
            deliveredStatus: string,
        ) => {
            for (const r of rows) {
                if (r.assistantId == null) continue;
                let m = longformMetrics.get(r.assistantId);
                // An assistant only ever writes to one of the two tables, so the first `kind` seen
                // wins rather than the last — a stray row on the other table cannot relabel a
                // strip that is already describing the work this assistant actually does.
                if (!m) {
                    m = { kind, total: 0, inFlight: 0, delivered: 0 };
                    longformMetrics.set(r.assistantId, m);
                } else if (m.kind !== kind) {
                    continue;
                }
                m.total += r.c;
                if (LONGFORM_IN_FLIGHT.has(r.status)) m.inFlight += r.c;
                if (r.status === deliveredStatus) m.delivered += r.c;

                // Same fix the records loop above applies: the status pill's "Awaiting Human
                // Review" sub-state read pending_approval POSTS only, so a Blog Writer with a
                // dozen drafts waiting on a human said "Idle". The statuses are the ones the Review
                // Queue lists under To approve (RQ_BLOG_STATUSES / RQ_EMAIL_STATUSES in
                // workspace.html), so "32 Mira · Blogs" no longer sits beside 39 in Review (SWAN-4).
                if ((kind === 'blog' ? LONGFORM_AWAITING.blog : LONGFORM_AWAITING.newsletter).has(r.status)) {
                    pendingReviewCount.set(r.assistantId, (pendingReviewCount.get(r.assistantId) || 0) + r.c);
                }
            }
        };
        foldLongform(blogRows, 'blog', 'published');
        foldLongform(newsletterRows, 'newsletter', 'sent');

        const activeJobCount = new Map<number, number>();
        for (const r of activeJobRows) {
            if (r.assistantId == null) continue;
            activeJobCount.set(r.assistantId, r.c);
        }

        // --- Summary strips for the roles none of the three above describes ─────────────────────
        // The Campaign Assistant files mirrors (campaign_order / campaign_decision records), which the
        // records strip labelled "records / approved"; the Brand Designer files nothing those tables
        // hold, so its card had no strip at all (seen on the prod dashboard 2026-10-09). Each gets
        // its own three counts. Best-effort: a failure leaves the card exactly as it was before.
        // Decisions waiting are NOT added to pendingReview — their mirrors (pending_approval) were
        // already counted by the records loop above. Briefs waiting ARE added: nothing counted them.
        type SummaryMetrics = { kind: 'campaign' | 'brand' | 'site'; items: { n: number; label: string; attention?: boolean; title: string }[] };
        const summaryMetrics = new Map<number, SummaryMetrics>();
        // Only when someone HAS one of these roles: the pool is one connection, so every query here
        // runs in series ahead of the dashboard's cards — five round trips for a team with neither
        // role would be pure delay.
        const roleOf = (a: unknown) => (a as { roleKey?: string | null }).roleKey;
        const campIds = assistants.filter((a) => roleOf(a) === 'campaign_orchestrator').map((a) => a.id);
        const brandIds = assistants.filter((a) => roleOf(a) === 'brand_designer').map((a) => a.id);
        if (campIds.length || brandIds.length) {
            try {
                const none = Promise.resolve([] as any[]);
                const [camp, dec, ord, briefs, approved] = await Promise.all([
                    !campIds.length ? none : db.select({ assistantId: campaigns.aiAssistantId, c: sql<number>`count(*)::int` }).from(campaigns)
                        .where(and(eq(campaigns.organisationId, orgId), inArray(campaigns.aiAssistantId, campIds), inArray(campaigns.status, ['active', 'throttled'])))
                        .groupBy(campaigns.aiAssistantId),
                    !campIds.length ? none : db.select({ assistantId: campaigns.aiAssistantId, c: sql<number>`count(*)::int` }).from(campaignDecisions)
                        .innerJoin(campaigns, eq(campaigns.id, campaignDecisions.campaignId))
                        .where(and(eq(campaignDecisions.organisationId, orgId), inArray(campaigns.aiAssistantId, campIds), eq(campaignDecisions.status, 'pending')))
                        .groupBy(campaigns.aiAssistantId),
                    !campIds.length ? none : db.select({ assistantId: campaigns.aiAssistantId, c: sql<number>`count(*)::int` }).from(campaignOrders)
                        .innerJoin(campaigns, eq(campaigns.id, campaignOrders.campaignId))
                        .where(and(eq(campaignOrders.organisationId, orgId), inArray(campaigns.aiAssistantId, campIds), eq(campaignOrders.status, 'delivered')))
                        .groupBy(campaigns.aiAssistantId),
                    !brandIds.length ? none : db.select({
                        assistantId: visualBriefs.aiAssistantId,
                        total: sql<number>`count(*)::int`,
                        waiting: sql<number>`count(*) FILTER (WHERE ${visualBriefs.status} <> 'cancelled' AND EXISTS (SELECT 1 FROM visual_brief_options o WHERE o.brief_id = ${visualBriefs.id} AND o.status = 'proposed'))::int`,
                    }).from(visualBriefs)
                        .where(and(eq(visualBriefs.organisationId, orgId), inArray(visualBriefs.aiAssistantId, brandIds)))
                        .groupBy(visualBriefs.aiAssistantId),
                    !brandIds.length ? none : db.select({ assistantId: visualBriefs.aiAssistantId, c: sql<number>`count(*)::int` }).from(visualBriefOptions)
                        .innerJoin(visualBriefs, eq(visualBriefs.id, visualBriefOptions.briefId))
                        .where(and(eq(visualBriefOptions.organisationId, orgId), inArray(visualBriefs.aiAssistantId, brandIds), eq(visualBriefOptions.status, 'approved')))
                        .groupBy(visualBriefs.aiAssistantId),
                ]);
                const by = (rows: { assistantId: number | null; c: number }[]) => new Map(rows.map((x) => [x.assistantId as number, Number(x.c)]));
                const campN = by(camp), decN = by(dec), ordN = by(ord), apprN = by(approved);
                for (const a of assistants) {
                    if (roleOf(a) === 'campaign_orchestrator') {
                        summaryMetrics.set(a.id, { kind: 'campaign', items: [
                            { n: campN.get(a.id) ?? 0, label: 'running', title: 'Campaigns running now' },
                            { n: decN.get(a.id) ?? 0, label: 'decisions waiting', attention: (decN.get(a.id) ?? 0) > 0, title: 'Decisions waiting for your answer' },
                            { n: ordN.get(a.id) ?? 0, label: 'delivered', title: 'Pieces of work its campaigns commissioned and got back' },
                        ] });
                    }
                }
                for (const b of briefs) {
                    const id = b.assistantId as number;
                    const waiting = Number(b.waiting);
                    summaryMetrics.set(id, { kind: 'brand', items: [
                        { n: Number(b.total), label: Number(b.total) === 1 ? 'brief' : 'briefs', title: 'Briefs this assistant has been given' },
                        { n: waiting, label: 'waiting for you', attention: waiting > 0, title: 'Briefs with options waiting for you to choose' },
                        { n: apprN.get(id) ?? 0, label: 'approved', title: 'Pictures you approved into your library' },
                    ] });
                    if (waiting) pendingReviewCount.set(id, (pendingReviewCount.get(id) || 0) + waiting);
                }
            } catch (err) {
                console.error('[get-assistants] summary strips failed — cards keep their previous strips:', err);
            }
        }

        // The Mystery Shopper: its score, the fixes waiting for a decision (added to pendingReview —
        // they are what "Needs you" should send the user to), and the fixes a later check confirmed.
        // Same best-effort rule as above; only queried when someone has the role.
        const shopperIds = assistants.filter((a) => roleOf(a) === 'mystery_shopper').map((a) => a.id);
        if (shopperIds.length) {
            try {
                const rows = await db.select({
                    assistantId: siteAudits.aiAssistantId,
                    // The overall score across the pages it scores (FR#76); = the one page's score when it scores one.
                    score: sql<number | null>`coalesce(${siteAudits.overallScore}, ${siteAudits.currentScore})`,
                    waiting: sql<number>`(SELECT count(*) FROM ${siteAuditFixes} f JOIN ${siteAuditRuns} r ON r.id = f.run_id WHERE f.audit_id = ${siteAudits.id} AND f.status = 'open' AND r.status = 'done')::int`,
                    live: sql<number>`(SELECT count(*) FROM ${siteAuditFixes} f WHERE f.audit_id = ${siteAudits.id} AND f.status = 'done')::int`,
                }).from(siteAudits).where(and(eq(siteAudits.organisationId, orgId), inArray(siteAudits.aiAssistantId, shopperIds)));
                for (const r of rows) {
                    const waiting = Number(r.waiting) || 0;
                    summaryMetrics.set(r.assistantId, { kind: 'site', items: [
                        { n: r.score ?? 0, label: r.score === null ? 'not scored yet' : '/100 website score', title: 'Your website\'s latest score' },
                        { n: waiting, label: waiting === 1 ? 'fix to decide' : 'fixes to decide', attention: waiting > 0, title: 'Suggested fixes you have not decided on' },
                        { n: Number(r.live) || 0, label: 'fixes live', title: 'Fixes a later check confirmed are on your site' },
                    ] });
                    if (waiting) pendingReviewCount.set(r.assistantId, (pendingReviewCount.get(r.assistantId) || 0) + waiting);
                }
            } catch (err) {
                console.error('[get-assistants] Mystery Shopper strip failed — card keeps its previous strip:', err);
            }
        }

        // --- Hourly rate & ROI ---
        const prefs = (profileRow[0]?.preferences as Record<string, any>) || {};
        const hourlyRateGbp = prefs.hourlyRateGbp ? parseFloat(String(prefs.hourlyRateGbp)) : null;

        // Assemble final response
        const withMetrics = assistants.map(a => {
            const pm = postMetrics.get(a.id) || { totalCreated: 0, totalScheduled: 0, totalPublished: 0, byPlatform: {} };

            // Same module, same window as get-assistant-metrics.ts and roi-stats.ts, so this card
            // agrees with the assistant detail page's Impact & ROI tab and sums into the hero.
            const hoursSaved = roiByAssistant.get(a.id)?.hoursSaved ?? 0;
            const gbpSaved = hourlyRateGbp ? parseFloat((hoursSaved * hourlyRateGbp).toFixed(2)) : null;

            // The record type this assistant has most of, plus its counts — null for a role that
            // files nothing (social/blog), which is how the card decides which strip to draw.
            // `lead_idea` is never the primary type: it is scaffolding for producing leads, and a
            // card headlining "3 lead ideas" over an assistant holding 162 leads would describe
            // the wrong work.
            const byType = recordMetrics.get(a.id);
            let recordMetric: { recordType: string } & RecordMetric | null = null;
            if (byType) {
                for (const [recordType, m] of byType) {
                    if (recordType === 'lead_idea') continue;
                    if (!recordMetric || m.total > recordMetric.total) recordMetric = { recordType, ...m };
                }
            }
            return {
                ...a,
                goalSummary: goalBlock.get(a.id)?.summary ?? summariseGoals([]),
                headlineGoal: goalBlock.get(a.id)?.headline ?? null,
                postMetrics: {
                    ...pm,
                    hoursSaved,
                    gbpSaved,
                    hourlyRateSet: hourlyRateGbp !== null,
                },
                // Present only for roles that file records. The card renders one strip or the
                // other, never both — see generateAssistantCardHTML in assistants.js.
                recordMetrics: recordMetric,
                // Present only for the long-form roles (Blog Writer, Email Marketing Assistant). Third
                // and last of the mutually exclusive strips; `kind` tells the card which nouns to
                // use. Null for every other role.
                longformMetrics: longformMetrics.get(a.id) ?? null,
                // Campaign Assistant / Brand Designer: their own three counts (see above). When set,
                // the card draws THIS strip and not the generic records one.
                summaryMetrics: summaryMetrics.get(a.id) ?? null,
                // Feeds the same "working" sub-state refinement (Executing Task / Awaiting
                // Human Review / Idle) the assistant-detail pill uses, so the list card matches.
                opSignals: {
                    activeJobCount: activeJobCount.get(a.id) || 0,
                    pendingReview: pendingReviewCount.get(a.id) || 0,
                },
            };
        });

        return { statusCode: 200, body: JSON.stringify({ assistants: withMetrics }) };
    } catch (e) {
        console.error("Fetch Assistants Error:", e);
        return { statusCode: 500, body: JSON.stringify({ error: 'Database error' }) };
    }
});