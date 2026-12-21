// netlify/functions/engage.ts
// The Social Media assistant's Engage tab API (src/utils/engage.ts does the work). Behind the
// `engage_tab` feature flag: off for the workspace → 404, so the tab stays hidden.
//
//   POST { action: 'list',       assistantId }                                  → { suggestions[], counts, watch, report, limits }
//   POST { action: 'save_watch', assistantId, topics?, accounts?, instagramAccounts?, places?, dailyLimit?, enabled? } → { watch } | 422 { error, unreadable[] }
//   POST { action: 'scan_now',   assistantId }                                  → { watch } | 4xx { error, code }
//   POST { action: 'set_status', assistantId, id, status }                      → { suggestion }   (new | commented | dismissed)
//   POST { action: 'save_draft', assistantId, id, draft }                       → { suggestion }
//   POST { action: 'redraft',    assistantId, id, instruction? }                → { suggestion }
//   POST { action: 'report',     assistantId }                                  → { report }
//   POST { action: 'draft_from_paste', assistantId, url, text, author? }         → { suggestion }   (a post the user found themselves)
//   POST { action: 'suggest_watch', assistantId }                                → { suggestions{ topics, linkedin, instagram, facebook, notes } }  (saves nothing)
//
// Nothing here comments, likes or posts anywhere. See src/config/engage.ts.

import { and, eq } from 'drizzle-orm';
import { withLambda } from '@netlify/aws-lambda-compat';
import { getDb } from '../../db/client';
import { aiAssistants } from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import {
    draftFromPaste, isEngageEnabled, suggestWatch, listEngage, redraftSuggestion, saveDraft, saveWatch, setSuggestionStatus, startScan, takeSnapshot, weeklyReport,
} from '../../src/utils/engage';
import {
    ENGAGE_STATUSES, MAX_ACCOUNTS, MAX_DAILY_LIMIT, MAX_PLACES, MAX_TOPICS, MIN_DAILY_LIMIT, unreadableAccounts, unreadableFacebookPlaces, type EngageStatus,
} from '../../src/config/engage';

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** A missing table (db/z-engage.sql not applied yet) — the tab says "not set up yet". */
function isMissingTable(err: unknown): boolean {
    const e = err as { code?: string; cause?: { code?: string } } | null;
    // A missing table (42P01) or column (42703): db/z-engage.sql hasn't been (re-)applied here yet.
    const code = e?.code ?? e?.cause?.code;
    return code === '42P01' || code === '42703';
}

const SCAN_STATUS: Record<string, number> = { not_working: 409,
    nothing_to_watch: 422, already_running: 409, no_capacity: 402, not_configured: 503, not_started: 502,
};

