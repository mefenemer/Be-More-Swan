// src/utils/blog-picture-use.ts — which articles use which picture, for the Blog Writing Assistant's chat
// (FR#28, owner 2026-11-14: "has this picture already been used in another article?" had no answer).
//
// A picture is "used" by an article when it is the article's feature picture (feature_asset_id), its card
// picture (card_image_asset_id), one of its linked media (blog_post_assets), or a picture in its text
// (`:::media{… asset=N …}` or `![…](asset://N)`, the forms blog-picture-swap.ts edits). Archived and rejected
// articles are left out. The pure parts are pinned by tests/blog-picture-use.test.ts.

import { sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';

type Db = ReturnType<typeof getDb>;

export type PictureRole = 'feature picture' | 'card picture' | 'in the text' | 'attached';
export interface PictureUseArticle {
    id: number;
    title: string;
    status: string;
    featureAssetId: number | null;
    cardImageAssetId: number | null;
    linkedAssetIds: number[];
    body: string | null;
}
export interface PictureUse { assetId: number; name: string | null; uses: Array<{ articleId: number; title: string; status: string; roles: PictureRole[] }> }

/** Every asset id a blog body shows, in order, once each. Pure. */
export function bodyPictureIds(body: string | null | undefined): number[] {
    const text = String(body || '');
    const ids: number[] = [];
    const add = (v: string) => { const n = Number(v); if (Number.isInteger(n) && n > 0 && !ids.includes(n)) ids.push(n); };
    for (const m of text.matchAll(/:::media\{([^}]*)\}/g)) {
        const a = /\basset\s*=\s*["']?(\d+)/.exec(m[1]);
        if (a) add(a[1]);
    }
    for (const m of text.matchAll(/!\[[^\]]*\]\(asset:\/\/(\d+)\)/g)) add(m[1]);
    return ids;
}

/** Group articles by the pictures they use; most-used first, then newest picture id. Pure. */
export function collectPictureUse(articles: PictureUseArticle[], names: Map<number, string>): PictureUse[] {
    const by = new Map<number, PictureUse>();
    const mark = (assetId: number | null, a: PictureUseArticle, role: PictureRole) => {
        if (!assetId) return;
        let p = by.get(assetId);
        if (!p) { p = { assetId, name: names.get(assetId) ?? null, uses: [] }; by.set(assetId, p); }
        let u = p.uses.find((x) => x.articleId === a.id);
        if (!u) { u = { articleId: a.id, title: a.title, status: a.status, roles: [] }; p.uses.push(u); }
        if (!u.roles.includes(role)) u.roles.push(role);
    };
    for (const a of articles) {
        mark(a.featureAssetId, a, 'feature picture');
        mark(a.cardImageAssetId, a, 'card picture');
        const inText = bodyPictureIds(a.body);
        for (const id of inText) mark(id, a, 'in the text');
        for (const id of a.linkedAssetIds) if (!inText.includes(id) && id !== a.featureAssetId && id !== a.cardImageAssetId) mark(id, a, 'attached');
    }
    return [...by.values()].sort((x, y) => (y.uses.length - x.uses.length) || (y.assetId - x.assetId));
}

/** Newest articles first; older ones past this are counted, not listed. Capped by ARTICLE, not by picture
 *  (2026-12-10): every picture of a listed article is shown, so "is #412 used?" is never half-answered. */
export const MAX_ARTICLES_LISTED = 60;
const clip = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const SHORT_ROLE: Record<PictureRole, string> = { 'feature picture': 'feature', 'card picture': 'card', 'in the text': 'text', attached: 'attached' };
const ROLE_ORDER: PictureRole[] = ['feature picture', 'card picture', 'in the text', 'attached'];

/**
 * The chat block. Pure. Grouped BY ARTICLE (2026-12-10, owner: "keep names"): it was grouped by picture, which
 * repeated an article's title and status once per picture it holds — 15k characters for 31 articles on a real
 * blog, and still cut off at 80 pictures. Same facts, each title once, each picture name once: about 40% less on
 * every Blog chat turn, and every picture of the listed articles is in it.
 */
