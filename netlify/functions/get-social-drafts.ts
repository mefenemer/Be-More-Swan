// netlify/functions/get-social-drafts.ts
// US-SMM-3.4.1: Returns scheduled_posts with status='pending_approval' for the authenticated org.

import { Handler } from '@netlify/functions';
import { eq, and, or, sql, desc, inArray } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { scheduledPosts, aiAssistants, postIdeaSuggestions, organisations, scheduledPostAssets, contentAssets, postRenderJobs, orchestrationRuns, postInsights } from '../../db/schema';
import { RESULTS_PLATFORMS, postResultsView, resultsExpectation, type PostResults } from '../../src/utils/post-results';
import { resolvePostMedia, isVideoMedia, presignR2Get, resolvePostMediaList } from '../../src/utils/social-publish';
import { requireTenant } from '../../src/utils/tenant';
import { requesterNamesForJobIds, requesterNamesForVideoPosts } from '../../src/utils/requested-by';
import { withLambda } from '@netlify/aws-lambda-compat';
import { displayCaption } from '../../src/utils/model-json';
import { diagnosePostFailure } from '../../src/utils/post-failure-diagnosis';
import { PLATFORM_FORMATS } from '../../src/config/platform-formats';
import { REVIEW_QUEUE_STATUS_FAMILIES } from '../../src/config/post-status';
import { readVideoEdit, renderableClips } from '../../src/lib/video-edit';
import { masterRatioFor } from '../../src/lib/post-render';
import { reframeRatioFor } from '../../src/utils/format-router';
import { customerRenderError } from '../../src/utils/render-error-message';
import { notFromArchivedAssistant } from '../../src/utils/archived-assistant-drafts';
import { contentfulDraft } from '../../src/utils/awaiting-review';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };

    try {
        const db = getDb();

        // Resolve the *active* organisation from the session (re-verifying membership),
        // not the user's first membership — multi-org users were getting the wrong tenant.
        const ctx = await requireTenant(event, db);
        if ('error' in ctx) return ctx.error;
        const organisationId = ctx.organisationId;

        const statusFilter = event.queryStringParameters?.status || 'pending_approval';
        const assistantIdFilter = event.queryStringParameters?.assistantId
            ? Number(event.queryStringParameters.assistantId)
            : null;
        // `sort=publish`: soonest go-out time first — what an owner approving "this week's posts"
        // needs. The default stays newest-drafted first for every other caller. Applied to the page
        // keys AND the rows, or a page boundary would be cut in one order and drawn in the other.
        const byPublish = event.queryStringParameters?.sort === 'publish';
        const pageOrder = byPublish
            ? [sql`${scheduledPosts.publishDate} ASC NULLS LAST`, desc(scheduledPosts.generatedAt)]
            : [desc(scheduledPosts.generatedAt)];

        // ── Paging is OPT-IN, and it pages by GROUP ─────────────────────────────────────────────
        // Opt-in because eleven other callers hit this endpoint expecting the whole list — the post
        // editor's own refetch among them (_pceRefetchPostGroup). Silently defaulting to a page
        // would mean a post edited from position 11 was no longer in the response, so its cache
        // entry would never update and the reviewer would keep seeing the pre-save card.
        //
        // By group because a cross-post is one row PER PLATFORM sharing a crosspost_group_id, and
        // the Review Queue collapses those into a single card. A row-level LIMIT would cut a group
        // in half — Facebook on page 1, its LinkedIn sibling on page 2 — and render the same post
        // as two different cards, each claiming to be the whole thing.
        // Whether the caller opted in is decided by the PRESENCE of the param, never by a number
        // derived from it. `Math.max(1, Number(undefined) || 0)` is 1, not 0 — so clamping first and
        // then testing `pageSize > 0` made every unpaged caller a paged one asking for a single
        // group. The workspace queue looked fine because it sends limit explicitly; everything that
        // does not (the assistant-detail Review tab, the column counts, _pceRefetchPostGroup) got
        // exactly one post back.
        const rawLimit = event.queryStringParameters?.limit;
        const paged = rawLimit !== undefined && rawLimit !== null && rawLimit !== '';
        const pageSize = paged ? Math.min(50, Math.max(1, Number(rawLimit) || 10)) : 0;
        const pageOffset = Math.max(0, Number(event.queryStringParameters?.offset) || 0);

        // ── Three filters are FAMILIES, not statuses ────────────────────────────────────────────
        // The column they back covers more than one lifecycle value, and the expansion lives in
        // src/config/post-status.ts so that the Review Queue's columns and the assistant Overview's
        // Created / Scheduled / Published tiles (get-assistant-metrics.ts) read the SAME lists:
        //
        //   'pending_approval' → AWAITING_REVIEW: pending_approval + in_review. score-post-confidence
        //                 routes an amber/red caption to 'in_review', and that is a resting state
        //                 meaning "a human must look at this" — the Review column asked for
        //                 'pending_approval' alone, so those posts were counted as awaiting review on
        //                 the Autopilot card and listed nowhere.
        //   'scheduled'  → BOOKED: approved + scheduled + publishing + paused + paused_credits. This
        //                 column read ['scheduled','paused_credits'], so a post paused because its
        //                 connection died (refresh-social-tokens / refresh-meta-tokens /
        //                 publish-instagram all write 'paused') or one caught mid-publish was in the
        //                 Scheduled TILE and in no tab — the mismatch the user sees as "the card
        //                 totals don't match the tabs".
        //   'archived'   → rejected + cancelled. Both mean "not going out"; they differ only in who
        //                 stopped it. The column read 'rejected' alone, so cancelled posts were
        //                 reachable from nowhere in the product.
        //
        // Anything else is an exact status match, as before.
        const family = REVIEW_QUEUE_STATUS_FAMILIES[statusFilter];

        // ── A draft someone actually built belongs in the Review queue ──────────────────────────
        // The composer creates its row BLANK, so create-manual-post stamps it 'draft' — and 'draft'
        // is in no family here, on no calendar and in no column. That is right for the empty shell a
        // composer needs to exist before it can open, and catastrophic once someone has spent an hour
        // in it: four clips, a cut, five text boxes, all saved to a row that nothing can show them
        // again. Closing the composer looked like losing the work. It was reported exactly that way.
        //
        // A promotion on write would fix the next one and not the ones already stranded, so the
        // read side is widened too: a 'draft' with a caption or media is shown as awaiting review,
        // which is what it is. A blank one stays hidden, and archive-cleanup still sweeps it at
        // seven days — that sweep already requires no media, so nothing with work in it is at risk.
        // The definition lives in src/utils/awaiting-review.ts so get-assistants' per-assistant count
        // is the same set (SWAN-4).
        const awaitingReview = statusFilter === 'pending_approval';

        const baseWhere = and(
            eq(scheduledPosts.organisationId, organisationId),
            family
                ? (awaitingReview
                    ? or(inArray(scheduledPosts.status, family as unknown as string[]), contentfulDraft())
                    : inArray(scheduledPosts.status, family as unknown as string[]))
                : eq(scheduledPosts.status, statusFilter),
            ...(assistantIdFilter ? [eq(scheduledPosts.assistantId, assistantIdFilter)] : []),
            // An archived assistant's drafts are waiting on nobody (src/utils/archived-assistant-drafts.ts).
            // Except on that assistant's own page, which is where a reinstate decision is made.
            ...(awaitingReview && !assistantIdFilter ? [notFromArchivedAssistant()] : []),
        );

        // Which post ids make up this page. Two narrow columns, no joins and no presigned URLs —
        // the expensive part of this endpoint is resolving media per row, and that is exactly what
        // paging exists to avoid doing 50 times to show 10 cards.
        let pageIds: number[] | null = null;
        let groupTotal = 0;
        if (paged) {
            const keys = await db
                .select({
                    id: scheduledPosts.id,
                    crosspostGroupId: scheduledPosts.crosspostGroupId,
                })
                .from(scheduledPosts)
                .where(baseWhere)
                .orderBy(...pageOrder);

            // Same key as the browser's _rqGroupKey, so the server's idea of "one card" and the
            // client's cannot disagree about where a page ends.
            //
            // ⚠️ The STATUS is not part of it. It used to be, described as a no-op because "a render
            // pass is single-status" — which stopped being true the moment three columns started
            // requesting status FAMILIES. A dead Instagram connection pauses only the Instagram row
            // of a cross-post (publish-instagram.ts updates by connection_id), so the Scheduled
            // column really does return one post's rows in two states; keying on status split it
            // into two identical-looking cards and made the column's own total disagree with the
            // Overview tile, which has always counted one cross-post as one post. The card renders
            // per-platform state instead (rqRenderSocialCard).
            const order: string[] = [];
            const byKey = new Map<string, number[]>();
            for (const r of keys) {
                const key = r.crosspostGroupId ? `g:${r.crosspostGroupId}` : `id:${r.id}`;
                if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
                byKey.get(key)!.push(r.id);
            }
            groupTotal = order.length;
            pageIds = order.slice(pageOffset, pageOffset + pageSize).flatMap(k => byKey.get(k)!);
            // A page past the end has no ids; short-circuit rather than send `inArray(id, [])`.
            if (pageIds.length === 0) {
                return {
                    statusCode: 200,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ drafts: [], total: groupTotal, hasMore: false }),
                };
            }
        }

        const drafts = await db
            .select({
                id: scheduledPosts.id,
                platform: scheduledPosts.platform,
                caption: scheduledPosts.caption,
                hashtags: scheduledPosts.hashtags,
                suggestedMediaDescription: scheduledPosts.suggestedMediaDescription,
                contentAssetIds: scheduledPosts.contentAssetIds,
                conflictNotice: scheduledPosts.conflictNotice,
                mediaMissing: scheduledPosts.mediaMissing,
                mediaMissingNote: scheduledPosts.mediaMissingNote,
                status: scheduledPosts.status,
                triggerType: scheduledPosts.triggerType,
                // Origin attribution for the Review Queue's pill. trigger_type alone can't tell the
                // whole story: a draft regenerated after a rejection inherits its parent's trigger,
                // and a human-written post is identified by who owns it, not by how it was made.
                isRevised: scheduledPosts.isRevised,
                ownerLabel: scheduledPosts.ownerLabel,
                publishDate: scheduledPosts.publishDate,
                generatedAt: scheduledPosts.generatedAt,
                assistantId: scheduledPosts.assistantId,
                jobId: scheduledPosts.jobId,
                crosspostGroupId: scheduledPosts.crosspostGroupId,
                rejectionReason: scheduledPosts.rejectionReason,
                rejectedAt: scheduledPosts.rejectedAt,
                // Failure state — without these a 'failed' post surfaces in the Content Library with
                // no explanation and no way back into the queue (Request 6).
                failureReason: scheduledPosts.failureReason,
                attemptCount: scheduledPosts.attemptCount,
                retryAt: scheduledPosts.retryAt,
                ctaText: scheduledPosts.ctaText,
                linkUrl: scheduledPosts.linkUrl,
                postFormat: scheduledPosts.postFormat,
                publishedAt: scheduledPosts.publishedAt,
                platformPostUrl: scheduledPosts.platformPostUrl,
                // Who it went out as — tells a Company Page post (results ingested) from a personal-profile one (none).
                platformAuthorUrn: scheduledPosts.platformAuthorUrn,
                disclosureFooterDisabled: scheduledPosts.disclosureFooterDisabled,
                imageOverlays: scheduledPosts.imageOverlays,
                // The CLEAN pre-bake picture. The editor paints image_overlays as a live layer over
                // whatever preview this endpoint hands back, so it must never hand back the already
                // flattened copy — see previewAssetIds below.
                overlayBaseAssetId: scheduledPosts.overlayBaseAssetId,
                audioOverlays: scheduledPosts.audioOverlays,
                // Phase 4 video overlay render state. Every publisher claims only rows where this is
                // NULL or 'done', so a post stuck at 'pending'/'rendering'/'failed' will NEVER go out
                // — and without it on the card the reviewer has no way to see that. It is the one
                // post state that is invisible from the outside: status still reads 'scheduled'.
                renderStatus: scheduledPosts.renderStatus,
                // The chosen post format ('ig_reel', 'x_poll'…). Drives the editor's whole layout —
                // aspect ratio, media kind, slide count, character cap. See src/config/post-formats.ts.
                formatKey: scheduledPosts.formatKey,
                assistantName: aiAssistants.name,
                // When this draft was generated from a user-suggested idea, surface the original
                // idea text on the card so the reviewer can see what it was built from (closes the
                // loop between "Suggest an idea" and the draft now awaiting review).
                originIdea: postIdeaSuggestions.idea,
            })
            .from(scheduledPosts)
            .leftJoin(aiAssistants, eq(aiAssistants.id, scheduledPosts.assistantId))
            .leftJoin(postIdeaSuggestions, eq(postIdeaSuggestions.usedPostId, scheduledPosts.id))
            // baseWhere carries the org/status/assistant filter — including the 'paused_credits'
            // rule (X posts waiting on next month's allowance are scheduled posts, not failures, so
            // the Scheduled tab must show them). On a paged request the id list narrows it to this
            // page's groups, which is the only difference between the two modes.
            .where(paged ? and(baseWhere, inArray(scheduledPosts.id, pageIds!)) : baseWhere)
            .orderBy(...pageOrder)
            // Unpaged callers keep the original ceiling. Paged ones are already bounded by pageIds,
            // and a cross-post group can be several rows wide, so a flat 50 could truncate the last
            // group of a page — the exact split this pages by group to avoid.
            .limit(paged ? pageIds!.length : 50);

        // Why a failed video render failed. Only for the drafts actually in that state, in one query
        // — "the render failed" alone tells a reviewer nothing they can act on, and this is a dead
        // end for the post until someone does. Best-effort: no message just means a bare warning.
        const renderErrors = new Map<number, string>();
        const failedRenderIds = drafts.filter(d => d.renderStatus === 'failed').map(d => d.id);
        if (failedRenderIds.length) {
            try {
                const rows = await db
                    .select({ postId: postRenderJobs.postId, errorMessage: postRenderJobs.errorMessage, createdAt: postRenderJobs.createdAt })
                    .from(postRenderJobs)
                    .where(inArray(postRenderJobs.postId, failedRenderIds))
                    .orderBy(desc(postRenderJobs.createdAt));
                // Newest first, so the first row per post wins — a retried post has several.
                for (const r of rows) {
                    if (r.errorMessage && !renderErrors.has(r.postId)) renderErrors.set(r.postId, r.errorMessage);
                }
            } catch (err) {
                // db/post-render-jobs.sql not applied in this environment — degrade to a bare
                // warning rather than emptying the review queue.
                console.warn('[get-social-drafts] render-error lookup skipped:', err instanceof Error ? err.message : err);
            }
        }

        // A published post's own results (impressions, reach, reactions, comments, shares), for the
        // "Posted" note — the numbers the scheduled ingests save into post_insights, which nothing on
        // the post itself showed before (LinkedIn Standard-tier review, 2026-11-19). One query, only
        // for published posts on a platform with an ingest. Best-effort: no row = "results come later".
        const results = new Map<number, PostResults>();
        const publishedIds = drafts.filter(d => d.status === 'published' && (RESULTS_PLATFORMS as readonly string[]).includes(String(d.platform))).map(d => d.id);
        if (publishedIds.length) {
            try {
                const rows = await db
                    .select({
                        postId: postInsights.scheduledPostId, impressions: postInsights.impressions, reach: postInsights.reach,
                        likes: postInsights.likes, comments: postInsights.comments, shares: postInsights.shares,
                        videoViews: postInsights.videoViews, fetchedAt: postInsights.fetchedAt,
                    })
                    .from(postInsights)
                    .where(and(inArray(postInsights.scheduledPostId, publishedIds), eq(postInsights.organisationId, organisationId)));
                for (const r of rows) if (r.postId != null) results.set(r.postId, postResultsView(r));
            } catch (err) {
                console.warn('[get-social-drafts] results lookup skipped:', err instanceof Error ? err.message : err);
            }
        }

        // Which assistant handed off to produce an orchestration draft. Only looked up for the
        // drafts actually in that state — hand-offs are rare, so this stays off the hot path rather
        // than adding two more joins to the main query for a column almost every row leaves null.
        // Best-effort: without it the card falls back to a generic "Team hand-off" pill.
        const handoffFrom = new Map<number, string>();
        const handoffJobIds = drafts.filter(d => d.triggerType === 'orchestration' && d.jobId).map(d => d.jobId!);
        if (handoffJobIds.length) {
            try {
                const rows = await db
                    .select({ jobId: orchestrationRuns.targetJobId, sourceName: aiAssistants.name })
                    .from(orchestrationRuns)
                    .leftJoin(aiAssistants, eq(aiAssistants.id, orchestrationRuns.sourceAssistantId))
                    .where(and(
                        eq(orchestrationRuns.organisationId, organisationId),
                        inArray(orchestrationRuns.targetJobId, handoffJobIds),
                    ));
                const byJob = new Map(rows.filter(r => r.jobId && r.sourceName).map(r => [r.jobId!, r.sourceName!]));
                for (const d of drafts) {
                    const name = d.jobId ? byJob.get(d.jobId) : undefined;
                    if (name) handoffFrom.set(d.id, name);
                }
            } catch (err) {
                console.warn('[get-social-drafts] hand-off source lookup skipped:', err instanceof Error ? err.message : err);
            }
        }

        // Which colleague ASKED for each draft (src/utils/requested-by.ts): a Campaign Assistant order,
        // traced through the job, or — for an orchestration draft — the assistant that handed off.
        // Feeds the second pill on the card ("Requested by Lyra" beside "Created by Marvin").
        const orderRequesters = await requesterNamesForJobIds(db, organisationId, drafts.map(d => d.jobId));
        // A Video Producer video has no job: its campaign order or source post is on the video project.
        const videoRequesters = await requesterNamesForVideoPosts(db, organisationId,
            drafts.filter(d => !d.jobId && d.postFormat === 'video').map(d => ({ id: d.id, crosspostGroupId: d.crosspostGroupId })));

        // Which of these drafts carry an editable branded text card. One query for the whole page
        // rather than one per draft — this only drives whether an "Edit card" button appears, and
        // it must not cost 50 round-trips to find out.
        const brandCards = new Map<number, { assetId: number; headline: string | null; renderParams: unknown }>();
        // The same cards by ASSET: a carousel of cards (make-carousel) has one per slide, and each slide
        // opens in the card editor on its own (edit-brand-card's assetId).
        const cardsByAsset = new Map<number, { assetId: number; headline: string | null; renderParams: unknown }>();
        if (drafts.length) {
            try {
                const rows = await db
                    .select({
                        postId: scheduledPostAssets.scheduledPostId,
                        assetId: contentAssets.id,
                        headline: contentAssets.prompt,
                        renderParams: contentAssets.renderParams,
                    })
                    .from(scheduledPostAssets)
                    .innerJoin(contentAssets, eq(contentAssets.id, scheduledPostAssets.contentAssetId))
                    .where(and(
                        inArray(scheduledPostAssets.scheduledPostId, drafts.map((d) => d.id)),
                        eq(contentAssets.provider, 'brand_card'),
                    ));
                for (const r of rows) {
                    const card = { assetId: r.assetId, headline: r.headline, renderParams: r.renderParams };
                    brandCards.set(r.postId, card);
                    cardsByAsset.set(r.assetId, card);
                }
            } catch (err) {
                // A missing render_params column (migration not yet applied) must degrade to "no
                // edit button", never to an empty review queue.
                console.warn('[get-social-drafts] brand-card lookup skipped:', err instanceof Error ? err.message : err);
            }
        }

        // ── Audio clips on these drafts ──────────────────────────────────────────────────────────
        // The saved arrangement is just asset ids and times; the editor needs something it can PLAY
        // and a name to put on the track. Resolved for the whole page in one query + one presign per
        // distinct asset, not per clip: the same voice note is usually on several platform siblings,
        // and presigning it once per sibling would be three signatures for one file.
        //
        // Best-effort throughout. A clip whose asset has been deleted is dropped rather than handed
        // to the editor as an unplayable row — the arrangement it came from is still on the post, and
        // save-post-audio would reject the dead id anyway.
        const audioAssets = new Map<number, { name: string; url: string | null }>();
        if (drafts.length) {
            const audioIds = [...new Set(
                drafts.flatMap(d => (Array.isArray(d.audioOverlays) ? d.audioOverlays as Array<{ assetId?: unknown }> : []))
                    .map(a => Number(a?.assetId))
                    .filter(id => Number.isInteger(id) && id > 0),
            )];
            if (audioIds.length) {
                try {
                    const rows = await db
                        .select({
                            id: contentAssets.id, name: contentAssets.name, assetType: contentAssets.assetType,
                            storageKey: contentAssets.storageKey, externalUrl: contentAssets.externalUrl,
                        })
                        .from(contentAssets)
                        .where(and(inArray(contentAssets.id, audioIds), eq(contentAssets.organisationId, organisationId)));
                    for (const r of rows) {
                        if ((r.assetType ?? '').toLowerCase() !== 'audio') continue;
                        let url: string | null = null;
                        if (r.storageKey) { try { url = await presignR2Get(r.storageKey, 3600); } catch { /* fall through */ } }
                        audioAssets.set(r.id, { name: r.name, url: url ?? r.externalUrl ?? null });
                    }
                } catch (err) {
                    // audio_overlays column not applied in this environment — degrade to "no audio",
                    // never to an empty review queue.
                    console.warn('[get-social-drafts] audio lookup skipped:', err instanceof Error ? err.message : err);
                }
            }
        }

        // ── The edit list, read defensively ─────────────────────────────────────────────────────
        // One query for every draft on the page, and its failure is swallowed. video_edit reaches an
        // environment behind whatever deploy carries the code, and naming it in the main select above
        // would mean a missing column renders the ENTIRE review queue empty — the worst possible
        // failure for a column that only matters to video posts. An environment without it simply
        // reports no post as edited, which is how the queue behaved before the feature existed.
        // Same reasoning, and the same shape, as the audio_overlays guard above.
        const videoEdits = new Map<number, unknown>();
        const clipAssets = new Map<number, { name: string; url: string | null; durationS: number | null }>();
        if (drafts.length) {
            try {
                const rows = await db
                    .select({ id: scheduledPosts.id, videoEdit: scheduledPosts.videoEdit })
                    .from(scheduledPosts)
                    .where(inArray(scheduledPosts.id, drafts.map(d => d.id)));
                for (const r of rows) if (r.videoEdit) videoEdits.set(r.id, r.videoEdit);

                // Resolve each referenced clip once, not once per post: a cross-post group shares one
                // cut, so the same four assets are asked for by every sibling on the page.
                const ids = [...new Set(
                    [...videoEdits.values()].flatMap(e => renderableClips(e).map(c => c.assetId)),
                )];
                if (ids.length) {
                    const assets = await db
                        .select({
                            id: contentAssets.id, name: contentAssets.name, assetType: contentAssets.assetType,
                            storageKey: contentAssets.storageKey, externalUrl: contentAssets.externalUrl,
                            durationS: contentAssets.durationS,
                        })
                        .from(contentAssets)
                        .where(and(inArray(contentAssets.id, ids), eq(contentAssets.organisationId, organisationId)));
                    for (const a of assets) {
                        if ((a.assetType ?? '').toLowerCase() !== 'video') continue;
                        let url: string | null = null;
                        // An hour, matching the post's own media: the editor streams these while the
                        // reviewer trims, and a ten-minute URL dies mid-session.
                        if (a.storageKey) { try { url = await presignR2Get(a.storageKey, 3600); } catch { /* fall through */ } }
                        clipAssets.set(a.id, { name: a.name, url: url ?? a.externalUrl ?? null, durationS: a.durationS ?? null });
                    }
                }
            } catch (err) {
                console.warn('[get-social-drafts] video edit lookup skipped:', err instanceof Error ? err.message : err);
            }
        }

        // Resolve a preview URL for the post's attachment — image OR VIDEO (presigned R2 or external).
        // Best-effort per draft — a resolution failure must never blank out the list.
        //
        // resolvePostMedia, not resolvePostImage: the image-only resolver returned null for a post
        // whose single attachment is a clip, so a video post came back from the server carrying no
        // media at all. Everything downstream keys off thumbnailUrl — the canvas fell back to "Add a
        // photo or a video", `overlayCapable` went false so the text layer was never even mounted,
        // and any refetch mid-session (which replaces the cached post wholesale) wiped the URL the
        // client had set locally when the clip was attached. The video only ever appeared to work
        // between attaching it and the next refetch. resolvePostMedia also presigns a video for an
        // hour rather than ten minutes, which is what streaming one across an editing session needs.
        const ARCHIVE_RETENTION_DAYS = 30;
        const now = Date.now();
        // ── Preview the CLEAN picture, never the baked one ──────────────────────────────────────
        // A photo's text overlays are flattened into a NEW asset as soon as the reviewer finishes
        // editing them (_pceScheduleOverlayBake), and that flattened asset becomes the post's
        // attachment. `overlays` below is still returned so the editor can paint the design as a
        // live, draggable layer — which meant the words appeared TWICE on every refetch: once burnt
        // into the pixels, once as the layer on top. Switching platform tabs on a cross-post is one
        // of the refetches, which is where it was first noticed.
        //
        // So the preview resolves the pinned pre-bake original whenever it differs from what is
        // attached, exactly as get-post-image and resolveOverlayVideoBase already do for editing.
        // Publishing is untouched — every publisher reads content_asset_ids, which still points at
        // the flattened image.
        //
        // Photos only, and single attachments only. A video's overlays are burned in by Remotion and
        // the rendered clip is what the timeline is measured against (its length can differ from the
        // source once audio is mixed in), and a carousel has no single baked slide — so both keep
        // showing exactly what they show today.
        const previewAssetIds = (
            contentAssetIds: unknown, overlayBaseAssetId: number | null, imageOverlays: unknown,
        ): unknown => {
            const ids = Array.isArray(contentAssetIds) ? (contentAssetIds as number[]) : [];
            const hasDesign = Array.isArray(imageOverlays) && imageOverlays.length > 0;
            if (!hasDesign || overlayBaseAssetId == null) return contentAssetIds;
            if (ids.length !== 1 || ids[0] === overlayBaseAssetId) return contentAssetIds;
            return [overlayBaseAssetId];
        };

        const withThumbs = await Promise.all(drafts.map(async ({ contentAssetIds, imageOverlays, overlayBaseAssetId, audioOverlays, ...d }) => {
            let thumbnailUrl: string | null = null;
            let mediaType: 'image' | 'video' | null = null;
            try {
                const preview = previewAssetIds(contentAssetIds, overlayBaseAssetId, imageOverlays);
                let media = await resolvePostMedia(db, preview);
                // A video never takes the base swap (see above). If the pin happens to hold a clip,
                // fall back to what is actually attached rather than previewing the wrong thing.
                if (media && preview !== contentAssetIds && isVideoMedia(media)) {
                    media = await resolvePostMedia(db, contentAssetIds);
                }
                thumbnailUrl = media?.url ?? null;
                // The client decides <video> vs <img> from this. It used to infer the kind from the
                // post FORMAT, which is right for a Reel and wrong for a clip on a plain feed post —
                // and a video rendered into an <img> is a broken-image icon, not a preview.
                mediaType = media ? (isVideoMedia(media) ? 'video' : 'image') : null;
            } catch { /* ignore */ }
            // Carousel slides, in order — but ONLY for posts that actually have more than one
            // attachment. Resolving every draft's full list would presign up to 50 × 20 objects to
            // populate a queue whose cards show one thumbnail each; the single-media case, which is
            // almost every post, keeps costing exactly one presign.
            const slideIds = Array.isArray(contentAssetIds) ? (contentAssetIds as number[]) : [];
            let slides: Array<{ assetId: number; url: string; kind: string; card: { assetId: number; headline: string | null; renderParams: unknown } | null }> = [];
            if (slideIds.length > 1) {
                try {
                    slides = (await resolvePostMediaList(db, slideIds))
                        .map(s => ({ assetId: s.assetId, url: s.url, kind: s.kind, card: cardsByAsset.get(s.assetId) ?? null }));
                } catch { /* a carousel that won't resolve still renders as its thumbnail */ }
            }
            // Archive countdown: rejected posts are kept 30 days from rejectedAt, then auto-deleted.
            let archiveDeletesAt: string | null = null;
            let daysRemaining: number | null = null;
            if (d.status === 'rejected' && d.rejectedAt) {
                const deletesAt = new Date(d.rejectedAt).getTime() + ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
                archiveDeletesAt = new Date(deletesAt).toISOString();
                daysRemaining = Math.max(0, Math.ceil((deletesAt - now) / (24 * 60 * 60 * 1000)));
            }
            // Every publisher stores failure_reason as { httpStatus, errorMessage, isRetryable },
            // but flatten it defensively — older/foreign rows may hold a bare string, and the UI
            // must show *something* useful rather than "[object Object]".
            let failureMessage: string | null = null;
            if (d.status === 'failed' && d.failureReason != null) {
                const fr = d.failureReason as Record<string, unknown> | string;
                failureMessage = typeof fr === 'string'
                    ? fr
                    : (typeof fr?.errorMessage === 'string' ? fr.errorMessage : null);
            }
            // …and the same blob classified into a cause the reviewer can act on. failureMessage is
            // the platform's own words and stays exactly as it was (the Data Hub renders it); this is
            // the plain-English "what happened / what to do", which is what the Review Queue's
            // Needs-attention column needs to offer buttons at all. Computed for every failed post,
            // including one whose failure_reason is null — diagnosePostFailure has a branch for that
            // rather than leaving the card blank.
            const failure = d.status === 'failed'
                ? diagnosePostFailure(
                    d.failureReason as Parameters<typeof diagnosePostFailure>[0],
                    PLATFORM_FORMATS[d.platform as keyof typeof PLATFORM_FORMATS]?.label || 'The platform',
                  )
                : null;
            // Older rows can hold a raw model reply (fenced JSON) in `caption` — unwrap it so the
            // editor shows the copy, and an edit-and-save persists the repair.
            // brandCard non-null ⇒ the review UI offers "Edit card" for this draft.
            return { ...d, caption: displayCaption(d.caption), thumbnailUrl, mediaType, archiveDeletesAt, daysRemaining, failureMessage, failure,
                // Is anything ATTACHED — a different question from "did we manage to build a preview
                // URL for it", and the one the approve gate actually wants.
                //
                // ⚠️ thumbnailUrl was standing in for this, and it is not the same fact. Resolving a
                // preview presigns R2 inside a `catch { /* ignore */ }`, so one failed presign made a
                // post with a perfectly good picture report "Instagram needs an image" — while the
                // canvas went on showing that picture. Derived from the same id list resolvePostMedia
                // reads, so the two can never disagree about what is attached.
                hasMedia: Array.isArray(contentAssetIds) && contentAssetIds.length > 0,
                // Why the video render failed, when it did — null in every other state. In the
                // customer's words: the stored message is Remotion's, AWS console links and all.
                renderError: d.renderStatus === 'failed' ? customerRenderError(renderErrors.get(d.id)) : null,
                // Its own results once published (post_insights); null before the first ingest or for a platform without one.
                results: results.get(d.id) ?? null,
                // With no results yet: whether any are coming ('pending'), why not ('personal_profile'), or nothing to say (null).
                resultsExpected: d.status === 'published' && !results.has(d.id) ? resultsExpectation(d) : null,
                // ⚠️ Only a SINGLE-picture post is "a brand card". A carousel made of brand cards
                // (make-carousel: a cover + one per list item) has a brand_card row per slide, and
                // the map above keeps whichever came last — so the editor drew slide 5 as the whole
                // post and hid the slide strip (_pceRenderSlides skips posts with a brandCard).
                brandCard: slideIds.length > 1 ? null : (brandCards.get(d.id) ?? null),
                // Name of the assistant whose post triggered this hand-off — orchestration drafts only.
                handoffFrom: handoffFrom.get(d.id) ?? null,
                // Who asked for it, when another assistant did — null for the assistant's own work.
                requestedBy: (d.jobId ? orderRequesters.get(d.jobId) : undefined) ?? handoffFrom.get(d.id) ?? videoRequesters.get(d.id) ?? null,
                // The saved text-overlay design, so the Review canvas can paint it live on open without
                // a per-post get-post-image round trip. Normalised to an array the client renders directly.
                slides,
                // The attached assets, in order. The clip editor seeds an unedited post's cut from
                // these, so it needs the IDS and not just the resolved thumbnails — slides only
                // resolves for multi-attachment posts, and a single video would otherwise have
                // nothing to trim.
                mediaAssetIds: slideIds,
                overlays: Array.isArray(imageOverlays) ? imageOverlays : [],
                // The saved audio arrangement, each clip carrying a playable url + name so the
                // editor can draw its track and let the reviewer hear it without another round trip.
                audio: (Array.isArray(audioOverlays) ? audioOverlays as Array<Record<string, unknown>> : [])
                    .map(a => {
                        const asset = audioAssets.get(Number(a?.assetId));
                        return asset ? { ...a, url: asset.url, name: asset.name } : null;
                    })
                    .filter(Boolean),
                // The cut: clips in order, each with a playable url so the editor can scrub and trim
                // without another round trip. Null when this post has never been edited — which the
                // client treats as "seed one clip per attached video", NOT as "no clips".
                videoEdit: (() => {
                    const edit = readVideoEdit(videoEdits.get(d.id));
                    if (!edit) return null;
                    const clips = edit.clips
                        .map(c => {
                            const asset = clipAssets.get(c.assetId);
                            return asset ? { ...c, url: asset.url, name: asset.name, sourceDurationS: asset.durationS } : null;
                        })
                        .filter(Boolean);
                    // Every clip's asset has gone (deleted, purged, or another org's). Report no edit
                    // rather than an empty cut, so the editor re-seeds from what is attached instead
                    // of showing a timeline with nothing on it.
                    return clips.length ? { ...edit, clips } : null;
                })(),
                // ── Does THIS platform re-frame the master, and how is it framed? ───────────────
                // Answered here rather than in the browser so the preview the reviewer drags is
                // computed by the same function the renderer uses (reframeRatioFor). A second
                // implementation in workspace.html would drift, and the whole point of showing the
                // crop is that it is honest about what will publish.
                //
                // Null on the four platforms that take the master as-is — there is nothing to frame
                // when nothing overflows.
                reframe: (() => {
                    const stored = videoEdits.get(d.id);
                    const master = masterRatioFor(stored);
                    if (!master || !d.platform) return null;
                    const ratio = reframeRatioFor(d.platform, d.formatKey, master);
                    if (!ratio) return null;
                    const frame = readVideoEdit(stored)?.frames?.[d.platform];
                    return {
                        ratio,
                        master,
                        offsetX: frame?.offsetX ?? 0,
                        offsetY: frame?.offsetY ?? 0,
                    };
                })() };
        }));

        // Workspace-wide footer state — drives whether the per-post "include disclosure footer"
        // toggle is shown in the review modal (there's nothing to opt out of when it's off).
        const [org] = await db.select({ enabled: organisations.aiDisclosureFooterEnabled })
            .from(organisations).where(eq(organisations.id, organisationId)).limit(1);

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            // total/hasMore are counted in GROUPS, because that is what the caller renders — a card
            // per group. Reporting rows would make "24 posts" disagree with the 24 cards on screen.
            body: JSON.stringify({
                drafts: withThumbs,
                disclosureFooterEnabled: org?.enabled ?? false,
                ...(paged ? { total: groupTotal, hasMore: pageOffset + pageSize < groupTotal } : {}),
            }),
        };
    } catch (err) {
        console.error('[get-social-drafts]', err);
        return { statusCode: 500, body: JSON.stringify({ error: 'Internal error.' }) };
    }
});
