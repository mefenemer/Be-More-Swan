// netlify/functions/newsletter-sequences.ts
// The welcome sequence a new subscriber receives. Org-scoped via requireTenant.
//
//   GET                            → the org's sequence, its steps, and live enrolment counts
//   POST { action: 'create' }      → start one (disabled, with no steps)
//   POST { action: 'importCampaign' } → save a whole chat-drafted campaign as its steps (stays off)
//   POST { action: 'rename', name }   → rename a campaign (a label only; allowed while it is on)
//   POST { action: 'saveStep' }    → add or edit a step; re-renders its snapshot
//   POST { action: 'deleteStep' }  → remove a step
//   POST { action: 'deleteSequence' } → delete the whole series (must be switched off; owner/admin)
//   POST { action: 'setTrigger', trigger, segmentId? } → who receives it
//   POST { action: 'setStop', stopOnLeave, stopSegmentId } → who stops receiving it part way
//   POST { action: 'enable', includeExisting? } → turn it on / off
//   POST { action: 'generate' }    → draft a step with the assistant
//   POST { action: 'refine' }      → revise a step's copy. RETURNS ONLY; the author accepts it.
//   POST { action: 'preview' }     → the step rendered exactly as a subscriber will see it
//
// ⚠️ A WELCOME EMAIL IS AN EMAIL. It was for a long time the one email in the product with no
// preview, no layout, no pictures and no assistant — a plain textarea, sent unattended to people
// who have just met the business, which is the highest-stakes email a small sender writes. It now
// has the same four capabilities an issue has, through the same modules, so there is one behaviour
// to learn and one place each of them is implemented.
//
// ⚠️ ENABLING IS THE CONSEQUENTIAL ACTION and it is owner/admin only. Everything before it is
// drafting; enabling is the decision that these words go to every future subscriber automatically,
// with nobody reading them again.

import { HandlerEvent } from '@netlify/functions';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import {
    aiAssistants, audienceForms, audienceSegments, newsletterSequenceEnrolments, newsletterSequenceSends,
    newsletterSequenceSteps, newsletterSequences, organisations,
} from '../../db/schema';
import { requireTenant } from '../../src/utils/tenant';
import { renderForRecipient, renderIssueSnapshot } from '../../src/utils/newsletter-render';
import {
    draftSequenceEmail, refineEmailCopy, refineInstructionFor, scrubMergeTags,
} from '../../src/utils/newsletter-generate';
import { loadCustomFieldDefs, loadCustomFieldKeys } from '../../src/utils/audience-custom-fields';
import { applyProseToDesign, designToMarkdown, normaliseDesign } from '../../src/utils/newsletter-design';
import { designFromTemplate } from '../../src/config/newsletter-templates';
import { loadBrandNewsletterTheme } from '../../src/utils/brand-theme';
import { resolveBaseUrl } from '../../src/utils/base-url';
import { resolveSendRoute } from '../../src/utils/newsletter-send';
import { withLambda } from '@netlify/aws-lambda-compat';
import { FIRST_ORDER_TRIGGER } from '../../src/utils/shop-first-order-flow';
import { countWaitingMembers, defaultStopOnLeave, resetBaseline, segmentMemberCondition, SEGMENT_TRIGGER } from '../../src/utils/newsletter-segment-flow';

/** The trigger check refused a value (db/z-shop-first-order-flow.sql not applied yet) — say so, not a bare 500. */
function isTriggerCheck(err: unknown): boolean {
    const e = err as { code?: string; cause?: { code?: string; constraint_name?: string }; constraint_name?: string };
    return (e?.code ?? e?.cause?.code) === '23514' && /trigger_check/.test(String(e?.constraint_name ?? e?.cause?.constraint_name ?? err));
}
const NEEDS_FIRST_ORDER_UPDATE = { code: 'NEEDS_UPDATE', error: 'This workspace is not yet set up for this kind of flow. Nothing was changed — try again after the next update.' };
/** "Everyone who subscribes" and "first order": at most one flow of each may be on. */
const ONE_ON = (t: string) => t === 'subscribed' || t === FIRST_ORDER_TRIGGER;

const BAD_SEGMENT = { code: 'BAD_SEGMENT', error: 'Choose a segment or tag. If you did, it was deleted or its rules no longer work — check it on the Audience page.' };
const SAME_SEGMENT = { code: 'SAME_SEGMENT', error: 'A flow cannot start and stop on the same segment or tag.' };

const json = (statusCode: number, obj: unknown) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
});

const WRITE_ROLES = ['owner', 'admin', 'member'];
const ENABLE_ROLES = ['owner', 'admin'];
const MAX_STEPS = 8;
const MAX_BODY = 20000;

