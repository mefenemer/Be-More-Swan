// netlify/functions/blog-default-picture.ts — the blog's default feature image (FR#83).
// Blog setup ▸ "Default feature image", Blog Studio's "Use for every article" and the chat card all
// call this, so they can't drift. The rule is in src/utils/blog-default-picture.ts.
//
// GET                        → { default: { assetId, name, url } | null, articles, published }
// POST { assetId: number }   → set it   } then rebuilds the live copy of every published article without
// POST { assetId: null }     → clear it } a picture of its own → { ok, default, refreshed, failed, articles, published }

import { HandlerEvent } from '@netlify/functions';
import { getDb } from '../../db/client';
import { requireTenant } from '../../src/utils/tenant';
import { countArticlesWithoutOwnPicture, loadBlogDefaultPicture, setBlogDefaultPicture } from '../../src/utils/blog-default-picture';
import { refreshLivePostsWithoutOwnPicture } from '../../src/utils/blog-publish';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export default withLambda(async (event: HandlerEvent) => {
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const orgId = ctx.organisationId;

    if (event.httpMethod === 'GET') {
        const [pic, counts] = await Promise.all([loadBlogDefaultPicture(db, orgId), countArticlesWithoutOwnPicture(db, orgId)]);
        return json(200, { default: pic, ...counts });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

    let body: any;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON body.' }); }
    if (!('assetId' in body)) return json(400, { error: 'assetId is required (null clears the default).' });

    const assetId = body.assetId === null ? null : Number(body.assetId);
    const saved = await setBlogDefaultPicture(db, orgId, assetId, ctx.userId ?? null);
    if (!saved.ok) return json(saved.status, { error: saved.error });

    // The live blog follows at once. A failure here never undoes the saved setting: the next publish
    // or edit of each article picks it up anyway.
    let refreshed = 0, failed = 0;
    try { ({ refreshed, failed } = await refreshLivePostsWithoutOwnPicture(db, orgId)); }
    catch (err) { console.warn('[blog-default-picture] live articles not rebuilt:', err instanceof Error ? err.message : err); failed = -1; }

    const [pic, counts] = await Promise.all([loadBlogDefaultPicture(db, orgId), countArticlesWithoutOwnPicture(db, orgId)]);
    return json(200, { ok: true, default: pic, refreshed, failed, ...counts });
});
