// src/utils/video-handoff.ts
// "Make a video version" — a post hands over to the Video Producer (docs/video-producer-plan.md §5.10,
// Phase 7). The post's own words become the brief; the storyboard lands on the Video Producer's
// Videos tab for the owner to check, exactly like one they asked for. Nothing is made or spent until
// they press "Make the video" there.
//
// Rules, each enforced here rather than hoped for:
//   · Only an ACTIVE Video Producer gets the work (owner, 2026-10-24: never hand off to an unhired
//     or paused assistant). With none, the button is not offered and the server refuses.
//   · ONE live video per post: the partial unique index (db/z-video-producer-phase7.sql) holds it; a
//     second click returns the first video instead of planning another.
//   · A post the Video Producer itself made is already a video — refused by name.
//   · It goes to the post's own platform when that takes a vertical video (Instagram, YouTube,
//     Facebook); otherwise to Instagram, as the Videos tab defaults.

import { and, asc, desc, eq, ne, notInArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, masterAssistants, scheduledPosts, videoProjects } from '../../db/schema';
import { VIDEO_PRODUCER_ROLE_KEY } from '../constants/roles';
import { startProject, VIDEO_DESTINATIONS } from './video-producer';
import { articleText } from './blog-to-social';
import { ARTICLE_MIN_CHARS, briefFromArticle, loadArticleForVideo } from './video-from-blog';

type Db = ReturnType<typeof getDb>;

/**
 * Working, and not paused for any reason — the same rule as teamState() === 'active' in
 * mentor-snapshot.ts, inlined because that module pulls the whole Mentor snapshot into this function. Pure.
 */
export function isWorking(lifecycleStatus: string | null, provisioningStatus: string | null): boolean {
    return lifecycleStatus === 'working' && !String(provisioningStatus ?? '').startsWith('paused');
}

/**
 * The workspace's active assistant in a role (the earliest hired, if there are several), or null.
 * Hand-offs only ever go to a teammate that is working (memory: never hand off to a paused one).
 * Brought back 2026-11-30 (owner): a finished video can go to the Social Media Manager ("Use in a
 * post", "Post to YouTube") or the Blog Writer again — they post it; the Video Producer still never does.
 */
export async function activeAssistantInRole(db: Db, orgId: number, roleKey: string): Promise<{ id: number; name: string } | null> {
    const rows = await db.select({
        id: aiAssistants.id, name: aiAssistants.name,
        lifecycleStatus: aiAssistants.lifecycleStatus, provisioningStatus: aiAssistants.provisioningStatus,
    })
        .from(aiAssistants)
        .innerJoin(masterAssistants, eq(aiAssistants.masterAssistantId, masterAssistants.id))
        .where(and(eq(aiAssistants.organisationId, orgId), eq(aiAssistants.isActive, true), eq(masterAssistants.roleKey, roleKey)))
        .orderBy(asc(aiAssistants.id));
    const a = rows.find((r) => isWorking(r.lifecycleStatus, r.provisioningStatus));
    return a ? { id: a.id, name: a.name } : null;
}

/**
 * The Video Producer chat's line on who can take a finished video (restored 2026-11-30): it names the
 * active Social Media Manager and Blog Writer so it can OFFER "Post to YouTube" / "Use in a post" /
 * "Use in a blog post" (video_handover_proposal), and knows to say "download it" when neither is hired.
 */
export async function videoTeammatesBlock(db: Db, orgId: number): Promise<string> {
    const [social, blog] = await Promise.all([
        activeAssistantInRole(db, orgId, 'social_media_manager'),
        activeAssistantInRole(db, orgId, 'blog_writer'),
    ]);
    return [
        'WHO CAN USE A FINISHED VIDEO:',
        social
            ? `- Social Media Assistant "${social.name}" is active: it can post a READY video to YouTube (a vertical video as a Short, a wide one as a Video; a square one doesn't fit YouTube) and to their other channels (video_handover_proposal "to": "youtube" or "post").`
            : '- No active Social Media Assistant: nobody here can post a video. They download it and post it themselves, or hire a Social Media Assistant to post it for them.',
        blog
            ? `- Blog Writer "${blog.name}" is active: it can put a READY video in a new article (video_handover_proposal "to": "blog").`
            : '- No active Blog Writer.',
    ].join('\n');
}

/** The workspace's active Video Producer (the earliest hired, if there are several), or null. */
export async function activeVideoProducer(db: Db, orgId: number): Promise<{ id: number; name: string; onboardingContext: unknown } | null> {
    const rows = await db.select({
        id: aiAssistants.id, name: aiAssistants.name, onboardingContext: aiAssistants.onboardingContext,
        lifecycleStatus: aiAssistants.lifecycleStatus, provisioningStatus: aiAssistants.provisioningStatus,
    })
        .from(aiAssistants)
        .innerJoin(masterAssistants, eq(aiAssistants.masterAssistantId, masterAssistants.id))
        .where(and(eq(aiAssistants.organisationId, orgId), eq(aiAssistants.isActive, true), eq(masterAssistants.roleKey, VIDEO_PRODUCER_ROLE_KEY)))
        .orderBy(asc(aiAssistants.id));
    const a = rows.find((r) => isWorking(r.lifecycleStatus, r.provisioningStatus));
    return a ? { id: a.id, name: a.name, onboardingContext: a.onboardingContext } : null;
}