export default withLambda(async (event: HandlerEvent) => {
    const db = getDb();

    if (event.httpMethod === 'GET') {
        const ctx = await requireTenant(event, db);
        if ('error' in ctx) return ctx.error;
        try {
            // Every automatic email series this org has: the ONE welcome sequence, and any number of
            // email flows a sign-up form starts (trigger 'form'). The picker in the Email Studio
            // and the form builder's campaign dropdown both read this list.
            const sequences = await db.select({
                id: newsletterSequences.id, name: newsletterSequences.name, triggerEvent: newsletterSequences.triggerEvent,
                isEnabled: newsletterSequences.isEnabled, segmentName: audienceSegments.name, segmentKind: audienceSegments.kind,
                steps: sql<number>`(SELECT count(*)::int FROM newsletter_sequence_steps s WHERE s.sequence_id = ${newsletterSequences.id})`,
            }).from(newsletterSequences)
                .leftJoin(audienceSegments, eq(audienceSegments.id, newsletterSequences.segmentId))
                .where(eq(newsletterSequences.organisationId, ctx.organisationId))
                .orderBy(asc(newsletterSequences.createdAt));
            // ?summary=1 — every campaign with its headline numbers, for the Email Marketing
            // Assistant's Campaigns tab (assistant-email-campaigns.js). One request, not one per row.
            if (event.queryStringParameters?.summary === '1') {
                return json(200, { campaigns: await campaignSummaries(db, ctx.organisationId, sequences) });
            }
            const wantId = Number(event.queryStringParameters?.sequenceId || '') || null;
            // No id = the "everyone who subscribes" campaign that is ON (else the oldest one) — how
            // callers from before campaigns had ids still find "the welcome sequence".
            const [sequence] = await db.select().from(newsletterSequences)
                .where(and(
                    eq(newsletterSequences.organisationId, ctx.organisationId),
                    wantId ? eq(newsletterSequences.id, wantId) : eq(newsletterSequences.triggerEvent, 'subscribed'),
                ))
                .orderBy(desc(newsletterSequences.isEnabled), asc(newsletterSequences.createdAt))
                .limit(1);
            if (!sequence) return json(200, { sequence: null, steps: [], enrolments: {}, sequences });

            // For the "Who receives it" and "Stop early" pickers, and the question asked on switching on.
            const segments = await db.select({ id: audienceSegments.id, name: audienceSegments.name, kind: audienceSegments.kind })
                .from(audienceSegments).where(eq(audienceSegments.organisationId, ctx.organisationId)).orderBy(asc(audienceSegments.name));
            const segmentWaiting = sequence.triggerEvent === SEGMENT_TRIGGER
                ? await countWaitingMembers(db, { organisationId: ctx.organisationId, sequenceId: sequence.id, segmentId: sequence.segmentId })
                : null;

            const steps = await db.select().from(newsletterSequenceSteps)
                .where(eq(newsletterSequenceSteps.sequenceId, sequence.id))
                .orderBy(asc(newsletterSequenceSteps.stepNumber));

            // Counts by state. "How many people are part way through this?" is the question an
            // owner asks before switching it off, and it should not require a support request.
            const counts = await db
                .select({ state: newsletterSequenceEnrolments.state, n: sql<number>`count(*)::int` })
                .from(newsletterSequenceEnrolments)
                .where(eq(newsletterSequenceEnrolments.sequenceId, sequence.id))
                .groupBy(newsletterSequenceEnrolments.state);
            const enrolments: Record<string, number> = {};
            for (const c of counts) enrolments[c.state] = c.n;

            // Halted, by reason — "unsubscribed" is the campaign's unsubscribe count.
            const haltRows = await db
                .select({ reason: newsletterSequenceEnrolments.haltReason, n: sql<number>`count(*)::int` })
                .from(newsletterSequenceEnrolments)
                .where(and(eq(newsletterSequenceEnrolments.sequenceId, sequence.id), eq(newsletterSequenceEnrolments.state, 'halted')))
                .groupBy(newsletterSequenceEnrolments.haltReason);
            const halted: Record<string, number> = {};
            for (const h of haltRows) halted[h.reason || 'other'] = h.n;

            // ── Settings the campaign does not store itself (2026-10-06) ─────────────────────────
            // Who it reaches is decided by the sign-up forms: a form campaign by the forms linked to
            // it, the welcome sequence by every active form NOT linked to a campaign of its own. Each
            // form may also put people into a segment. Shown read-only; linking lives on the form.
            const formRows = await db
                .select({
                    id: audienceForms.id, name: audienceForms.name, status: audienceForms.status,
                    slug: audienceForms.slug, segmentId: audienceForms.segmentId, segmentName: audienceSegments.name,
                })
                .from(audienceForms)
                .leftJoin(audienceSegments, eq(audienceSegments.id, audienceForms.segmentId))
                .where(and(
                    eq(audienceForms.organisationId, ctx.organisationId),
                    sequence.triggerEvent === 'form'
                        ? eq(audienceForms.sequenceId, sequence.id)
                        // A first-order flow is started by the shop, never by a form (slice 4b).
                        : sequence.triggerEvent === FIRST_ORDER_TRIGGER ? sql`false`
                        // A segment flow is started by joining the segment: list the forms that add people to it.
                        : sequence.triggerEvent === SEGMENT_TRIGGER
                            ? (sequence.segmentId ? eq(audienceForms.segmentId, sequence.segmentId) : sql`false`)
                        : sql`${audienceForms.sequenceId} IS NULL AND ${audienceForms.status} = 'active'`,
                ))
                .orderBy(asc(audienceForms.name));

            const stats = await sequenceStats(db, sequence.id, enrolments, halted);
            return json(200, { sequence, steps, enrolments, halted, forms: formRows, stats, sequences, segments, segmentWaiting });
        } catch (err) {
            const code = (err as { code?: string; cause?: { code?: string } })?.code
                ?? (err as { cause?: { code?: string } })?.cause?.code;
            if (code !== '42P01') throw err;
            return json(200, { sequence: null, steps: [], enrolments: {}, needsSetup: true });
        }
    }

    if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

    const ctx = await requireTenant(event, db, { roles: WRITE_ROLES });
    if ('error' in ctx) return ctx.error;
    const orgId = ctx.organisationId;

    let body: any;
    try { body = JSON.parse(event.body || '{}'); }
    catch { return json(400, { error: 'Invalid JSON body.' }); }
    const action = String(body.action || '');

    // An email flow a sign-up form starts. Unlike the welcome sequence there can be any number,
    // so this always creates — the name is what tells them apart in the pickers.
    if (action === 'create' && body.trigger === 'form') {
        const assistantId = Number(body.assistantId || '') || null;
        if (assistantId) {
            const [a] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
                .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
            if (!a) return json(404, { error: 'Assistant not found.' });
        }
        const [sequence] = await db.insert(newsletterSequences).values({
            organisationId: orgId, assistantId, triggerEvent: 'form',
            name: String(body.name || 'Form email flow').trim().slice(0, 80) || 'Form email flow',
            createdBy: ctx.userId,
        }).returning();
        return json(200, { sequence });
    }

    if (action === 'create') {
        // An "everyone who subscribes" campaign. Any number may exist since 2026-10-06 (only one may
        // be ON — see db/newsletter-sequences-everyone-campaigns.sql). Without `newCampaign` this is
        // the old "Create a welcome sequence" button, which stays idempotent: a double click must
        // not make two.
        if (body.newCampaign !== true) {
            const [existing] = await db.select().from(newsletterSequences)
                .where(and(
                    eq(newsletterSequences.organisationId, orgId),
                    eq(newsletterSequences.triggerEvent, 'subscribed'),
                )).orderBy(desc(newsletterSequences.isEnabled), asc(newsletterSequences.createdAt)).limit(1);
            if (existing) return json(200, { sequence: existing });
        }

        const assistantId = Number(body.assistantId || '') || null;
        if (assistantId) {
            const [a] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
                .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
            if (!a) return json(404, { error: 'Assistant not found.' });
        }
        const [sequence] = await db.insert(newsletterSequences).values({
            organisationId: orgId,
            assistantId,
            name: String(body.name || 'Welcome sequence').trim().slice(0, 80) || 'Welcome sequence',
            createdBy: ctx.userId,
        }).returning();
        return json(200, { sequence });
    }

    // A whole campaign from the chat card (src/utils/newsletter-campaign-chat-draft.ts), saved as
    // a NEW campaign in one go (never over an existing one's emails). Above the "no sequence yet"
    // lookup because it creates one.
    //  • The same campaign is already there → deduped. A stored card re-renders its Save button on
    //    every reload of the conversation, so it WILL be pressed twice.
    // The campaign is never switched on here. Enabling stays owner/admin only, in the Studio.
    if (action === 'importCampaign') {
        const raw = Array.isArray(body.steps) ? body.steps : [];
        if (!raw.length) return json(400, { error: 'There are no emails in this campaign to save.' });
        if (raw.length > MAX_STEPS) return json(400, { error: `A sequence can have at most ${MAX_STEPS} emails.` });

        const customKeys = await loadCustomFieldKeys(db, orgId);
        const steps = raw.map((st: any, i: number) => ({
            stepNumber: i + 1,
            delayDays: Math.max(0, Math.min(90, Number(st?.delayDays ?? 0) || 0)),
            subject: String(st?.subject || '').trim().slice(0, 200),
            preheader: String(st?.preheader || '').trim().slice(0, 200) || null,
            bodyMarkdown: scrubMergeTags(String(st?.bodyMarkdown || '').slice(0, MAX_BODY), customKeys).text,
        }));
        const blank = steps.findIndex((st: { subject: string; bodyMarkdown: string }) => !st.subject || !st.bodyMarkdown.trim());
        if (blank !== -1) return json(400, { error: `Email ${blank + 1} has no subject or no copy yet.` });

        const assistantId = Number(body.assistantId || '') || null;
        if (assistantId) {
            const [a] = await db.select({ id: aiAssistants.id }).from(aiAssistants)
                .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId))).limit(1);
            if (!a) return json(404, { error: 'Assistant not found.' });
        }

        // Every saved campaign is a NEW campaign (2026-10-06) — "everyone who subscribes" included, which
        // used to REPLACE the one welcome sequence's emails. Matched by trigger + name + identical
        // emails only, so a second press of Save is a no-op rather than a duplicate.
        const formTrigger = body.trigger === 'form';
        const firstOrderTrigger = body.trigger === FIRST_ORDER_TRIGGER;
        const segmentTrigger = body.trigger === SEGMENT_TRIGGER;
        const savedTrigger = formTrigger ? 'form' : firstOrderTrigger ? FIRST_ORDER_TRIGGER : segmentTrigger ? SEGMENT_TRIGGER : 'subscribed';
        const segmentId = segmentTrigger ? Number(body.segmentId || '') || null : null;
        if (segmentTrigger && !await segmentMemberCondition(db, orgId, segmentId)) return json(400, BAD_SEGMENT);
        const stopOnLeave = await defaultStopOnLeave(db, orgId, segmentId);
        const campaignName = String(body.name || '').trim().slice(0, 80) || (formTrigger ? 'Form email flow' : firstOrderTrigger ? 'First order thank-you' : segmentTrigger ? 'Segment email flow' : 'Welcome sequence');
        const [existing] = await db.select().from(newsletterSequences)
            .where(and(
                eq(newsletterSequences.organisationId, orgId),
                eq(newsletterSequences.triggerEvent, savedTrigger),
                eq(newsletterSequences.name, campaignName),
                segmentId ? eq(newsletterSequences.segmentId, segmentId) : undefined,
            )).limit(1);
        const current = existing
            ? await db.select({
                stepNumber: newsletterSequenceSteps.stepNumber, delayDays: newsletterSequenceSteps.delayDays,
                subject: newsletterSequenceSteps.subject, bodyMarkdown: newsletterSequenceSteps.bodyMarkdown,
            }).from(newsletterSequenceSteps)
                .where(eq(newsletterSequenceSteps.sequenceId, existing.id))
                .orderBy(asc(newsletterSequenceSteps.stepNumber))
            : [];

        const same = current.length === steps.length && current.every((cur, i) =>
            cur.subject === steps[i].subject && cur.bodyMarkdown === steps[i].bodyMarkdown && cur.delayDays === steps[i].delayDays);
        if (existing && same) return json(200, { sequence: existing, deduped: true, stepCount: steps.length });
        // A same-named campaign with DIFFERENT emails is a different campaign, not a replacement.

        const [org] = await db.select({ name: organisations.name }).from(organisations)
            .where(eq(organisations.id, orgId)).limit(1);
        const baseUrl = resolveBaseUrl(event.headers as Record<string, string | undefined>);
        // Snapshotted at save, exactly as saveStep does — the worker never renders from the body.
        // Plain Markdown only: a chat campaign carries no design, so there are no images to resolve.
        const rendered = await Promise.all(steps.map((st: { bodyMarkdown: string; preheader: string | null }) => renderIssueSnapshot({
            bodyMarkdown: st.bodyMarkdown,
            design: null,
            preheader: st.preheader,
            senderName: org?.name || 'Your business',
            baseUrl,
        })));

        // Until db/newsletter-sequences-everyone-campaigns.sql is applied, the OLD one-welcome-per-org
        // index refuses a second "everyone" campaign (23505) — say so instead of a bare 500.
        const isOldIndex = (err: unknown) => {
            const e = err as { code?: string; cause?: { code?: string; constraint_name?: string }; constraint_name?: string };
            return (e?.code ?? e?.cause?.code) === '23505' && /welcome_uidx/.test(String(e?.constraint_name ?? e?.cause?.constraint_name ?? err));
        };
        let sequence;
        try { sequence = await db.transaction(async (tx) => {
            const [seq] = await tx.insert(newsletterSequences).values({
                organisationId: orgId,
                assistantId,
                triggerEvent: savedTrigger,
                segmentId,
                stopOnLeave,
                name: campaignName,
                createdBy: ctx.userId,
            }).returning();
            await tx.insert(newsletterSequenceSteps).values(steps.map((st: any, i: number) => ({
                organisationId: orgId,
                sequenceId: seq.id,
                stepNumber: st.stepNumber,
                delayDays: st.delayDays,
                subject: st.subject,
                preheader: st.preheader,
                bodyMarkdown: st.bodyMarkdown,
                design: null,
                renderedPayload: rendered[i],
            })));
            return seq;
        }); } catch (err) {
            if (isOldIndex(err)) return json(409, { code: 'NEEDS_UPDATE', error: 'You already have a campaign for everyone who subscribes, and this workspace is not yet set up for a second one. Save these emails as "People who fill in a form" for now.' });
            if (isTriggerCheck(err)) return json(409, NEEDS_FIRST_ORDER_UPDATE);
            throw err;
        }
        return json(200, { sequence, deduped: false, replaced: false, stepCount: steps.length });
    }

    // Every action below works on ONE sequence: the one named by sequenceId (an email flow a form
    // starts), or the welcome sequence when none is given — which is every caller that predates them.
    const seqId = Number(body.sequenceId || '') || null;
    const [sequence] = await db.select().from(newsletterSequences)
        .where(and(
            eq(newsletterSequences.organisationId, orgId),
            seqId ? eq(newsletterSequences.id, seqId) : eq(newsletterSequences.triggerEvent, 'subscribed'),
        ))
        .orderBy(desc(newsletterSequences.isEnabled), asc(newsletterSequences.createdAt))
        .limit(1);
    if (!sequence) return json(404, { error: seqId ? 'That email flow no longer exists.' : 'No welcome sequence yet.' });

    // Rename. A name is only a label — it is not what decides who receives the emails (the trigger
    // does) — so it may change while the campaign is on, by anyone who can edit its emails.
    if (action === 'rename') {
        const name = String(body.name || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
        if (!name) return json(400, { error: 'Give the campaign a name.' });
        const [updated] = await db.update(newsletterSequences)
            .set({ name, updatedAt: new Date() })
            .where(and(eq(newsletterSequences.id, sequence.id), eq(newsletterSequences.organisationId, orgId)))
            .returning();
        return json(200, { sequence: updated });
    }

    if (action === 'saveStep') {
        const stepNumber = Number(body.stepNumber || 0);
        if (!Number.isFinite(stepNumber) || stepNumber < 1 || stepNumber > MAX_STEPS) {
            return json(400, { error: `A sequence can have at most ${MAX_STEPS} steps.` });
        }
        const subject = String(body.subject || '').trim().slice(0, 200);
        if (!subject) return json(400, { error: 'Give the email a subject line.' });

        // ⚠️ SAME RULE AS AN ISSUE: when a design is present it is authoritative and body_markdown
        // is derived from it. See src/utils/newsletter-design.ts — one source of truth, and the
        // prose mirror is what the text part and the deliverability findings read.
        const customKeys = await loadCustomFieldKeys(db, orgId);
        const design = normaliseDesign(body.design);
        const rawBody = design ? designToMarkdown(design) : String(body.bodyMarkdown || '').slice(0, MAX_BODY);
        // Scrubbed like every other write path — a step can carry a tag the send worker cannot
        // resolve just as easily as an issue can, and this one goes out unattended.
        const bodyMarkdown = scrubMergeTags(rawBody, customKeys).text;
        if (!bodyMarkdown.trim()) return json(400, { error: 'Write the email before saving it.' });

        const [org] = await db.select({ name: organisations.name }).from(organisations)
            .where(eq(organisations.id, orgId)).limit(1);

        const baseUrl = resolveBaseUrl(event.headers as Record<string, string | undefined>);
        // ⚠️ A step is snapshotted at SAVE and sent unattended for months afterwards, so an image
        // with no resolvable origin would be silently missing from every welcome email from now on
        // — with nobody watching. Refused, exactly as approving an issue is.
        if (design && !baseUrl && design.blocks.some((b) => b.type === 'image' && b.assetId)) {
            return json(500, { error: 'This deployment cannot build image links right now, so the pictures would be missing. Try again shortly.' });
        }

        // ⚠️ The snapshot is rebuilt HERE, at save. The worker never renders from body_markdown, so
        // an edit made while somebody is part way through the series changes what they receive from
        // the NEXT step onward and never rewrites one already sent.
        const rendered = await renderIssueSnapshot({
            bodyMarkdown,
            design,
            preheader: String(body.preheader || '').trim().slice(0, 200) || null,
            senderName: org?.name || 'Your business',
            baseUrl,
        });

        const delayDays = Math.max(0, Math.min(90, Number(body.delayDays ?? 0) || 0));
        const preheader = String(body.preheader || '').trim().slice(0, 200) || null;

        const [step] = await db.insert(newsletterSequenceSteps).values({
            organisationId: orgId,
            sequenceId: sequence.id,
            stepNumber,
            delayDays,
            subject,
            preheader,
            bodyMarkdown,
            design,
            renderedPayload: rendered,
        }).onConflictDoUpdate({
            target: [newsletterSequenceSteps.sequenceId, newsletterSequenceSteps.stepNumber],
            set: {
                delayDays,
                subject,
                preheader,
                bodyMarkdown,
                design,
                renderedPayload: rendered,
                updatedAt: new Date(),
            },
        }).returning();

        return json(200, { step });
    }

    if (action === 'generate') {
        try {
            const steps = await db.select({ subject: newsletterSequenceSteps.subject, stepNumber: newsletterSequenceSteps.stepNumber })
                .from(newsletterSequenceSteps)
                .where(eq(newsletterSequenceSteps.sequenceId, sequence.id))
                .orderBy(asc(newsletterSequenceSteps.stepNumber));
            const stepNumber = Math.max(1, Math.min(MAX_STEPS, Number(body.stepNumber || 1) || 1));
            // The layout the step editor currently has, sent up by the browser — a step being
            // written has no row yet, so the server cannot read it from anywhere else.
            const existingDesign = normaliseDesign(body.design);
            const result = await draftSequenceEmail(db, {
                organisationId: orgId,
                userId: ctx.userId,
                assistantId: sequence.assistantId,
                stepNumber,
                delayDays: Math.max(0, Math.min(90, Number(body.delayDays ?? 0) || 0)),
                notes: body.notes,
                // The other subjects, so email three does not open by introducing the business again.
                existingSubjects: steps.filter((st) => st.stepNumber !== stepNumber).map((st) => st.subject),
                // ⚠️ Only design a step that has no design. Otherwise the author already laid this
                // email out and the new copy flows INTO it, below.
                allowLayout: !existingDesign,
            });

            // ⚠️ Re-flow rather than rebuild. This used to replace the step's blocks wholesale with
            // blocksFromMarkdown in the BROWSER, which threw away every picture and button the
            // author had put in a welcome email — the issue editor has re-flowed since the Studio
            // shipped and this path never did. applyProseToDesign is the "your pictures stay where
            // they are" promise; a welcome email is entitled to it too.
            if (existingDesign) {
                const next = applyProseToDesign(existingDesign, result.bodyMarkdown);
                return json(200, { ...result, design: next, bodyMarkdown: designToMarkdown(next) });
            }
            // ⚠️ Returned, not saved. Same contract as everywhere else copy is written by a model:
            // the author reads it and presses Save, which is the step that makes it real.
            return json(200, result);
        } catch (err) {
            console.error('[newsletter-sequences] draft failed', { orgId }, err);
            return json(502, { error: 'The assistant could not draft this email. Try again in a moment.' });
        }
    }

    if (action === 'refine') {
        const bodyMarkdown = String(body.bodyMarkdown || '');
        if (!bodyMarkdown.trim()) return json(409, { error: 'There is nothing written yet — draft the email first, then ask for changes.' });
        const instruction = refineInstructionFor(body.mode, body.instruction).trim();
        if (!instruction) return json(400, { error: 'Say what you would like changed.' });
        try {
            const result = await refineEmailCopy(db, {
                organisationId: orgId,
                userId: ctx.userId,
                assistantId: sequence.assistantId,
                subject: String(body.subject || ''),
                preheader: String(body.preheader || ''),
                bodyMarkdown,
                instruction,
            });
            // ⚠️ Same re-flow as the draft path above, for the same reason: the browser used to
            // rebuild the step's blocks from the revised Markdown, deleting every picture and
            // button in it. A revision changes WORDS. Returned, not saved — the author still has to
            // press "Use this version".
            const existingDesign = normaliseDesign(body.design);
            if (existingDesign) {
                const next = applyProseToDesign(existingDesign, result.bodyMarkdown);
                return json(200, { ...result, design: next, bodyMarkdown: designToMarkdown(next) });
            }
            return json(200, result);
        } catch (err) {
            console.error('[newsletter-sequences] refine failed', { orgId }, err);
            return json(502, { error: 'The assistant could not revise this email. Try again in a moment.' });
        }
    }

    if (action === 'preview') {
        // Rendered through the SAME path as a real send, against sample data — an unattended email
        // is exactly the one whose preview has to be honest, because nobody will be watching when
        // it goes out.
        const [org] = await db.select({ name: organisations.name }).from(organisations)
            .where(eq(organisations.id, orgId)).limit(1);
        const senderName = org?.name || 'Your business';
        const design = normaliseDesign(body.design);
        const bodyMarkdown = design ? designToMarkdown(design) : String(body.bodyMarkdown || '').slice(0, MAX_BODY);
        const snapshot = await renderIssueSnapshot({
            bodyMarkdown,
            design,
            preheader: String(body.preheader || '').trim().slice(0, 200) || null,
            senderName,
            baseUrl: resolveBaseUrl(event.headers as Record<string, string | undefined>),
        });
        const merged = renderForRecipient({
            snapshot,
            contact: {
                firstName: 'Jane', lastName: 'Okafor', company: 'Acme Ltd', email: 'jane@example.com',
                customFields: Object.fromEntries((await loadCustomFieldDefs(db, orgId)).map((f) => [f.key, f.label])),
            },
            senderName,
            unsubscribeUrl: '#preview-unsubscribe',
            postalAddress: null,
        });
        return json(200, { html: merged.html, text: merged.text });
    }

    if (action === 'template') {
        // The same starting layouts an issue gets. Not saved here — the step form holds it until
        // the author presses Save, so abandoning a template does not leave one behind.
        const design = designFromTemplate(body.template, await loadBrandNewsletterTheme(db, orgId));
        return json(200, { design, bodyMarkdown: designToMarkdown(design) });
    }

    // Delete a whole email flow (or the welcome sequence).
    //
    // ⚠️ REFUSED WHILE IT IS ON. Switching it off is the step that tells the person how many people
    // are part way through and stops them (newsletter.js asks, the worker halts them) — deleting a
    // live series would skip that conversation and take the record of those people with it.
    // Owner/admin only, like switching on: it is the consequential action, not a draft edit.
    // Steps and enrolments cascade; a sign-up form linked to it falls back to the welcome sequence
    // (audience_forms.sequence_id ON DELETE SET NULL), and the forms' stored definitions are
    // cleared to match so the builder does not show a link to nothing.
    if (action === 'deleteSequence') {
        if (!ENABLE_ROLES.includes(ctx.role)) {
            return json(403, { error: 'Only an owner or admin can delete an email flow.' });
        }
        if (sequence.isEnabled) {
            return json(409, { code: 'SEQUENCE_ENABLED', error: 'Switch this campaign off before deleting it.' });
        }
        await db.transaction(async (tx) => {
            await tx.execute(sql`
                UPDATE audience_forms
                   SET definition = jsonb_set(definition, '{campaign}', '{"sequenceId": null, "skipWelcome": false}'::jsonb),
                       updated_at = now()
                 WHERE organisation_id = ${orgId} AND sequence_id = ${sequence.id} AND definition IS NOT NULL`);
            await tx.delete(newsletterSequences)
                .where(and(eq(newsletterSequences.id, sequence.id), eq(newsletterSequences.organisationId, orgId)));
        });
        return json(200, { deleted: true });
    }

    if (action === 'deleteStep') {
        const stepNumber = Number(body.stepNumber || 0);
        await db.delete(newsletterSequenceSteps).where(and(
            eq(newsletterSequenceSteps.sequenceId, sequence.id),
            eq(newsletterSequenceSteps.stepNumber, stepNumber),
        ));
        // Deliberately NOT renumbering the rest. An enrolment records last_step_sent as a NUMBER,
        // so shuffling the numbering underneath somebody mid-series would either re-send them a
        // step or skip one. Gaps are harmless: the worker asks for the next step GREATER than the
        // last one sent, not for a specific number.
        return json(200, { deleted: true });
    }

    // Who receives it — "everyone who subscribes" or "people who fill in a linked sign-up form".
    // The welcome sequence is just a campaign with the first audience (2026-10-06). Moving an ON
    // campaign to "everyone" while another "everyone" one is on is refused, as switching on is.
    if (action === 'setTrigger') {
        const to = body.trigger === SEGMENT_TRIGGER ? SEGMENT_TRIGGER : (body.trigger === 'form' ? 'form' : body.trigger === 'subscribed' ? 'subscribed' : body.trigger === FIRST_ORDER_TRIGGER ? FIRST_ORDER_TRIGGER : null);
        if (!to) return json(400, { error: 'Choose who receives this campaign.' });
        const segmentId = to === SEGMENT_TRIGGER ? Number(body.segmentId || '') || null : null;
        if (to === sequence.triggerEvent && segmentId === sequence.segmentId) return json(200, { sequence });
        // Who is "already there" is recorded when a segment flow is switched on, and people part way through are held to
        // its segment — so a live one never changes audience underneath them.
        if (sequence.isEnabled && (to === SEGMENT_TRIGGER || sequence.triggerEvent === SEGMENT_TRIGGER)) {
            return json(409, { code: 'SWITCH_OFF_FIRST', error: 'Switch this flow off before changing who receives it.' });
        }
        if (to === SEGMENT_TRIGGER) {
            if (!await segmentMemberCondition(db, orgId, segmentId)) return json(400, BAD_SEGMENT);
            if (segmentId === sequence.stopSegmentId) return json(400, SAME_SEGMENT);
        }
        // review #903: a flow sign-up forms still start can't become a first-order flow — say which forms to unlink.
        if (to === FIRST_ORDER_TRIGGER || to === SEGMENT_TRIGGER) {
            const linked = await db.select({ name: audienceForms.name }).from(audienceForms)
                .where(and(eq(audienceForms.organisationId, orgId), eq(audienceForms.sequenceId, sequence.id))).limit(5);
            if (linked.length) return json(409, { code: 'FORMS_LINKED', error: `Sign-up forms still start this flow (${linked.map((f) => `"${f.name}"`).join(', ')}). Unlink them in Audience ▸ Sign-up forms first, or make a new flow for ${to === SEGMENT_TRIGGER ? 'this segment' : 'shop buyers'}.` });
        }
        if (ONE_ON(to) && sequence.isEnabled) {
            const [other] = await db.select({ name: newsletterSequences.name }).from(newsletterSequences)
                .where(and(
                    eq(newsletterSequences.organisationId, orgId),
                    eq(newsletterSequences.triggerEvent, to),
                    eq(newsletterSequences.isEnabled, true),
                    ne(newsletterSequences.id, sequence.id),
                )).limit(1);
            if (other) return json(409, to === 'subscribed'
                ? { code: 'ANOTHER_EVERYONE_ON', error: `"${other.name}" is already on for everyone who subscribes. Switch it off first, or switch this campaign off before changing who receives it.` }
                : { code: 'ANOTHER_FIRST_ORDER_ON', error: `"${other.name}" is already on for shop buyers' first orders. Switch it off first, or switch this flow off before changing who receives it.` });
        }
        const stopOnLeave = await defaultStopOnLeave(db, orgId, segmentId);
        let updated;
        try {
            [updated] = await db.update(newsletterSequences)
                .set({ triggerEvent: to, segmentId, stopOnLeave, updatedAt: new Date() })
                .where(and(eq(newsletterSequences.id, sequence.id), eq(newsletterSequences.organisationId, orgId)))
                .returning();
        } catch (err) {
            if (isTriggerCheck(err)) return json(409, NEEDS_FIRST_ORDER_UPDATE);
            throw err;
        }
        return json(200, { sequence: updated });
    }

    // Who stops receiving it part way: people who leave its segment, and people who join another one ("Paying").
    // Allowed while it is on, but then only by whoever may switch it on: loosening it keeps live emails going.
    if (action === 'setStop') {
        if (sequence.isEnabled && !ENABLE_ROLES.includes(ctx.role)) {
            return json(403, { error: 'Only an owner or admin can change when a flow that is on stops.' });
        }
        const stopSegmentId = Number(body.stopSegmentId || '') || null;
        if (stopSegmentId) {
            if (!await segmentMemberCondition(db, orgId, stopSegmentId)) return json(400, BAD_SEGMENT);
            if (sequence.triggerEvent === SEGMENT_TRIGGER && stopSegmentId === sequence.segmentId) return json(400, SAME_SEGMENT);
        }
        const [updated] = await db.update(newsletterSequences)
            .set({ stopOnLeave: body.stopOnLeave !== false, stopSegmentId, updatedAt: new Date() })
            .where(and(eq(newsletterSequences.id, sequence.id), eq(newsletterSequences.organisationId, orgId)))
            .returning();
        return json(200, { sequence: updated });
    }

    if (action === 'enable') {
        if (!ENABLE_ROLES.includes(ctx.role)) {
            return json(403, { error: 'Only an owner or admin can switch an email flow on.' });
        }
        const enable = body.enabled !== false;

        if (enable) {
            const [{ n }] = await db
                .select({ n: sql<number>`count(*)::int` })
                .from(newsletterSequenceSteps)
                .where(and(
                    eq(newsletterSequenceSteps.sequenceId, sequence.id),
                    eq(newsletterSequenceSteps.isEnabled, true),
                ));
            // Enabling an empty sequence would enrol every new subscriber into nothing and complete
            // them immediately — a switch that looks on and does nothing.
            if (!n) return json(400, { error: 'Write at least one email before switching this on.' });
        }

        // A segment flow records who is already in the segment as it goes on; they are not emailed unless asked for.
        const inSegment = enable && sequence.triggerEvent === SEGMENT_TRIGGER
            ? await segmentMemberCondition(db, orgId, sequence.segmentId) : null;
        if (enable && sequence.triggerEvent === SEGMENT_TRIGGER && !inSegment) return json(400, BAD_SEGMENT);
        if (enable && sequence.stopSegmentId && !await segmentMemberCondition(db, orgId, sequence.stopSegmentId)) {
            return json(400, { error: 'The segment that stops this flow early cannot be used any more. Choose another under Stop early.' });
        }

        // Only ONE "everyone who subscribes" (or "first order") flow may be on (the database enforces it too). If
        // another is on, ask — `takeOver: true` switches that one off and this one on, together.
        let other: { id: number; name: string } | undefined;
        if (enable && ONE_ON(sequence.triggerEvent)) {
            [other] = await db.select({ id: newsletterSequences.id, name: newsletterSequences.name })
                .from(newsletterSequences)
                .where(and(
                    eq(newsletterSequences.organisationId, orgId),
                    eq(newsletterSequences.triggerEvent, sequence.triggerEvent),
                    eq(newsletterSequences.isEnabled, true),
                    ne(newsletterSequences.id, sequence.id),
                )).limit(1);
            if (other && body.takeOver !== true) {
                return json(409, sequence.triggerEvent === 'subscribed' ? {
                    code: 'ANOTHER_EVERYONE_ON', otherId: other.id, otherName: other.name,
                    error: `"${other.name}" already goes to everyone who subscribes. Only one such campaign can be on at a time.`,
                } : {
                    code: 'ANOTHER_FIRST_ORDER_ON', otherId: other.id, otherName: other.name,
                    error: `"${other.name}" already goes to shop buyers after their first order. Only one such flow can be on at a time.`,
                });
            }
        }

        let updated;
        try { [updated] = await db.transaction(async (tx) => {
            if (other) {
                await tx.update(newsletterSequences)
                    .set({ isEnabled: false, enabledAt: null, enabledBy: null, updatedAt: new Date() })
                    .where(eq(newsletterSequences.id, other.id));
            }
            // Pressing "on" for a flow that is already on must not forget who was waiting to be started.
            if (inSegment && !sequence.isEnabled) {
                await resetBaseline(tx as unknown as Db, { organisationId: orgId, sequenceId: sequence.id, inSegment, includeExisting: body.includeExisting === true });
            }
            return tx.update(newsletterSequences).set({
                isEnabled: enable,
                enabledAt: enable ? new Date() : null,
                enabledBy: enable ? ctx.userId : null,
                updatedAt: new Date(),
            }).where(eq(newsletterSequences.id, sequence.id)).returning();
        }); } catch (err) {
            // Another "everyone" campaign was switched on between the check above and this write —
            // the partial unique index refused it. Same answer as the check, not a bare 500.
            const e = err as { code?: string; cause?: { code?: string } };
            if ((e?.code ?? e?.cause?.code) === '23505') {
                return json(409, sequence.triggerEvent === FIRST_ORDER_TRIGGER
                    ? { code: 'ANOTHER_FIRST_ORDER_ON', error: 'Another flow for shop buyers\' first orders was just switched on. Reload and try again.' }
                    : { code: 'ANOTHER_EVERYONE_ON', error: 'Another campaign for everyone who subscribes was just switched on. Reload and try again.' });
            }
            throw err;
        }

        // Say what switching off does NOT do: existing enrolments stop at their next step (the
        // worker re-reads this flag), but nothing already delivered is recalled.
        if (!enable) return json(200, { sequence: updated, note: 'Anyone part way through will not receive the rest.' });

        // Switching on with no way to send used to look like success and then send nothing. It is
        // still allowed — people queue and go out once a route exists — but it is said out loud.
        const routed = await resolveSendRoute(db, orgId, { recipientCount: 1, senderName: '' }).catch(() => null);
        const blocked = !routed || 'error' in routed;
        return json(200, {
            sequence: updated,
            sendBlocked: blocked,
            note: blocked
                ? 'Switched on — but nothing can send yet. Verify a sending domain or connect a mailbox under Sending; new subscribers will wait and their emails go out as soon as you do.'
                : null,
        });
    }

    return json(400, { error: `Unknown action: ${action}` });
});

