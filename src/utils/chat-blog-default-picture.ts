// src/utils/chat-blog-default-picture.ts
// The Blog Writer chat's card for the blog's DEFAULT feature image (FR#83): the picture every article
// without a feature image of its own shows as its banner. The chat twin of Blog setup ▸ "Default feature
// image" (blog-studio-modal.js) — the click calls netlify/functions/blog-default-picture, the endpoint
// that section uses, so the two can't drift. The rule itself is in blog-default-picture.ts.
//
// ── How ──────────────────────────────────────────────────────────────────────────────────────────
// The model proposes { type: 'blog_default_picture_proposal', op: 'set', assetId } — a picture number
// it can see in PICTURES IN YOUR ARTICLES — or { op: 'clear' }.
// This module rebuilds the card from the database: the picture's real name and thumbnail, the current
// default, and how many articles (and live ones) have no feature image of their own. A picture that
// isn't this workspace's, or isn't an image, is blocked. Nothing here writes; the click does.
//
// ⚠️ Never throws.

import { sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { BLOG_SETTINGS_FORBIDDEN } from './blog-settings-access';
import { checkDefaultPictureAsset, countArticlesWithoutOwnPicture, getBlogDefaultPictureId, loadBlogDefaultPicture } from './blog-default-picture';

type Db = ReturnType<typeof getDb>;

export const BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE = 'blog_default_picture_proposal';

export type BlogDefaultPictureRequest = { op: 'set'; assetId: number } | { op: 'clear'; assetId: null };

export interface BlogDefaultPictureCard {
    type: typeof BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE;
    op: 'set' | 'clear';
    /** The picture to use (set) — null for clear. */
    assetId: number | null;
    /** Read from content_assets — never the model's words. */
    name: string | null;
    url: string | null;
    /** The default today, if any. */
    current: { assetId: number; name: string } | null;
    /** Articles (not archived/rejected) with no feature image of their own, and how many are live. */
    articles: number;
    published: number;
    /** Set when it can't be done; the card says it and offers no button. */
    blocked: string | null;
    settled?: boolean;
}

/** Shape check on the model's output. Pure. Null when it is not a usable proposal. */
export function blogDefaultPictureFromUiElement(uiElement: unknown): BlogDefaultPictureRequest | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as Record<string, unknown>;
    if (ui.type !== BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE) return null;
    if (ui.op === 'clear') return { op: 'clear', assetId: null };
    if (ui.op !== 'set') return null;
    const id = Number(String(ui.assetId ?? '').replace(/^#/, ''));
    return Number.isInteger(id) && id > 0 ? { op: 'set', assetId: id } : null;
}

/** Build the card from what is true. Pure given the reads (tests call it directly). */
export function blogDefaultPictureCardFrom(
    req: BlogDefaultPictureRequest,
    asset: { name: string | null; assetType: string | null; url: string | null } | null,
    current: { assetId: number; name: string } | null,
    counts: { articles: number; published: number },
    /** false = this person isn't an owner or admin (blog-settings-access.ts); undefined = not known. */
    canManage?: boolean,
): BlogDefaultPictureCard {
    const card: BlogDefaultPictureCard = {
        type: BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE, op: req.op, assetId: req.assetId,
        name: req.op === 'set' ? (asset?.name || null) : null, url: req.op === 'set' ? (asset?.url || null) : null,
        current, articles: counts.articles, published: counts.published, blocked: null,
    };
    if (canManage === false) { card.blocked = BLOG_SETTINGS_FORBIDDEN; return card; }
    if (req.op === 'set') {
        const problem = checkDefaultPictureAsset(asset);
        if (problem) card.blocked = `${problem} You can choose any picture yourself in Blog setup ▸ Default feature image on the Blogs tab.`;
        else if (current?.assetId === req.assetId) card.blocked = `Picture #${req.assetId} is already your blog’s default feature image.`;
    } else if (!current) {
        card.blocked = 'Your blog has no default feature image, so there is nothing to remove.';
    }
    return card;
}

export async function resolveBlogDefaultPictureProposal(db: Db, organisationId: number, req: BlogDefaultPictureRequest, opts: { canManage?: boolean } = {}): Promise<BlogDefaultPictureCard | null> {
    try {
        const [currentPic, counts] = await Promise.all([loadBlogDefaultPicture(db, organisationId), countArticlesWithoutOwnPicture(db, organisationId)]);
        const current = currentPic ? { assetId: currentPic.assetId, name: currentPic.name } : null;
        let asset: { name: string | null; assetType: string | null; url: string | null } | null = null;
        if (req.op === 'set') {
            const rows = (await (db as any).execute(sql`
                SELECT name, asset_type, storage_url, storage_key, external_url FROM content_assets
                 WHERE id = ${req.assetId} AND organisation_id = ${organisationId} LIMIT 1`)) as unknown;
            const r = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] })?.rows ?? []))[0] as Record<string, string | null> | undefined;
            if (r) {
                const { resolveAssetDisplayUrl } = await import('./social-publish');
                const url = await resolveAssetDisplayUrl({ assetType: r.asset_type, storageUrl: r.storage_url, storageKey: r.storage_key, externalUrl: r.external_url }).catch(() => null);
                asset = { name: r.name, assetType: r.asset_type, url };
            }
        }
        return blogDefaultPictureCardFrom(req, asset, current, counts, opts.canManage);
    } catch (err) {
        console.error('[chat-blog-default-picture] could not build the card (non-fatal)', err);
        return null;
    }
}

/**
 * Reopening a conversation: once the default already is what the card proposes (done here, in Blog
 * setup, or from an article), the old button would do nothing — the card says so instead.
 */
export async function refreshBlogDefaultPictureCards<M extends { uiElement: unknown }>(
    db: Db, organisationId: number, messages: M[],
): Promise<M[]> {
    if (!messages.some((m) => (m.uiElement as { type?: unknown } | null)?.type === BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE)) return messages;
    const current = await getBlogDefaultPictureId(db, organisationId);
    return messages.map((m) => {
        const ui = m.uiElement as Record<string, unknown> | null;
        if (!ui || ui.type !== BLOG_DEFAULT_PICTURE_PROPOSAL_TYPE || ui.settled || ui.blocked) return m;
        const req = blogDefaultPictureFromUiElement(ui);
        if (!req) return m;
        const done = req.op === 'set' ? current === req.assetId : current === null;
        if (!done) return m;
        return { ...m, uiElement: { ...ui, settled: true, blocked: req.op === 'set' ? `Done — picture #${req.assetId} is your blog’s default feature image.` : 'Done — your blog has no default feature image.' } };
    });
}