const LIMITS = { maxTopics: MAX_TOPICS, maxAccounts: MAX_ACCOUNTS, maxPlaces: MAX_PLACES, minDailyLimit: MIN_DAILY_LIMIT, maxDailyLimit: MAX_DAILY_LIMIT };

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    // The flag decides whether the tab exists at all for this workspace.
    if (!(await isEngageEnabled(orgId))) return json(404, { error: 'Engage isn’t switched on for this workspace.', code: 'off' });

    let body: { action?: string; assistantId?: number; id?: number; status?: string; draft?: string; instruction?: string; topics?: unknown; accounts?: unknown; instagramAccounts?: unknown; places?: unknown; url?: unknown; text?: unknown; author?: unknown; dailyLimit?: unknown; enabled?: unknown };
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

    const action = String(body.action || 'list');
    const assistantId = Number(body.assistantId);
    if (!Number.isInteger(assistantId) || assistantId <= 0) return json(400, { error: 'assistantId required.' });

    // IDOR guard — the assistant must belong to the caller's org. Every query below is also org-scoped.
    const [assistant] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
    if (!assistant) return json(404, { error: 'Assistant not found.' });

    const id = Number(body.id);
    if (['set_status', 'save_draft', 'redraft'].includes(action) && (!Number.isInteger(id) || id <= 0)) return json(400, { error: 'id required.' });

    try {
        if (action === 'list') {
            // Today's follower snapshot, so the report has a baseline from the first visit.
            await takeSnapshot(db, orgId, assistantId).catch(() => { /* best-effort */ });
            const [listed, report] = await Promise.all([listEngage(db, orgId, assistantId), weeklyReport(db, orgId, assistantId)]);
            return json(200, { ...listed, report, limits: LIMITS });
        }
        if (action === 'report') return json(200, { report: await weeklyReport(db, orgId, assistantId) });
        if (action === 'save_watch') {
            // An account we can't read is said out loud, not silently dropped.
            const unreadable = body.accounts !== undefined ? unreadableAccounts(body.accounts) : [];
            if (unreadable.length) return json(422, { error: `“${unreadable[0]}” isn’t a LinkedIn profile or Page we can watch. Paste its LinkedIn address, like linkedin.com/in/jane-doe or linkedin.com/company/acme.`, unreadable });
            const unreadableIg = body.instagramAccounts !== undefined ? unreadableAccounts(body.instagramAccounts, 'instagram') : [];
            if (unreadableIg.length) return json(422, { error: `“${unreadableIg[0]}” isn’t an Instagram account we can read. Use its @handle or instagram.com address, like @acme or instagram.com/acme.`, unreadable: unreadableIg });
            const unreadablePlaces = body.places !== undefined ? unreadableFacebookPlaces(body.places) : [];
            if (unreadablePlaces.length) return json(422, { error: `“${unreadablePlaces[0]}” isn’t a Facebook group or Page address. Paste it like facebook.com/groups/… or facebook.com/YourPage.`, unreadable: unreadablePlaces });
            return json(200, { watch: await saveWatch(db, orgId, assistantId, { topics: body.topics, accounts: body.accounts, instagramAccounts: body.instagramAccounts, places: body.places, dailyLimit: body.dailyLimit, enabled: body.enabled }) });
        }
        if (action === 'scan_now') {
            const r = await startScan(db, orgId, assistantId);
            if (!r.ok) return json(SCAN_STATUS[r.code] ?? 400, { error: r.error, code: r.code });
            return json(200, { watch: r.watch });
        }
        if (action === 'set_status') {
            const status = ENGAGE_STATUSES.find((s) => s === body.status) as EngageStatus | undefined;
            if (!status) return json(400, { error: 'status must be new, commented or dismissed.' });
            const s = await setSuggestionStatus(db, orgId, assistantId, id, status, userId);
            return s ? json(200, { suggestion: s }) : json(404, { error: 'That post isn’t in this assistant’s Engage list.' });
        }
        if (action === 'save_draft') {
            const s = typeof body.draft === 'string' ? await saveDraft(db, orgId, assistantId, id, body.draft) : null;
            return s ? json(200, { suggestion: s }) : json(400, { error: 'The comment can’t be empty.' });
        }
        if (action === 'redraft') {
            const r = await redraftSuggestion(db, orgId, assistantId, id, typeof body.instruction === 'string' ? body.instruction : null);
            return r.ok ? json(200, { suggestion: r.suggestion }) : json(502, { error: r.error });
        }
        if (action === 'suggest_watch') {
            const r = await suggestWatch(db, orgId, assistantId);
            return r.ok ? json(200, { suggestions: r.suggestions }) : json(r.status, { error: r.error, code: r.code });
        }
        if (action === 'draft_from_paste') {
            const r = await draftFromPaste(db, orgId, assistantId, { url: body.url, text: body.text, author: body.author });
            return r.ok ? json(200, { suggestion: r.suggestion }) : json(r.status, { error: r.error });
        }
        return json(400, { error: `Unknown action "${action}".` });
    } catch (err) {
        if (isMissingTable(err)) return json(503, { error: 'Engage isn’t set up on this server yet.', code: 'not_set_up' });
        console.error('[engage] failed', { action, assistantId, err });
        return json(500, { error: 'Something went wrong — please try again.' });
    }
});
