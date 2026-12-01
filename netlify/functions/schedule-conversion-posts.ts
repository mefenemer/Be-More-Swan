// netlify/functions/schedule-conversion-posts.ts
// US-SMM (AC7): Periodic conversion-post scheduler.
//
// Conversion posts ("path-to-working-with-me" posts built around the assistant's offerings) were
// previously only produced on demand or woven into normal posts. This daily cron enqueues ONE
// conversion-type generation job per eligible Social Media Manager assistant on a steady cadence
// (default: at most one per 7 days), so the funnel gets a regular direct-CTA post without spamming.
//
// Migration-free: reuses the existing content_generation_jobs pipeline (trigger_type='conversion',
// already honoured by process-content-jobs.ts) and reads cadence from onboarding_context.
//
// Schedule: "0 7 * * *" (07:00 UTC daily — just after draft-horizon-fill at 06:00).

import { loadOfferingsText } from '../../src/utils/org-products';
import { usualPostingFor } from '../../src/utils/campaign-usual-posting';
import { Handler } from '@netlify/functions';
import { and, eq, desc, sql, inArray } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { getDb } from '../../db/client';
import { aiAssistants, masterAssistants, aiBlueprints, contentGenerationJobs } from '../../db/schema';
import { createNotification } from '../../src/utils/notify';
import { postsPerWeekFor } from '../../src/config/posting-cadence';
import { SMM_ROLE_KEYS } from '../../src/constants/roles';
import { withLambda } from '@netlify/aws-lambda-compat';
import { resolveConnectedDraftPlatforms } from '../../src/utils/auto-publish-runtime';

// At most one scheduled conversion post per assistant per this many days. Tunable; a conversion
// post is a direct ask, so it should stay infrequent relative to value-first content.
const CONVERSION_INTERVAL_DAYS = 7;

/**
 * The conversion job's row. Issue #101 (prod, 2026-11-30): it was queued with no `platforms` list,
 * and process-content-jobs drafts a job without one for a SINGLE platform — so the weekly sales post
 * went to Instagram only while every planned post went to Instagram, Facebook and LinkedIn. Now it
 * carries the same fan-out a planned draft does: the list when there is one, and one cross-post group
 * when it names 2+ platforms. An empty list keeps the old single-platform fallback.
 */
export function conversionJobValues(opts: {
    jobId: string;
    blueprintId: number;
    assistant: { id: number; organisationId: number; userId: number };
    targetPlatforms: string[];
}) {
    const platforms = [...new Set(opts.targetPlatforms)];
    return {
        jobId: opts.jobId,
        blueprintId: opts.blueprintId,
        assistantId: opts.assistant.id,
        organisationId: opts.assistant.organisationId,
        userId: opts.assistant.userId,
        status: 'queued',
        attempt: 0,
        maxAttempts: 3,
        triggerType: 'conversion',
        platform: null,
        platforms: platforms.length ? platforms : null,
        crosspostGroupId: platforms.length > 1 ? randomUUID() : null,
    };
}

