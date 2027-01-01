// netlify/functions/lead-generation.ts
// Lead Generator (roleKey `lead_qualifier`) proactive tools — the LLM-backed engine
// behind the Data Hub "Add Lead" button and the Overview "Review Lead Ideas" flow on
// assistant-detail.html. All actions are tenant-scoped and ownership-checked (IDOR guard),
// and every produced lead lands in assistant_records as a `lead_scoring_card` so it renders
// identically to a chat-produced lead (disruptive-ui-registry.js → renderLeadScoringCard).
//
//   POST { action: 'update_lead_details', assistantId, recordId, fields: { title?, contactName?, contactEmail?, phone?, website?, notes?, rating? } }  ("" removes one)
//   POST { action: 'score_lead',    assistantId, lead: { name, company?, email?, website?, phone?, industry?, headcount?, notes? } }
//        → LLM scores the lead against the ICP; upserts a recordType:'lead' record; returns it.
//   POST { action: 'generate_ideas', assistantId }
//        → LLM proposes ~3 lead-generation ideas from the ICP; stores each as recordType:'lead_idea'; returns them.
//   POST { action: 'list_ideas',     assistantId }
//   POST { action: 'get_follow_up_plan',  assistantId }  → the chasers after a first email, and on/off
//   POST { action: 'save_follow_up_plan', assistantId, enabled, steps?: [{ stepNumber|null, delayDays, brief }], stopRunning? }
//   POST { action: 'preview_follow_up',  assistantId, threadId, position?, brief?, planLength? } → a follow-up, drafted, sent to nobody
//        → returns this assistant's lead_idea records (proposed | approved | declined).
//   POST { action: 'approve_idea',   assistantId, ideaId }
//        → LLM finds ~3-4 example leads matching the idea, scores each, tags a next-best-action
//          owner (this assistant vs a handoff to another), stores them as recordType:'lead',
//          marks the idea 'approved', and returns the leads grouped by owner.
//   POST { action: 'decline_idea',   assistantId, ideaId }
//        → marks the idea 'declined'.
//   POST { action: 'send_back_for_enrichment', assistantId, recordId }
//        → the one way off the 30-day retention clock and out of the Deleted section: clears the
//          retention verdict and the enrichment stamp, un-rejects the lead, and runs a real
//          scrape + paid-lookup pass on the spot. See that branch for why it is not `look_again`.
//   POST { action: 'enrich_lead', assistantId, recordId }
//        → deep enrichment: research the company (buying signals, decision-makers, tech/size
//          fingerprint) and RE-SCORE it on what turns up. The only path that can move a lead's
//          rating. Spends real money per press — see that branch.
//
// LLM plumbing mirrors chat-orchestrator.ts (Anthropic SDK, ICP from onboardingContext,
// direct assistant_records inserts) — so it is not bound by the RECORD_TYPES/SOURCES sets in
// assistant-records.ts. Every value returned to the client is stored LLM output: the front-end
// treats it as untrusted and escapes on render.

import type { Handler, HandlerEvent } from '@netlify/functions';
import { cancelQueuedForOutcome, firstEmailCap, markQueuedSent, queueFirstEmail } from '../../src/utils/lead-send-queue';
import { createHash, randomUUID } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { adaptForModel, replyText } from '../../src/config/model-options';
import { loadRoleModel, withRoleModel } from '../../src/utils/assistant-model';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { adminAuditLog, aiAssistants, assistantRecords, discoveredLeads, leadRejectFeedback, leadThreads, masterAssistants, organisations, revenueEvents, sequenceEnrolments, userOrganisations } from '../../db/schema';
import { previewFollowUp } from './process-sequence-sends';
import { meterInteraction } from '../../src/utils/task-credit';
import { requireTenant } from '../../src/utils/tenant';
import { logAiUsage } from '../../src/utils/ai-usage';
import { activeCampaignCapacity, campaignCapacityMessage, createDiscoveryRun } from '../../src/utils/discovery';
import { trialSearchAllowance, trialSearchLimitMessage } from '../../src/utils/trial-lead-searches';
import { triggerDiscoveryDrain } from '../../src/utils/trigger-drain';
import { isSearchConfigured } from '../../src/lib/discovery-search';
import { sendGmailMessage } from '../../src/utils/gmail';
import { hasTaskCapacity, recordCompletedWork, TASK_LIMIT_MESSAGE } from '../../src/utils/work-metering';
import { isUnifiedTaskMetering } from '../../src/utils/task-metering-flag';
import { sendOutlookMessage } from '../../src/utils/outlook';
import { IntegrationError } from '../../src/utils/workspace-integrations';
import { recordEvent, cycleDaysBetween } from '../../src/utils/revenue-ledger';
import { getBlueprintVersion } from '../../src/utils/blueprint-version';
import { makeIcpSnapshotCache } from '../../src/utils/icp-snapshot';
import { enrichOneLead, deepEnrichLead, researchAndName, websiteAsTyped, ownSiteDomain } from '../../src/utils/lead-enrichment';
import {
    OUTCOMES, LOSS_REASONS, EVENT_FOR_OUTCOME, OUTCOMES_REQUIRING_LOSS_REASON,
    isOutcome, isLossReason, type LossReason,
} from '../../src/config/revenue-events';
import { EDIT_NOTE_MAX, EDIT_REASONS, isEditReason } from '../../src/config/template-feedback';
import { isEnrichEligible } from '../../src/config/lead-contact-state';
import { appendOutreachFooter, buildOutreachFooter, isUsablePostalAddress } from '../../src/config/outreach-footer';
import { appendSignature, outreachSignatureFor } from '../../src/utils/outreach-signature';
import { SENDER_IDENTITY_RULE, senderIdentityBlock, type SenderIdentity } from '../../src/config/sender-identity';
import { parseModelJson, parseModelJsonArray } from '../../src/utils/model-json';
import { loadSenderIdentity } from '../../src/utils/sender-identity';
import { needsPersonalInboxConfirmation } from '../../src/config/lead-email-kind';
import { EXCLUDE_PROFILE_DNC_RULE, EXCLUDE_PROFILE_RULE, SCORING_BANDS, icpBlock } from '../../src/config/icp-profile';
import { recordTemplateEdit } from '../../src/utils/template-feedback';
import {
    DOMAIN_EXCLUSION_REASONS, LEAD_REJECT_REASONS, isLeadRejectReason,
} from '../../src/config/lead-reject-reasons';
import { recordLeadRejection } from '../../src/utils/lead-reject-feedback';
import { createNotifications } from '../../src/utils/notify';
import { eraseProspect } from '../../src/utils/prospect-erasure';
import { openLeadThread, recordOutboundMessage } from '../../src/utils/lead-threads';
import { replyAddress } from '../../src/utils/reply-address';
import { checkSuppression } from '../../src/utils/suppression';
import {
    enrolInSequence, haltEnrolmentsForRecord, loadFollowUpPlan, saveSequenceSteps, haltActiveEnrolmentsForAssistant,
} from '../../src/utils/outreach-sequences';
import { FOLLOW_UP_LIMITS, describeFollowUpPlan, validateFollowUpSteps } from '../../src/config/follow-up-plan';
import { DEFAULT_SEQUENCE_STEPS, MAX_FIRST_EMAILS_PER_ORG_PER_DAY } from '../../src/config/outreach-sequences';
import { OUTREACH_SUBJECT_RULES } from '../../src/constants/outreach-subject';
import { cleanOutreachOfferKind, outreachFirstEmailBlock } from '../../src/config/outreach-offer';
import { listGiftForms, offerChoiceFromContext, resolveOutreachOffer } from '../../src/utils/outreach-offer';
import { evaluateDoNotContact } from '../../src/config/do-not-contact';
import { secondApproachBlock, tryAgainBlock } from '../../src/config/lead-try-again';
import { loadLeadBoardRow } from '../../src/lib/lead-board-read';
import { outreachDraftFingerprint } from '../../src/utils/chat-lead-action';
// One normaliser for the lead_scoring_card wire shape, shared with discovery scoring — the
// do-not-contact gate reads the card this produces, so the two paths must not drift apart.
import { normaliseLeadCard, type LeadScoringCard } from '../../src/lib/discovery-scoring';
import { classifyEmailKind } from '../../src/config/lead-email-kind';
import { applyLeadDetailEdit, leadDetailBasis, leadDetailChangesFrom } from '../../src/config/lead-detail-edit';
import { voiceDirective } from '../../src/utils/voice-profile';
import { loadAssistantRulesBlock } from '../../src/utils/assistant-rules-prompt';
import { withLambda } from '@netlify/aws-lambda-compat';import { addWonCustomerToAudience, leadEmail } from '../../src/utils/won-customer-audience';
import { clientFromWonDeal, type WonClientResult } from '../../src/utils/client-contacts';
import { isClientWorkEnabled } from '../../src/utils/client-work';
import { chargeHelper } from '../../src/utils/basic-work';


/** Chase reminder for an approved+contacted lead: 3 days out at 09:00, nudged off weekends. */
function chaseDate(): Date {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    d.setHours(9, 0, 0, 0);
    if (d.getDay() === 6) d.setDate(d.getDate() + 2);
    else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return d;
}

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = 'claude-haiku-5-5';

/**
 * When this lead was FIRST contacted — the start of the sales cycle (Phase 4.5).
 *
 * The ledger is authoritative: `outreach_sent` is written on a confirmed send only, so its earliest
 * row is the real first touch. `data.outreachSentAt` is the fallback for leads contacted before the
 * ledger existed, and it is only ever the LAST send, so it over-reports cycle time on a lead that
 * received a sequence — hence second place, not first.
 *
 * Returns null when nothing was ever sent. The caller leaves `cycleDays` NULL in that case rather
 * than measuring from the record's creation, which would report how long a lead sat in a list.
 */
async function firstOutreachAt(
    db: ReturnType<typeof getDb>,
    assistantRecordId: number,
    data: Record<string, unknown>,
): Promise<Date | null> {
    try {
        const [row] = await db
            .select({ occurredAt: revenueEvents.occurredAt })
            .from(revenueEvents)
            .where(and(
                eq(revenueEvents.assistantRecordId, assistantRecordId),
                eq(revenueEvents.eventType, 'outreach_sent'),
            ))
            .orderBy(asc(revenueEvents.occurredAt))
            .limit(1);
        if (row?.occurredAt) return row.occurredAt;
    } catch {
        // An un-migrated environment has no revenue_events table. Fall through — a missing cycle
        // time is a gap in analytics, never a reason to refuse to record the outcome.
    }
    // A second approach moved the first send's stamp to firstOutreachSentAt (try_again): prefer it.
    const first = typeof data.firstOutreachSentAt === 'string' ? data.firstOutreachSentAt : data.outreachSentAt;
    const stamped = typeof first === 'string' ? new Date(first) : null;
    return stamped && !Number.isNaN(stamped.getTime()) ? stamped : null;
}

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function str(v: unknown, max = 300): string | null {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

/** Strip accidental ```json fences and parse; return null instead of throwing on bad JSON. */


/**
 * Has this lead been erased at the request of the person it named?
 *
 * ⚠️ The stamp is the ONLY thing left to ask. `eraseProspect` strips the address, the name, the
 * research and the social handles out of `data` and leaves `erasedAt` behind precisely so that the
 * routes which go back out and COLLECT those things again can refuse. Without it an erased lead is
 * indistinguishable from one that was never enriched — which is exactly the shape "Look again" and
 * "Research this lead" are built to act on, and they would walk straight back to the same website
 * and re-scrape the person who asked to be forgotten.
 *
 * The opt-out stops us EMAILING them. Nothing else stops us re-collecting them, so this does.
 */
function isErasedLead(data: Record<string, unknown>): boolean {
    return typeof data.erasedAt === 'string' && data.erasedAt.trim().length > 0;
}

/** One sentence, used by all three re-collection routes — three wordings would read as three rules. */
const ERASED_LEAD_REFUSAL = 'This lead was erased at the request of the person it named. Looking it up again '
    + 'would re-collect the details they asked to have removed, so it is blocked. Their address stays on your '
    + 'do-not-contact list.';

export default withLambda(async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    return leadGenerationAction(db, { organisationId: ctx.organisationId, userId: ctx.userId, canEditClients: ['owner', 'admin', 'member'].includes(ctx.role) && !ctx.impersonation }, event);
});

/** What leadGenerationAction reads from the request: its JSON body and, for one drain trigger, the headers. */
export type LeadGenerationRequest = Pick<HandlerEvent, 'body' | 'headers'>;

/**
 * Everything after authentication. Exported so the background sender (process-lead-sends.ts) can run
 * `send_outreach` IN-PROCESS as the person who approved the batch — through every gate below
 * (do-not-contact, suppression, named inbox, postal address, task allowance, the daily first-email
 * cap), never a second copy of them. Callers must have authenticated `tenant` themselves.
 */