type Db = ReturnType<typeof getDb>;

/**
 * Campaign performance, the industry-standard set: sent, delivered, unique opens, unique clicks,
 * bounces, spam complaints, unsubscribes — overall and per email. Rates are over DELIVERED (falling
 * back to sent before delivery events arrive), click-to-open over opens. Opens and clicks only exist
 * for emails sent through a verified sending domain (the provider reports them); a mailbox send is
 * counted as sent and nothing more, so `trackedSends` says how many the engagement numbers cover.
 * null when db/newsletter-sequence-sends.sql has not been applied.
 */
async function sequenceStats(db: Db, sequenceId: number, enrolments: Record<string, number>, halted: Record<string, number>) {
    let rows: Array<{ stepNumber: number; sent: number; delivered: number; opened: number; clicked: number; bounced: number; complained: number; tracked: number }>;
    try {
        rows = await db.select({
            stepNumber: newsletterSequenceSends.stepNumber,
            sent: sql<number>`count(*)::int`,
            delivered: sql<number>`count(*) filter (where ${newsletterSequenceSends.status} in ('delivered','complained') or ${newsletterSequenceSends.openedAt} is not null)::int`,
            opened: sql<number>`count(${newsletterSequenceSends.openedAt})::int`,
            clicked: sql<number>`count(${newsletterSequenceSends.clickedAt})::int`,
            bounced: sql<number>`count(*) filter (where ${newsletterSequenceSends.status} = 'bounced')::int`,
            complained: sql<number>`count(*) filter (where ${newsletterSequenceSends.status} = 'complained')::int`,
            tracked: sql<number>`count(*) filter (where ${newsletterSequenceSends.provider} = 'resend')::int`,
        }).from(newsletterSequenceSends)
            .where(eq(newsletterSequenceSends.sequenceId, sequenceId))
            .groupBy(newsletterSequenceSends.stepNumber)
            .orderBy(asc(newsletterSequenceSends.stepNumber));
    } catch (err) {
        const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
        if (code === '42P01') return null;
        throw err;
    }
    const sum = (k: keyof (typeof rows)[number]) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
    const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
    const enrolled = Object.values(enrolments).reduce((a, n) => a + Number(n || 0), 0);
    const totals = {
        enrolled,
        inProgress: Number(enrolments.active || 0),
        completed: Number(enrolments.completed || 0),
        unsubscribed: Number(halted.unsubscribed || 0),
        sent: sum('sent'), delivered: sum('delivered'), opened: sum('opened'), clicked: sum('clicked'),
        bounced: sum('bounced'), complained: sum('complained'), trackedSends: sum('tracked'),
    };
    const base = (r: { delivered: number; sent: number; bounced: number }) => r.delivered || Math.max(0, r.sent - r.bounced);
    return {
        totals: {
            ...totals,
            deliveryRate: rate(totals.sent - totals.bounced, totals.sent),
            openRate: rate(totals.opened, base(totals)),
            clickRate: rate(totals.clicked, base(totals)),
            clickToOpenRate: rate(totals.clicked, totals.opened),
            bounceRate: rate(totals.bounced, totals.sent),
            complaintRate: rate(totals.complained, totals.sent),
            unsubscribeRate: rate(totals.unsubscribed, enrolled),
            completionRate: rate(totals.completed, enrolled),
        },
        steps: rows.map((r) => ({
            ...r,
            openRate: rate(r.opened, base(r)),
            clickRate: rate(r.clicked, base(r)),
            clickToOpenRate: rate(r.clicked, r.opened),
        })),
    };
}