/** The brief a post hands over. Pure; null when the post has too few words to make a video from. */
export function briefFromPost(post: { caption: string | null; platform: string }): Record<string, unknown> | null {
    const caption = (post.caption ?? '').replace(/\s+/g, ' ').trim();
    if (caption.length < 10) return null;
    const platform = String(post.platform || '').toLowerCase();
    return {
        purpose: 'promo',
        message: `Make a short video version of this post, saying the same thing: ${caption}`.slice(0, 1200),
        // A shape, not platforms (studio plan D-S2): vertical, which every video-taking platform accepts.
        // When it's Ready it goes back onto this post (video-post-media.ts attachVideoToSourcePost).
        shape: '9:16',
    };
}

export type HandoffResult =
    | { ok: true; created: boolean; project: typeof videoProjects.$inferSelect; assistantId: number; assistantName: string }
    | { ok: false; status: number; error: string };

/** Hand a post to the Video Producer. Never spends: it starts a free storyboard, or returns the one it already started. */
export async function videoFromPost(db: Db, args: {
    organisationId: number; userId: number; postId: number; headers?: Record<string, string | undefined>;
}): Promise<HandoffResult> {
    const producer = await activeVideoProducer(db, args.organisationId);
    if (!producer) return { ok: false, status: 409, error: 'Hire a Video Producer (or resume yours) to make video versions of your posts.' };

    const [post] = await db.select({ id: scheduledPosts.id, caption: scheduledPosts.caption, platform: scheduledPosts.platform })
        .from(scheduledPosts)
        .where(and(eq(scheduledPosts.id, args.postId), eq(scheduledPosts.organisationId, args.organisationId))).limit(1);
    if (!post) return { ok: false, status: 404, error: 'Post not found.' };

    const [madeHere] = await db.select({ id: videoProjects.id }).from(videoProjects)
        .where(and(eq(videoProjects.organisationId, args.organisationId), eq(videoProjects.scheduledPostId, post.id))).limit(1);
    if (madeHere) return { ok: false, status: 409, error: 'This post is already a video from your Video Producer.' };

    const existing = async () => (await db.select().from(videoProjects)
        .where(and(eq(videoProjects.organisationId, args.organisationId), eq(videoProjects.aiAssistantId, producer.id),
            eq(videoProjects.sourcePostId, post.id), ne(videoProjects.status, 'cancelled'))).limit(1))[0] ?? null;
    const already = await existing();
    if (already) return { ok: true, created: false, project: already, assistantId: producer.id, assistantName: producer.name };

    const brief = briefFromPost(post);
    if (!brief) return { ok: false, status: 400, error: 'This post has too few words to make a video from. Add a caption first.' };

    try {
        const started = await startProject(db, {
            organisationId: args.organisationId, assistantId: producer.id, createdBy: args.userId, brief,
            onboardingContext: producer.onboardingContext, origin: 'handoff', sourcePostId: post.id, headers: args.headers,
        });
        if (!started.ok) return { ok: false, status: 400, error: started.error };
        return { ok: true, created: true, project: started.row, assistantId: producer.id, assistantName: producer.name };
    } catch (err) {
        // Two clicks at once: the unique index let one through — return that one.
        const won = await existing();
        if (won) return { ok: true, created: false, project: won, assistantId: producer.id, assistantName: producer.name };
        throw err;
    }
}

// ── FR#80: a video of one of the workspace's published articles (src/utils/video-from-blog.ts) ──

export type BlogHandoffResult =
    | { ok: true; created: boolean; project: typeof videoProjects.$inferSelect; assistantId: number; assistantName: string }
    | { ok: false; status: number; error: string };

/** The newest live video already made from this article, or null. A failed plan doesn't count: a new press starts again (review of #1011). */
async function liveVideoOf(db: Db, organisationId: number, assistantId: number, blogPostId: number) {
    const [row] = await db.select().from(videoProjects)
        .where(and(eq(videoProjects.organisationId, organisationId), eq(videoProjects.aiAssistantId, assistantId),
            notInArray(videoProjects.status, ['cancelled', 'failed']), sql`${videoProjects.archivedAt} IS NULL`,
            sql`(${videoProjects.brief}->'sourceArticle'->>'blogPostId') = ${String(blogPostId)}`))
        .orderBy(desc(videoProjects.id)).limit(1);
    return row ?? null;
}

/**
 * Blog Studio's "Make a video of this article": a free storyboard for the active Video Producer, or the video
 * already made from it. Never spends — making it is still the owner's click on the Videos tab.
 */
export async function videoFromBlog(db: Db, args: {
    organisationId: number; userId: number; blogPostId: number; headers?: Record<string, string | undefined>;
}): Promise<BlogHandoffResult> {
    const producer = await activeVideoProducer(db, args.organisationId);
    if (!producer) return { ok: false, status: 409, error: 'Hire a Video Producer (or resume yours) to make videos of your articles.' };
    const article = await loadArticleForVideo(db, args.organisationId, args.blogPostId, { published: true });
    if (!article) return { ok: false, status: 404, error: 'Only a published article can be made into a video.' };
    if (articleText(article.body).length < ARTICLE_MIN_CHARS) return { ok: false, status: 400, error: 'This article has too few words to make a video from.' };

    const already = await liveVideoOf(db, args.organisationId, producer.id, article.id);
    if (already) return { ok: true, created: false, project: already, assistantId: producer.id, assistantName: producer.name };

    const started = await startProject(db, {
        organisationId: args.organisationId, assistantId: producer.id, createdBy: args.userId,
        brief: { purpose: 'explainer', ...briefFromArticle(article) },
        onboardingContext: producer.onboardingContext, origin: 'handoff', headers: args.headers,
    });
    if (!started.ok) return { ok: false, status: 400, error: started.error };
    return { ok: true, created: true, project: started.row, assistantId: producer.id, assistantName: producer.name };
}
