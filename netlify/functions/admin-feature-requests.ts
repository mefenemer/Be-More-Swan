// netlify/functions/admin-feature-requests.ts
// Feature Requests & Roadmap — admin moderation + Gantt API (US04, US05).
//
// GET    /admin-feature-requests                       → ALL requests (incl. pending_review)
// POST   /admin-feature-requests { title, description?, category?, priority? }
//                                                       → admin adds a request (source='manual', status='pending_review' → Backlog)
// POST   /admin-feature-requests?action=enhance { text }
//                                                       → LLM-polished feature summary from raw text (US04)
// POST   /admin-feature-requests?action=review { title, description?, brief? }
//                                                       → Opus 5.5 suggestions; the admin picks which to add
// POST   /admin-feature-requests?action=merge { sourceId, targetId }
//                                                       → mark source a duplicate of target, combine votes (US04)
// POST   /admin-feature-requests?action=reorder { order: number[] }
//                                                       → persist admin board sort_order
// PATCH  /admin-feature-requests?id=N { status?, title?, description?, category?, assistantRef?, priority?, targetQuarter? }
//                                                       → moderate/edit; dragging onto the Gantt sets targetQuarter+status (US05)
// DELETE /admin-feature-requests?id=N                   → remove a request
//
// Admin-only. On any status change, notifies the submitter + voters (US06).
// Replaces the old admin-feature-roadmap.ts (unified into feature_requests).

import { loadFeatureRevenue } from '../../src/utils/feature-revenue';
import { loadFeatureDev } from '../../src/utils/claude-work';
import { approveTicketPr, loadPrFields, NO_PR_FIELDS } from '../../src/utils/pr-approval';
import { featureChecklist, loadFeatureProofs } from '../../src/utils/feature-proof';
import { Handler } from '@netlify/functions';
import Anthropic from '@anthropic-ai/sdk';
import jwt from 'jsonwebtoken';
import { and, eq, asc, desc } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { featureRequests, featureRequestVotes, masterAssistants, users } from '../../db/schema';
import { hasPermission } from '../../src/utils/rbac';
import { logAiUsage } from '../../src/utils/ai-usage';
import { isGlobalAiDisabled } from '../../src/utils/platform-config';
import {
    FR_CATEGORY_LABEL,
    FR_STATUS_LABEL,
    FR_PRIORITY_LABEL,
    FR_ITEM_TYPE_LABEL,
    isFeatureCategory,
    isFeaturePriority,
    isFeatureStatus,
    isFeatureItemType,
    isQuarter,
    nextTopSortOrder,
    syncVoteCount,
    broadcastFeatureStatusChange,
    votersMayHear,
    isPublicStatus,
    type FeatureStatus,
} from '../../src/utils/feature-requests';
import { withLambda } from '@netlify/aws-lambda-compat';
import { emailsForStatus, startFeatureEmails } from '../../src/utils/feature-status-email';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { adaptForModel, replyText } from '../../src/config/model-options';
import { FEATURE_REVIEW_MODEL, buildReviewPrompt, parseReview } from '../../src/utils/feature-review';

const jwtSecret = process.env.JWT_SECRET;
const MODEL = 'claude-haiku-5-5';

const json = (statusCode: number, body: unknown) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

async function requireAdmin(event: any): Promise<{ id: number; role: string } | null> {
    if (!jwtSecret) return null;
    const match = (event.headers.cookie || '').match(/aura_session=([^;]+)/);
    if (!match) return null;
    let userId: number;
    try { userId = (jwt.verify(match[1], jwtSecret) as { userId: number }).userId; } catch { return null; }
    const db = getDb();
    const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
    if (!hasPermission(row?.role, 'manage_feature_requests')) return null;
    return { id: userId, role: row.role };
}