export async function leadGenerationAction(db: ReturnType<typeof getDb>, tenant: { organisationId: number; userId: number; canEditClients?: boolean }, event: LeadGenerationRequest) {
    const { organisationId: orgId, userId } = tenant;

    // confirmPersonal: the caller has explicitly OK'd sending to a scraped personal inbox.
    // confirmChange: the caller has explicitly OK'd overwriting a deal outcome already recorded.
    let body: {
        action?: string; assistantId?: number; ideaId?: number; recordId?: number;
        lead?: Record<string, unknown>; confirmPersonal?: boolean;
        /** send_outreach from the background sender: over the daily cap, answer 'daily_cap' instead of queueing. */
        fromQueue?: boolean; reason?: string; expectDraftHash?: string; checkOnly?: boolean; instruction?: string;
        outcome?: string; lossReason?: string; valueGbp?: number | string | null; confirmChange?: boolean;
        editReason?: string; editNote?: string; provider?: string; note?: string;
        email?: string; confirmErase?: boolean; eraseScope?: string;
        // set_outcome on a win: the owner ticked "Add to my Audience" (soft opt-in — see won-customer-audience.ts).
        addToAudience?: boolean;
        /** set_outcome, won: "Make them a client" was ticked. */
        makeClient?: { name?: unknown; projectName?: unknown };
        /** set_outreach_offer: gift | intro_offer | reply, and the gift form. */
        offer?: unknown;
        formId?: unknown;
        /** save_follow_up_plan: chase at all, the whole new list of steps, and whether to stop the running ones. */
        enabled?: unknown;
        steps?: unknown;
        stopRunning?: unknown;
        /** preview_follow_up: whose conversation, which follow-up (1-based), and an unsaved brief/plan length. */
        threadId?: unknown;
        position?: unknown;
        brief?: unknown;
        planLength?: unknown;
        /** update_lead_details: the fields to change ("" removes one). */
        fields?: unknown;
        /** update_lead_details: the card's basis (leadDetailBasis) — refused when the lead has changed since. */
        expectBasis?: unknown;
    };
    try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

    const action = String(body.action || '');
    const assistantId = Number(body.assistantId);

    // Load the assistant instance (IDOR guard) plus the ICP context the LLM needs.
    const [assistant] = await db
        .select({
            id: aiAssistants.id,
            name: aiAssistants.name,
            onboardingContext: aiAssistants.onboardingContext,
            roleKey: masterAssistants.roleKey,
        })
        .from(aiAssistants)
        .leftJoin(masterAssistants, eq(aiAssistants.masterAssistantId, masterAssistants.id))
        .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId)))
        .limit(1);
    if (!assistant) return json(404, { error: 'Assistant not found.' });

    let onboarding: Record<string, unknown> = {};
    if (assistant.onboardingContext && typeof assistant.onboardingContext === 'object' && !Array.isArray(assistant.onboardingContext)) {
        onboarding = assistant.onboardingContext as Record<string, unknown>;
    } else if (typeof assistant.onboardingContext === 'string') {
        const parsed = parseModelJson<Record<string, unknown>>(assistant.onboardingContext);
        if (parsed && typeof parsed === 'object') onboarding = parsed;
    }
    const icp = icpBlock(onboarding);

    /**
     * The blueprint version live for this assistant — half of the ledger's attribution key (§7.2).
     * Resolved lazily and memoised for the request: one request is one assistant, and most actions
     * here emit nothing, so an eager lookup would be a query on every idea-listing call.
     */
    let _blueprintVersion: string | null | undefined;
    async function blueprintVersion(): Promise<string | null> {
        if (_blueprintVersion === undefined) _blueprintVersion = await getBlueprintVersion(db, assistant.id);
        return _blueprintVersion;
    }

    /**
     * The other half of the attribution key (§7.2), memoised for the request on the same reasoning.
     *
     * Pass the record id whenever one is in scope: the resolver walks record → discovered lead →
     * campaign and returns the ICP that was live when the lead was FOUND. That matters most on the
     * terminal outcome events — attributing a deal won today to today's onboarding would credit the
     * current targeting for a lead the previous targeting found, which is exactly the correlating
     * noise §7.2 exists to prevent. Omit it only where the lead is known to be manually added.
     */
    const _icpFor = makeIcpSnapshotCache(db);
    function icpSnapshot(assistantRecordId?: number | null): Promise<Record<string, unknown> | null> {
        return _icpFor({ assistantRecordId: assistantRecordId ?? null, aiAssistantId: assistant.id });
    }

    /**
     * WHO the outreach is from — the org's own business identity, not this assistant's name.
     * Memoised for the same reason as the two resolvers above: one request is one org, and most
     * actions here draft nothing. See src/config/sender-identity.ts.
     */
    let _sender: SenderIdentity | undefined;
    async function sender(): Promise<SenderIdentity> {
        if (_sender === undefined) _sender = await loadSenderIdentity(db, orgId, assistant.id);
        return _sender;
    }

    /** Log token usage the same way the chat route does, so COGS reporting stays complete. */
    // The Lead Generator role's model (Admin ▸ Assistants ▸ Model & rules); none chosen = MODEL, as
    // before. Every call here is inside a request, so thinking is held at low.
    const leadModel = await loadRoleModel(db, 'lead_qualifier');
    const leadCall = (params: Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'>) => withRoleModel(leadModel, MODEL,
        async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({ ...params, model }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming) }),
        { requestPath: true, label: 'lead generation' });

    async function logUsage(resp: Anthropic.Message, suffix: string, model: string = MODEL) {
        await logAiUsage({
            workspaceId: orgId,
            userId,
            assistantId: assistant.id,
            model,
            inputTokens: resp.usage.input_tokens,
            outputTokens: resp.usage.output_tokens,
            sessionId: `lead-generation:${assistant.id}:${suffix}`,
            dataCategories: ['business_context'],
        });
    }

    /** Upsert a produced record on (org, assistant, type, title) — same rule as the chat route. */
    async function upsertRecord(recordType: string, title: string, status: string | null, data: unknown, source: string) {
        const [existing] = await db
            .select({ id: assistantRecords.id })
            .from(assistantRecords)
            .where(and(
                eq(assistantRecords.organisationId, orgId),
                eq(assistantRecords.aiAssistantId, assistant.id),
                eq(assistantRecords.recordType, recordType),
                eq(assistantRecords.title, title),
            ))
            .limit(1);
        if (existing) {
            await db.update(assistantRecords)
                .set({ status, data, source, updatedAt: new Date() })
                .where(eq(assistantRecords.id, existing.id));
            return existing.id;
        }
        const [created] = await db.insert(assistantRecords)
            .values({ organisationId: orgId, aiAssistantId: assistant.id, recordType, title, status, source, data })
            .returning({ id: assistantRecords.id });
        return created.id;
    }

    try {
        // ── Score a single, manually-entered lead ────────────────────────────────
        if (action === 'score_lead') {
            const lead = (body.lead && typeof body.lead === 'object') ? body.lead : {};
            const name = str(lead.name, 200);
            const company = str(lead.company, 200);
            if (!name && !company) return json(400, { error: 'A lead needs at least a name or a company.' });
            const title = company || name!;

            const leadSender = await sender();
            const system =
`You qualify inbound leads for ${leadSender.businessName ? `"${leadSender.businessName}"` : 'the business that owns this workspace'}, and write the outreach email for the ones worth contacting. Score the lead below against the ideal customer profile — a lead that matches it well scores high; one that misses it scores low, and your reasons must name which criteria it met or missed.

Ideal customer profile (from setup):
${icp}

The outreach email's voice:
${voiceDirective(onboarding.salesTone, { surface: 'outreach', fallback: 'professional' })}

${EXCLUDE_PROFILE_RULE} ${EXCLUDE_PROFILE_DNC_RULE}

${SCORING_BANDS}

WHO THE EMAIL IS FROM:
${senderIdentityBlock(leadSender)}

${SENDER_IDENTITY_RULE}

Return STRICT JSON only (no markdown, no prose outside the JSON):
{
  "leadName": "<the lead or company name>",
  "score": <0-100>,
  "rating": "hot" | "warm" | "cold",
  "reasons": ["<short reason tied to a profile criterion>", ...],
  "suggestedNextStep": "<one concrete next action>",
  "outreachDraft": { "to": "<email or null>", "subject": "<subject>", "body": "<UNDER 75 WORDS, following the FIRST-EMAIL RULES: personalised outreach email in the sales tone>" } | null,
  "excludedBy": "<the exclusion-list entry this matches, quoted from the profile>" | null,
  "doNotContact": <true|false>,
  "doNotContactReason": "<short reason, or null>"
}
Write an outreachDraft for hot/warm leads; use null for cold leads.

Set "doNotContact": true when this lead must not be emailed AT ALL — an internal or test account, our
own staff or domain, a competitor, an existing customer, or anyone who has asked not to be contacted.
This is stronger than a low score: a cold lead is a poor prospect we may still contact, whereas
doNotContact means sending would be wrong. When it is true, set outreachDraft to null.

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(leadSender.outreachOffer)}`;

            const { resp, model: usedModel } = await leadCall({
                max_tokens: 1024,
                system,
                messages: [{ role: 'user', content: `Score this lead:\n${JSON.stringify(lead)}` }],
            });
            await logUsage(resp, 'score_lead', usedModel);
            const raw = replyText(resp.content);
            // Widened on purpose: the card is stored as the record's `data` blob and this path
            // stamps extra fields onto it below.
            const card: LeadScoringCard & Record<string, unknown> = { ...normaliseLeadCard(parseModelJson(raw), title) };

            // Persist the address the user actually typed. Without this the only recipient
            // source for a manual lead is whatever the model chose to echo into
            // outreachDraft.to, so send_outreach could return 'no_recipient' for a lead whose
            // email was filled in — see the resolution order at send_outreach below. Stored as
            // contactEmail so that order (draft.to → contactEmail → lead.email) finds it, and
            // so the Review Queue recipient line reads from the same field.
            // emailSource 'manual' (not 'scrape') deliberately keeps the personal-inbox gate
            // off: a hand-entered address is user-supplied, not harvested.
            //
            // ⚠️ `emailKind` is NOT optional alongside it. The Leads tab reads
            // `emailKind === 'personal' ? 'personal' : 'role'`, so an address stored without one
            // renders as "Role inbox" — a named individual mislabelled as a generic company inbox,
            // which is the LESS cautious of the two labels on the weakest GDPR footing the product
            // has. Same classifier the scraper uses, so the two writers cannot disagree.
            const submittedEmail = str(lead.email, 200);
            if (submittedEmail) {
                card.contactEmail = submittedEmail;
                card.emailSource = 'manual';
                card.emailKind = classifyEmailKind(submittedEmail) ?? 'personal';
            }

            // The Website and Phone the user typed are kept on the lead, not only shown to the model.
            // The website was sent for scoring and then dropped, so "Research this lead" on a
            // hand-added lead said there was no website on file when one had been typed.
            // Kept WHOLE, as Edit lead keeps it: `facebook.com/acmebakery` stays that page.
            const submittedSite = websiteAsTyped(str(lead.website, 300));
            if (submittedSite) card.website = submittedSite;
            const submittedPhone = str(lead.phone, 40);
            if (submittedPhone) {
                card.phone = submittedPhone;
                card.phoneSource = 'manual';
            }

            const id = await upsertRecord('lead', title, String(card.rating), card, 'manual');

            // Revenue ledger (Phase 0). A manually-added lead has no discovered_leads row, so
            // discoveredLeadId stays null and the record id is the only subject link — that is the
            // expected shape here, not a missing field. actor 'agent': the SCORE is the model's
            // judgement, even though a human typed the lead in.
            await recordEvent(db, 'lead_scored', {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: id,
                actor: 'agent',
                actorUserId: userId,
                // No record id passed on purpose: this lead was hand-entered, so there is no
                // campaign to attribute it to and the walk would be a guaranteed miss. The
                // onboarding-derived snapshot is the honest answer here.
                icpSnapshot: await icpSnapshot(),
                blueprintVersion: await blueprintVersion(),
                payload: { score: card.score, rating: card.rating, source: 'manual' },
            });

            return json(200, { record: { id, title, status: card.rating, data: card } });
        }

        // ── Overrule a do-not-contact verdict for ONE lead ────────────────────────
        // For a mis-scored lead: qualification decided it must never be emailed and was wrong. The
        // override is PERSISTED on the record rather than passed as a per-send flag, because two
        // separate paths enforce the gate — send_outreach here and processEnrolment in the sequence
        // worker. A per-send bypass would send the opener, enrol a cadence, and then halt it at
        // step 2 when the worker re-checked and still saw the block.
        //
        // Deliberately NOT sticky: upsertRecord replaces `data` wholesale, so re-scoring the lead
        // drops the override along with the verdict it overrode. The human overruled one judgement,
        // not every future one.
        if (action === 'override_do_not_contact') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            // A reason is mandatory, and short ones are rejected. This is the audit trail for
            // bypassing a compliance gate — "ok" is not a justification, and readOverride() ignores
            // an override with no reason anyway, which would fail silently at send time instead.
            const reason = str(body.reason, 500);
            if (!reason || reason.length < 10) {
                return json(400, { error: 'A reason of at least 10 characters is required to override a do-not-contact verdict.' });
            }

            const [rec] = await db
                .select({ id: assistantRecords.id, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};

            // Refuse to override a lead that is not actually blocked. Otherwise the record acquires
            // a standing pre-authorisation that would release a verdict a LATER scoring pass makes —
            // which is exactly the sticky behaviour this design avoids.
            const current = evaluateDoNotContact(data);
            if (!current.blocked && !current.overridden) {
                return json(400, { error: 'This lead is not flagged do-not-contact, so there is nothing to override.' });
            }

            const override = { at: new Date().toISOString(), by: userId ? String(userId) : 'user', reason };
            await db.update(assistantRecords)
                .set({ data: { ...data, doNotContactOverride: override }, updatedAt: new Date() })
                .where(eq(assistantRecords.id, recordId));

            // actor 'user': this is a human decision, and the ONLY thing that can produce this event.
            await recordEvent(db, 'do_not_contact_overridden', {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: recordId,
                actor: 'user',
                actorUserId: userId,
                blueprintVersion: await blueprintVersion(),
                icpSnapshot: await icpSnapshot(recordId),
                payload: { reason, overrodeSource: current.source, overrodeReason: current.reason },
            });

            return json(200, { overridden: true, recordId, reason });
        }

        // ── Look again for a contact address (Phase 2 item 10) ────────────────────
        //
        // `signals->>'enrichAttemptedAt'` is what stops the scraper revisiting a lead forever: it is
        // the stamp that makes "None found" mean "we looked", and `enrichBatch` filters on
        // `IS NULL`. That is right for one run and wrong over months — a company that publishes a
        // contact page in September is never looked at again. Clearing the stamp for ONE lead puts
        // it back in the queue.
        //
        // ⚠️ Per-lead only, never a bulk re-scrape. A "re-check everything" button is a spend
        // problem (every lead costs up to four fetches) and a politeness problem (we would be
        // re-crawling strangers' sites on a timer they never agreed to).
        //
        // ⚠️ This does NOT itself scrape anything. Enrichment only ever runs inside a live discovery
        // job on the lead's own campaign, so all this does is restore eligibility for the next run.
        // Every refusal below exists so the button cannot claim otherwise: a lead the worker would
        // skip anyway must be told why, not handed a cleared stamp and a false promise.
        if (action === 'look_again') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const [rec] = await db
                .select({ id: assistantRecords.id, data: assistantRecords.data, status: assistantRecords.status })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};
            // ⚠️ BEFORE the "no address" check, not after. An erased lead HAS no address — that is
            // what erasing it did — so it sails through every other guard here and looks exactly
            // like the case this action exists to fix.
            if (isErasedLead(data)) return json(409, { error: ERASED_LEAD_REFUSAL });
            if (str(data.contactEmail as string, 200)) {
                return json(400, { error: 'This lead already has an address — there is nothing to look for.' });
            }

            // The stamp that matters lives on `discovered_leads`, NOT on the record the UI edits:
            // `enrichBatch` selects from discovered_leads, so clearing only the mirrored copy would
            // change the chip and re-queue precisely nothing.
            const [lead] = await db
                .select({
                    id: discoveredLeads.id, domain: discoveredLeads.domain, rating: discoveredLeads.rating,
                    status: discoveredLeads.status,
                    // Half of the eligibility rule — see isEnrichEligible.
                    prospectType: sql<string | null>`${discoveredLeads.scoringCard} ->> 'prospectType'`,
                })
                .from(discoveredLeads)
                .where(and(
                    eq(discoveredLeads.assistantRecordId, recordId),
                    eq(discoveredLeads.organisationId, orgId),
                ))
                .limit(1);
            // A hand-added or imported lead has no discovered_leads row at all. There is no site the
            // scraper was ever pointed at, so "look again" is meaningless — say so rather than
            // reporting success for a no-op.
            if (!lead) {
                return json(400, { error: 'This lead was added by hand rather than found by a search, so there is no website on file to check. Add an address instead.' });
            }
            if (!lead.domain) {
                return json(400, { error: 'No website is recorded for this company, so there is nothing to read. Add an address by hand instead.' });
            }
            // Mirrors enrichBatch's own predicate, through the ONE definition of it. Clearing the
            // stamp on a lead the worker will not visit would leave it eligible-looking and never
            // visited, which is the "Checking… forever" lie in a new coat.
            if (!isEnrichEligible(lead)) {
                return json(400, { error: 'This lead is not a company the search identified as one you could sell to — it looks like a directory, article or supplier — so a lookup would skip it. Better targeting is the fix, not another lookup.' });
            }
            if (lead.status !== 'promoted') {
                return json(400, { error: 'This lead is not in the active set for its search, so a lookup would skip it.' });
            }

            // `-` removes the key outright. Setting it to null would NOT work: the filter is
            // `signals ->> 'enrichAttemptedAt' IS NULL`, and a JSON null renders as SQL NULL there,
            // but a later merge would then carry an explicit null around forever.
            await db.update(discoveredLeads)
                .set({ signals: sql`COALESCE(${discoveredLeads.signals}, '{}'::jsonb) - 'enrichAttemptedAt'`, updatedAt: new Date() })
                .where(eq(discoveredLeads.id, lead.id));

            // Clear the mirror too, or the Contact column keeps reading "None found" over a lead
            // that is genuinely queued again — and the Searches aggregate (which reads
            // discovered_leads) would disagree with the table (which reads this record). Those two
            // are held in step deliberately; see src/config/lead-contact-state.ts.
            //
            // The same `-` operator rather than writing back the object read above: this record is
            // also written by the Review Queue, the Edit form and the worker's mirror, and a
            // read-modify-write here would silently discard anything one of them committed since
            // the SELECT. Removing one key in the database touches only that key.
            await db.update(assistantRecords)
                .set({ data: sql`COALESCE(${assistantRecords.data}, '{}'::jsonb) - 'enrichAttemptedAt'`, updatedAt: new Date() })
                .where(eq(assistantRecords.id, recordId));

            return json(200, { requeued: true, recordId });
        }

        // ── Send a lead back for enrichment ───────────────────────────────────────
        //
        // The one way out of the 30-day retention clock (src/config/lead-retention.ts), and the only
        // way back out of the Deleted section once the sweep has moved a lead.
        //
        // ── How this differs from `look_again` above, and why both exist ─────────
        // `look_again` clears a stamp and waits: enrichment happens inside a discovery job on the
        // lead's own campaign, so the honest thing it can say is "the next run will read this site".
        // That is useless to someone rescuing a lead from Deleted — the whole reason it landed there
        // is that nothing came back for 30 days, and being told to wait for another run is the same
        // dead end in a new coat.
        //
        // So this one ENRICHES ON THE SPOT: the same two tiers, the same writer, one lead, now
        // (src/utils/lead-enrichment.ts). It also reaches leads `look_again` refuses outright — a
        // CSV-imported or hand-added lead has no `discovered_leads` row, and `enrichBatch` selects
        // from that table, so those leads had never been enriched by anything in the product's
        // history. Here the domain can come off the record itself.
        //
        // ⚠️ Deliberately does NOT clear a `doNotContact` flag. That verdict is the one thing in the
        // Deleted section that must survive a user deciding to pursue the company anyway; clearing
        // it is `override_do_not_contact`, a separate, audited action that records who did it.
        if (action === 'send_back_for_enrichment') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const [rec] = await db
                .select({
                    id: assistantRecords.id,
                    data: assistantRecords.data,
                    approvalStatus: assistantRecords.approvalStatus,
                })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                ? rec.data as Record<string, unknown> : {};
            // Sending an erased lead back for enrichment is the same act as Look again, reached from
            // the Deleted section instead of the table.
            if (isErasedLead(data)) return json(409, { error: ERASED_LEAD_REFUSAL });

            // The discovery row, when there is one — it holds the domain and the stamp that governs
            // the worker's own eligibility, and both have to be cleared together or the lead reads
            // as re-queued on one surface and untouched on the other.
            const [lead] = await db
                .select({ id: discoveredLeads.id, domain: discoveredLeads.domain })
                .from(discoveredLeads)
                .where(and(
                    eq(discoveredLeads.assistantRecordId, recordId),
                    eq(discoveredLeads.organisationId, orgId),
                ))
                .limit(1);

            // Domain precedence: the lead's own Website first, then the discovery row's domain. A
            // search sets Website from that same domain, so the two only differ when someone
            // CORRECTED the website in Edit lead (or a CSV import / Add lead supplied one) — and then
            // the corrected one is the site to read, the one the panel links to. Reduced to its host
            // (`https://acme.com/` → `acme.com`), as the scraper expects. A Website that is a social
            // or directory page (`facebook.com/acme`) is not their site to read: ownSiteDomain
            // returns null and the search's domain is used.
            const recordSite = str(data.website as string, 300) || str((data.lead as Record<string, unknown> | undefined)?.website as string, 300);
            // ⚠️ A Website the user REMOVED (`websiteCleared`, set by Edit lead) means "not this
            // site" — often because it belonged to another company — so the search's domain is not
            // read either, or that site's phone and email would land on the lead.
            const websiteRemoved = !!data.websiteCleared && !str(data.website as string, 300);
            const domain = websiteRemoved ? null : (ownSiteDomain(recordSite) || lead?.domain || null);

            // Clear the stamps FIRST, so the pass below is not skipped by its own history and so a
            // failure between here and the enrichment leaves the lead genuinely eligible rather
            // than half-restored. `-` removes the key outright: setting it null would satisfy
            // `IS NULL` in SQL but leave an explicit null to be carried around by every later merge.
            if (lead) {
                await db.update(discoveredLeads)
                    .set({ signals: sql`COALESCE(${discoveredLeads.signals}, '{}'::jsonb) - 'enrichAttemptedAt'`, updatedAt: new Date() })
                    .where(eq(discoveredLeads.id, lead.id));
            }

            // Three things in one write on the record:
            //   • drop `enrichAttemptedAt` so the Contact column stops saying "we looked"
            //   • drop the retention verdict (`deletedAt`, `reason`) so the lead leaves Deleted
            //   • stamp `returnedAt`, which is the only durable evidence a human rescued this lead
            //
            // `jsonb_set` on the retention key rather than a read-modify-write of `data`: this row
            // is written by the Review Queue, the Edit form, the enrichment pass immediately below
            // and the sweep, and writing back the object read a moment ago would discard whichever
            // of them committed in between.
            await db.update(assistantRecords)
                .set({
                    data: sql`jsonb_set(
                        COALESCE(${assistantRecords.data}, '{}'::jsonb) - 'enrichAttemptedAt',
                        '{retention}',
                        (COALESCE(${assistantRecords.data} -> 'retention', '{}'::jsonb) - 'deletedAt' - 'reason')
                            || jsonb_build_object('returnedAt', ${new Date().toISOString()}::text),
                        true
                    )`,
                    // A rejected lead coming back has to stop being rejected, or it re-enters the
                    // Archived column and is swept again in 30 days having never been reconsidered.
                    // Anything else keeps the state it had: an approved lead sent back for a better
                    // address is still approved.
                    ...(rec.approvalStatus === 'rejected' ? { approvalStatus: 'pending_approval' } : {}),
                    // Restarts the 30-day clock — `updated_at` IS the clock (see lead-retention.ts).
                    updatedAt: new Date(),
                })
                .where(eq(assistantRecords.id, recordId));

            // No domain means nothing to read. The lead is still rescued — it has left Deleted and
            // its clock has restarted, which is what the user asked for — but say plainly that no
            // lookup happened, rather than reporting an enrichment that never ran.
            if (!domain) {
                return json(200, {
                    returned: true, recordId, enriched: false, looked: false,
                    message: 'Back in your pipeline. There is no website on file for this company, so nothing could be looked up — add an address by hand, or check the company details.',
                });
            }

            const ledger = {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                blueprintVersion: await blueprintVersion(),
                icpSnapshot: await icpSnapshot(recordId),
            };

            const outcome = await enrichOneLead(db, {
                domain,
                discoveredLeadId: lead?.id ?? null,
                assistantRecordId: recordId,
                ledger,
            });

            // ── The deep pass, on the same press ──
            // A lead reaches the Deleted section because 30 days produced nothing, and the single
            // most likely reason its rating was wrong is that the rating was formed from one thin
            // SERP snippet before anything was known about the company. Finding an address for a
            // lead nobody wants to email is only half a rescue; this is the half that can make it
            // worth emailing.
            //
            // Runs AFTER the contact pass, deliberately: the re-scorer writes the outreach draft,
            // and a draft written while we still had no address would be composed for a lead the
            // user cannot act on.
            const deep = await deepEnrichLead(db, {
                assistantRecordId: recordId,
                discoveredLeadId: lead?.id ?? null,
                domain,
                sender: await sender(),
                icp: onboarding,
                ledger,
            });

            // Both halves get a sentence, because they answer different questions — "can we reach
            // them now?" and "are they worth reaching?" — and a rescue that improved one but not
            // the other must not read as a flat success or a flat failure.
            const contactLine = outcome.found
                ? `we found an address: ${outcome.email}`
                : Object.keys(outcome.handles || {}).length
                    ? 'we found no address, but we did find a social profile you can open yourself'
                    : 'we read their site and found no address to write to';

            return json(200, {
                returned: true,
                recordId,
                enriched: outcome.found,
                looked: true,
                email: outcome.email,
                handles: outcome.handles,
                rescored: deep.changed,
                previous: deep.previous,
                next: deep.next,
                signals: deep.signals,
                people: deep.people,
                message: `Back in your pipeline — ${contactLine}. ${deep.message}`,
            });
        }

        // ── Deep enrichment: research a lead and re-score it on what turns up ─────
        //
        // The only thing in this product that can move a lead's TEMPERATURE. Contact enrichment
        // changes whether we can reach a company; this changes whether it is worth reaching, which
        // is what "convert the lead from cold to warm" actually requires.
        //
        // ⚠️ SPENDS MONEY on every press: up to four searches plus a model call. That is why it is
        // a deliberate per-lead button and not something the tab does on load — and why there is
        // no bulk version. A "research all my leads" control would be one click costing a few
        // hundred searches, which is exactly the shape of spend that needs a human deciding per
        // lead. The nightly cadence (lead-enrichment-sweep.ts) is the batched path, and it has its
        // own operator-set ceiling.
        if (action === 'enrich_lead') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const [rec] = await db
                .select({ id: assistantRecords.id, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const recData = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                ? rec.data as Record<string, unknown> : {};
            // The most expensive way to undo an erasure: deep enrichment writes back `intel`,
            // `hooks` and named `people` — the three fields that carry the most about a person.
            if (isErasedLead(recData)) return json(409, { error: ERASED_LEAD_REFUSAL });

            const [link] = await db
                .select({ id: discoveredLeads.id, domain: discoveredLeads.domain })
                .from(discoveredLeads)
                .where(and(
                    eq(discoveredLeads.assistantRecordId, recordId),
                    eq(discoveredLeads.organisationId, orgId),
                ))
                .limit(1);

            // Same precedence as send_back_for_enrichment: the lead's own Website first (a corrected
            // one is the site to research), then the discovery row's domain. Imported and hand-added
            // leads — which have no discovery row at all — are reachable here too.
            const site = str(recData.website as string, 300)
                || str((recData.lead as Record<string, unknown> | undefined)?.website as string, 300);
            // A Website the user removed is not read at all — see send_back_for_enrichment.
            const websiteRemoved = !!recData.websiteCleared && !str(recData.website as string, 300);
            const domain = websiteRemoved ? null : (ownSiteDomain(site) || link?.domain || null);
            if (!domain) {
                // A Website that is only a social or directory page is not a site we can read.
                return json(400, { error: websiteRemoved
                    ? 'You removed this lead’s website, so there is no site to research. Add the right one with Edit first.'
                    : site
                    ? 'The website on this lead is a social media or directory page, not the company’s own site, so there is nothing to research. Add their own website with Edit first.'
                    : 'No website is recorded for this company, so there is nothing to research. Add one with Edit first.' });
            }

            // researchAndName runs the same deep pass, then names the person to write to — the
            // same rule the search uses (docs/lead-search-one-pass-plan.md §2) — and, for a
            // decision-maker with no address of their own, asks Hunter's Email Finder once.
            const named = await researchAndName(db, {
                assistantRecordId: recordId,
                discoveredLeadId: link?.id ?? null,
                domain,
                sender: await sender(),
                icp: onboarding,
                ledger: {
                    organisationId: orgId,
                    aiAssistantId: assistant.id,
                    blueprintVersion: await blueprintVersion(),
                    icpSnapshot: await icpSnapshot(recordId),
                },
                allowPaid: true,
            });
            const outcome = named.deep;
            const personLine = named.person
                ? ` Contact: ${named.person.name}${named.person.title ? `, ${named.person.title}` : ''}${named.personEmail ? ` (${named.personEmail})` : ''}.`
                : '';

            return json(200, {
                enriched: outcome.ran,
                changed: outcome.changed,
                previous: outcome.previous,
                next: outcome.next,
                signals: outcome.signals,
                people: outcome.people,
                hooks: outcome.hooks,
                person: named.person,
                personEmail: named.personEmail,
                message: outcome.message + personLine,
            });
        }

        // ── Append a note to a lead ───────────────────────────────────────────────
        // `data.notes` has existed since the Edit lead form shipped and was WRITE-ONLY: no surface
        // in the product ever rendered it, so a user could type a note, save it, and never see it
        // again. It is now readable on the lead record and on the Outreach card, and this is how
        // both of them write to it.
        //
        // ⚠️ A server action rather than the generic records PATCH, which replaces `data` WHOLESALE.
        // Every caller would otherwise have to send the lead's score, rationale, intel, emailKind,
        // outreachDraft and the rest back untouched to add one line of text — and the Outreach card
        // and the thread view do not all hold a complete copy of `data` to send. Merging here means
        // a note can never cost a lead its research.
        //
        // APPENDED, never overwritten, newest first. These are contemporaneous notes about a real
        // conversation; a box that silently replaced yesterday's note with today's would destroy
        // the one thing notes are for. Editing the whole blob is still possible via Edit lead.
        if (action === 'add_note') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const note = str(body.note, 2000);
            if (!note) return json(400, { error: 'A note cannot be empty.' });

            const [rec] = await db
                .select({ id: assistantRecords.id, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                ? rec.data as Record<string, unknown> : {};
            const previous = typeof data.notes === 'string' ? data.notes.trim() : '';
            // Dated on the server, in the same en-GB form the rest of the product uses. A note whose
            // date came from the browser clock would be the one field on the record a user could
            // date wrongly without trying.
            const stamp = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
            const notes = `${stamp} — ${note}${previous ? `\n\n${previous}` : ''}`;

            await db.update(assistantRecords)
                .set({ data: { ...data, notes }, updatedAt: new Date() })
                .where(eq(assistantRecords.id, recordId));

            return json(200, { notes });
        }

        // ── Ask the assistant to improve a lead's drafted email (owner, 2026-10-27) ──
        // The Outreach tab's "Ask <name> to improve this email" and the chat's `improve` card. Rewrites
        // the STORED draft and saves it in place — nothing is sent, and the lead stays where it is, so
        // the user reads the new version before approving it. Same rules as every other outreach
        // prompt (voice, sender identity — which carries Products & Services — the subject rules, the
        // first-email offer, the user's Do's and don'ts), and `to` is never touched: the address is a
        // fact, not wording. `draftOriginal` is left alone — it is the agent's FIRST draft, which is
        // what the template-feedback loop compares a human's edit against.
        // ── Try again later (a second approach to a No reply lead) ─────────────────────────────
        // docs/lead-try-again-later-plan.md; rules in src/config/lead-try-again.ts. Puts the lead back
        // in To approve with a FRESH first email that mentions the earlier one lightly. Nothing is
        // sent: the user approves it like any first email (and the 50-a-day cap applies on send).
        // The first approach's send moves into data.previousApproaches, so every "has this lead been
        // emailed?" check reads THIS round; the old thread is ignored by the stage rule (step 5) and
        // by openLeadThread (notBefore), so a reply or opt-out still lands on the round it answers.
        if (action === 'try_again') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });
            const [rec] = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });
            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};

            // The board group, fresh (drains this lead's pending stage mark first), and the last email.
            const row = await loadLeadBoardRow(db, orgId, assistant.id, recordId);
            const [last] = await db.execute<{ at: string | null }>(sql`
                SELECT max(m.occurred_at)::text AS at FROM lead_messages m JOIN lead_threads t ON t.id = m.lead_thread_id
                 WHERE t.assistant_record_id = ${recordId} AND t.organisation_id = ${orgId} AND m.direction = 'outbound'`);
            const lastOutboundAt = last?.at ? new Date(`${last.at.replace(' ', 'T')}Z`) : null;
            const block = tryAgainBlock({ group: row?.group ?? null, round: data.outreachRound, erased: isErasedLead(data), lastOutboundAt });
            if (block) return json(409, { error: block.message, code: block.code, availableFrom: block.availableFrom ?? null });

            const prevDraft = (data.outreachDraft && typeof data.outreachDraft === 'object') ? data.outreachDraft as Record<string, unknown> : {};
            const leadObj = (data.lead && typeof data.lead === 'object') ? data.lead as Record<string, unknown> : {};
            const recipient = str(prevDraft.to as string, 200) || str(data.contactEmail as string, 200) || str(leadObj.email as string, 200);
            if (!recipient) return json(409, { error: 'There’s no email address on this lead any more.', code: 'no_recipient' });
            // The same "must never be emailed" checks a send makes, asked BEFORE anything is drafted.
            const dnc = evaluateDoNotContact(data);
            if (dnc.blocked) return json(409, { error: `This lead is flagged do-not-contact: ${dnc.reason}`, code: 'do_not_contact' });
            const suppression = await checkSuppression(db, orgId, recipient);
            if (suppression.suppressed) {
                return json(409, {
                    error: suppression.unknown ? 'Your do-not-email list couldn’t be checked just now, so nothing was done. Try again shortly.'
                        : suppression.source === 'audience' ? 'They unsubscribed from your emails, so they can’t be contacted again.'
                        : 'This address or company is on your do-not-email list.',
                    code: suppression.unknown ? 'suppression_check_failed' : 'suppressed',
                });
            }

            // One drafted email, metered like a preview (a refused try costs nothing).
            const credit = await meterInteraction(db, orgId, 'helpers');
            if (!credit.allowed) {
                if (credit.failed) return json(503, { error: credit.limitMessage });
                if (credit.fairUse) return json(429, { error: credit.limitMessage, code: 'FAIR_USE_LIMIT' });
                return json(403, { error: credit.limitMessage, upgradeRequired: true });
            }

            const firstSentAt = typeof data.outreachSentAt === 'string' ? data.outreachSentAt : null;
            const sendSender = await sender();
            const rulesBlock = await loadAssistantRulesBlock(db, { assistantId: assistant.id, organisationId: orgId });
            const system =
