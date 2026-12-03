// src/utils/blog-publish.ts
// Shared publish transition for a blog post (US 3.1 + US 6.1), used by BOTH the interactive
// publish-blog handler and the scheduled publish-blog-posts cron (US 4.1). Renders the immutable
// published_payload snapshot, resolves a unique-per-org slug, snapshots the hero graphic as a
// stable assetId, stamps content_provenance, and flips the post to 'published'.
//
// The caller has already loaded the post row and confirmed it belongs to `organisationId`.

import { createHash, createHmac, randomUUID } from 'crypto';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
// NOTE: `marked` is NOT imported at module scope. It is ESM-only, and a static import compiles to
// `require("marked")` in the CJS function bundle — which throws ERR_REQUIRE_ESM at MODULE LOAD on
// the deploy runtime, killing every function that transitively imports this file before its handler
// ever runs. That is exactly what put publish-blog-posts in a crash loop. Loaded dynamically in
// stripMediaForSyndication() instead.
import { blogPosts, contentAssets, contentProvenance, widgetConfigs } from '../../db/schema';
import { renderMarkdown, excerpt } from './markdown-render';
import { isC2paSigningEnabled, signStoredImageAsset, type ManifestSummary } from './c2pa-sign';
import { stripMediaForSyndication as stripMedia } from '../public/marked-bms-directives.js';
import { resolveCanonical } from './blog-seo';
import { isAiAssisted } from './blog-ai-assisted';
import { fireOrchestrations } from './orchestration';
import { pickCardImage, cardImageColumns } from './blog-card-image';
import { getBlogDefaultPictureId } from './blog-default-picture';

const jwtSecret = process.env.JWT_SECRET || 'fallback';
const C2PA_SCHEMA_VERSION = '1.0';

const pseudonymiseOrg = (orgId: number) =>
    createHmac('sha256', jwtSecret).update(`org:${orgId}`).digest('hex').slice(0, 16);
const hashModel = (model: string) => createHash('sha256').update(model).digest('hex').slice(0, 32);