export default withLambda(async (event) => {
    // Allow scheduled invocations and manual POST (for testing), matching draft-horizon-fill.
    if (event.httpMethod !== 'POST' && !(event as { schedule?: unknown }).schedule) {
        return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
    }

    const db = getDb();
    const now = new Date();
    const intervalAgo = new Date(now.getTime() - CONVERSION_INTERVAL_DAYS * 24 * 60 * 60 * 1000);

    // Active Social Media Manager assistants + their onboarding context (cadence + offerings).
    const smmAssistants = await db
        .select({
            id: aiAssistants.id,
            userId: aiAssistants.userId,
            organisationId: aiAssistants.organisationId,
            name: aiAssistants.name,
            onboardingContext: aiAssistants.onboardingContext,
            // The per-assistant platform switches' connection-id half (assistant-platform-selection.ts).
            configuration: aiAssistants.configuration,
        })
        .from(aiAssistants)
        .innerJoin(masterAssistants, eq(aiAssistants.masterAssistantId, masterAssistants.id))
        .where(and(
            eq(aiAssistants.isActive, true),
            inArray(masterAssistants.roleKey, SMM_ROLE_KEYS),
        ));

    let enqueued = 0;
    const skipped: Record<string, number> = { no_offerings: 0, on_demand: 0, recent_conversion: 0, no_blueprint: 0, blocking_gaps: 0, campaign_running: 0 };

    for (const assistant of smmAssistants) {
        const ctx = (assistant.onboardingContext as Record<string, unknown>) ?? {};

        // Need offerings to build a conversion post around; otherwise there's nothing to convert toward.
        // Products come from Business Information ▸ Products & Services (src/utils/org-products.ts).
        const serviceOfferings = await loadOfferingsText(db, assistant.organisationId, ctx.service_offerings);
        if (!serviceOfferings.trim()) { skipped.no_offerings++; continue; }

        // Respect cadence — don't schedule for on-demand assistants.
        if (postsPerWeekFor(ctx.posting_frequency) <= 0) { skipped.on_demand++; continue; }

        // A live campaign that asks usual posting to make way or pause also holds the standing sales
        // post — a "buy now" in the middle of someone else's message is exactly the dilution the
        // setting exists to stop (campaign-usual-posting.ts). Resumes when the campaign ends.
        if ((await usualPostingFor(db, assistant.organisationId, 'social')).mode !== 'normal') { skipped.campaign_running++; continue; }

        // Cadence guard: skip if a conversion job was created within the interval, or one is still
        // queued/processing (avoid piling up if a worker is backed up).
        const [recent] = await db
            .select({ id: contentGenerationJobs.id })
            .from(contentGenerationJobs)
            .where(and(
                eq(contentGenerationJobs.assistantId, assistant.id),
                eq(contentGenerationJobs.triggerType, 'conversion'),
                // ⚠️ `.toISOString()`, NOT the Date — a raw template binds its values as-is and
                // postgres-js throws ERR_INVALID_ARG_TYPE on a Date during Bind. The eq() predicates
                // above are safe with a Date; this one is not, and nothing in the types says so.
                sql`(${contentGenerationJobs.createdAt} >= ${intervalAgo.toISOString()} OR ${contentGenerationJobs.status} IN ('queued','processing'))`,
            ))
            .limit(1);
        if (recent) { skipped.recent_conversion++; continue; }

        // Resolve the latest blueprint; skip if missing or it has blocking gaps (mirror generate-post).
        const [bp] = await db
            .select({ id: aiBlueprints.id, missingFields: aiBlueprints.missingFields })
            .from(aiBlueprints)
            .where(and(eq(aiBlueprints.assistantId, assistant.id), eq(aiBlueprints.organisationId, assistant.organisationId)))
            .orderBy(desc(aiBlueprints.compiledAt))
            .limit(1);
        if (!bp) { skipped.no_blueprint++; continue; }

        const blockingGaps = ((bp.missingFields as Array<{ severity: string }>) || []).filter(f => f.severity === 'blocking');
        if (blockingGaps.length > 0) { skipped.blocking_gaps++; continue; }

        // Enqueue the conversion generation job — process-content-jobs picks it up next tick. For every
        // platform the assistant drafts for, exactly as a planned draft is (schedule-gap-fill.ts).
        const targetPlatforms = await resolveConnectedDraftPlatforms(db, assistant.organisationId, {
            onboardingContext: assistant.onboardingContext,
            configuration: assistant.configuration,
        });
        const jobId = randomUUID();
        await db.insert(contentGenerationJobs).values(conversionJobValues({
            jobId,
            blueprintId: bp.id,
            assistant,
            targetPlatforms,
        }));

        await createNotification(db, 'post_generation_queued_conversion', {
            userId: assistant.userId,
            context: { assistant: { name: assistant.name } },
            metadata: { jobId, triggerType: 'conversion', assistantId: assistant.id },
        });

        enqueued++;
    }

    return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ran: true, assistantsChecked: smmAssistants.length, conversionJobsEnqueued: enqueued, skipped }),
    };
});