`You write a short, personalised cold outreach email to the lead below. No placeholders or brackets.
Never invent facts, people, numbers or events that are not in the lead details.

${voiceDirective(onboarding.salesTone, { surface: 'outreach', fallback: 'professional' })}

WHO THE EMAIL IS FROM:
${senderIdentityBlock(sendSender)}

${SENDER_IDENTITY_RULE}

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(sendSender.outreachOffer)}

${secondApproachBlock({ sentAt: firstSentAt, subject: str(prevDraft.subject as string, 300), body: str(prevDraft.body as string, 4000) })}
${rulesBlock ? `\nRULES FOR THE OUTREACH EMAILS — the business's own rules for this assistant. Follow every one.\n${rulesBlock}\n` : ''}
Return STRICT JSON only: { "subject": "<subject>", "body": "<email body, UNDER 75 WORDS>" }`;
            const { resp, model: usedModel } = await leadCall({
                max_tokens: 700, system,
                messages: [{ role: 'user', content: `Lead: ${JSON.stringify({ title: rec.title, ...data, outreachDraft: undefined, draftOriginal: undefined, previousApproaches: undefined })}` }],
            });
            await logUsage(resp, 'try_again_draft', usedModel);
            const gen = parseModelJson<{ subject?: string; body?: string }>(replyText(resp.content)) || {};
            const newBody = str(gen.body, 4000);
            if (!newBody) return json(502, { error: 'Couldn’t write the new email just now — please try again.' });
            const newSubject = str(gen.subject, 300) || `Quick note for ${rec.title}`;

            // Re-read and merge onto the CURRENT row, so a note saved while the model ran is kept.
            const [fresh] = await db.select({ data: assistantRecords.data }).from(assistantRecords)
                .where(eq(assistantRecords.id, recordId)).limit(1);
            const freshData = (fresh?.data && typeof fresh.data === 'object' && !Array.isArray(fresh.data)) ? fresh.data as Record<string, unknown> : data;
            const {
                outreachSentAt: _sentAt, outreachSentVia: _sentVia, outreachDraftedAt: _drafted, outreachQueuedAt: _queued,
                draftOriginal: _orig, ...keep
            } = freshData;
            const history = Array.isArray(freshData.previousApproaches) ? freshData.previousApproaches as unknown[] : [];
            const startedAt = new Date().toISOString();
            const nextData = {
                ...keep,
                previousApproaches: [...history, {
                    round: typeof freshData.outreachRound === 'number' ? freshData.outreachRound : 1,
                    sentAt: firstSentAt, sentVia: freshData.outreachSentVia ?? null,
                    subject: str(prevDraft.subject as string, 300) ?? null, body: str(prevDraft.body as string, 4000) ?? null,
                    lastEmailAt: lastOutboundAt ? lastOutboundAt.toISOString() : null,
                }],
                // The sales cycle starts at the FIRST email ever sent (firstOutreachAt reads this).
                firstOutreachSentAt: typeof freshData.firstOutreachSentAt === 'string' ? freshData.firstOutreachSentAt : firstSentAt,
                outreachRound: 2,
                roundStartedAt: startedAt,
                outreachStage: 'review',
                outreachDraft: { to: recipient, subject: newSubject, body: newBody },
            };
            // Conditional: only while it is still a first approach that has not been sent again. Two
            // clicks at once (panel + chat, a double-click) must not let the slower one strip a send
            // the faster one's round already made.
            const written = await db.update(assistantRecords)
                .set({ approvalStatus: 'pending_approval', scheduledFor: null, data: nextData, updatedAt: new Date() })
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    sql`coalesce(CASE WHEN jsonb_typeof(${assistantRecords.data}->'outreachRound') = 'number' THEN (${assistantRecords.data}->>'outreachRound')::int END, 1) < 2`,
                ))
                .returning({ id: assistantRecords.id });
            if (!written.length) return json(409, { error: 'This lead has just been tried again already.', code: 'already_tried' });
            return json(200, { ok: true, outreachDraft: nextData.outreachDraft, message: `${rec.title} is back in To approve with a new email. Nothing was sent.` });
        }

        if (action === 'improve_draft') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });
            const instruction = str(body.instruction, 600);

            const [rec] = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });
            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};
            const draft = (data.outreachDraft && typeof data.outreachDraft === 'object') ? data.outreachDraft as Record<string, unknown> : null;
            const curBody = str(draft?.body as string, 4000);
            if (!curBody) return json(409, { error: 'This lead has no drafted email to improve yet.' });
            if (data.outreachSentAt) return json(409, { error: 'This email has already been sent, so it can’t be changed.' });

            const sendSender = await sender();
            const rulesBlock = await loadAssistantRulesBlock(db, { assistantId: assistant.id, organisationId: orgId });
            const system =
`You improve a short cold outreach email that has already been drafted for the lead below. Keep what is
good, fix what is weak: a sharper, more specific opening tied to something real about this company, one
clear reason to reply, plain and natural wording, and no filler. Never invent facts, people, numbers or
events that are not in the lead details. No placeholders or brackets.

