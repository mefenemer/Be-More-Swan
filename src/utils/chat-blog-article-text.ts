// src/utils/chat-blog-article-text.ts — the Blog Writing Assistant reads the WORDS of an article the user
// names (FR#81, 2026-12-02).
//
// The blog chat's per-turn snapshot (content-snapshot.ts → buildBlogSnapshot) lists each article by #id,
// title, status and keywords — never its text, because fifteen articles' bodies on every turn would be
// most of the prompt. So "summarise #163 for my Video Producer" got "I can only see the title and
// keywords", although Blog Studio shows the whole article on screen.
//
// Now, when the user names an article — by "#163" or by its title — that article's full text rides on
// THAT turn only (up to ARTICLE_TEXT_CHARS, cut at a paragraph). A short follow-up ("make it shorter",
// "summarise it") that names nothing reuses the article named in the user's last few messages, so the
// conversation does not lose the article after one reply. Turns that name no article cost nothing.
//
// Scope is the same as the snapshot: this organisation AND this assistant. Any status — a draft, a
// scheduled article and a published one are all the user's own words to work with.
//
// The pure parts are pinned by tests/chat-blog-article-text.test.ts.

import { and, eq, inArray } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { blogPosts } from '../../db/schema';
import { articleText, clipArticle } from './blog-to-social';

type Db = ReturnType<typeof getDb>;

/** The same budget the Video Producer's source article gets (FR#80) — a whole ordinary article. */
export const ARTICLE_TEXT_CHARS = 12_000;
/** Two at most: "compare #12 and #14" works; a list of ten would crowd out the rest of the prompt. */
export const MAX_ARTICLES = 2;
/** How many earlier user messages a follow-up that names nothing may look back through. */
export const LOOKBACK_MESSAGES = 3;
/** A title shorter than this ("Tips", "Hello") would match ordinary sentences, so it is never matched. */
const MIN_TITLE_CHARS = 8;

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/** "#163" → 163, in the order written, deduplicated. Pure. */
export function idsInText(text: string): number[] {
    const out: number[] = [];
    for (const m of String(text || '').matchAll(/#(\d{1,9})\b/g)) {
        const id = Number(m[1]);
        if (id > 0 && !out.includes(id)) out.push(id);
    }
    return out;
}

/** Articles whose (long enough) title appears in the text. Longest title first, so a title that
 *  contains a shorter one wins. Pure. */
export function titlesInText(text: string, articles: { id: number; title: string }[]): number[] {
    const t = norm(text);
    if (!t) return [];
    return articles
        .map((a) => ({ id: a.id, title: norm(a.title || '') }))
        .filter((a) => a.title.length >= MIN_TITLE_CHARS && t.includes(a.title))
        .sort((a, b) => b.title.length - a.title.length)
        .map((a) => a.id);
}

/**
 * Which articles this turn is about: whatever THIS message names (ids, then titles); if it names none,
 * the newest earlier user message that does. Ids not among `articles` are returned in `unknown` only
 * when no article is in play at all, so a real wrong number is answered honestly rather than guessed. Pure.
 */
export function pickArticles(
    typed: string,
    earlierUserTexts: string[],
    articles: { id: number; title: string }[],
): { ids: number[]; unknown: number[]; fromEarlier: boolean } {
    const own = new Set(articles.map((a) => a.id));
    const named = (text: string) => {
        const ids = idsInText(text);
        const all = [...ids, ...titlesInText(text, articles).filter((id) => !ids.includes(id))];
        return { known: all.filter((id) => own.has(id)), unknown: ids.filter((id) => !own.has(id)) };
    };
    const now = named(typed);
    if (now.known.length) return { ids: now.known.slice(0, MAX_ARTICLES), unknown: [], fromEarlier: false };
    // A "#" number that is no article ("rank #1 on Google", "make tip #3 shorter") is ordinary wording far
    // more often than a wrong article number — so it never stops the look-back, and it is only mentioned
    // (softly, see renderArticleText) when no article at all is in play.
    for (const text of earlierUserTexts.slice(-LOOKBACK_MESSAGES).reverse()) {
        const was = named(text);
        if (was.known.length) return { ids: was.known.slice(0, MAX_ARTICLES), unknown: [], fromEarlier: true };
    }
    return { ids: [], unknown: now.unknown, fromEarlier: false };
}

// The snapshot's own words for each status (content-snapshot.ts BLOG_WORDS), so the two blocks agree.
const STATUS_WORDS: Record<string, string> = {
    draft: 'draft — waiting for review', pending_approval: 'waiting for approval', in_review: 'waiting for approval',
    approved: 'approved but not yet booked to publish', scheduled: 'booked', publishing: 'publishing right now',
    published: 'published', paused: 'paused', failed: 'failed to publish', archived: 'archived',
};

export interface ArticleBody { id: number; title: string; status: string; bodyMarkdown: string | null }

/** The block that rides on the turn. Empty string when nothing was named. Pure. */
export function renderArticleText(picked: { ids: number[]; unknown: number[]; fromEarlier: boolean }, rows: ArticleBody[]): string {
    if (!picked.ids.length && !picked.unknown.length) return '';
    const parts: string[] = [
        `ARTICLE TEXT — the full words of the article${picked.ids.length === 1 ? '' : 's'} the user ${picked.fromEarlier ? 'named earlier in this conversation' : 'named in this message'}. Summarise, answer questions about, quote from or repurpose these words ONLY — never add a claim the article does not make. When the user wants the words for another assistant (a video, posts, an email), write the summary straight into your reply so they can pass it on. If an article below ends with […], you are seeing its first ${ARTICLE_TEXT_CHARS.toLocaleString('en-GB')} characters: say so if they ask about the rest.`,
    ];
    for (const id of picked.ids) {
        const r = rows.find((x) => x.id === id);
        if (!r) continue;
        const words = articleText(r.bodyMarkdown);
        parts.push(`#${r.id} "${r.title}" (${STATUS_WORDS[r.status] || r.status})\n${words ? clipArticle(words, ARTICLE_TEXT_CHARS) : '(This article has no text yet — say so; do not invent what it says.)'}`);
    }
    for (const id of picked.unknown) {
        parts.push(`#${id} is not one of this assistant's articles. Only if the user plainly meant #${id} as an article, say it is not one of yours and never guess what it says; if it is ordinary wording ("#1 on Google", "tip #3"), ignore this line.`);
    }
    return parts.join('\n\n');
}

/** Read the named articles for this turn. Never throws: a failed read says so rather than going quiet. */
export async function buildArticleTextBlock(
    db: Db,
    organisationId: number,
    aiAssistantId: number,
    typed: string,
    earlierUserTexts: string[],
): Promise<string> {
    try {
        const scope = and(eq(blogPosts.organisationId, organisationId), eq(blogPosts.assistantId, aiAssistantId));
        const list = await db.select({ id: blogPosts.id, title: blogPosts.title }).from(blogPosts).where(scope);
        const picked = pickArticles(typed, earlierUserTexts, list);
        if (!picked.ids.length) return renderArticleText(picked, []);
        const rows = await db
            .select({ id: blogPosts.id, title: blogPosts.title, status: blogPosts.status, bodyMarkdown: blogPosts.bodyMarkdown })
            .from(blogPosts)
            .where(and(scope, inArray(blogPosts.id, picked.ids)));
        return renderArticleText(picked, rows);
    } catch (err) {
        console.error('[chat-blog-article-text] read failed (non-fatal)', err);
        return 'ARTICLE TEXT: the article the user named could not be read this turn — say so; never summarise or describe an article you cannot see.';
    }
}