export function slugifyTitle(input: string): string {
    return String(input || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'post';
}

type BlogPostRow = typeof blogPosts.$inferSelect;

/**
 * Project a blog body for an EXTERNAL destination (Dev.to / Hashnode): text only, no media.
 * See docs/blog-media-composition-plan.md §3.5 (decided).
 *
 * Why no media at all:
 *   · Our own URLs are presigned and expiring, so anything we hand an external platform 404s later.
 *     publish-blog-destinations already refuses to syndicate the hero for exactly this reason
 *     (`coverImageUrl: null`) — this extends that existing decision to body media.
 *   · Pexels is hotlink-only under its ToS (src/utils/pexels.ts), so re-hosting stock media on
 *     Dev.to's CDN would breach the licence.
 *
 * This also closes a live bug: bodyMarkdown was previously syndicated RAW, so an inline image
 * shipped to Dev.to as the literal, unresolvable text `![alt](asset://42)` (plan §2.4).
 *
 * Columns are UNWRAPPED rather than dropped — a column holds the author's prose as well as their
 * media, and dropping the container would silently delete their words.
 */
export async function stripMediaForSyndication(bodyMarkdown: string): Promise<string> {
    // Dynamic import: the only portable way to reach an ESM-only package from a CJS bundle. Node
    // supports import() of ESM from CJS on every version; require() of it does not exist before
    // Node 22.12, and the deploy runtime is older than that.
    const { marked } = await import('marked');
    return stripMedia(marked, bodyMarkdown);
}

// Publishes `post` and returns the updated row. Assumes post.bodyMarkdown is non-empty (callers check).
//
// `baseUrl` is this app's own origin (resolveBaseUrl), used only for the self-canonical fallback when
// the org hasn't told us their public site URL. Optional: passing null just means a post with no
// customer site + no baseUrl gets a null canonical (recomputed on next publish / read).
type PayloadSource = Pick<BlogPostRow, 'title' | 'bodyMarkdown' | 'metaTitle' | 'metaDescription' | 'tags' | 'featureAssetId'>;

// The live copy every reader-facing surface serves (widget-api, the /b/ permalink, hosted-site /blog,
// the Swan Index). Built from the post's CURRENT columns; shared by publishBlogPost and
// refreshLiveSnapshot so a refresh can never drift from what a fresh publish would write.
export async function buildPublishedPayload(db: any, post: PayloadSource, organisationId: number) {
    // Snapshot the hero/feature graphic as a STABLE reference (assetId, not a URL): presigned R2
    // URLs expire, so widget-api resolves a fresh URL from this assetId at read time (US 2.1).
    // No picture of its own → the blog's default feature image (FR#83, blog-default-picture.ts), marked
    // `isDefault` so the list thumbnail can prefer the article's own first picture (blog-card-image.ts).
    let featureImage: { assetId: number; alt: string; attribution: string | null; isDefault?: true } | null = null;
    const featureId = post.featureAssetId || await getBlogDefaultPictureId(db, organisationId);
    if (featureId) {
        const [asset] = await db
            .select({ id: contentAssets.id, name: contentAssets.name, attributionName: contentAssets.attributionName })
            .from(contentAssets)
            .where(and(eq(contentAssets.id, featureId), eq(contentAssets.organisationId, organisationId)))
            .limit(1);
        if (asset) {
            featureImage = { assetId: asset.id, alt: asset.name || post.title, attribution: asset.attributionName };
            if (!post.featureAssetId) featureImage.isDefault = true;
        }
    }

    // Render the embed-safe snapshot.
    const html = await renderMarkdown(post.bodyMarkdown);
    return {
        html,
        title: post.metaTitle || post.title,
        description: post.metaDescription || await excerpt(post.bodyMarkdown, 200),
        tags: post.tags,
        featureImage,
        renderedAt: new Date().toISOString(),
    };
}

// An edit to a LIVE article (Blog Studio autosave, a new feature picture) reaches the blog.
//
// ⚠️ Until 2026-11-17 nothing did this: published_payload was written only by publishBlogPost, so a
// customer who changed the pictures on a published post saw the old ones on their blog for ever,
// while the Studio said "Saved" and chat said "live on your blog now" (kudzucollab.com).
//
// Rebuilds ONLY the payload + list thumbnail. Deliberately not a republish: no syndication (the
// external copies were sent once and the adapters cannot edit), no provenance re-stamp, no
// orchestration hand-off, publishedAt and slug untouched. The status='published' guard on the write
// means an unpublish that lands meanwhile wins. Returns true when the live copy was rebuilt; false for
// a post that isn't live (nothing to do) — callers report that to the author.
export async function refreshLiveSnapshot(db: any, organisationId: number, postId: number): Promise<boolean> {
    const live = and(eq(blogPosts.id, postId), eq(blogPosts.organisationId, organisationId), eq(blogPosts.status, 'published'));
    const [post] = await db
        .select({
            title: blogPosts.title, bodyMarkdown: blogPosts.bodyMarkdown, metaTitle: blogPosts.metaTitle,
            metaDescription: blogPosts.metaDescription, tags: blogPosts.tags, featureAssetId: blogPosts.featureAssetId,
        })
        .from(blogPosts)
        .where(live)
        .limit(1);
    if (!post) return false;
    const publishedPayload = await buildPublishedPayload(db, post, organisationId);
    const rows = await db
        .update(blogPosts)
        .set({ publishedPayload, ...cardImageColumns(pickCardImage(publishedPayload)) })
        .where(live)
        .returning({ id: blogPosts.id });
    return rows.length > 0;
}

// The blog's default feature image changed (FR#83, blog-default-picture.ts): rebuild the live copy of
// every published article without a picture of its own, so the blog shows the new default (or the
// placeholder, when it was cleared) at once. One article failing never stops the rest.
//
// `budgetMs`: stop STARTING rebuilds after this long and report how many are `left`, so a big blog never
// runs past the function's 26 s (netlify.toml). The caller asks again with { refreshOnly: true } until
// none are left — already-rebuilt articles are skipped (their live copy already shows the current default).
export async function refreshLivePostsWithoutOwnPicture(
    db: any, organisationId: number, opts: { budgetMs?: number } = {},
): Promise<{ refreshed: number; failed: number; left: number }> {
    const { getBlogDefaultPictureId } = await import('./blog-default-picture');
    const current = await getBlogDefaultPictureId(db, organisationId);
    // Only the articles whose live banner is not already the current default (or, with none, still shows one).
    const shown = sql`(${blogPosts.publishedPayload} -> 'featureImage' ->> 'assetId')`;
    const rows: Array<{ id: number }> = await db
        .select({ id: blogPosts.id })
        .from(blogPosts)
        .where(and(
            eq(blogPosts.organisationId, organisationId), eq(blogPosts.status, 'published'), isNull(blogPosts.featureAssetId),
            current ? sql`${shown} IS DISTINCT FROM ${String(current)}` : sql`${shown} IS NOT NULL`,
        ));
    return refreshQueue(db, organisationId, rows.map((r) => r.id), opts.budgetMs);
}

// A picture was deleted from My Content: rebuild every live article whose banner was that picture — its
// own (the FK has just cleared feature_asset_id, so it falls back to the default) or the blog's default
// (blog_settings has just cleared it, so it falls back to the placeholder). Without this they kept
// pointing at a file that no longer exists and showed no banner at all.
// `budgetMs` is short: this runs inside content-assets' DELETE, which has the default 10 s. Articles past it
// are `left`, and My Content finishes them with blog-default-picture { refreshOnly } — that query finds them
// too, because their live banner is no longer the current default.
export async function refreshLivePostsShowingPicture(db: any, organisationId: number, assetId: number, budgetMs = 6_000): Promise<{ refreshed: number; failed: number; left: number }> {
    const rows: Array<{ id: number }> = await db
        .select({ id: blogPosts.id })
        .from(blogPosts)
        .where(and(
            eq(blogPosts.organisationId, organisationId), eq(blogPosts.status, 'published'),
            sql`(${blogPosts.publishedPayload} -> 'featureImage' ->> 'assetId') = ${String(assetId)}`,
        ));
    return refreshQueue(db, organisationId, rows.map((r) => r.id), budgetMs);
}

// A few at a time (the DB pool is small), stopping new work once the budget is spent.
export async function refreshQueue(
    db: any, organisationId: number, ids: number[], budgetMs = 20_000,
    refresh: (db: any, organisationId: number, id: number) => Promise<boolean> = refreshLiveSnapshot,
): Promise<{ refreshed: number; failed: number; left: number }> {
    const until = Date.now() + budgetMs;
    let refreshed = 0, failed = 0;
    const queue = [...ids];
    const worker = async () => {
        for (let id = Date.now() < until ? queue.shift() : undefined; id !== undefined; id = Date.now() < until ? queue.shift() : undefined) {
            try { if (await refresh(db, organisationId, id)) refreshed++; }
            catch (err) {
                failed++;
                console.warn(`[blog-publish] default picture: live copy of post ${id} not rebuilt:`, err instanceof Error ? err.message : err);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    return { refreshed, failed, left: queue.length };
}

export async function publishBlogPost(db: any, post: BlogPostRow, organisationId: number, baseUrl?: string | null): Promise<BlogPostRow> {
    const id = post.id;

    // Resolve a unique-per-org slug (partial unique index enforces it; disambiguate on collision).
    let slug = post.slug || slugifyTitle(post.title);
    const [clash] = await db
        .select({ id: blogPosts.id })
        .from(blogPosts)
        .where(and(eq(blogPosts.organisationId, organisationId), eq(blogPosts.slug, slug), ne(blogPosts.id, id)))
        .limit(1);
    if (clash) slug = `${slug}-${id}`;

    // Stamp the canonical URL. Until now canonical_url was READ (by devto/ghost/hashnode syndication
    // and ingest-gsc-metrics) but WRITTEN by nothing — so it was always NULL, silently disabling both
    // duplicate-content protection and content-decay detection (US 5.1). Resolve it here: the org's
    // own site when they've configured site_base_url + site_post_path, else our /b/:key/:slug permalink.
    const [wcfg] = await db
        .select({
            publicKey: widgetConfigs.publicKey,
            siteBaseUrl: widgetConfigs.siteBaseUrl,
            sitePostPath: widgetConfigs.sitePostPath,
        })
        .from(widgetConfigs)
        .where(and(eq(widgetConfigs.organisationId, organisationId), eq(widgetConfigs.status, 'active')))
        .orderBy(widgetConfigs.id)
        .limit(1);
    const canonicalUrl = resolveCanonical({
        slug,
        siteBaseUrl: wcfg?.siteBaseUrl,
        sitePostPath: wcfg?.sitePostPath,
        publicKey: wcfg?.publicKey,
        baseUrl,
    });

    const publishedPayload = await buildPublishedPayload(db, post, organisationId);
    const featureImage = publishedPayload.featureImage;

    // Stamp provenance (create on first publish, refresh publishedAt on re-publish).
    // The AI flag comes from the shared predicate — this used to inline `jobId || blueprintId ||
    // isAutonomous`, which the interactive Studio drafting path sets none of, so an assistant-written
    // post recorded itself as 'human-authored'. See src/utils/blog-ai-assisted.ts.
    const aiAssisted = isAiAssisted(post);
    const contentId = post.provenanceContentId || randomUUID();
    const now = new Date();

    // US 6.1 — C2PA image-byte signing. OFF by default: isC2paSigningEnabled() is false until a
    // signing cert is provisioned, so this block is inert in production today. When enabled, embed a
    // signed manifest into the feature image bytes (in place) and stamp the summary onto provenance.
    let imageManifest: ManifestSummary | null = null;
    // Never the blog's DEFAULT picture (FR#83): it is shared by many articles, and signing it in
    // place would stamp this article's claims onto every one of them.
    if (featureImage && !featureImage.isDefault && isC2paSigningEnabled()) {
        imageManifest = await signStoredImageAsset(db, {
            assetId: featureImage.assetId,
            organisationId,
            claims: {
                title: post.title,
                aiGenerated: aiAssisted,
                modelHint: aiAssisted ? 'ai-generated' : 'human-authored',
                contentId,
                authorLabel: post.ownerLabel ?? undefined,
            },
        });
    }
    const imageProvenance = imageManifest
        ? { imageManifest, imageSigner: imageManifest.signer, imageSignedAt: new Date(imageManifest.signedAt) }
        : {};

    if (post.provenanceContentId) {
        await db.update(contentProvenance)
            .set({ publishedAt: now, hitlReviewed: true, hitlReviewedAt: now, ...imageProvenance })
            .where(eq(contentProvenance.contentId, contentId));
    } else {
        await db.insert(contentProvenance).values({
            contentId,
            assistantId: post.assistantId ?? null,
            organisationId,
            workspaceIdHash: pseudonymiseOrg(organisationId),
            modelUsedHash: hashModel(aiAssisted ? 'ai-generated' : 'human-authored'),
            hitlReviewed: true,
            hitlReviewedAt: now,
            publishedAt: now,
            c2paSchemaVersion: C2PA_SCHEMA_VERSION,
            ...imageProvenance,
        });
    }

    const destinations = { ...(post.destinations as Record<string, unknown> || {}), widget: 'published' };

    const [updated] = await db
        .update(blogPosts)
        .set({
            status: 'published',
            slug,
            canonicalUrl,
            publishedPayload,
            // The list thumbnail, derived ONCE here from the payload being frozen on this very
            // line. Every list surface then reads three small columns instead of dragging whole
            // article bodies out of the heap to find an <img> — see db/blog-card-image.sql.
            // cardImageColumns always returns all three, so removing an image and re-publishing
            // clears it rather than leaving the old one behind.
            ...cardImageColumns(pickCardImage(publishedPayload)),
            provenanceContentId: contentId,
            publishedAt: post.publishedAt || now,
            destinations,
            failureReason: null,
            updatedAt: now,
        })
        .where(and(eq(blogPosts.id, id), eq(blogPosts.organisationId, organisationId)))
        .returning();

    // Syndicate to the connected external blogs this post is destined for (US 3.2) — every one by
    // default, or just the ones the author ticked in Blog Studio's "Where this post gets published"
    // panel, which is carried in destinations.selected. Best-effort and awaited: a Lambda
    // freezes on return, so an un-awaited push would strand mid-flight — but a syndication failure
    // must never fail the publish itself. Lazy import breaks the blog-publish ↔ syndicate cycle.
    try {
        const { syndicatePublishedPost } = await import('./blog-destinations/syndicate');
        const results = await syndicatePublishedPost(db, organisationId, updated);
        // ⚠️ `updated` was RETURNED by the update above, i.e. read before syndication wrote its
        // outcomes into the same `destinations` column. Without this merge the row handed back to
        // every caller reports the PRE-syndication blob — which is why publish-blog could only ever
        // answer "Published ✓", with no way to say that a destination errored or was skipped as
        // not-connected. Merged in memory rather than re-read: syndicatePublishedPost has just
        // written exactly this, and a second SELECT would cost a round trip to learn nothing new.
        if (results && Object.keys(results).length) {
            updated.destinations = { ...(updated.destinations as Record<string, unknown> || {}), ...results };
        }
    } catch (err) {
        console.warn(`[publishBlogPost] syndication failed for post ${id}:`, err instanceof Error ? err.message : err);
    }

    // Cross-assistant hand-off. Fired HERE, in the shared core, rather than at each caller the way
    // the social path does it (publish-social-posts.ts): both the interactive publish-blog.ts and
    // the publish-blog-posts.ts cron route through this function, so a third caller can't forget it.
    //
    // Why this matters: orchestrations-content.html offers EVERY non-archived assistant as a
    // hand-off source with a "publishes a post" event, so a user could already build a Blog Writer
    // link, see it listed as active, and have it silently never fire — no blog path called
    // fireOrchestrations at all. Human-authored posts (assistantId null) have no source assistant
    // and are skipped. fireOrchestrations never throws by contract.
    if (updated.assistantId) {
        await fireOrchestrations(db, {
            sourceAssistantId: updated.assistantId,
            orgId: organisationId,
            userId: updated.userId,
            event: 'publishes_a_post',
            // blog_posts.id, a different id space from scheduled_posts.id. Safe for the
            // UNIQUE(link_id, source_post_id) idempotency guard because a given link's source
            // assistant is either long-form or social, never both, so the spaces never mix.
            sourcePostId: updated.id,
            sourceCaption: updated.title,
            // Which id space that is. An Email Marketing Assistant target reads it to decide whether it
            // can ground the issue in the post's own words or only in its title.
            sourcePostKind: 'blog_post',
        });
    }

    return updated;
}

// Retracts the NATIVE copy of `post` and returns the updated row: widget-api serves only
// status='published', so flipping back to 'draft' takes it off the org's site immediately.
// The caller has already loaded the row, org-scoped it, and confirmed status === 'published'.
//
// Deliberately non-destructive, so unpublish → republish is lossless and permalink-stable:
//   · slug + publishedPayload stay put — republishing reuses the same URL and snapshot.
//   · publishedAt stays — publishBlogPost's `post.publishedAt || now` then keeps the ORIGINAL
//     publication date on republish rather than back-dating the post to the retraction.
//   · content_provenance is left untouched — it attests what WAS published at a point in time,
//     and retracting the post doesn't unmake that history.
//
// EXTERNAL syndicated copies are not retracted: the adapter interface has no unpublish (see
// blog-destinations/types.ts), so those targets keep their own status in `destinations` and the
// caller is responsible for telling the user they're still live.
//
// The Swan Index IS retracted, because it is first-party and we can. Leaving a retracted article
// live under the author's byline on a masthead they do not control is the exact failure the
// external adapters are forgiven for only because nothing can be done about it.
export async function unpublishBlogPost(db: any, post: BlogPostRow, organisationId: number): Promise<BlogPostRow> {
    const destinations: Record<string, unknown> = { ...(post.destinations as Record<string, unknown> || {}), widget: 'unpublished' };

    // FIRST, before the blog_posts write, so its outcome can be recorded in the same `destinations`
    // blob. That ordering is not cosmetic: unpublish-blog.ts derives its "still live elsewhere"
    // warning from this blob (stillLiveTargets), and a swanindex entry left reading 'published'
    // would tell the author their article is still on a masthead we had in fact just taken it off.
    //
    // Doing it first also fails in the safe direction — if the blog_posts update then throws, the
    // magazine copy is already down and the post is still published, which is recoverable. The
    // reverse leaves a retracted article live under the author's byline.
    //
    // Best-effort either way: a magazine row that will not move must not block the retraction.
    // Lazy import for the same cycle reason as the syndication call above.
    try {
        const { withdrawFromSwanIndex } = await import('./swan-index/withdraw');
        if (await withdrawFromSwanIndex(db, organisationId, post.id)) {
            destinations.swanindex = { status: 'withdrawn', at: new Date().toISOString() };
        }
    } catch (err) {
        console.warn(`[unpublishBlogPost] Swan Index withdrawal failed for post ${post.id}:`, err instanceof Error ? err.message : err);
    }

    const [updated] = await db
        .update(blogPosts)
        .set({ status: 'draft', destinations, updatedAt: new Date() })
        .where(and(eq(blogPosts.id, post.id), eq(blogPosts.organisationId, organisationId)))
        .returning();

    return updated;
}