/**
 * Headline numbers for every campaign at once: enrolment by state, unsubscribes, and the send
 * ledger's sent / delivered / unique opens / unique clicks / bounces. Rates as in sequenceStats.
 * The ledger part degrades to zeros when db/newsletter-sequence-sends.sql is not applied.
 */
async function campaignSummaries(
    db: Db,
    organisationId: number,
    sequences: Array<{ id: number; name: string; triggerEvent: string; isEnabled: boolean; steps: number }>,
) {
    const enrol = await db
        .select({
            sequenceId: newsletterSequenceEnrolments.sequenceId,
            enrolled: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${newsletterSequenceEnrolments.state} = 'active')::int`,
            completed: sql<number>`count(*) filter (where ${newsletterSequenceEnrolments.state} = 'completed')::int`,
            unsubscribed: sql<number>`count(*) filter (where ${newsletterSequenceEnrolments.haltReason} = 'unsubscribed')::int`,
        })
        .from(newsletterSequenceEnrolments)
        .where(eq(newsletterSequenceEnrolments.organisationId, organisationId))
        .groupBy(newsletterSequenceEnrolments.sequenceId);
    let sends: Array<{ sequenceId: number; sent: number; delivered: number; opened: number; clicked: number; bounced: number }> = [];
    try {
        sends = await db
            .select({
                sequenceId: newsletterSequenceSends.sequenceId,
                sent: sql<number>`count(*)::int`,
                delivered: sql<number>`count(*) filter (where ${newsletterSequenceSends.status} in ('delivered','complained') or ${newsletterSequenceSends.openedAt} is not null)::int`,
                opened: sql<number>`count(${newsletterSequenceSends.openedAt})::int`,
                clicked: sql<number>`count(${newsletterSequenceSends.clickedAt})::int`,
                bounced: sql<number>`count(*) filter (where ${newsletterSequenceSends.status} = 'bounced')::int`,
            })
            .from(newsletterSequenceSends)
            .where(eq(newsletterSequenceSends.organisationId, organisationId))
            .groupBy(newsletterSequenceSends.sequenceId);
    } catch (err) {
        const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
        if (code !== '42P01') throw err;
    }
    const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
    return sequences.map((q) => {
        const e = enrol.find((x) => x.sequenceId === q.id);
        const s = sends.find((x) => x.sequenceId === q.id);
        const sent = s?.sent ?? 0;
        const base = s ? (s.delivered || Math.max(0, sent - s.bounced)) : 0;
        return {
            ...q,
            enrolled: e?.enrolled ?? 0, inProgress: e?.active ?? 0, completed: e?.completed ?? 0, unsubscribed: e?.unsubscribed ?? 0,
            sent, opened: s?.opened ?? 0, clicked: s?.clicked ?? 0, bounced: s?.bounced ?? 0,
            openRate: rate(s?.opened ?? 0, base), clickRate: rate(s?.clicked ?? 0, base),
            unsubscribeRate: rate(e?.unsubscribed ?? 0, e?.enrolled ?? 0),
        };
    });
}