export function renderPictureUseForChat(list: PictureUse[]): string {
    const head = 'PICTURES IN YOUR ARTICLES — each article that uses a picture (#id, title, status), then its pictures by number (#id, as in My Content) '
        + 'and how it uses each: feature = feature picture, card = card picture, text = in the text, attached = attached. A picture used by several '
        + 'articles is listed under each of them. Picture names follow. Answer "has this picture been used?" or "where is this picture?" from this '
        + 'list only, by picture number or name. A picture that is not listed is in none of these articles (archived and rejected articles are not counted).';
    if (!list.length) return `${head}\n(No article uses a picture yet.)`;

    const articles = new Map<number, { title: string; status: string; pictures: Array<{ assetId: number; roles: PictureRole[] }> }>();
    for (const p of list) {
        for (const u of p.uses) {
            const a = articles.get(u.articleId) ?? { title: u.title, status: u.status, pictures: [] };
            a.pictures.push({ assetId: p.assetId, roles: u.roles });
            articles.set(u.articleId, a);
        }
    }
    const rank = (roles: PictureRole[]) => Math.min(...roles.map((r) => ROLE_ORDER.indexOf(r)));
    const ids = [...articles.keys()].sort((x, y) => y - x);
    const shown = ids.slice(0, MAX_ARTICLES_LISTED);
    const lines = shown.map((id) => {
        const a = articles.get(id)!;
        const pics = [...a.pictures].sort((x, y) => (rank(x.roles) - rank(y.roles)) || (x.assetId - y.assetId))
            .map((p) => `#${p.assetId} ${ROLE_ORDER.filter((r) => p.roles.includes(r)).map((r) => SHORT_ROLE[r]).join('+')}`);
        return `#${id} "${clip(a.title || 'Untitled')}" (${a.status.replace(/_/g, ' ')}): ${pics.join(', ')}`;
    });
    const shownPictures = new Set(shown.flatMap((id) => articles.get(id)!.pictures.map((p) => p.assetId)));
    const names = list.filter((p) => p.name && shownPictures.has(p.assetId)).sort((x, y) => x.assetId - y.assetId)
        .map((p) => `#${p.assetId} ${clip(String(p.name), 50)}`);
    const more = ids.length > shown.length
        ? `\n(and ${ids.length - shown.length} older articles that use pictures — not listed, so a picture missing here may be in one of them; say you can only see these.)`
        : '';
    return `${head}\n${lines.join('\n')}${more}${names.length ? `\nPicture names:\n${names.join('\n')}` : ''}`;
}

/** Read this assistant's articles and their pictures. */
export async function loadBlogPictureUse(db: Db, organisationId: number, aiAssistantId: number): Promise<PictureUse[]> {
    const rows = await db.execute<{ id: number; title: string | null; status: string; feature_asset_id: number | null; card_image_asset_id: number | null; body_markdown: string | null; linked: number[] | null }>(sql`
        SELECT p.id, p.title, p.status, p.feature_asset_id, p.card_image_asset_id, p.body_markdown,
               (SELECT array_agg(a.content_asset_id ORDER BY a.position) FROM blog_post_assets a WHERE a.blog_post_id = p.id) AS linked
          FROM blog_posts p
         WHERE p.organisation_id = ${organisationId} AND p.assistant_id = ${aiAssistantId}
           AND p.status NOT IN ('archived', 'rejected')
         ORDER BY p.id DESC
         LIMIT 400`);
    const articles: PictureUseArticle[] = (rows as unknown as Array<Record<string, any>>).map((r) => ({
        id: Number(r.id), title: String(r.title || ''), status: String(r.status),
        featureAssetId: r.feature_asset_id != null ? Number(r.feature_asset_id) : null,
        cardImageAssetId: r.card_image_asset_id != null ? Number(r.card_image_asset_id) : null,
        linkedAssetIds: (r.linked || []).map(Number), body: r.body_markdown ?? null,
    }));
    const ids = [...new Set(articles.flatMap((a) => [a.featureAssetId, a.cardImageAssetId, ...a.linkedAssetIds, ...bodyPictureIds(a.body)]).filter((x): x is number => !!x))];
    const names = new Map<number, string>();
    if (ids.length) {
        const n = await db.execute<{ id: number; name: string }>(sql`
            SELECT id, name FROM content_assets WHERE organisation_id = ${organisationId} AND id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
        for (const r of n as unknown as Array<{ id: number; name: string }>) names.set(Number(r.id), r.name);
    }
    return collectPictureUse(articles, names);
}
