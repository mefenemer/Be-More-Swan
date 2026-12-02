// src/utils/video-from-blog.ts — a video made from one of the workspace's published articles (FR#80,
// docs/blog-to-video-plan.md).
//
// The brief stays short (its "What should it say?" box holds 1200 characters; an article is 5–15k). The
// article rides on the brief as a REFERENCE — brief.sourceArticle = { blogPostId } — and the storyboard
// planner reads the article's CURRENT words each time it plans (planProject → articleVideoBlock). The
// reference is in the brief, so a new version and another shape keep it without any column of their own.
//
// Three ways in, all through the same functions:
//   · the New video form's "Start from one of your articles" picker (GET video-projects?articles=1, then a
//     normal create with sourceArticle set);
//   · Blog Studio's "Make a video of this article" (POST video-projects { action:'from_blog' } → video-handoff.ts videoFromBlog);
//   · the Video Producer chat (its RECENT ARTICLES block; video_brief_proposal sourceBlogPostId).
// Planning stays free and one model call: the article is input to it, not a separate summary.

import { and, desc, eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { blogPosts } from '../../db/schema';
import { articleText, clipArticle } from './blog-to-social';

type Db = ReturnType<typeof getDb>;

/** Words of the article the planner reads: enough for a 10-minute walkthrough, cut at a paragraph. */
export const ARTICLE_VIDEO_CHARS = 12_000;
/** Fewer words than this is not an article to make a video from. */
export const ARTICLE_MIN_CHARS = 200;
/** How many published articles the picker and the chat list. */
export const ARTICLE_PICKER_LIMIT = 30;
export const ARTICLE_CHAT_LIMIT = 10;

export interface ArticleListItem { id: number; title: string; summary: string | null; url: string | null; publishedAt: string | null }
export interface ArticleForVideo { id: number; title: string; summary: string | null; body: string | null; url: string | null }

/** The brief's article reference, or null. Pure. */
export function readSourceArticle(raw: unknown): { blogPostId: number } | null {
    const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    const id = Number(o?.blogPostId);
    return Number.isInteger(id) && id > 0 ? { blogPostId: id } : null;
}

/**
 * What a brief made from an article starts with: a short message naming it, the reference, and "Read the full
 * article" with its link as the call to action when it has one. The owner can change any of it. Pure.
 */
export function briefFromArticle(a: Pick<ArticleForVideo, 'id' | 'title' | 'summary' | 'url'>): { message: string; cta: string | null; sourceArticle: { blogPostId: number } } {
    const title = (a.title || 'my article').replace(/\s+/g, ' ').trim();
    const summary = (a.summary || '').replace(/\s+/g, ' ').trim();
    const message = `A video of my article “${title}”${summary ? `: ${summary}` : ' — what it says, in short.'}`.slice(0, 1200);
    return { message, cta: a.url ? `Read the full article: ${a.url}`.slice(0, 200) : null, sourceArticle: { blogPostId: a.id } };
}

/**
 * The planner's SOURCE ARTICLE block, or null when the article has too few words to be worth it (the brief's
 * message still carries the video). Pure.
 */
export function articleVideoBlock(a: Pick<ArticleForVideo, 'title' | 'summary' | 'body' | 'url'> | null): string | null {
    if (!a) return null;
    const words = articleText(a.body);
    if (words.length < ARTICLE_MIN_CHARS) return null;
    return [
        'SOURCE ARTICLE — the video is made FROM this article on their blog. Say what it says, in the video\'s length:',
        'pick its main points for the time there is, in spoken words (never read it out paragraph by paragraph), and',
        'never add a claim, number or promise that is not in it. Where the brief and the article differ, the brief wins.',
        `Title: ${a.title || 'Untitled'}`,
        a.summary ? `Summary: ${a.summary.trim()}` : '',
        a.url ? `Its link: ${a.url}` : '',
        `The article:\n${clipArticle(words, ARTICLE_VIDEO_CHARS)}`,
    ].filter(Boolean).join('\n');
}

/** The Video Producer chat's list of articles it can make a video from. Pure. */
export function articlesForVideoChat(list: ArticleListItem[]): string {
    const head = 'THEIR PUBLISHED ARTICLES (from the Blog Writing Assistant, newest first). To make a video from one, put its id as "sourceBlogPostId" on a video_brief_proposal — the whole article is read when the storyboard is planned, so the message only needs to say what the video is for:';
    if (!list.length) return `${head}\n(None published yet. If they ask for a video of an article, say it needs to be published on their blog first, or ask them to paste the part they want.)`;
    return `${head}\n${list.slice(0, ARTICLE_CHAT_LIMIT).map((a) => `- id ${a.id}: "${a.title.slice(0, 120)}"${a.publishedAt ? ` (published ${a.publishedAt.slice(0, 10)})` : ''}${a.summary ? ` — ${a.summary.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`).join('\n')}`;
}

/** This workspace's published articles, newest first — titles and summaries only, never the words. */
export async function loadPublishedArticles(db: Db, organisationId: number, limit = ARTICLE_PICKER_LIMIT): Promise<ArticleListItem[]> {
    const rows = await db.select({
        id: blogPosts.id, title: blogPosts.title, summary: blogPosts.metaDescription, url: blogPosts.canonicalUrl, publishedAt: blogPosts.publishedAt,
    }).from(blogPosts)
        .where(and(eq(blogPosts.organisationId, organisationId), eq(blogPosts.status, 'published')))
        .orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id))
        .limit(limit);
    return rows.map((r) => ({ ...r, title: r.title || 'Untitled', publishedAt: r.publishedAt ? new Date(r.publishedAt).toISOString() : null }));
}

/**
 * One article, org-scoped. `published` = only a published one (starting a video); planning reads it whatever
 * its status now, so a video already started still plans if the article is later unpublished or edited.
 */
export async function loadArticleForVideo(db: Db, organisationId: number, blogPostId: number, opts: { published?: boolean } = {}): Promise<ArticleForVideo | null> {
    const [r] = await db.select({
        id: blogPosts.id, title: blogPosts.title, summary: blogPosts.metaDescription, body: blogPosts.bodyMarkdown, url: blogPosts.canonicalUrl, status: blogPosts.status,
    }).from(blogPosts).where(and(eq(blogPosts.id, blogPostId), eq(blogPosts.organisationId, organisationId))).limit(1);
    if (!r || (opts.published && r.status !== 'published')) return null;
    return { id: r.id, title: r.title || '', summary: r.summary, body: r.body, url: r.url };
}

/**
 * Check a brief's article before a video starts: it must be this workspace's and published. Returns the
 * reason when not; an absent reference is fine.
 */
export async function checkBriefArticle(db: Db, organisationId: number, brief: unknown): Promise<string | null> {
    const ref = readSourceArticle((brief as Record<string, unknown> | null)?.sourceArticle);
    if (!ref) return null;
    const a = await loadArticleForVideo(db, organisationId, ref.blogPostId, { published: true });
    if (!a) return 'That article isn’t published on your blog, so a video can’t be made from it. Publish it first, or choose another.';
    if (articleText(a.body).length < ARTICLE_MIN_CHARS) return 'That article has too few words to make a video from.';
    return null;
}
