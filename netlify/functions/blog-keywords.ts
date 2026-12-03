// netlify/functions/blog-keywords.ts
// The blog's keywords, workspace-wide (src/utils/blog-keywords.ts). Blog setup's "Keywords" list and
// the chat's keyword card both call this, so the two can't drift.
//
// GET                                   → { keywords: [{ keyword, articles, published }], canManageBlogSettings }
// Rename / remove change every article: owners' and admins' only (src/utils/blog-settings-access.ts).
// POST { action: 'rename', from, to }   → { ok, articles, keywords }   (renaming onto an existing one merges)
// POST { action: 'remove', keyword }    → { ok, articles, keywords }
//
// One article's keywords are changed through save-blog-draft { tags }, like its other fields.

import { HandlerEvent } from '@netlify/functions';
import { getDb } from '../../db/client';
import { requireTenant } from '../../src/utils/tenant';
import { listBlogKeywords, removeBlogKeyword, renameBlogKeyword } from '../../src/utils/blog-keywords';
import { BLOG_SETTINGS_FORBIDDEN, canManageBlogSettings } from '../../src/utils/blog-settings-access';
import { withLambda } from '@netlify/aws-lambda-compat';

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The real modules; tests/blog-settings-handlers.test.ts passes stand-ins to drive this exact handler
// without a database.
const realDeps = { getDb, requireTenant, listBlogKeywords, renameBlogKeyword, removeBlogKeyword };
export type BlogKeywordsDeps = typeof realDeps;

export async function handleBlogKeywords(event: HandlerEvent, deps: BlogKeywordsDeps = realDeps) {
    const { requireTenant, listBlogKeywords, renameBlogKeyword, removeBlogKeyword } = deps;
    const db = deps.getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;

    if (event.httpMethod === 'GET') {
        return json(200, { keywords: await listBlogKeywords(db, ctx.organisationId), canManageBlogSettings: canManageBlogSettings(ctx.role) });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });
    if (!canManageBlogSettings(ctx.role)) return json(403, { error: BLOG_SETTINGS_FORBIDDEN });

    let body: any;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON body.' }); }

    const result = body.action === 'rename'
        ? await renameBlogKeyword(db, ctx.organisationId, body.from, body.to)
        : body.action === 'remove'
            ? await removeBlogKeyword(db, ctx.organisationId, body.keyword)
            : { ok: false as const, error: 'Unknown action.' };
    if (!result.ok) return json(400, { error: result.error });
    return json(200, { ok: true, articles: result.articles, keywords: await listBlogKeywords(db, ctx.organisationId) });
}

export default withLambda((event: HandlerEvent) => handleBlogKeywords(event));