${voiceDirective(onboarding.salesTone, { surface: 'outreach', fallback: 'professional' })}

WHO THE EMAIL IS FROM:
${senderIdentityBlock(sendSender)}

${SENDER_IDENTITY_RULE}

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(sendSender.outreachOffer)}
${rulesBlock ? `\nRULES FOR THE OUTREACH EMAILS — the business's own rules for this assistant. Follow every one.\n${rulesBlock}\n` : ''}
${instruction ? `WHAT THE USER ASKED FOR — follow it unless it breaks a rule above:\n${instruction}\n` : ''}
Return STRICT JSON only: { "subject": "<subject>", "body": "<email body, UNDER 75 WORDS>" }`;
            const { resp, model: usedModel } = await leadCall({
                max_tokens: 700, system,
                messages: [{ role: 'user', content: `Lead: ${JSON.stringify({ title: rec.title, ...data, outreachDraft: undefined, draftOriginal: undefined })}\n\nCurrent draft:\nSubject: ${str(draft?.subject as string, 300) ?? ''}\n\n${curBody}` }],
            });
            await logUsage(resp, 'improve_draft', usedModel);
            const gen = parseModelJson<{ subject?: string; body?: string }>(replyText(resp.content)) || {};
            const newBody = str(gen.body, 4000);
            if (!newBody) return json(502, { error: 'Couldn’t improve this email just now — please try again.' });
            const newSubject = str(gen.subject, 300) || str(draft?.subject as string, 300);

            // Re-read and merge onto the CURRENT row, so a note or edit saved while the model ran is kept.
            const [fresh] = await db.select({ data: assistantRecords.data }).from(assistantRecords)
                .where(eq(assistantRecords.id, recordId)).limit(1);
            const freshData = (fresh?.data && typeof fresh.data === 'object' && !Array.isArray(fresh.data)) ? fresh.data as Record<string, unknown> : data;
            const freshDraft = (freshData.outreachDraft && typeof freshData.outreachDraft === 'object') ? freshData.outreachDraft as Record<string, unknown> : {};
            const outreachDraft = { ...freshDraft, subject: newSubject, body: newBody };
            await db.update(assistantRecords)
                .set({ data: { ...freshData, outreachDraft }, updatedAt: new Date() })
                .where(eq(assistantRecords.id, recordId));
            return json(200, { improved: true, outreachDraft });
        }

        // ── Edit a lead's details from chat (the lead_action_proposal "edit_details" card) ──
        // Company, contact name, email, phone, website, notes, rating — Edit lead's fields, by Edit
        // lead's rules (src/config/lead-detail-edit.ts, held equal to the browser's copy by
        // tests/lead-detail-edit.test.ts). Written only if the lead — its details, company name and
        // rating — is unchanged since it was read; a changed lead is re-read and the edit applied
        // again, so nothing written meanwhile is lost.
        if (action === 'update_lead_details') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });
            const changes = leadDetailChangesFrom(body.fields);
            if (!changes) return json(400, { error: 'Say which details to change.' });
            for (let attempt = 1; attempt <= 3; attempt++) {
                const [rec] = await db
                    .select({ id: assistantRecords.id, title: assistantRecords.title, status: assistantRecords.status, data: assistantRecords.data })
                    .from(assistantRecords)
                    .where(and(
                        eq(assistantRecords.id, recordId),
                        eq(assistantRecords.organisationId, orgId),
                        eq(assistantRecords.aiAssistantId, assistant.id),
                        eq(assistantRecords.recordType, 'lead'),
                    ))
                    .limit(1);
                if (!rec) return json(404, { error: 'Lead not found.' });
                const current = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};
                if (isErasedLead(current)) return json(409, { error: 'This lead was erased at the request of the person it named, so its details can’t be added back. Their address stays on your do-not-contact list.' });
                // The card's own values: refused if the lead has changed since the card was drawn, so a
                // click never puts an older value back over a later edit (send_outreach's expectDraftHash).
                // Checked on EVERY attempt: a retry after a lost race must not put the card's value over a
                // save that landed in between. It covers only the card's own fields, so background work on
                // other fields is still retried.
                if (typeof body.expectBasis === 'string'
                    && body.expectBasis !== leadDetailBasis({ title: rec.title, status: rec.status, data: current }, changes)) {
                    return json(409, { error: 'This lead has changed since the card was made, so nothing was saved. Ask again to see it as it is now.' });
                }
                const r = applyLeadDetailEdit({ title: rec.title, status: rec.status, data: current }, changes);
                if (!r.ok) return json(400, { error: r.error });
                if (!r.changes.length) return json(200, { updated: false, changes: [], record: { id: rec.id, title: rec.title, status: rec.status, data: current } });
                // `detailsEditedAt` is part of every edit card's basis (leadDetailBasis): stamping it closes
                // every older card for this lead, so a used card can never come back live — not even after
                // the user sets a value back to what that card was built from.
                const saved = { ...r.data, detailsEditedAt: new Date().toISOString() };
                const written = await db.update(assistantRecords)
                    .set({ title: r.title, status: r.status, data: saved, updatedAt: new Date() })
                    .where(and(
                        eq(assistantRecords.id, rec.id),
                        eq(assistantRecords.organisationId, orgId),
                        // Title and rating too: a company name or rating saved meanwhile would otherwise be
                        // overwritten by this edit's copy of the old one.
                        // A lead with no stored details is matched by IS NULL: SQL NULL never equals jsonb 'null'.
                        rec.data == null
                            ? sql`${assistantRecords.data} IS NULL`
                            : sql`${assistantRecords.data} = ${JSON.stringify(rec.data)}::jsonb`,
                        sql`${assistantRecords.title} IS NOT DISTINCT FROM ${rec.title}`,
                        sql`${assistantRecords.status} IS NOT DISTINCT FROM ${rec.status}`,
                    ))
                    .returning({ id: assistantRecords.id });
                if (written.length) return json(200, { updated: true, changes: r.changes, record: { id: rec.id, title: r.title, status: r.status, data: saved } });
            }
            // `retry: true` — the one refusal worth pressing the button again for (chat-session.js keeps it on).
            return json(409, { error: 'The lead kept changing while this was being saved. Try again in a moment.', retry: true });
        }

        // ── Record the deal outcome for a lead (Phase 4.5) ────────────────────────
        // The keystone the Strategy Agent is built on: until this action existed, NOTHING in the
        // codebase could emit a terminal event, so `revenue_events.outcome` was NULL on every row
        // that would ever be written and win rate had no numerator. See docs/strategy-agent-plan.md
        // §0.1.
        //
        // Outcome is a SEPARATE axis from approval_status (plan §3.2) — five other assistant roles
        // read that column, and 'won' is not an approval state. It lives on the record's `data` and
        // is denormalised into the ledger, which is the only thing Phase 5 aggregates.
        if (action === 'set_outcome') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const outcome = String(body.outcome || '');
            if (!isOutcome(outcome)) {
                return json(400, { error: `outcome must be one of: ${OUTCOMES.join(', ')}.` });
            }

            // A loss reason is REQUIRED on lost/disqualified and refused on won. recordEvent()
            // stores lossReason on any terminal event, so a won deal carrying one would be counted
            // by every "why are we losing?" aggregate — silently, since nothing downstream
            // re-checks the pairing.
            const rawReason = str(body.lossReason, 40);
            const needsReason = OUTCOMES_REQUIRING_LOSS_REASON.includes(outcome);
            let lossReason: LossReason | null = null;
            if (needsReason) {
                if (!rawReason) {
                    return json(400, { error: `A reason is required when marking a lead ${outcome}.` });
                }
                if (!isLossReason(rawReason)) {
                    return json(400, { error: `lossReason must be one of: ${LOSS_REASONS.join(', ')}.` });
                }
                lossReason = rawReason;
            } else if (rawReason) {
                return json(400, { error: 'A won deal has no loss reason.' });
            }

            // Value belongs to a win only. Accepting it on a loss would quietly change what "mean
            // deal value" means in the per-segment aggregate — mixing revenue earned with revenue
            // missed into one number.
            let valueGbp: number | null = null;
            if (body.valueGbp !== undefined && body.valueGbp !== null && body.valueGbp !== '') {
                if (outcome !== 'won') {
                    return json(400, { error: 'A deal value can only be recorded on a won deal.' });
                }
                const n = Number(body.valueGbp);
                if (!Number.isFinite(n) || n < 0) {
                    return json(400, { error: 'A deal value must be a positive number.' });
                }
                valueGbp = n;
            }

            const [rec] = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                ? rec.data as Record<string, unknown> : {};
            const prior = (data.dealOutcome && typeof data.dealOutcome === 'object')
                ? data.dealOutcome as Record<string, unknown> : null;

            // ⚠️ The ledger is append-only, so CORRECTING an outcome appends a second terminal row
            // rather than replacing the first. That means a naive `count(*) WHERE outcome='won'`
            // would count one lead twice, and a lead marked won-then-lost would appear in both
            // aggregates. Two things keep that safe:
            //   1. this gate — a mis-click cannot produce a correction, only a deliberate confirm;
            //   2. `payload.supersedes` on the corrective row, so the analyser can identify it.
            // The rule for any reader: take the LATEST terminal event per assistant_record_id.
            if (prior?.outcome && body.confirmChange !== true) {
                return json(409, {
                    error: `This lead is already marked ${String(prior.outcome)}.`,
                    currentOutcome: prior.outcome,
                    needsConfirmation: true,
                });
            }

            const firstTouch = await firstOutreachAt(db, recordId, data);
            const cycleDays = firstTouch ? cycleDaysBetween(firstTouch) : null;

            const decidedAt = new Date();
            const dealOutcome = {
                outcome,
                lossReason: lossReason ?? null,
                valueGbp,
                cycleDays,
                at: decidedAt.toISOString(),
                by: userId ? String(userId) : 'user',
                ...(prior?.outcome ? { supersedes: prior.outcome } : {}),
            };
            await db.update(assistantRecords)
                .set({ data: { ...data, dealOutcome }, updatedAt: decidedAt })
                .where(eq(assistantRecords.id, recordId));

            // A decided deal must stop receiving follow-ups. Nothing else in the pipeline learns
            // this: the sequence worker's guards key off thread state and approval status, and a
            // won deal changes neither. Best-effort — a cadence that cannot be halted is worth a
            // log line, not a failed outcome capture.
            const sequencesHalted = await haltEnrolmentsForRecord(db, recordId);
            // A first email still WAITING to send (over the daily cap, or a background run) must not
            // go to a decided lead either: take it out of the queue.
            await cancelQueuedForOutcome(db, orgId, recordId);

            // actor 'user': a human decided this. Until the Closing Agent (Phase 4) exists, that is
            // the only actor that can — and the baseline any future autonomous close is measured
            // against.
            await recordEvent(db, EVENT_FOR_OUTCOME[outcome], {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: recordId,
                actor: 'user',
                actorUserId: userId,
                lossReason,
                valueGbp,
                cycleDays,
                icpSnapshot: await icpSnapshot(recordId),
                blueprintVersion: await blueprintVersion(),
                payload: {
                    title: rec.title,
                    sequencesHalted,
                    firstTouchAt: firstTouch ? firstTouch.toISOString() : null,
                    ...(prior?.outcome ? { supersedes: prior.outcome, isCorrection: true } : {}),
                },
            });

            // Won → optionally into the Audience, as a customer (src/utils/won-customer-audience.ts).
            // Only when the owner ticked "Add to my Audience" — the tick is the opt-in moment soft
            // opt-in needs. Never fails the outcome: the deal is recorded either way, and the reply
            // says what happened so the dialog can tell them.
            let audience: Awaited<ReturnType<typeof addWonCustomerToAudience>> | { result: 'failed' } | null = null;
            if (outcome === 'won' && body.addToAudience === true) {
                try {
                    audience = await addWonCustomerToAudience(db, {
                        organisationId: orgId, userId: userId ?? null, recordId,
                        company: rec.title ?? null, data,
                    });
                } catch (err) {
                    console.error('[lead-generation] won customer could not be added to the Audience', { orgId, recordId }, err);
                    audience = { result: 'failed' };
                }
            }

            // Won → optionally a client on the Clients page, with a first project. After the Audience, so the
            // two are linked. Like it, never fails the outcome.
            let client: WonClientResult | { result: 'failed' } | null = null;
            if (outcome === 'won' && body.makeClient && typeof body.makeClient === 'object' && tenant.canEditClients && await isClientWorkEnabled(orgId)) {
                try {
                    client = await clientFromWonDeal(db, orgId, {
                        name: body.makeClient.name || rec.title, contactName: data.contactName, email: leadEmail(data),
                        projectName: body.makeClient.projectName, valueGbp,
                    });
                } catch (err) {
                    console.error('[lead-generation] won customer could not be made a client', { orgId, recordId }, err);
                    client = { result: 'failed' };
                }
            }

            return json(200, { recordId, dealOutcome, sequencesHalted, audience, client });
        }

        // ── Flag WHY a drafted message was edited (plan §2.6, the ⭐ option) ──────
        // The edit itself has already been saved by the time this runs — that ordering is the whole
        // design. §2.6 splits "this wording is wrong for this prospect" (class A, ships now) from
        // "this wording is wrong for everyone" (class C, governs every future message), and the ⭐
        // option resolves the tension: the edit ships immediately, and the REASON is banked as
        // evidence. After MIN_EDIT_SAMPLE similar edits the Strategy Agent proposes the template
        // change through the normal proposal flow — with a sample size behind it, unlike a "save as
        // default" click, which generalises from n = 1.
        //
        // Leads only. The Review Queue's edit surface also serves meetings and tickets, but the
        // Strategy Agent tunes the OUTREACH playbook; a meeting follow-up is not part of the
        // revenue loop, and clustering its edits in would propose changes to the wrong template.
        if (action === 'record_edit_feedback') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const editReason = str(body.editReason, 40);
            if (!isEditReason(editReason)) {
                return json(400, { error: `editReason must be one of: ${EDIT_REASONS.join(', ')}.` });
            }
            // "Something else" can say what (Fix pipeline #37). Only for that reason: the named reasons
            // already say why, and a note beside them would be a second, unclustered answer.
            const editNote = editReason === 'other' ? (str(body.editNote, EDIT_NOTE_MAX) ?? '').trim() : '';

            const [rec] = await db
                .select({ id: assistantRecords.id, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                ? rec.data as Record<string, unknown> : {};
            const original = (data.draftOriginal && typeof data.draftOriginal === 'object')
                ? data.draftOriginal as Record<string, unknown> : null;
            const current = (data.outreachDraft && typeof data.outreachDraft === 'object')
                ? data.outreachDraft as Record<string, unknown> : null;

            // No stashed original means nothing was ever edited, so there is no before/after and
            // nothing to learn from. A 400 rather than an empty row: a feedback row with no diff
            // would inflate the sample count the proposer gates on.
            if (typeof original?.body !== 'string' || typeof current?.body !== 'string') {
                return json(400, { error: 'This draft has not been edited, so there is no change to explain.' });
            }

            const feedbackId = await recordTemplateEdit(db, {
                organisationId: orgId,
                // NULL by design — a review-time edit precedes the send, so no lead_messages row
                // exists yet. The sent message keeps its own copy via generated_body.
                leadMessageId: null,
                // ...which is exactly why the assistant has to be stated outright: with no message
                // row there is nothing to join through, and the edit-pattern proposer groups on this.
                aiAssistantId: assistant.id,
                templateVersion: await blueprintVersion(),
                editReason,
                editNote: editNote || null,
                before: { subject: (original.subject as string) ?? null, body: original.body },
                after: { subject: (current.subject as string) ?? null, body: current.body },
            });

            // recordTemplateEdit never throws and returns null on failure. Report that honestly
            // rather than claiming a save — but still 200: the user's EDIT succeeded, and this
            // request was only ever about the annotation.
            return json(200, { recorded: feedbackId !== null, feedbackId, recordId });
        }

        // ── Why a lead was REJECTED (Review Queue, after the reject commits) ──────
        // The mirror of record_edit_feedback above: that one captures what was wrong with the
        // message, this one what was wrong with the targeting that surfaced the lead at all.
        //
        // Runs AFTER the rejection, never as a gate in front of it — a reviewer with nineteen more
        // leads waiting must never be blocked from clearing one because they could not be bothered
        // to categorise it.
        //
        // Returns the lead's domain and campaign when discovery found them, so the caller can offer
        // the one thing that acts on this today: excluding that domain from the search.
        if (action === 'record_reject_feedback') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            const reason = str(body.reason, 40);
            if (!isLeadRejectReason(reason)) {
                return json(400, { error: `reason must be one of: ${LEAD_REJECT_REASONS.join(', ')}.` });
            }

            // Tenant + assistant + type check before writing anything keyed to this record. Leads
            // only: assistant_records is shared by six roles, and a rejected invoice says nothing
            // about who a discovery search should look for.
            const [rec] = await db
                .select({ id: assistantRecords.id })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const result = await recordLeadRejection(db, {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: recordId,
                reason,
            });

            // 200 with recorded:false when the write failed — the user's REJECTION succeeded, and
            // this request was only ever about the annotation. `canExcludeDomain` is the server's
            // call, not the browser's: it needs the vocabulary AND the discovery provenance, and
            // only one of those is known client-side.
            return json(200, {
                recorded: result.id !== null,
                recordId,
                domain: result.domain,
                campaignId: result.campaignId,
                canExcludeDomain: result.id !== null
                    && !!result.domain
                    && !!result.campaignId
                    && DOMAIN_EXCLUSION_REASONS.includes(reason),
            });
        }

        // ── What the reviewer has taught the search by rejecting (Profile ▸ Rules) ────
        // The read side of record_reject_feedback above. Learned Directives is otherwise fed
        // entirely by content_rules, which only ever steers social and blog GENERATION — so a
        // reviewer who had spent an afternoon categorising rejected leads opened that panel and
        // found it empty, with no way to tell "captured but shown nowhere" from "never saved".
        //
        // Aggregated, not row-per-rejection: the reason is a GROUP BY key by design (see
        // lead-reject-reasons.ts), and forty individual rows say less than six counts.
        //
        // `appliedCount` is the honesty column. A rejection only stops being inert evidence when
        // the Strategy Agent banks it into a targeting proposal, which happens for orgs with the
        // `strategy_agent` feature and nowhere else — reporting the raw total alone would let the
        // panel imply the assistant had learned from every click.
        if (action === 'list_reject_feedback') {
            const rows = await db
                .select({
                    reason: leadRejectFeedback.reason,
                    total: count(),
                    applied: sql<number>`count(*) filter (where ${leadRejectFeedback.appliedToTarget})`.mapWith(Number),
                    lastAt: sql<string | null>`max(${leadRejectFeedback.createdAt})`,
                })
                .from(leadRejectFeedback)
                .where(and(
                    eq(leadRejectFeedback.organisationId, orgId),
                    eq(leadRejectFeedback.aiAssistantId, assistant.id),
                ))
                .groupBy(leadRejectFeedback.reason)
                .orderBy(desc(count()));

            return json(200, {
                reasons: rows.map(r => ({
                    reason: r.reason,
                    count: Number(r.total),
                    appliedCount: Number(r.applied),
                    lastAt: r.lastAt,
                })),
                total: rows.reduce((n, r) => n + Number(r.total), 0),
                appliedTotal: rows.reduce((n, r) => n + Number(r.applied), 0),
            });
        }

        // ── Send the outreach email for an approved lead (auto-send on approval) ──
        // Reads the assistant's outreachEmailProvider setup answer. For 'google', sends the
        // lead's outreach email from the connected Gmail account, then sets a chase reminder
        // (approvalStatus='scheduled' + scheduledFor) so it lands on the Calendar. Returns a
        // { sent:false, reason } for every non-send outcome so the caller can explain it — never
        // an error the user has to act on. Design: [[outreach-email-connect]].
        if (action === 'send_outreach') {
            const recordId = Number(body.recordId);
            if (!Number.isInteger(recordId)) return json(400, { error: 'recordId is required.' });

            // The onboarding answer says 'microsoft'; the OAuth provider key is 'outlook'
            // (the env vars derive from the provider key, so they're OUTLOOK_CLIENT_*).
            // Map here rather than renaming the stored answer, which would strand every
            // assistant already onboarded.
            const provider = str(onboarding.outreachEmailProvider, 40);
            if (provider !== 'google' && provider !== 'microsoft') return json(200, { sent: false, reason: 'no_provider' });

            const [rec] = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, recordId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead'),
                ))
                .limit(1);
            if (!rec) return json(404, { error: 'Lead not found.' });

            const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};
            const draft = (data.outreachDraft && typeof data.outreachDraft === 'object') ? data.outreachDraft as Record<string, unknown> : null;
            const leadObj = (data.lead && typeof data.lead === 'object') ? data.lead as Record<string, unknown> : {};
            const recipient = str(draft?.to as string, 200) || str(data.contactEmail as string, 200) || str(leadObj.email as string, 200);
            if (!recipient) return json(200, { sent: false, reason: 'no_recipient' });

            // The chat's confirm card (src/utils/chat-lead-action.ts) shows the stored draft word for
            // word and sends its fingerprint. If the draft was edited after the card was drawn — on
            // the Outreach tab, or by a re-score — this is not the email the user agreed to, so
            // nothing is sent. Also refuses when there is no stored draft: generating one here would
            // send words nobody has read. Callers without a card (the tab's own buttons) omit it.
            if (typeof body.expectDraftHash === 'string') {
                const storedBody = str(draft?.body as string, 4000);
                const storedSubject = str(draft?.subject as string, 300) || `Quick note for ${rec.title}`;
                if (!storedBody || outreachDraftFingerprint(recipient, storedSubject, storedBody) !== body.expectDraftHash) {
                    return json(200, { sent: false, reason: 'draft_changed', to: recipient });
                }
            }

            // Do-not-contact gate. Checked FIRST — before suppression, the personal-inbox gate and
            // any generation — because it is the cheapest check and the only one that says this
            // lead should never have reached a send path at all. The qualification pass can decide
            // a lead is an internal/test account, a competitor or an existing customer; until now
            // that verdict lived in prose nothing read, and a lead whose own record said "Do not
            // contact" was emailed anyway. Hard block: there is no confirm-and-send override here,
            // unlike the personal-inbox gate, because the answer is not "are you sure who" but
            // "this must not be sent". See src/config/do-not-contact.ts.
            const dnc = evaluateDoNotContact(data);
            if (dnc.blocked) {
                return json(200, { sent: false, reason: 'do_not_contact', detail: dnc.reason, source: dnc.source, to: recipient });
            }

            // A second approach (Try again later) is never sent to someone who has since answered:
            // a reply or opt-out on ANY thread of this lead (the first round's included — that is
            // where a late answer lands), or any inbound message since this round began. An opt-out
            // from another address is not in lead_opt_outs for THIS recipient, so suppression alone
            // would miss it. Hard block, on every path (panel, bulk, chat, the background sender).
            if (Number(data.outreachRound) >= 2) {
                const roundStartIso = typeof data.roundStartedAt === 'string' ? data.roundStartedAt : '1970-01-01T00:00:00Z';
                const [answered] = await db.execute<{ n: number }>(sql`
                    SELECT count(*)::int AS n FROM lead_threads t
                     WHERE t.assistant_record_id = ${recordId} AND t.organisation_id = ${orgId}
                       AND (t.state IN ('replied', 'closed')
                            OR EXISTS (SELECT 1 FROM lead_messages m WHERE m.lead_thread_id = t.id AND m.direction = 'inbound'
                                        AND m.occurred_at >= (${roundStartIso}::timestamptz AT TIME ZONE 'UTC')))`);
                if (Number(answered?.n ?? 0) > 0) {
                    return json(200, { sent: false, reason: 'answered_since', detail: 'They answered your earlier email, so this second one won’t be sent. Their reply is under Replied on the Leads board.', to: recipient });
                }
            }
            if (dnc.overridden) {
                // Proceeding past a raised gate is not the same as a gate that never fired. Logged
                // so the bypass is visible in the function logs as well as the ledger.
                console.log(`[lead-generation] do-not-contact overridden for record ${recordId} by ${dnc.override?.by}: ${dnc.override?.reason}`);
            }

            // Suppression gate. suppression_list has been populated from tenants' CRMs since the
            // Integration Scenario Library shipped, but until Phase 2b NOTHING READ IT — so this
            // path could cold-email an org's own existing customers despite the tenant having
            // connected a CRM specifically to prevent that. Checked before the personal-inbox gate
            // because "we must not email this company at all" outranks "who at this company".
            const suppression = await checkSuppression(db, orgId, recipient);
            if (suppression.suppressed) {
                // The audience arm: this same call now reports an unsubscribe or a preference-centre
                // pause, so a person who told the newsletter to stop is never cold-emailed either.
                return json(200, {
                    sent: false,
                    reason: suppression.unknown ? 'suppression_check_failed'
                        : suppression.retryAfter ? 'paused'
                        : suppression.source === 'audience' ? 'unsubscribed' : 'suppressed',
                    to: recipient,
                    suppressionReason: suppression.reason ?? null,
                    pausedUntil: suppression.retryAfter ? suppression.retryAfter.toISOString() : null,
                });
            }

            // Personal-inbox gate. A SCRAPED address belonging to a named individual (rather
            // than a generic info@/enquiries@ desk) is the weakest footing for cold B2B
            // outreach under UK GDPR/PECR, and approval otherwise auto-sends with no further
            // prompt. Require an explicit per-lead confirmation. Enforced HERE, not just in
            // the UI, so the gate holds for any caller. See [[lead-generator-discovery-plan]].
            const emailKind = str(data.emailKind as string, 20);
            const emailSource = str(data.emailSource as string, 20);
            // ⚠️ Keyed on "the user did not type it", NOT on 'scrape'. A PURCHASED address is a
            // named individual whose details we paid a broker for — a stronger reason to confirm
            // than a scraped one, not a weaker one — and it carries emailSource 'provider', which
            // a literal 'scrape' test would wave straight through. See needsPersonalInboxConfirmation.
            if (needsPersonalInboxConfirmation(emailKind, emailSource, recipient, data.emailMarkedShared) && body.confirmPersonal !== true) {
                return json(200, { sent: false, reason: 'personal_inbox_unconfirmed', to: recipient });
            }

            const [orgRow] = await db
                .select({ name: organisations.name, postalAddress: organisations.outreachPostalAddress, websiteUrl: organisations.websiteUrl })
                .from(organisations)
                .where(eq(organisations.id, orgId))
                .limit(1);
            // ── Postal-address gate ──────────────────────────────────────────
            // CAN-SPAM (US) and CASL (Canada) both require a physical postal address in every
            // commercial email. A cold email without one is non-compliant the moment it reaches
            // either country, and nothing about a prospect's address tells us where they are — a
            // .com says nothing — so the address is required for every send, not inferred per
            // recipient.
            //
            // HARD block, deliberately. This was a soft warning when it shipped, on the reasoning
            // that failing outright would take existing tenants' Lead Generators offline for a
            // field they had never been shown. There are no live Lead Generators in production, so
            // that cost is zero and the warning bought nothing but a compliance gap nobody would
            // see. Enforcing before anyone depends on it is the cheapest this will ever be.
            //
            // Sits with the other pre-send gates rather than down beside the footer it feeds: this
            // is the cheapest check of the set, and running it here means a blocked send costs no
            // Anthropic call for a draft nobody will read and mints no lead_thread for a
            // conversation that never starts.
            if (!isUsablePostalAddress(orgRow?.postalAddress)) {
                return json(200, {
                    sent: false,
                    reason: 'no_postal_address',
                    detail: 'Add your business postal address in Business Information — anti-spam law requires one in every outreach email.',
                    to: recipient,
                });
            }


            // Single task allowance: an outreach email is one finished piece of work, charged once it
            // has actually gone out (below). Asked here, before any draft is generated or sent.
            const metered = await isUnifiedTaskMetering(orgId);
            if (metered && !(await hasTaskCapacity(db, orgId))) {
                return json(200, { sent: false, reason: 'task_limit', detail: TASK_LIMIT_MESSAGE, to: recipient });
            }

            // ── Daily first-email cap (Leads board Phase 1b) ─────────────────────────────────
            // At most MAX_FIRST_EMAILS_PER_ORG_PER_DAY first emails per workspace per local day. Over
            // it the lead is QUEUED for the next working day (lead_send_queue → process-lead-sends),
            // never refused: the user approved it. The background sender asks with fromQueue and
            // gets 'daily_cap' back instead, so it simply waits. A lead already sent is never queued.
            const firstCap = await firstEmailCap(db, orgId);
            if (firstCap.remaining <= 0) {
                if (body.fromQueue === true) return json(200, { sent: false, reason: 'daily_cap', to: recipient });
                if (body.checkOnly === true) return json(200, { sent: false, ready: true, wouldQueue: true, to: recipient });
                // confirmPersonal is kept on the queue row: the user answered "Email a named
                // individual?" for THIS email, and the background sender passes it on.
                const { sendsFrom } = await queueFirstEmail(db, {
                    organisationId: orgId, aiAssistantId: assistant.id, assistantRecordId: recordId, userId,
                    timeZone: firstCap.timeZone, confirmPersonal: body.confirmPersonal === true,
                });
                return json(200, { sent: false, queued: true, reason: 'queued', to: recipient, sendsFrom: sendsFrom.toISOString(), detail: `You’ve sent ${MAX_FIRST_EMAILS_PER_ORG_PER_DAY} first emails today, the most for one day. This one is approved and goes out on the next working day.` });
            }

            // Every gate above, and nothing after: no draft written, no thread minted, nothing sent.
            // The chat card runs this BEFORE approving the lead, so a send that would be refused
            // leaves the lead exactly where it was instead of approved-and-unsent.
            if (body.checkOnly === true) return json(200, { sent: false, ready: true, to: recipient });

            // Use the stored draft if present; otherwise generate one from the lead's details.
            let subject = str(draft?.subject as string, 300);
            let bodyText = str(draft?.body as string, 4000);
            if (!bodyText) {
                const sendSender = await sender();
                const system =
`You write a short, personalised cold outreach email to the lead below. No placeholders or brackets.