export default withLambda(async (event) => {
    const admin = await requireAdmin(event);
    if (!admin) return json(403, { error: 'Access denied. Admin role required.' });

    const db = getDb();
    const qs = event.queryStringParameters || {};
    const id = qs.id ? Number(qs.id) : null;
    const action = qs.action || '';

    // ── POST ?action=enhance: LLM-polish raw text (US04) ─────────────────────────
    if (event.httpMethod === 'POST' && action === 'enhance') {
        if (await isGlobalAiDisabled()) {
            return json(503, { error: 'AI services are temporarily unavailable. Please try again later.' });
        }
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return json(400, { error: 'Provide some text to enhance.' });

        try {
            const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
            const response = await anthropic.messages.create(adaptForModel({
                model: MODEL,
                max_tokens: 512,
                messages: [{
                    role: 'user',
                    content: `You are a product manager refining a user-submitted feature request for an AI assistant SaaS platform. Rewrite the request below into a clear, concise, professional feature summary (2-4 sentences). Keep the user's intent; fix grammar and clarity; do NOT invent scope or commitments. Return ONLY the rewritten summary, no preamble or markdown.\n\nRaw request:\n"""${text}"""`,
                }],
            }, MODEL, 'low') as Anthropic.MessageCreateParamsNonStreaming);
            const enhanced = (replyText(response.content) || '').trim();
            if (!enhanced) throw new Error('Empty LLM response.');

            await logAiUsage({
                userId: admin.id,
                workspaceId: null,
                model: MODEL,
                inputTokens: response.usage?.input_tokens ?? 0,
                outputTokens: response.usage?.output_tokens ?? 0,
            });
            return json(200, { enhanced });
        } catch (err) {
            console.error('[admin-feature-requests] enhance failed:', err);
            return json(500, { error: 'Could not enhance the description right now.' });
        }
    }

    // ── POST ?action=draft-brief: LLM-drafted execution brief for Claude to build from ───────────
    if (event.httpMethod === 'POST' && action === 'draft-brief') {
        if (await isGlobalAiDisabled()) {
            return json(503, { error: 'AI services are temporarily unavailable. Please try again later.' });
        }
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const description = typeof body.description === 'string' ? body.description.trim() : '';
        if (!title) return json(400, { error: 'Provide a title to draft a brief from.' });

        try {
            const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
            const response = await anthropic.messages.create(adaptForModel({
                model: MODEL,
                max_tokens: 768,
                messages: [{
                    role: 'user',
                    content: `You are a senior engineer writing an implementation brief for an AI coding agent (Claude) that will build this feature request end-to-end in a web app codebase. Based on the title and description below, write a clear, actionable brief covering: what to build, key considerations or edge cases, and acceptance criteria. Do not invent specific file paths, table names, or technical details you cannot know from the request alone. Keep it concise (a short paragraph plus a few bullet points). Return ONLY the brief text, no preamble or markdown headers.\n\nTitle: "${title}"\nDescription: "${description || '(none provided)'}"`,
                }],
            }, MODEL, 'low') as Anthropic.MessageCreateParamsNonStreaming);
            const brief = (replyText(response.content) || '').trim();
            if (!brief) throw new Error('Empty LLM response.');

            await logAiUsage({
                userId: admin.id,
                workspaceId: null,
                model: MODEL,
                inputTokens: response.usage?.input_tokens ?? 0,
                outputTokens: response.usage?.output_tokens ?? 0,
            });
            return json(200, { brief });
        } catch (err) {
            console.error('[admin-feature-requests] draft-brief failed:', err);
            return json(500, { error: 'Could not draft the brief right now.' });
        }
    }

    // ── POST ?action=review: Opus 5.5 reviews the request and suggests improvements (owner 2026-11-17) ──
    // Returns suggestions only; the admin ticks which to add and nothing is saved until they press Save.
    if (event.httpMethod === 'POST' && action === 'review') {
        if (await isGlobalAiDisabled()) {
            return json(503, { error: 'AI services are temporarily unavailable. Please try again later.' });
        }
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
        const description = typeof body.description === 'string' ? body.description.slice(0, 4000) : '';
        const brief = typeof body.brief === 'string' ? body.brief.slice(0, 4000) : '';
        if (!title) return json(400, { error: 'Add a title before asking for a review.' });

        try {
            const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
            const response = await anthropic.messages.create(adaptForModel({
                model: FEATURE_REVIEW_MODEL,
                max_tokens: 4000,
                messages: [{ role: 'user', content: buildReviewPrompt({ title, description, brief }) }],
            }, FEATURE_REVIEW_MODEL, 'low') as Anthropic.MessageCreateParamsNonStreaming);

            await logAiUsage({
                userId: admin.id,
                workspaceId: null,
                model: FEATURE_REVIEW_MODEL,
                inputTokens: response.usage?.input_tokens ?? 0,
                outputTokens: response.usage?.output_tokens ?? 0,
            });
            const review = parseReview(replyText(response.content) || '');
            return json(200, { model: FEATURE_REVIEW_MODEL, ...review });
        } catch (err) {
            console.error('[admin-feature-requests] review failed:', err);
            return json(500, { error: 'Could not review the request right now.' });
        }
    }

    // ── POST ?action=merge: fold source into target, combine votes (US04) ────────
    // ── POST ?action=approve-pr&id=N: the owner approves the PR Claude asked about ───
    // Merges it on GitHub (src/utils/pr-approval.ts). A PR into main moves the request to Released once the
    // production deploy contains it (feature-proof.ts), and that live check tells its submitter and voters (bell +
    // email, owner 2026-12-03). Needs deploy_code: it merges code.
    if (event.httpMethod === 'POST' && action === 'approve-pr' && id) {
        if (!hasPermission(admin.role, 'deploy_code')) return json(403, { error: 'Approving a pull request requires the deploy_code privilege.' });
        const r = await approveTicketPr(db, 'feature', id);
        if (!r.ok) return json(r.status, { error: r.error });
        return json(200, r);
    }

    if (event.httpMethod === 'POST' && action === 'merge') {
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const sourceId = Number(body.sourceId);
        const targetId = Number(body.targetId);
        if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
            return json(400, { error: 'Provide distinct sourceId and targetId.' });
        }
        const [target] = await db.select({ id: featureRequests.id }).from(featureRequests).where(eq(featureRequests.id, targetId)).limit(1);
        const [source] = await db.select({ id: featureRequests.id, status: featureRequests.status, mergedIntoId: featureRequests.mergedIntoId }).from(featureRequests).where(eq(featureRequests.id, sourceId)).limit(1);
        if (!target || !source) return json(404, { error: 'Source or target not found.' });

        // Move the source's votes onto the target, deduping against existing voters.
        const voters = await db.select({ userId: featureRequestVotes.userId })
            .from(featureRequestVotes).where(eq(featureRequestVotes.featureId, sourceId));
        for (const v of voters) {
            await db.insert(featureRequestVotes)
                .values({ featureId: targetId, userId: v.userId })
                .onConflictDoNothing();
        }
        await db.delete(featureRequestVotes).where(eq(featureRequestVotes.featureId, sourceId));
        await db.update(featureRequests)
            .set({ status: 'duplicate', mergedIntoId: targetId, updatedAt: new Date() })
            .where(eq(featureRequests.id, sourceId));

        const targetVotes = await syncVoteCount(db, targetId);
        await syncVoteCount(db, sourceId); // → 0
        // Tell the merged card's submitter and voters which request it joined (feature-status-email.ts). Its voters
        // are passed as read above, before they moved. Not again if it was already merged into this one.
        if (!(source.status === 'duplicate' && source.mergedIntoId === targetId)) {
            // A private card's voters may be customers FR#93 added (a matching idea of theirs): its title must not
            // reach them, so while it is private only its submitter hears (the job always adds the submitter).
            const tellVoters = isPublicStatus(source.status);
            await startFeatureEmails(resolveBaseUrl(event.headers), { featureId: sourceId, kind: 'merged', intoId: targetId, userIds: tellVoters ? voters.map((v) => v.userId) : [] });
        }
        return json(200, { ok: true, targetVotes });
    }

    // ── POST ?action=reorder: persist admin board order ──────────────────────────
    if (event.httpMethod === 'POST' && action === 'reorder') {
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const order = Array.isArray(body.order) ? body.order.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n)) : null;
        if (!order || !order.length) return json(400, { error: 'Provide an "order" array of ids.' });
        for (let i = 0; i < order.length; i++) {
            await db.update(featureRequests).set({ sortOrder: i, updatedAt: new Date() }).where(eq(featureRequests.id, order[i]));
        }
        return json(200, { ok: true });
    }

    // ── POST: admin creates a request directly (lands public/open) ───────────────
    if (event.httpMethod === 'POST') {
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title) return json(400, { error: 'Title is required.' });
        const description = typeof body.description === 'string' && body.description.trim() ? body.description.trim() : null;
        const category = isFeatureCategory(body.category) ? body.category : 'app_core';
        const priority = isFeaturePriority(body.priority) ? body.priority : 'medium';
        const itemType = isFeatureItemType(body.itemType) ? body.itemType : 'feature';

        let parentId: number | null = null;
        if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
            const pid = Number(body.parentId);
            if (!Number.isInteger(pid)) return json(400, { error: 'Invalid parentId.' });
            const [parent] = await db.select({ id: featureRequests.id }).from(featureRequests).where(eq(featureRequests.id, pid)).limit(1);
            if (!parent) return json(400, { error: 'Parent request not found.' });
            parentId = pid;
        }

        const sortOrder = await nextTopSortOrder(db);
        const [inserted] = await db.insert(featureRequests).values({
            title: title.slice(0, 200),
            description,
            category,
            priority,
            itemType,
            parentId,
            // Lands in the Backlog with the customers' ideas, as Pending Review (owner 2026-12-10: Backlog first, then To Review).
            status: 'pending_review',
            source: 'manual',
            sortOrder,
        }).returning({ id: featureRequests.id });
        return json(200, { ok: true, id: inserted.id });
    }

    // ── PATCH ?id: moderate / edit / Gantt placement ─────────────────────────────
    if (event.httpMethod === 'PATCH' && id) {
        let body: any;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }

        const [current] = await db
            .select({ id: featureRequests.id, title: featureRequests.title, status: featureRequests.status, submittedBy: featureRequests.submittedBy, releasedAt: featureRequests.releasedAt, mergedIntoId: featureRequests.mergedIntoId })
            .from(featureRequests).where(eq(featureRequests.id, id)).limit(1);
        if (!current) return json(404, { error: 'Request not found.' });

        const set: Record<string, unknown> = { updatedAt: new Date() };

        if (typeof body.title === 'string') {
            const t = body.title.trim();
            if (!t) return json(400, { error: 'Title cannot be empty.' });
            set.title = t.slice(0, 200);
        }
        if (typeof body.description === 'string') set.description = body.description.trim() || null;
        if (typeof body.brief === 'string') set.brief = body.brief.trim() || null;
        if (body.category !== undefined) {
            if (!isFeatureCategory(body.category)) return json(400, { error: 'Invalid category.' });
            set.category = body.category;
        }
        if (body.assistantRef !== undefined) {
            const ref = typeof body.assistantRef === 'string' ? body.assistantRef.trim() : '';
            if (!ref) {
                set.assistantRef = null;
            } else {
                const [role] = await db.select({ roleKey: masterAssistants.roleKey })
                    .from(masterAssistants).where(eq(masterAssistants.roleKey, ref)).limit(1);
                if (!role) return json(400, { error: 'Unknown assistant.' });
                set.assistantRef = ref;
            }
        }
        if (body.priority !== undefined) {
            if (!isFeaturePriority(body.priority)) return json(400, { error: 'Invalid priority.' });
            set.priority = body.priority;
        }
        if (body.itemType !== undefined) {
            if (!isFeatureItemType(body.itemType)) return json(400, { error: 'Invalid item type.' });
            set.itemType = body.itemType;
        }
        if (body.parentId !== undefined) {
            if (body.parentId === null || body.parentId === '') {
                set.parentId = null;
            } else {
                const pid = Number(body.parentId);
                if (!Number.isInteger(pid) || pid === id) return json(400, { error: 'Invalid parentId.' });
                const [parent] = await db.select({ id: featureRequests.id }).from(featureRequests).where(eq(featureRequests.id, pid)).limit(1);
                if (!parent) return json(400, { error: 'Parent request not found.' });
                set.parentId = pid;
            }
        }
        if (body.targetQuarter !== undefined) {
            if (body.targetQuarter === null || body.targetQuarter === '') {
                set.targetQuarter = null;
            } else if (isQuarter(body.targetQuarter)) {
                set.targetQuarter = body.targetQuarter;
            } else {
                return json(400, { error: 'Invalid target quarter (expected YYYY-Qn).' });
            }
        }

        let newStatus: FeatureStatus | null = null;
        if (body.status !== undefined) {
            if (!isFeatureStatus(body.status)) return json(400, { error: 'Invalid status.' });
            newStatus = body.status as FeatureStatus;
            set.status = newStatus;
            // First approval out of the review queue → stamp the reviewer.
            if (current.status === 'pending_review' || current.status === 'under_review') {
                set.reviewedBy = admin.id;
                set.reviewedAt = new Date();
            }
            // Stamp released_at the first time it ships (powers the avg-wait metric).
            if (newStatus === 'released' && !current.releasedAt) set.releasedAt = new Date();
        }

        if (Object.keys(set).length === 1) return json(400, { error: 'Nothing to update.' });

        // Undoing a merge (Duplicate → any other status): FR#93 gave the submitter a vote on the request it was
        // merged into. While that request is private the vote almost always came from the merge: take it back,
        // so a wrong match leaves nothing behind (review of #1104). Known edge: a vote they cast while it was
        // public (or via an integration-scenario upvote) is removed too; there is no column to tell them apart.
        // The vote is removed only after the status change has saved, so a failed save leaves both as they were.
        const unmergeFrom = (newStatus && current.status === 'duplicate' && newStatus !== 'duplicate' && current.mergedIntoId) ? current.mergedIntoId : null;
        if (unmergeFrom) set.mergedIntoId = null;

        await db.update(featureRequests).set(set).where(eq(featureRequests.id, id));

        if (unmergeFrom && current.submittedBy) {
            const [into] = await db.select({ status: featureRequests.status }).from(featureRequests).where(eq(featureRequests.id, unmergeFrom)).limit(1);
            if (into && !isPublicStatus(into.status)) {
                await db.delete(featureRequestVotes).where(and(eq(featureRequestVotes.featureId, unmergeFrom), eq(featureRequestVotes.userId, current.submittedBy)));
                await syncVoteCount(db, unmergeFrom);
            }
        }

        // US06: notify submitter + voters when the status actually changes.
        if (newStatus && newStatus !== current.status) {
            await broadcastFeatureStatusChange(
                db,
                { id: current.id, title: (set.title as string) ?? current.title, submittedBy: current.submittedBy },
                newStatus,
                current.status,
            );
            // …and email them, for the moves a customer cares about (feature-status-email.ts). A popular idea
            // can have many voters, so the background function does the sending. Never fails the move.
            if (emailsForStatus(newStatus)) await startFeatureEmails(resolveBaseUrl(event.headers), { featureId: id, status: newStatus, settle: true, voters: votersMayHear(newStatus, current.status) });
        }
        return json(200, { ok: true });
    }

    // ── DELETE ?id ───────────────────────────────────────────────────────────────
    if (event.httpMethod === 'DELETE' && id) {
        const [deleted] = await db.delete(featureRequests).where(eq(featureRequests.id, id)).returning({ id: featureRequests.id });
        if (!deleted) return json(404, { error: 'Request not found.' });
        return json(200, { ok: true });
    }

    // ── GET: every request, newest-pending first then board order ────────────────
    if (event.httpMethod === 'GET') {
        const rows = await db
            .select({
                id: featureRequests.id,
                title: featureRequests.title,
                description: featureRequests.description,
                submitterDescription: featureRequests.submitterDescription,
                brief: featureRequests.brief,
                category: featureRequests.category,
                assistantRef: featureRequests.assistantRef,
                itemType: featureRequests.itemType,
                parentId: featureRequests.parentId,
                status: featureRequests.status,
                priority: featureRequests.priority,
                targetQuarter: featureRequests.targetQuarter,
                voteCount: featureRequests.voteCount,
                sortOrder: featureRequests.sortOrder,
                source: featureRequests.source,
                issueId: featureRequests.issueId,
                mergedIntoId: featureRequests.mergedIntoId,
                createdAt: featureRequests.createdAt,
                updatedAt: featureRequests.updatedAt,
                submitterEmail: users.email,
                organisationId: featureRequests.organisationId,
            })
            .from(featureRequests)
            .leftJoin(users, eq(users.id, featureRequests.submittedBy))
            .orderBy(asc(featureRequests.sortOrder), desc(featureRequests.createdAt));

        // Revenue behind each idea (src/utils/feature-revenue.ts): the monthly list price of every
        // distinct workspace that asked for it or voted for it. A signal next to votes, never instead.
        const revenue = await loadFeatureRevenue(db, rows.map((r) => ({ id: r.id, organisationId: r.organisationId })));
        // Claude's work on a request (scripts/feature-requests.ts): notes, PR, "working now".
        const dev = await loadFeatureDev(db, rows.map((r) => r.id));
        // Staging / prod PR pills and the Approve button (src/utils/pr-approval.ts).
        const prFields = await loadPrFields(db, 'feature', rows.map((r) => r.id));
        // "Ready for production?" checklist, as on the Fix pipeline (src/utils/feature-proof.ts).
        const proofs = await loadFeatureProofs(db, rows.map((r) => r.id));

        return json(200, {
            requests: rows.map((r) => ({
                ...r,
                ...(dev.get(r.id) ?? { claudeWorking: false, devPrUrl: null, devNotes: null }),
                ...(prFields.get(r.id) ?? NO_PR_FIELDS),
                proof: proofs.has(r.id) ? { ...featureChecklist(proofs.get(r.id)!), prodMergedAt: proofs.get(r.id)!.devProdMergedAt, liveAt: proofs.get(r.id)!.liveAt, goLiveHold: proofs.get(r.id)!.goLiveHold ?? null } : null,
                revenueGbp: revenue.get(r.id)?.monthlyGbp ?? 0,
                payingWorkspaces: revenue.get(r.id)?.payingWorkspaces ?? 0,
                categoryLabel: FR_CATEGORY_LABEL[r.category as keyof typeof FR_CATEGORY_LABEL] || r.category,
                statusLabel: FR_STATUS_LABEL[r.status as keyof typeof FR_STATUS_LABEL] || r.status,
                priorityLabel: FR_PRIORITY_LABEL[r.priority as keyof typeof FR_PRIORITY_LABEL] || r.priority,
                itemTypeLabel: FR_ITEM_TYPE_LABEL[r.itemType as keyof typeof FR_ITEM_TYPE_LABEL] || r.itemType,
            })),
        });
    }

    return { statusCode: 405, body: 'Method Not Allowed' };
});
