// netlify/functions/blog-default-picture.ts — the blog's default feature image (FR#83).
// Blog setup ▸ "Default feature image", Blog Studio's "Use for every article" and the chat card all
// call this, so they can't drift. The rule is in src/utils/blog-default-picture.ts.
//
// GET                        → { default: { assetId, name, url } | null, articles, published, canManageBlogSettings }
// Setting or clearing it is owners' and admins' only (src/utils/blog-settings-access.ts). A rebuild
// (refreshOnly) is open to any member: it changes no setting, and My Content needs it after a delete.
// POST { assetId: number }   → set it   } then rebuilds the live copy of every published article without
// POST { assetId: null }     → clear it } a picture of its own → { ok, default, refreshed, failed, left, articles, published }
// POST { refreshOnly: true } → no change; rebuilds the next batch → same shape. Callers repeat while left > 0
//                              (a big blog can't be rebuilt inside one 26 s request).
//   + organisationId: N       → that workspace instead of the active one, only if the caller is a member of it.
//                              My Content sends it after deleting a picture that belongs to a workspace the
//                              person isn't working in right now (content-assets checks the owner, not the
//                              active workspace). Rebuild only — never a change to anyone's setting.

import { HandlerEvent } from '@netlify/functions';
import { getDb } from '../../db/client';
import { requireOrgMembership, requireTenant } from '../../src/utils/tenant';
import { countArticlesWithoutOwnPicture, loadBlogDefaultPicture, setBlogDefaultPicture } from '../../src/utils/blog-default-picture';
import { refreshLivePostsWithoutOwnPicture } from '../../src/utils/blog-publish';
import { BLOG_SETTINGS_FORBIDDEN, canManageBlogSettings } from '../../src/utils/blog-settings-access';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The real modules; tests/blog-settings-handlers.test.ts passes stand-ins to drive this exact handler
// without a database.
const realDeps = { getDb, requireTenant, requireOrgMembership, loadBlogDefaultPicture, countArticlesWithoutOwnPicture, setBlogDefaultPicture, refreshLivePostsWithoutOwnPicture };
export type BlogDefaultPictureDeps = typeof realDeps;

export async function handleBlogDefaultPicture(event: HandlerEvent, deps: BlogDefaultPictureDeps = realDeps) {
    const { requireTenant, requireOrgMembership, loadBlogDefaultPicture, countArticlesWithoutOwnPicture, setBlogDefaultPicture, refreshLivePostsWithoutOwnPicture } = deps;
    const db = deps.getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    let orgId = ctx.organisationId;

    if (event.httpMethod === 'GET') {
        const [pic, counts] = await Promise.all([loadBlogDefaultPicture(db, orgId), countArticlesWithoutOwnPicture(db, orgId)]);
        return json(200, { default: pic, ...counts, canManageBlogSettings: canManageBlogSettings(ctx.role) });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

    let body: any;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON body.' }); }
    if (body.refreshOnly === true && body.organisationId != null && Number(body.organisationId) !== orgId) {
        const other = Number(body.organisationId);
        if (!Number.isInteger(other) || other <= 0 || !(await requireOrgMembership(db, ctx.userId, other))) return json(403, { error: 'Not a member of that workspace.' });
        orgId = other;
    }
    // Another workspace: the rebuild only. Its picture and counts are not this caller's to read here
    // (requireOrgMembership skips the per-assistant limit requireTenant applies).
    const otherWorkspace = orgId !== ctx.organisationId;
    if (body.refreshOnly !== true) {
        if (!canManageBlogSettings(ctx.role)) return json(403, { error: BLOG_SETTINGS_FORBIDDEN });
        if (!('assetId' in body)) return json(400, { error: 'assetId is required (null clears the default).' });
        const assetId = body.assetId === null ? null : Number(body.assetId);
        const saved = await setBlogDefaultPicture(db, orgId, assetId, ctx.userId ?? null);
        if (!saved.ok) return json(saved.status, { error: saved.error });
    }

    // The live blog follows at once. A failure here never undoes the saved setting: the next publish
    // or edit of each article picks it up anyway.
    let refreshed = 0, failed = 0, left = 0;
    try { ({ refreshed, failed, left } = await refreshLivePostsWithoutOwnPicture(db, orgId, { budgetMs: 18_000 })); }
    catch (err) { console.warn('[blog-default-picture] live articles not rebuilt:', err instanceof Error ? err.message : err); failed = -1; }

    if (otherWorkspace) return json(200, { ok: true, refreshed, failed, left });
    const [pic, counts] = await Promise.all([loadBlogDefaultPicture(db, orgId), countArticlesWithoutOwnPicture(db, orgId)]);
    return json(200, { ok: true, default: pic, refreshed, failed, left, ...counts, canManageBlogSettings: canManageBlogSettings(ctx.role) });
}

export default withLambda((event: HandlerEvent) => handleBlogDefaultPicture(event));