${voiceDirective(onboarding.salesTone, { surface: 'outreach', fallback: 'professional' })}

WHO THE EMAIL IS FROM:
${senderIdentityBlock(sendSender)}

${SENDER_IDENTITY_RULE}

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(sendSender.outreachOffer)}

If this email should NOT be written at all — the lead details below say this is not a genuine prospect,
that it must not be contacted, or the only honest email would break the rules above — do NOT write one
anyway and do NOT put your reasoning in the subject or body. Return exactly:
{ "decline": "<one short line saying why>" }

Otherwise return STRICT JSON only: { "subject": "<subject>", "body": "<email body, UNDER 75 WORDS>" }`;
                const { resp, model: usedModel } = await leadCall({
                    max_tokens: 512, system,
                    messages: [{ role: 'user', content: `Lead: ${JSON.stringify({ title: rec.title, ...data })}` }],
                });
                await logUsage(resp, 'send_outreach_gen', usedModel);
                const gen = parseModelJson<{ subject?: string; body?: string; decline?: string }>(replyText(resp.content)) || {};

                // An explicit refusal — e.g. the scoring pass wrote "do not contact" or "internal test
                // account" into this record and the only honest email would contradict it. Without this
                // channel the model has nowhere to put that except the subject and body, which then get
                // emailed verbatim ("Not sending this email"). 200 + sent:false, not 502: nothing is
                // broken, we are declining on purpose, and the caller should show the reason.
                const declined = str(gen.decline, 300);
                if (declined && !str(gen.body, 4000)) {
                    return json(200, { sent: false, reason: 'generator_declined', detail: declined, to: recipient });
                }

                subject = str(gen.subject, 300) || subject;
                bodyText = str(gen.body, 4000);
                if (!bodyText) return json(502, { error: 'Could not draft an outreach email for this lead.' });
            }
            if (!subject) subject = `Quick note for ${rec.title}`;

            // Whether a follow-up cadence was started by this send. Declared out here because the
            // enrolment happens inside the post-send bookkeeping block below but is reported in the
            // response — see the note at the enrolInSequence call.
            let enrolmentId: number | null = null;

            // Mint the thread + its inbound alias BEFORE sending, so the Reply-To we advertise is
            // one we can actually resolve. If the thread write fails we send without a Reply-To
            // rather than not sending — losing reply tracking is recoverable, a lead who never
            // hears from us is not.
            // A second approach (Try again later) gets its own thread: never the first round's.
            const roundStart = typeof data.roundStartedAt === 'string' && Number(data.outreachRound) >= 2 ? new Date(data.roundStartedAt) : null;
            const thread = await openLeadThread(db, {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: recordId,
                contactEmail: recipient,
                notBefore: roundStart && !Number.isNaN(roundStart.getTime()) ? roundStart : null,
            });

            // Compliance footer — the opt-out mechanism, the sender's identity and their postal
            // address. Appended HERE, after both the model draft and any reviewer edit, because
            // neither survives being asked to carry a legal notice: the model paraphrases or drops
            // it, and a reviewer rewriting the draft deletes it without knowing what it was.
            // See src/config/outreach-footer.ts.
            //
            // ⚠️ `bodyText` above is also what gets stored as `outreachDraft` and passed to
            // recordOutboundMessage below — deliberately WITHOUT the footer. The thread transcript
            // and the template-feedback loop are about what the assistant wrote; stamping an
            // identical boilerplate block onto every stored message would add nothing to either and
            // would make an edited draft harder to tell from an unedited one.
            const footer = buildOutreachFooter({
                senderName: orgRow?.name ?? assistant.name,
                postalAddress: orgRow?.postalAddress,
                replyToken: thread?.replyToken,
            });

            try {
                const outgoing = {
                    to: recipient,
                    subject,
                    // Message → the signature (typed, else name + website from Business Information,
                    // #121) → the compliance footer.
                    body: appendOutreachFooter(appendSignature(bodyText, outreachSignatureFor(assistant.onboardingContext, { name: orgRow?.name, websiteUrl: orgRow?.websiteUrl })), footer),
                    ...(thread ? { replyTo: replyAddress(thread.replyToken) } : {}),
                    ...(footer.listUnsubscribe ? { listUnsubscribe: footer.listUnsubscribe } : {}),
                };
                if (provider === 'microsoft') await sendOutlookMessage(db, orgId, outgoing);
                else await sendGmailMessage(db, orgId, outgoing);
            } catch (e) {
                if (e instanceof IntegrationError) return json(200, { sent: false, reason: 'not_connected' });
                throw e;
            }

            // Record what actually went out. Best-effort by contract — the email has already been
            // delivered by this point, so a bookkeeping failure must not surface as a send failure.
            if (metered) await recordCompletedWork(db, orgId, 'outreach_email', { ref: `record:${rec.id}`, assistantId: assistant.id });
            if (thread) {
                // `generatedBody` is the AGENT's text, which is not always what we are sending: a
                // reviewer can rewrite the draft in the Review Queue before approving, and that
                // edit overwrites `outreachDraft` in place. `draftOriginal` is stashed on the first
                // such edit (plan §2.6), so prefer it — it is the only thing that makes an edited
                // message distinguishable from an unedited one, which is what the template-feedback
                // loop reads. Absent it, nothing was edited and the two are genuinely equal.
                const original = (data.draftOriginal && typeof data.draftOriginal === 'object')
                    ? data.draftOriginal as Record<string, unknown> : null;
                const generatedBody = typeof original?.body === 'string' && original.body.trim()
                    ? original.body : bodyText;
                await recordOutboundMessage(db, thread.id, {
                    organisationId: orgId,
                    fromEmail: null,
                    subject,
                    body: bodyText,
                    generatedBody,
                });

                // Enrol in the follow-up cadence (Phase 2b). A consequence of having ACTUALLY
                // emailed someone, never a separate UI action — so it cannot run for a lead that
                // was never contacted. Best-effort: an enrolment that fails to write means no
                // follow-ups, not a failed send.
                //
                // ⚠️ The approval click is no longer treated as blanket consent for the sequence:
                // enrolInSequence now returns null when the assistant's `outreachFollowUps` setup
                // answer is 'none'. The result is REPORTED BACK so the toast can say which of the
                // two things just happened — one email, or the first of up to four. A user told
                // "chase reminder set" while three more emails were queued had no way to know.
                enrolmentId = await enrolInSequence(db, {
                    organisationId: orgId,
                    aiAssistantId: assistant.id,
                    leadThreadId: thread.id,
                    assistantRecordId: recordId,
                    contactEmail: recipient,
                });
            }

            const chase = chaseDate();
            // ⚠️ `outreachDraftedAt` is DROPPED here, not merged through. It is the "you have no
            // inbox connected, here is the draft to send yourself" stamp, and a lead can carry it
            // legitimately — declined the connect prompt on Monday, connected an inbox and sent on
            // Tuesday. Left in place, the card would read "Email Drafted" beside an email that has
            // demonstrably gone out. `leadOutreachState` already prefers the send, so this is the
            // second of two guards, not the only one.
            // `outreachQueuedAt` (waiting under the daily cap) is dropped too: it has gone now.
            const { outreachDraftedAt: _wasDrafted, outreachQueuedAt: _wasQueued, ...rest } = data;
            // `outreachSentVia` records WHO sent it, and exists because `outreachSentAt` alone
            // cannot answer that. Two paths stamp that timestamp — this one, on a send we performed
            // and the provider acknowledged, and "Mark outreach sent" in the Review Queue, which is
            // the user telling us they contacted the lead some other way. The Approved column drew
            // both identically and told the second one "Sent from your connected inbox", which is
            // a claim about OUR system doing something it never did.
            const nextData = {
                ...rest,
                outreachDraft: { to: recipient, subject, body: bodyText },
                outreachSentAt: new Date().toISOString(),
                outreachSentVia: provider,
            };
            await db.update(assistantRecords)
                .set({ approvalStatus: 'scheduled', scheduledFor: chase, data: nextData, updatedAt: new Date() })
                .where(eq(assistantRecords.id, recordId));
            // A waiting queue row for this lead (it went out directly, or this IS the queued send).
            await markQueuedSent(db, orgId, recordId);

            // Revenue ledger (Phase 0). Emitted only on a CONFIRMED send — every non-send path above
            // returns early with a `reason`, so this line is never reached for them. That is what
            // keeps "outreach sent" an actual send count rather than an attempt count.
            // The recipient address is deliberately NOT stored in the payload: emailKind carries the
            // analytically useful part (role vs personal) without putting a third party's address in
            // an append-only table that no erasure path currently walks.
            await recordEvent(db, 'outreach_sent', {
                organisationId: orgId,
                aiAssistantId: assistant.id,
                assistantRecordId: recordId,
                actor: 'agent',
                actorUserId: userId,
                blueprintVersion: await blueprintVersion(),
                icpSnapshot: await icpSnapshot(recordId),
                payload: {
                    provider,
                    emailKind: emailKind ?? null,
                    emailSource: emailSource ?? null,
                    usedStoredDraft: !!str(draft?.body as string, 4000),
                },
            });

            // `followUps` is what the toast reads. Three honest states, not two: 'started' (a cadence
            // is now running), 'none' (this assistant is set to one email only) and — when the
            // enrolment write itself failed — also 'none', because from the user's point of view no
            // follow-ups are coming and that is the fact that matters. The failure is already logged
            // by the helper.
            // ⚠️ Kept on ONE line: tests/lead-outreach-lifecycle.test.ts anchors on the literal
            // `return json(200, { sent: true` to find this branch, and a reformat that splits it
            // silently empties the slice the assertions read (a stale landmark returns nothing rather
            // than failing loudly).
            return json(200, { sent: true, to: recipient, chaseDate: chase.toISOString(), followUps: enrolmentId ? 'started' : 'none' });
        }

        // ── Can this assistant actually send anything? (the pre-flight) ──────────
        //
        // Every gate in `send_outreach` is enforced server-side and reported honestly — but only ONCE
        // THE USER HAS PRESSED APPROVE. Two of them are properties of the workspace rather than of the
        // lead, so they fail identically on the first lead and on the hundredth:
        //
        //   • no postal address → a HARD block on every send (CAN-SPAM/CASL). Measured on production
        //     the day this was written: zero organisations had one, so the first outreach email any
        //     tenant tried to send was guaranteed to fail.
        //   • no connected mailbox → the draft is handed back to send by hand, which is a legitimate
        //     setup but not one a user should discover by pressing a button labelled "Approve & send".
        //
        // So the Outreach tab asks first. Deliberately a READ with no side effects, and deliberately
        // reusing `isUsablePostalAddress` rather than testing for emptiness — the client cannot import
        // TypeScript, and a browser-side "is it filled in?" check would pass on "UK" while the server
        // blocked the send. One judge.
        if (action === 'outreach_readiness') {
            const [orgRow] = await db
                .select({ postalAddress: organisations.outreachPostalAddress, name: organisations.name, websiteUrl: organisations.websiteUrl })
                .from(organisations)
                .where(eq(organisations.id, orgId))
                .limit(1);
            const sig = outreachSignatureFor(assistant.onboardingContext, { name: orgRow?.name, websiteUrl: orgRow?.websiteUrl });

            const provider = str(onboarding.outreachEmailProvider, 40);
            return json(200, {
                postalAddress: isUsablePostalAddress(orgRow?.postalAddress),
                provider: provider === 'google' || provider === 'microsoft' ? provider : 'none',
                // Reported so the tab can state what approving will actually set off, from the same
                // answer enrolInSequence reads rather than from a second guess about the default.
                followUps: String(onboarding.outreachFollowUps ?? '') === 'none' ? 'none' : 'automatic',
                // The signature added under every email, so the review card can show it beneath the
                // draft — and the reviewer can see a sign-off in an older draft would print twice.
                // Typed, else built from Business Information (#121) — signatureSource says which.
                signature: sig?.text ?? null,
                signatureSource: sig?.source ?? null,
                // What the emails offer (src/utils/outreach-offer.ts): the owner's choice, what it
                // resolves to (a gift that can't be used falls back to a question, and says why), and
                // the gift forms to choose from — for the Outreach tab's offer strip.
                offer: {
                    choice: offerChoiceFromContext(assistant.onboardingContext),
                    resolved: await resolveOutreachOffer(db, orgId, assistant.onboardingContext),
                    giftForms: await listGiftForms(db, orgId),
                },
            });
        }

        // ── Erase a prospect's personal data, on their request ───────────────────
        //
        // A prospect is a third-party data subject: they never signed up, never agreed to anything,
        // and their details were scraped from their own website or bought from a broker. Until this
        // existed there was no way to erase them — and the request arrives by REPLY TO THE TENANT, not
        // to us, which is why this is a tenant action rather than an admin one. The mechanics, and in
        // particular why the opt-out is deliberately kept, are in src/utils/prospect-erasure.ts.
        //
        // Takes a recordId (the normal path — the tenant is looking at the lead) or a bare email for a
        // request that arrives with no obvious record. Both are org-scoped: the email form can only
        // ever reach rows belonging to the caller's own organisation.
        if (action === 'erase_prospect') {
            const recordId = Number(body.recordId);
            let email = str(body.email, 200);

            if (Number.isInteger(recordId)) {
                const [rec] = await db
                    .select({ data: assistantRecords.data })
                    .from(assistantRecords)
                    .where(and(
                        eq(assistantRecords.id, recordId),
                        eq(assistantRecords.organisationId, orgId),
                        eq(assistantRecords.aiAssistantId, assistant.id),
                        eq(assistantRecords.recordType, 'lead'),
                    ))
                    .limit(1);
                if (!rec) return json(404, { error: 'Lead not found.' });
                const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data))
                    ? rec.data as Record<string, unknown> : {};
                email = email || str(data.contactEmail as string, 200);
            }

            // ⚠️ NO address is not an error. Enrichment finds one for roughly a third of leads, and
            // the other two still hold a person — a name, a job title, the colleagues found on their
            // site, a paragraph of research quoting them. The erasure runs from the record instead,
            // and takes a heavier block (the company's domain) because there is no address-grain one
            // to take. What is refused is a request naming neither.
            if (!email && !Number.isInteger(recordId)) {
                return json(400, { error: 'Name a lead or an address to erase.' });
            }

            // ⚠️ A deliberate, irreversible act needs a deliberate confirmation. Unlike the
            // do-not-contact override there is no reason field: we are not asking them to justify
            // honouring a data subject's request, only to confirm they meant to.
            if (body.confirmErase !== true) {
                return json(409, {
                    error: 'Erasing removes this person’s address, their messages and everything researched about them, and cannot be undone. Confirm to proceed.',
                    needsConfirmation: true,
                });
            }

            const result = await eraseProspect(db, {
                organisationId: orgId,
                email,
                assistantRecordId: Number.isInteger(recordId) ? recordId : null,
                scope: body.eraseScope === 'full' ? 'full' : 'contact',
                requestedBy: userId,
            });

            // Audited, because an erasure is exactly the act you must be able to evidence later — and
            // because the data proving it happened is, by design, gone from everywhere else.
            //
            // ⚠️ The address is NOT written here. An audit row naming the person would re-create the
            // record the request asked us to remove, in a table nothing erases. A one-way hash is
            // enough to answer "did you action the request for this address?" without holding it.
            try {
                await db.insert(adminAuditLog).values({
                    adminId: null,
                    action: 'prospect_erasure',
                    targetType: 'lead_prospect',
                    // target_id is TEXT on this table, not an integer id.
                    targetId: Number.isInteger(recordId) ? String(recordId) : null,
                    newState: {
                        organisationId: orgId,
                        aiAssistantId: assistant.id,
                        requestedBy: userId ?? null,
                        // Null on the record-keyed path — there was no address to hash, which is
                        // itself the fact worth recording: it is why the block below is a domain.
                        emailSha256: result.email ? createHash('sha256').update(result.email).digest('hex') : null,
                        scope: result.scope,
                        redacted: result.redacted,
                        optOutRetained: result.optOutRetained,
                        blockedBy: result.blockedBy,
                        domainExcluded: result.domainExcluded,
                        campaignsBlocked: result.campaignsBlocked,
                        failures: result.failures,
                    },
                });
            } catch (err) {
                console.error('[lead-generation] prospect erasure ran but the audit row failed', err);
            }

            // The block is stated in the tenant's own words, because the three outcomes are three
            // different promises and only one of them is "this person is off limits". Excluding a
            // domain removes the whole COMPANY from every search — a bigger consequence than the
            // request asked for, taken because there was no address to block instead — and a tenant
            // who is not told will find out when a company stops appearing in their pipeline.
            const blockLine = result.blockedBy === 'opt_out'
                ? 'They are on your do-not-contact list, so no future search can reach them again.'
                : result.blockedBy === 'domain_exclusion'
                    ? `There was no address to block, so ${result.domainExcluded} has been excluded from ${result.campaignsBlocked === 1 ? 'your search' : `all ${result.campaignsBlocked} of your searches`} — nobody at that company will be found again.`
                    : 'There was no address and no website on this lead, so there is nothing that could reach them or find them again.';

            // ── Tell the rest of the team a company just left the pipeline ───────
            //
            // Only on the domain-grain block, and only when it changed something. With an address
            // the opt-out covers that one person and the company stays a legitimate prospect —
            // nothing anyone needs to hear about. Without one, a single press removes a whole
            // company from every search in the workspace, and the colleague who built that search
            // would otherwise find out by noticing an absence weeks later, with no cause on record.
            //
            // ⚠️ NOT sent to the person who pressed it: they were shown the same fact in the
            // confirmation dialog and again in the response, and a notification telling you what
            // you just did is the noise that teaches people to ignore the bell.
            //
            // Never fails the erasure. Same rule as the audit row above — the data subject's
            // request outranks our bookkeeping, and a notification that cannot be written must not
            // turn a completed erasure into an error the user retries.
            if (result.blockedBy === 'domain_exclusion' && result.campaignsBlocked > 0) {
                try {
                    const members = await db
                        .select({ userId: userOrganisations.userId })
                        .from(userOrganisations)
                        .where(eq(userOrganisations.organisationId, orgId));
                    const audience = members
                        .map((m) => m.userId)
                        .filter((id) => id && id !== userId);
                    if (audience.length) {
                        await createNotifications(db, 'lead_company_blocked', audience, {
                            context: {
                                assistant: { name: assistant.name || 'your Lead Generator' },
                                lead: {
                                    domain: result.domainExcluded,
                                    // A noun phrase: "excluded from 3" reads as nonsense, and one
                                    // saved search is the common case on a small workspace.
                                    searches: result.campaignsBlocked === 1
                                        ? 'your search'
                                        : `all ${result.campaignsBlocked} of your searches`,
                                },
                            },
                            // Load-bearing, not decoration: the BEFORE INSERT trigger stamps this
                            // onto notifications.assistant_id, which is the key the per-assistant
                            // preference override reads. Drop it and this alert is permanently on
                            // with no toggle anywhere. Same trap as lead_reply_received.
                            metadata: {
                                assistantId: assistant.id,
                                domain: result.domainExcluded,
                                recordId: Number.isInteger(recordId) ? recordId : null,
                            },
                        });
                    }
                } catch (err) {
                    console.error('[lead-generation] company blocked but the notification failed', err);
                }
            }

            return json(200, {
                erased: result.failures.length === 0,
                scope: result.scope,
                redacted: result.redacted,
                optOutRetained: result.optOutRetained,
                blockedBy: result.blockedBy,
                domainExcluded: result.domainExcluded,
                campaignsBlocked: result.campaignsBlocked,
                failures: result.failures,
                message: result.failures.length === 0
                    ? `Erased. Their details, messages and research are gone. ${blockLine}`
                    : `Partly erased — ${result.failures.join(', ')} could not be completed. ${blockLine} Try again, or contact support with this lead.`,
            });
        }

        // ── Record which inbox this assistant sends outreach from ────────────────
        // The counterpart to the "connect your email?" prompt the Review tab now shows when an
        // approval could not send. Connecting the OAuth account is only half of it: send_outreach
        // gates on the ONBOARDING ANSWER (`outreachEmailProvider`), so a user who onboarded with
        // "no — I'll send outreach myself" and then connects Gmail would still never auto-send,
        // and nothing on this screen would explain why.
        //
        // Deliberately NOT the generic update-assistant-context route, which REPLACES
        // onboarding_context wholesale — a partial write from this screen would blank every other
        // setup answer the assistant has. This merges one key.
        //
        // 'none' is accepted as well: a user turning auto-send back off should not have to find
        // the Operational Setup form to do it.
        if (action === 'set_outreach_provider') {
            const wanted = str(body.provider, 20);
            if (wanted !== 'google' && wanted !== 'microsoft' && wanted !== 'none') {
                return json(400, { error: 'provider must be google, microsoft or none.' });
            }
            await db.update(aiAssistants)
                .set({ onboardingContext: { ...onboarding, outreachEmailProvider: wanted }, updatedAt: new Date() })
                .where(and(eq(aiAssistants.id, assistant.id), eq(aiAssistants.organisationId, orgId)));
            return json(200, { provider: wanted });
        }

        // ── What the outreach offers ─────────────────────────────────────────────
        // src/config/outreach-offer.ts. The ONE writer of outreachOffer / outreachOfferFormId: the
        // Outreach tab's offer strip and the chat's outreach_offer card both call this. Merges two keys,
        // like set_outreach_provider — never update-assistant-context, which REPLACES the context.
        // A gift must name one of this workspace's forms that sends a free download.
        if (action === 'set_outreach_offer') {
            const kind = cleanOutreachOfferKind(body.offer);
            if (!kind) return json(400, { error: 'offer must be gift, intro_offer or reply.' });
            let formId: number | null = null;
            if (kind === 'gift') {
                const forms = await listGiftForms(db, orgId);
                const wanted = Number(body.formId);
                const form = forms.find((f) => f.id === wanted) ?? (body.formId == null ? forms[0] : undefined);
                if (!form) {
                    return json(400, { error: forms.length
                        ? 'Choose one of your sign-up forms that sends a free download.'
                        : 'None of your sign-up forms sends a free download yet. Add one in Audience ▸ Sign-up forms ▸ Free download first.' });
                }
                formId = form.id;
            }
            const next = { ...onboarding, outreachOffer: kind, outreachOfferFormId: formId };
            await db.update(aiAssistants)
                .set({ onboardingContext: next, updatedAt: new Date() })
                .where(and(eq(aiAssistants.id, assistant.id), eq(aiAssistants.organisationId, orgId)));
            return json(200, {
                choice: { kind, formId },
                resolved: await resolveOutreachOffer(db, orgId, next),
            });
        }

        // ── The follow-up plan (docs/lead-outreach-restructure-plan.md, Phase 3) ────
        // The chasers after a first email: whether they run at all (the owner's `outreachFollowUps`
        // setup answer) and what each one waits and says (sequence_steps). Read and saved here for the
        // Outreach tab's Follow-up plan panel AND the chat's follow_up_plan card — one action, two
        // callers, per the GUI/chat parity rule. Rules: src/config/follow-up-plan.ts. Writer:
        // src/utils/outreach-sequences.ts saveSequenceSteps.
        if (action === 'get_follow_up_plan' || action === 'save_follow_up_plan') {
            if (assistant.roleKey !== 'lead_qualifier') return json(400, { error: 'Only a Lead Generator has a follow-up plan.' });
            const describe = (p: { enabled: boolean; steps: Array<{ delayDays: number }> }) => describeFollowUpPlan(p.enabled, p.steps);
            const defaults = DEFAULT_SEQUENCE_STEPS.map((d) => ({ delayDays: d.delayDays, brief: d.bodyPrompt }));

            if (action === 'get_follow_up_plan') {
                const plan = await loadFollowUpPlan(db, orgId, assistant.id);
                if (!plan) return json(500, { error: 'The follow-up plan couldn’t be read. Please try again.' });
                return json(200, { ...plan, summary: describe(plan), limits: FOLLOW_UP_LIMITS, defaults });
            }

            // save_follow_up_plan
            const enabled = body.enabled !== false;
            const before = await loadFollowUpPlan(db, orgId, assistant.id);
            if (!before) return json(500, { error: 'The follow-up plan couldn’t be read. Please try again.' });
            if (body.steps !== undefined) {
                // Checked against the numbers the plan WILL have: an unprovisioned plan saves onto the
                // default's numbers, which are what `before.usedNumbers` lists in that case.
                const v = validateFollowUpSteps(body.steps, before.usedNumbers);
                if (!v.ok) return json(400, { error: v.error });
                const saved = await saveSequenceSteps(db, orgId, assistant.id, v.steps);
                if (!saved.ok) return json(409, { error: saved.error });
            }
            // The on/off is the setup answer the send path already reads (followUpsEnabled), merged as
            // one key — never update-assistant-context, which REPLACES the context.
            const wasEnabled = before.enabled;
            if (enabled !== wasEnabled) {
                await db.update(aiAssistants)
                    .set({ onboardingContext: { ...onboarding, outreachFollowUps: enabled ? 'automatic' : 'none' }, updatedAt: new Date() })
                    .where(and(eq(aiAssistants.id, assistant.id), eq(aiAssistants.organisationId, orgId)));
            }
            // Switching off only changes what NEW approvals start; leads already being chased keep
            // going unless the owner asks for those to stop too.
            const stopped = !enabled && body.stopRunning === true
                ? await haltActiveEnrolmentsForAssistant(db, orgId, assistant.id)
                : 0;
            const after = await loadFollowUpPlan(db, orgId, assistant.id);
            return json(200, { ...(after ?? before), summary: describe(after ?? before), limits: FOLLOW_UP_LIMITS, defaults, stopped });
        }

        // ── Preview a follow-up (docs/lead-outreach-restructure-plan.md, Phase 4) ──
        // What one follow-up would say to one lead, drafted exactly as the worker drafts it and sent
        // to nobody (process-sequence-sends.ts previewFollowUp). Three callers: the Follow-up plan
        // panel's Preview (an unsaved brief, a chosen lead), "Preview the next one" on a conversation,
        // and the chat's follow_up_preview card. Metered as an editing helper — fair use, not a task —
        // because nothing is produced: no email, no message, no change to the plan or the lead.
        if (action === 'preview_follow_up') {
            if (assistant.roleKey !== 'lead_qualifier') return json(400, { error: 'Only a Lead Generator has follow-ups to preview.' });
            const threadId = Number(body.threadId);
            if (!Number.isInteger(threadId)) return json(400, { error: 'Choose a lead you have emailed.' });
            const [thread] = await db
                .select({ id: leadThreads.id, state: leadThreads.state, recordId: leadThreads.assistantRecordId, title: assistantRecords.title, contactEmail: leadThreads.contactEmail })
                .from(leadThreads)
                .leftJoin(assistantRecords, eq(assistantRecords.id, leadThreads.assistantRecordId))
                .where(and(eq(leadThreads.id, threadId), eq(leadThreads.organisationId, orgId), eq(leadThreads.aiAssistantId, assistant.id)))
                .limit(1);
            if (!thread) return json(404, { error: 'That conversation isn’t one of this assistant’s.' });
            if (thread.state !== 'open') {
                return json(409, { error: thread.state === 'replied'
                    ? 'They have replied, so no follow-up goes to them — answer them in the conversation instead.'
                    : 'This conversation is closed, so no follow-up goes to them.' });
            }

            const plan = await loadFollowUpPlan(db, orgId, assistant.id);
            if (!plan) return json(500, { error: 'The follow-up plan couldn’t be read. Please try again.' });

            // Which follow-up: the one asked for, or this lead's NEXT one by the plan.
            let position = Number(body.position);
            if (!Number.isInteger(position)) {
                const [enr] = await db.select({ last: sequenceEnrolments.lastStepSent, state: sequenceEnrolments.state })
                    .from(sequenceEnrolments)
                    .where(and(eq(sequenceEnrolments.leadThreadId, thread.id), eq(sequenceEnrolments.organisationId, orgId)))
                    .limit(1);
                if (enr && enr.state !== 'active') return json(409, { error: 'Follow-ups to this lead have stopped, so there is no next one to preview.' });
                const idx = plan.steps.findIndex((st) => st.stepNumber > (enr?.last ?? 0));
                if (idx === -1) return json(409, { error: 'Every follow-up in the plan has already gone to this lead.' });
                position = idx + 1;
            }

            // An unsaved brief (the panel, mid-edit) and its plan's length — or the saved step's own.
            const draftBrief = typeof body.brief === 'string' ? body.brief.replace(/\s+/g, ' ').trim() : '';
            const planLength = Number.isInteger(Number(body.planLength)) ? Number(body.planLength) : plan.steps.length;
            if (planLength < 1 || planLength > FOLLOW_UP_LIMITS.maxSteps || position < 1 || position > planLength) {
                return json(400, { error: `There is no follow-up ${position} in this plan.` });
            }
            const brief = draftBrief || plan.steps[position - 1]?.brief || '';
            if (brief.length < FOLLOW_UP_LIMITS.minBriefChars || brief.length > FOLLOW_UP_LIMITS.maxBriefChars) {
                return json(400, { error: 'Say in a sentence what this follow-up should say, then preview it.' });
            }

            // Metered only once there is something to draft — a refused preview costs nothing.
            const credit = await meterInteraction(db, orgId, 'helpers');
            if (!credit.allowed) {
                if (credit.failed) return json(503, { error: credit.limitMessage });
                if (credit.fairUse) return json(429, { error: credit.limitMessage, code: 'FAIR_USE_LIMIT' });
                return json(403, { error: credit.limitMessage, upgradeRequired: true });
            }

            const preview = await previewFollowUp(db, {
                organisationId: orgId, aiAssistantId: assistant.id, leadThreadId: thread.id,
                brief, position, isLast: position === planLength,
            });
            if (!preview) {
                return json(422, { error: 'Your assistant wouldn’t write this one for this lead — usually because the conversation says they shouldn’t be contacted. Nothing was sent.' });
            }
            await chargeHelper(db, orgId, assistant.id, `follow-up-preview-${thread.id}`);
            return json(200, {
                ...preview,
                position,
                isLast: position === planLength,
                lead: { threadId: thread.id, recordId: thread.recordId, title: thread.title || thread.contactEmail || `Lead #${thread.id}` },
                note: 'A preview — nothing was sent. The real follow-up is written fresh when it is due, from the conversation as it is then, and the opt-out footer is added at send time.',
            });
        }

        // ── List this assistant's lead ideas ─────────────────────────────────────
        if (action === 'list_ideas') {
            const ideas = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, status: assistantRecords.status, data: assistantRecords.data, updatedAt: assistantRecords.updatedAt })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead_idea'),
                ))
                .orderBy(desc(assistantRecords.updatedAt));
            return json(200, { ideas });
        }

        // ── Propose new lead-generation ideas from the ICP ───────────────────────
        if (action === 'generate_ideas') {
            const ideaSender = await sender();
            const system =
`You are a lead-generation strategist for ${ideaSender.businessName ? `"${ideaSender.businessName}"` : 'the business that owns this workspace'}. Propose 3 distinct, actionable lead-generation ideas: each names a target demographic, an industry sector, and a company-size band, and gives a one-sentence rationale grounded in the ideal customer profile below. Prefer small-to-mid-sized companies unless the profile says otherwise. Make the ideas genuinely different from one another.

Ideal customer profile (from setup):
${icp}

Return STRICT JSON only (no markdown), an array of exactly 3 objects:
[
  { "title": "<short punchy label>", "demographic": "<who>", "industrySector": "<sector>", "companySizeBand": "<e.g. 11-200 staff>", "rationale": "<one sentence>" }
]`;

            const { resp, model: usedModel } = await leadCall({
                max_tokens: 1024,
                system,
                messages: [{ role: 'user', content: 'Propose 3 lead-generation ideas.' }],
            });
            await logUsage(resp, 'generate_ideas', usedModel);
            const raw = replyText(resp.content);
            const parsed = parseModelJsonArray(raw);
            const list = Array.isArray(parsed) ? parsed : [];
            const saved: { id: number; title: string; status: string; data: unknown }[] = [];
            for (const item of list.slice(0, 3)) {
                if (!item || typeof item !== 'object') continue;
                const it = item as Record<string, unknown>;
                const title = str(it.title, 200);
                if (!title) continue;
                const data = {
                    type: 'lead_idea',
                    title,
                    demographic: str(it.demographic, 300) ?? '',
                    industrySector: str(it.industrySector, 200) ?? '',
                    companySizeBand: str(it.companySizeBand, 100) ?? '',
                    rationale: str(it.rationale, 500) ?? '',
                };
                const id = await upsertRecord('lead_idea', title, 'proposed', data, 'agent');
                saved.push({ id, title, status: 'proposed', data });
            }
            if (saved.length === 0) return json(502, { error: 'Could not generate ideas right now — please try again.' });
            return json(200, { ideas: saved });
        }

        // ── Approve an idea → launch a REAL outbound discovery run ───────────────
        // Previously this asked the LLM to "produce 3-4 realistic example companies" — i.e.
        // it fabricated leads. It now promotes the idea into a discovery_campaign and enqueues
        // a background run that searches the public web, dedupes, scores, and files genuine
        // leads into the Leads tab (pending approval). Design: docs/lead-generator-discovery-plan.md.
        if (action === 'approve_idea') {
            const ideaId = Number(body.ideaId);
            const [idea] = await db
                .select({ id: assistantRecords.id, title: assistantRecords.title, data: assistantRecords.data })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.id, ideaId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead_idea'),
                ))
                .limit(1);
            if (!idea) return json(404, { error: 'Idea not found.' });

            // Compose the search hypothesis from the stored idea fields.
            const d = (idea.data && typeof idea.data === 'object' ? idea.data : {}) as Record<string, unknown>;
            const parts = [d.title, d.demographic, d.industrySector, d.companySizeBand, d.rationale]
                .map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
            const ideaText = parts.join(' — ') || String(idea.title);

            // The fourth door into an active search (the other three are in discovery-campaigns.ts),
            // and the only one a MODEL can push on the user's behalf — approving an idea starts a real
            // run. Same per-org ceiling. Reported as a 200 with `runStarted: false` rather than an
            // error: the idea approval itself is a legitimate act and the status line below has to
            // stay truthful about what did and did not happen.
            const trial = await trialSearchAllowance(db, orgId);
            if (!trial.ok) {
                return json(200, {
                    ideaId: idea.id,
                    runStarted: false,
                    reason: 'trial_search_limit',
                    message: trialSearchLimitMessage(trial.limit),
                });
            }
            const capacity = await activeCampaignCapacity(db, orgId);
            if (!capacity.ok) {
                return json(200, {
                    ideaId: idea.id,
                    runStarted: false,
                    reason: 'campaign_limit',
                    message: campaignCapacityMessage(capacity.limit),
                });
            }

            const { campaignId, jobId } = await createDiscoveryRun({
                db, organisationId: orgId, userId, aiAssistantId: assistant.id,
                idea: ideaText,
                targetPersona: {
                    demographic: d.demographic ?? null,
                    industrySector: d.industrySector ?? null,
                    companySizeBand: d.companySizeBand ?? null,
                },
                cadence: 'one_off',
            });

            // The status below claims "discovery running", so make that true. Without the poke the
            // job sat queued for up to a cron cycle while the record already said it was running.
            // Awaited deliberately — see trigger-drain.ts.
            if (jobId) {
                await triggerDiscoveryDrain(event.headers as Record<string, string | undefined>, jobId, 'lead-generation:approve_idea');
            }

            await db.update(assistantRecords)
                .set({ status: 'approved · discovery running', updatedAt: new Date() })
                .where(eq(assistantRecords.id, idea.id));

            return json(200, {
                ideaId: idea.id,
                runStarted: true,
                campaignId,
                jobId,
                searchConfigured: isSearchConfigured(),
                message: isSearchConfigured()
                    ? 'Discovery run started — found leads will appear on your Leads tab shortly.'
                    : 'Idea approved, but no web search provider is connected yet — connect one to start discovering real leads.',
            });
        }

        // ── Decline an idea ──────────────────────────────────────────────────────
        if (action === 'decline_idea') {
            const ideaId = Number(body.ideaId);
            const [row] = await db.update(assistantRecords)
                .set({ status: 'declined', updatedAt: new Date() })
                .where(and(
                    eq(assistantRecords.id, ideaId),
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistant.id),
                    eq(assistantRecords.recordType, 'lead_idea'),
                ))
                .returning({ id: assistantRecords.id });
            if (!row) return json(404, { error: 'Idea not found.' });
            return json(200, { ideaId: row.id, status: 'declined' });
        }

        return json(400, { error: `Unknown action "${action}".` });
    } catch (err) {
        // Keep the friendly copy for the user, but make the failure traceable: the same
        // errorId goes to the client and to the log line, so a screenshot is enough to
        // find the real cause. Postgres detail (code + constraint) is logged explicitly —
        // a bare `err` dump is how the assistant_records_source_check violation behind the
        // dead "Add Lead" button stayed invisible (see db/assistant-records-lead-idea.sql).
        const errorId = randomUUID().slice(0, 8);
        const pg = err as { code?: string; constraint_name?: string; constraint?: string };
        console.error('[lead-generation]', {
            errorId,
            action,
            orgId,
            assistantId,
            pgCode: pg?.code,
            pgConstraint: pg?.constraint_name ?? pg?.constraint,
        }, err);
        return json(502, {
            errorId,
            error: `The Lead Generation Assistant is having trouble right now — please try again in a moment. (ref ${errorId})`,
        });
    }
}
