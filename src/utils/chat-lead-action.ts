// src/utils/chat-lead-action.ts
// The Lead Generation chat's hands on leads that ALREADY exist: approve and send a lead's outreach
// email, move a lead from Enrichment into Outreach, turn one down, or record how a deal ended. The
// lead twin of chat-email-action.ts.
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Every capability is meant to be reachable from the GUI and from chat, through the same server
// action. The Lead Generation chat could propose searches and count its leads, but every decision on
// a lead — the ones the All leads and Outreach tabs exist for — was page-only.
//
// ── How ──────────────────────────────────────────────────────────────────────────────────────────
// The model never acts. It proposes a `lead_action_proposal` naming a lead by the "#id" its list
// shows. This module checks the proposal against assistant_records — this assistant's, this
// organisation's, a lead, in a state the action applies to — and rebuilds the card from the row.
// The click calls the tabs' own endpoints (assistant-records PATCH, lead-generation send_outreach /
// set_outcome), so every gate those enforce still applies.
//
// ── Sending is the one that reaches a stranger ───────────────────────────────────────────────────
// Unlike the Social, Blog and Email chats, this one CAN send: the owner asked for it (2026-10-22),
// on the condition that the card shows the email in full, and the follow-ups, before the click. So:
//   • The card carries the stored draft word for word — recipient, subject, body — plus the
//     signature and the legal footer that are added at send time. Never the model's own words.
//   • Only a STORED draft can be sent from chat. send_outreach writes one on the spot when none
//     exists, and that is an email nobody would have read; the card refuses and says why.
//   • `draftHash` fingerprints what the card showed. send_outreach refuses (`draft_changed`) when the
//     stored draft no longer matches, so an edit made after the card was drawn is never sent unseen.
//   • Follow-ups are not written in advance — the sequence worker writes each when it is due, from
//     its step's brief — so the card shows when each would go and what it is briefed to say, and
//     says plainly that the words do not exist yet.
//   • The do-not-contact override stays on the Outreach tab: overruling a compliance verdict needs a
//     typed reason, which is not something to collect through a chat card.
//
// ⚠️ Never throws.

import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { tryAgainBlock } from '../config/lead-try-again';
import type { getDb } from '../../db/client';
import { aiAssistants, assistantRecords, organisations } from '../../db/schema';
import {
    hasOutreachDraft, isInOutreachReview, resolveLeadRecipient, leadAssistantStep, LEAD_NEXT_STEP_BULK_MAX,
    type LeadAssistantStep,
} from '../config/lead-recipient';
import { leadOutreachState } from '../config/lead-outreach-state';
import { evaluateDoNotContact } from '../config/do-not-contact';
import { needsPersonalInboxConfirmation } from '../config/lead-email-kind';
import { isUsablePostalAddress } from '../config/outreach-footer';
import {
    LOSS_REASON_LABELS, OUTCOME_LABELS, OUTCOMES_REQUIRING_LOSS_REASON, isLossReason, isOutcome,
    type LossReason, type RevenueOutcome,
} from '../config/revenue-events';
import { outreachSignatureFor } from './outreach-signature';
import { applyLeadDetailEdit, leadDetailBasis, leadDetailChangesFrom, type LeadDetailChange, type LeadDetailField } from '../config/lead-detail-edit';
import { previewFollowUps } from './outreach-sequences';

type Db = ReturnType<typeof getDb>;

export const LEAD_ACTION_PROPOSAL_TYPE = 'lead_action_proposal';
export const LEAD_ACTIONS = ['send', 'send_all', 'improve', 'move_to_outreach', 'reject', 'try_again', 'set_outcome', 'next_step', 'edit_details'] as const;

/**
 * "Approve all" (owner, 2026-10-27): the most emails one card offers. Every one of them is shown on the
 * card word for word, so this is also a limit on how long a card a person can honestly be said to have
 * read. The card says when there are more.
 */
export const LEAD_BULK_MAX = 20;
export type LeadAction = typeof LEAD_ACTIONS[number];

const TITLE_MAX = 200;

/** Truncation identical to lead-generation.ts `str`, so the fingerprint is taken over the same text. */
function str(v: unknown, max: number): string | null {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}

/**
 * What send_outreach would send for this lead's STORED draft — the same resolution it uses (recipient
 * order from lead-recipient.ts, the same truncation, the same fallback subject). Null without a body.
 */
export function sendableDraft(data: unknown, title: string | null): { to: string | null; subject: string; body: string } | null {
    const d = (data && typeof data === 'object' && !Array.isArray(data)) ? data as Record<string, unknown> : {};
    const draft = (d.outreachDraft && typeof d.outreachDraft === 'object') ? d.outreachDraft as Record<string, unknown> : null;
    const body = str(draft?.body, 4000);
    if (!body) return null;
    const to = str(resolveLeadRecipient(d), 200);
    const subject = str(draft?.subject, 300) || `Quick note for ${title}`;
    return { to, subject, body };
}

/** The fingerprint of a draft as send_outreach would send it. Shared by the card and the send gate. */
export function outreachDraftFingerprint(to: string | null, subject: string, body: string): string {
    return createHash('sha256').update(JSON.stringify([(to ?? '').toLowerCase(), subject, body])).digest('hex').slice(0, 16);
}

export interface LeadActionRequest {
    action: LeadAction;
    /** 0 for send_all, which names its leads in `recordIds` (null = every email in the Review column). */
    recordId: number;
    recordIds?: number[] | null;
    outcome: RevenueOutcome | null;
    lossReason: LossReason | null;
    valueGbp: number | null;
    /** improve: what the user asked to change, in their words. Null = improve it generally. */
    instruction?: string | null;
    /** edit_details: the fields to change; "" removes one (src/config/lead-detail-edit.ts). */
    fields?: Partial<Record<LeadDetailField, string>> | null;
}

/** Shape check on the model's output. Pure. Null when it is not a usable proposal. */
export function leadActionFromUiElement(uiElement: unknown): LeadActionRequest | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as Record<string, unknown>;
    if (ui.type !== LEAD_ACTION_PROPOSAL_TYPE) return null;
    const action = LEAD_ACTIONS.find((a) => a === ui.action);
    if (action === 'next_step') {
        // One lead or several — the card is the same either way, so a single `recordId` is folded in.
        const raw = Array.isArray(ui.recordIds) ? ui.recordIds : (ui.recordId ?? ui.leadId) != null ? [ui.recordId ?? ui.leadId] : [];
        const ids = [...new Set(raw.map((v) => Number(String(v ?? '').replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0))];
        if (!ids.length) return null;
        return { action, recordId: 0, recordIds: ids, outcome: null, lossReason: null, valueGbp: null };
    }
    if (action === 'send_all') {
        const ids = Array.isArray(ui.recordIds)
            ? [...new Set(ui.recordIds.map((v) => Number(String(v ?? '').replace(/^#/, ''))).filter((n) => Number.isInteger(n) && n > 0))]
            : [];
        return { action, recordId: 0, recordIds: ids.length ? ids : null, outcome: null, lossReason: null, valueGbp: null };
    }
    const recordId = Number(String(ui.recordId ?? ui.leadId ?? '').replace(/^#/, ''));
    if (!action || !Number.isInteger(recordId) || recordId <= 0) return null;
    if (action === 'edit_details') {
        const fields = leadDetailChangesFrom(ui.fields);
        if (!fields) return null;
        return { action, recordId, outcome: null, lossReason: null, valueGbp: null, fields };
    }
    if (action === 'improve') {
        const instruction = typeof ui.instruction === 'string' && ui.instruction.trim() ? ui.instruction.trim().slice(0, 600) : null;
        return { action, recordId, outcome: null, lossReason: null, valueGbp: null, instruction };
    }
    if (action !== 'set_outcome') return { action, recordId, outcome: null, lossReason: null, valueGbp: null };
    const outcome = isOutcome(ui.outcome) ? ui.outcome : null;
    if (!outcome) return null;
    const lossReason = outcome !== 'won' && isLossReason(ui.lossReason) ? ui.lossReason : null;
    const v = Number(ui.valueGbp);
    const valueGbp = outcome === 'won' && ui.valueGbp !== null && ui.valueGbp !== undefined && ui.valueGbp !== '' && Number.isFinite(v) && v >= 0 ? v : null;
    return { action, recordId, outcome, lossReason, valueGbp };
}

export interface LeadActionCard {
    type: typeof LEAD_ACTION_PROPOSAL_TYPE;
    action: LeadAction;
    recordId: number;
    /** lead-generation's endpoints take the assistant; the chat may be a resumed session without one. */
    assistantId: number;
    title: string;
    /** hot / warm / cold, as scored. */
    rating: string | null;
    approvalStatus: string | null;
    /** send: the email exactly as send_outreach would send it. */
    to?: string | null;
    subject?: string | null;
    body?: string | null;
    signature?: string | null;
    /** 'typed' or 'business_info' (built from the business name + website, #121). */
    signatureSource?: 'typed' | 'business_info' | null;
    /** send: the business name and postal address the legal footer carries. */
    footerName?: string | null;
    footerAddress?: string | null;
    /** send: a scraped or bought address belonging to a named person — the click confirms it. */
    personalInbox?: boolean;
    /** send: the lead is still in Review, so the click approves it first (as the tab's button does). */
    approveFirst?: boolean;
    draftHash?: string | null;
    /** send: what follows if they do not reply. null = could not be read. */
    followUps?: { enabled: boolean; steps: Array<{ stepNumber: number; daysAfterOpener: number; brief: string }> } | null;
    /** move_to_outreach: whether it will arrive with an email to read. */
    hasEmail?: boolean;
    /** set_outcome */
    outcome?: RevenueOutcome | null;
    outcomeLabel?: string | null;
    lossReason?: LossReason | null;
    lossReasonLabel?: string | null;
    valueGbp?: number | null;
    /** set_outcome: what it is marked as now, when it is a correction. */
    currentOutcome?: string | null;
    /** improve: what the user asked to change. */
    instruction?: string | null;
    /** send_all: the emails the one click sends, each exactly as send_outreach will send it. */
    items?: Array<{ recordId: number; title: string; rating: string | null; to: string | null; subject: string; body: string; draftHash: string }>;
    /** send_all: leads in Review that this card will NOT send, and why — each needs its own decision. */
    skipped?: Array<{ recordId: number; title: string; why: string }>;
    /** send_all: emails waiting beyond LEAD_BULK_MAX, left for the next card. */
    more?: number;
    /** edit_details: each field that changes, from → to, worked out from the row by Edit lead's rules. */
    changes?: LeadDetailChange[];
    /** edit_details: what the click sends to lead-generation.ts update_lead_details. */
    fields?: Partial<Record<LeadDetailField, string>> | null;
    /** edit_details: the lead's values the card was built from (leadDetailBasis) — it closes once they change. */
    basis?: string | null;
    /** next_step: what the assistant will do to each lead (src/config/lead-recipient.ts leadAssistantStep). */
    steps?: Array<{ recordId: number; title: string; rating: string | null; step: LeadAssistantStep }>;
    blocked: string | null;
    settled?: boolean;
}

type LeadRow = { id: number; title: string | null; status: string | null; approvalStatus: string | null; data: unknown; boardGroup?: string | null };

async function loadLead(db: Db, organisationId: number, aiAssistantId: number, recordId: number): Promise<LeadRow | null> {
    const [rec] = await db.select({
        id: assistantRecords.id, title: assistantRecords.title, status: assistantRecords.status,
        approvalStatus: assistantRecords.approvalStatus, data: assistantRecords.data, boardGroup: assistantRecords.boardGroup,
    })
        .from(assistantRecords)
        .where(and(
            eq(assistantRecords.id, recordId),
            eq(assistantRecords.organisationId, organisationId),
            eq(assistantRecords.aiAssistantId, aiAssistantId),
            eq(assistantRecords.recordType, 'lead'),
        ))
        .limit(1);
    return rec ?? null;
}

/** Why this action cannot be taken on this lead right now, from the row alone. Null when it can. */
function rowBlock(req: LeadActionRequest, rec: LeadRow): string | null {
    const data = rec.data;
    const sent = leadOutreachState(data) === 'sent';
    const status = rec.approvalStatus ?? '';
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (req.action === 'send') {
        if (status === 'rejected') return 'This lead was turned down, so it can’t be emailed. It’s under Closed on the Leads tab.';
        if (rec.boardGroup === 'replied') return 'They’ve replied, so this email won’t be sent. Their reply is under Replied on the Leads board.';
        if (rec.boardGroup === 'opted_out') return 'They asked not to be contacted, so this email can’t be sent.';
        if (sent) return 'Its outreach email has already gone. When you know how it ended, I can record that.';
        if (status === 'pending_approval' && !isInOutreachReview(data)) return 'This lead is still under New on the Leads tab. Move it to To approve first — I can do that — and its email will be waiting there.';
        if (status !== 'pending_approval' && status !== 'approved') return 'This lead isn’t waiting to be emailed.';
        if (!hasOutreachDraft(data)) return 'No email has been written for this lead yet, so there is nothing to show you. Open it on the Leads tab: Approve & send from its panel writes one first.';
        if (!resolveLeadRecipient(data)) return 'There’s no email address on this lead, so it can’t be emailed. Add one with Edit details in its panel on the Leads tab.';
        const dnc = evaluateDoNotContact(data);
        if (dnc.blocked) return `This lead is flagged do-not-contact: ${dnc.reason || 'flagged during qualification'}. Only Approve & send in its panel on the Leads tab can overrule that, and it asks you why.`;
        return null;
    }
    if (req.action === 'improve') {
        if (sent) return 'Its outreach email has already gone, so there is nothing left to improve.';
        if (status === 'rejected') return 'This lead was turned down, so its email can’t be changed. It’s under Closed on the Leads tab.';
        if (!hasOutreachDraft(data)) return 'No email has been written for this lead yet, so there is nothing to improve.';
        return null;
    }
    // Details can be corrected in any state — the checks are on the values (resolveLeadActionProposal).
    if (req.action === 'edit_details') return null;
    if (req.action === 'move_to_outreach') {
        if (status === 'approved' || status === 'scheduled') return sent ? 'Its outreach email has already gone.' : 'It’s already approved — waiting under To approve on the Leads tab, for you to send it yourself.';
        if (status === 'pending_approval' && isInOutreachReview(data)) return 'It’s already waiting under To approve on the Leads tab.';
        return null;
    }
    if (req.action === 'try_again') {
        // Group, round and erasure from the row; the 90-day gap needs the last email, which
        // resolveLeadActionProposal reads (an epoch date here passes the gap so the rest is judged).
        const b = tryAgainBlock({ group: rec.boardGroup ?? null, round: d.outreachRound, erased: typeof d.erasedAt === 'string' && !!d.erasedAt.trim(), lastOutboundAt: new Date(0) });
        return b ? b.message : null;
    }
    if (req.action === 'reject') {
        if (status === 'rejected') return 'This lead has already been turned down.';
        if (sent) return 'Its outreach email has already gone, so there is nothing to turn down. I can record how it ended instead.';
        return null;
    }
    // set_outcome
    if (req.outcome && OUTCOMES_REQUIRING_LOSS_REASON.includes(req.outcome) && !req.lossReason) {
        return `Say why it was ${req.outcome} and I’ll record it — one of: ${Object.values(LOSS_REASON_LABELS).join('; ')}.`;
    }
    const prior = (d.dealOutcome && typeof d.dealOutcome === 'object') ? (d.dealOutcome as Record<string, unknown>).outcome : null;
    if (prior && prior === req.outcome && !req.lossReason && req.valueGbp === null) return `It’s already marked ${String(prior)}.`;
    return null;
}

/**
 * Check a proposal against the database and return the card the user confirms — built only from
 * rows. Null when the lead is not this assistant's.
 */
export async function resolveLeadActionProposal(
    db: Db, organisationId: number, aiAssistantId: number, req: LeadActionRequest,
): Promise<LeadActionCard | null> {
    try {
        if (req.action === 'next_step') {
            return await resolveNextSteps(db, organisationId, aiAssistantId, req, {
                type: LEAD_ACTION_PROPOSAL_TYPE, action: 'next_step', recordId: 0, assistantId: aiAssistantId,
                title: '', rating: null, approvalStatus: null, blocked: null,
            });
        }
        if (req.action === 'send_all') {
            return await resolveBulkSend(db, organisationId, aiAssistantId, req, {
                type: LEAD_ACTION_PROPOSAL_TYPE, action: 'send_all', recordId: 0, assistantId: aiAssistantId,
                title: '', rating: null, approvalStatus: 'pending_approval', blocked: null,
            });
        }
        const rec = await loadLead(db, organisationId, aiAssistantId, req.recordId);
        if (!rec) return null;
        const title = String(rec.title ?? '').replace(/\s+/g, ' ').trim();
        const card: LeadActionCard = {
            type: LEAD_ACTION_PROPOSAL_TYPE,
            action: req.action,
            recordId: rec.id,
            assistantId: aiAssistantId,
            title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title,
            rating: rec.status ? String(rec.status).toLowerCase() : null,
            approvalStatus: rec.approvalStatus,
            blocked: rowBlock(req, rec),
        };
        const data = (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) ? rec.data as Record<string, unknown> : {};

        if (req.action === 'move_to_outreach') card.hasEmail = hasOutreachDraft(data) && !!resolveLeadRecipient(data);

        if (req.action === 'try_again' && !card.blocked) {
            // The 90-day gap, from the last email actually sent (the click checks it again).
            const [last] = await db.execute<{ at: string | null }>(sql`
                SELECT max(m.occurred_at)::text AS at FROM lead_messages m JOIN lead_threads t ON t.id = m.lead_thread_id
                 WHERE t.assistant_record_id = ${rec.id} AND t.organisation_id = ${organisationId} AND m.direction = 'outbound'`);
            const lastAt = last?.at ? new Date(`${last.at.replace(' ', 'T')}Z`) : null;
            const b = tryAgainBlock({ group: rec.boardGroup ?? null, round: data.outreachRound, erased: false, lastOutboundAt: lastAt });
            if (b) card.blocked = b.message;
        }

        if (req.action === 'edit_details') {
            // Worked out from the ROW, by the same rules the click will apply, so the card shows
            // exactly what changes — never the model's account of it.
            card.fields = req.fields ?? null;
            card.basis = leadDetailBasis({ title: rec.title, status: rec.status, data }, req.fields ?? {});
            if (typeof data.erasedAt === 'string' && data.erasedAt.trim()) {
                card.blocked = 'This lead was erased at the request of the person it named, so its details can’t be added back.';
            } else {
                const r = applyLeadDetailEdit({ title: rec.title, status: rec.status, data }, req.fields ?? {});
                if (!r.ok) card.blocked = r.error;
                else {
                    card.changes = r.changes;
                    if (!r.changes.length) card.blocked = 'The lead already says that — nothing to change.';
                }
            }
        }

        if (req.action === 'set_outcome') {
            card.outcome = req.outcome;
            card.outcomeLabel = req.outcome ? OUTCOME_LABELS[req.outcome] : null;
            card.lossReason = req.lossReason;
            card.lossReasonLabel = req.lossReason ? LOSS_REASON_LABELS[req.lossReason] : null;
            card.valueGbp = req.valueGbp;
            const prior = (data.dealOutcome && typeof data.dealOutcome === 'object') ? (data.dealOutcome as Record<string, unknown>).outcome : null;
            card.currentOutcome = typeof prior === 'string' ? prior : null;
        }

        if (req.action === 'improve') {
            // The email as it stands, so the user knows what is being rewritten. Nothing is sent.
            const draft = sendableDraft(data, rec.title);
            if (draft) { card.to = draft.to; card.subject = draft.subject; card.body = draft.body; }
            card.instruction = req.instruction ?? null;
        }

        if (req.action === 'send') {
            // The email is shown even when the send is blocked — it is what the user asked about.
            const draft = sendableDraft(data, rec.title);
            if (draft) {
                card.to = draft.to;
                card.subject = draft.subject;
                card.body = draft.body;
                card.draftHash = outreachDraftFingerprint(draft.to, draft.subject, draft.body);
            }
            card.personalInbox = needsPersonalInboxConfirmation(data.emailKind, data.emailSource, resolveLeadRecipient(data), data.emailMarkedShared);
            card.approveFirst = rec.approvalStatus === 'pending_approval';
            if (!card.blocked) await addSendContext(db, organisationId, aiAssistantId, card);
        }
        return card;
    } catch (err) {
        console.error('[chat-lead-action] could not resolve the proposal (non-fatal)', err);
        return null;
    }
}

/**
 * What every send card shows beneath the email — the signature, the footer's name and address, the
 * follow-ups — and the two WORKSPACE gates (an inbox to send from, a postal address), which fail the
 * same way on every lead and so belong to the card, not to any one email on it.
 */
async function addSendContext(db: Db, organisationId: number, aiAssistantId: number, card: LeadActionCard): Promise<void> {
    const [assistant] = await db.select({ onboardingContext: aiAssistants.onboardingContext })
        .from(aiAssistants)
        .where(and(eq(aiAssistants.id, aiAssistantId), eq(aiAssistants.organisationId, organisationId)))
        .limit(1);
    const ctx = (assistant?.onboardingContext && typeof assistant.onboardingContext === 'object')
        ? assistant.onboardingContext as Record<string, unknown> : {};
    const provider = typeof ctx.outreachEmailProvider === 'string' ? ctx.outreachEmailProvider : '';
    if (provider !== 'google' && provider !== 'microsoft') {
        card.blocked = 'No inbox is set up to send from. Open the lead on the Leads tab: Approve & send offers to connect Gmail or Outlook, or copy the draft from its panel and send it yourself.';
    }
    const [org] = await db.select({ name: organisations.name, postalAddress: organisations.outreachPostalAddress, websiteUrl: organisations.websiteUrl })
        .from(organisations)
        .where(eq(organisations.id, organisationId))
        .limit(1);
    // Typed, else the business's name + website from Business Information (#121) — what the send adds.
    const sig = outreachSignatureFor(ctx, { name: org?.name, websiteUrl: org?.websiteUrl });
    card.signature = sig?.text ?? null;
    card.signatureSource = sig?.source ?? null;
    card.footerName = org?.name ?? null;
    card.footerAddress = org?.postalAddress ?? null;
    if (!card.blocked && !isUsablePostalAddress(org?.postalAddress)) {
        card.blocked = 'Add your business postal address in Business Information first — anti-spam law requires one in every outreach email.';
    }
    card.followUps = await previewFollowUps(db, aiAssistantId);
}

/** Why one Review-column lead is not on an "approve all" card, or null when it can go. */
function bulkSkipReason(rec: LeadRow): string | null {
    const block = rowBlock({ action: 'send', recordId: rec.id, outcome: null, lossReason: null, valueGbp: null }, rec);
    if (block) return block;
    const d = (rec.data && typeof rec.data === 'object' ? rec.data : {}) as Record<string, unknown>;
    // A named person's inbox needs its own yes — the one-lead card asks for it. A bulk click never gives it.
    if (needsPersonalInboxConfirmation(d.emailKind, d.emailSource, resolveLeadRecipient(d), d.emailMarkedShared)) return 'The address looks like one person’s work address, so it needs its own OK — ask me to send this one on its own.';
    return null;
}

/**
 * "Approve all": every email waiting in the Outreach tab's Review column (or the ones the user named),
 * each shown exactly as it will go, with the leads that cannot go this way listed and why.
 */
async function resolveBulkSend(
    db: Db, organisationId: number, aiAssistantId: number, req: LeadActionRequest, card: LeadActionCard,
): Promise<LeadActionCard> {
    const rows: LeadRow[] = await db.select({
        id: assistantRecords.id, title: assistantRecords.title, status: assistantRecords.status,
        approvalStatus: assistantRecords.approvalStatus, data: assistantRecords.data, boardGroup: assistantRecords.boardGroup,
    })
        .from(assistantRecords)
        .where(and(
            eq(assistantRecords.organisationId, organisationId),
            eq(assistantRecords.aiAssistantId, aiAssistantId),
            eq(assistantRecords.recordType, 'lead'),
            eq(assistantRecords.approvalStatus, 'pending_approval'),
        ))
        .orderBy(desc(assistantRecords.updatedAt))
        .limit(500);
    const wanted = req.recordIds ? new Set(req.recordIds) : null;
    // The Review column, by the predicate the column itself uses — or exactly the leads named.
    const pool = rows.filter((r) => (wanted ? wanted.has(r.id) : isInOutreachReview(r.data)));

    const items: NonNullable<LeadActionCard['items']> = [];
    const skipped: NonNullable<LeadActionCard['skipped']> = [];
    let more = 0;
    for (const rec of pool) {
        const title = String(rec.title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
        // A second approach whose lead has since answered the first email (send_outreach refuses it too).
        const why = rec.boardGroup === 'replied' ? 'They’ve replied, so it won’t be sent.'
            : rec.boardGroup === 'opted_out' ? 'They asked not to be contacted.'
            : bulkSkipReason(rec);
        const draft = why ? null : sendableDraft(rec.data, rec.title);
        if (why || !draft) { skipped.push({ recordId: rec.id, title, why: why || 'No email has been written for it yet.' }); continue; }
        if (items.length >= LEAD_BULK_MAX) { more++; continue; }
        items.push({
            recordId: rec.id, title, rating: rec.status ? String(rec.status).toLowerCase() : null,
            to: draft.to, subject: draft.subject, body: draft.body,
            draftHash: outreachDraftFingerprint(draft.to, draft.subject, draft.body),
        });
    }
    card.items = items;
    card.skipped = skipped.slice(0, LEAD_BULK_MAX);
    card.more = more;
    card.approveFirst = true;
    if (!items.length) {
        card.blocked = pool.length
            ? 'None of these emails can be sent from here — the reasons are listed. Each can be dealt with from its panel on the Leads tab.'
            : 'There are no emails waiting in To approve on the Leads tab.';
        return card;
    }
    await addSendContext(db, organisationId, aiAssistantId, card);
    return card;
}

/**
 * "Do the next step" (owner, 2026-11-03): for each lead named, the step the assistant can carry out
 * itself — research it, or move it to Outreach — by the one rule the lead panel and the All leads
 * table's bulk bar read. Leads whose next step is the user's are listed with why. Research is capped
 * at LEAD_NEXT_STEP_BULK_MAX per card because each one spends real searches; the rest are counted.
 */
async function resolveNextSteps(
    db: Db, organisationId: number, aiAssistantId: number, req: LeadActionRequest, card: LeadActionCard,
): Promise<LeadActionCard | null> {
    const ids = (req.recordIds ?? []).slice(0, 100);
    if (!ids.length) return null;
    const rows: LeadRow[] = await db.select({
        id: assistantRecords.id, title: assistantRecords.title, status: assistantRecords.status,
        approvalStatus: assistantRecords.approvalStatus, data: assistantRecords.data,
    })
        .from(assistantRecords)
        .where(and(
            eq(assistantRecords.organisationId, organisationId),
            eq(assistantRecords.aiAssistantId, aiAssistantId),
            eq(assistantRecords.recordType, 'lead'),
            inArray(assistantRecords.id, ids),
        ));
    if (!rows.length) return null;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const steps: NonNullable<LeadActionCard['steps']> = [];
    const skipped: NonNullable<LeadActionCard['skipped']> = [];
    let researching = 0;
    let more = 0;
    for (const id of ids) {
        const rec = byId.get(id);
        if (!rec) continue;
        const title = String(rec.title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
        const { step, whyNot } = leadAssistantStep(rec.approvalStatus, rec.data);
        if (!step) { skipped.push({ recordId: rec.id, title, why: whyNot || 'Nothing for me to do on it.' }); continue; }
        if (step === 'research' && researching >= LEAD_NEXT_STEP_BULK_MAX) { more++; continue; }
        if (step === 'research') researching++;
        steps.push({ recordId: rec.id, title, rating: rec.status ? String(rec.status).toLowerCase() : null, step });
    }
    card.steps = steps;
    card.skipped = skipped.slice(0, 50);
    card.more = more;
    if (steps.length === 1) { card.recordId = steps[0].recordId; card.title = steps[0].title; card.rating = steps[0].rating; }
    if (!steps.length) {
        card.blocked = skipped.length === 1
            ? `There’s nothing I can do on this one myself — ${skipped[0].why.charAt(0).toLowerCase()}${skipped[0].why.slice(1)}`
            : 'There’s nothing I can do on these myself — each next step is yours. The reasons are listed.';
    }
    return card;
}

/**
 * Re-check every stored lead_action_proposal in a transcript, so a card acted on — here, on the
 * page, or by the draft being edited since — says so instead of offering a button the endpoint would
 * refuse. Mutates nothing it is given.
 */
export async function refreshLeadActionCards<M extends { uiElement: unknown }>(
    db: Db, organisationId: number, aiAssistantId: number, messages: M[],
): Promise<M[]> {
    return Promise.all(messages.map(async (m) => {
        const ui = m.uiElement as Record<string, unknown> | null;
        if (!ui || ui.type !== LEAD_ACTION_PROPOSAL_TYPE || ui.settled) return m;
        const req = leadActionFromUiElement(ui);
        if (!req) return m;
        if (req.action === 'next_step') {
            // Settled once no lead on it still has the step the card promised — done, here or on the page.
            const steps = Array.isArray(ui.steps) ? ui.steps as Array<{ recordId: number; step: string }> : [];
            try {
                let still = 0;
                for (const it of steps) {
                    const rec = await loadLead(db, organisationId, aiAssistantId, Number(it.recordId));
                    if (rec && leadAssistantStep(rec.approvalStatus, rec.data).step === it.step) still++;
                }
                if (steps.length && !still) {
                    return { ...m, uiElement: { ...ui, settled: true, blocked: ui.blocked || 'Already done — none of these leads is still waiting on that step.' } };
                }
            } catch (err) {
                console.error('[chat-lead-action] could not refresh a stored next-step card (non-fatal)', err);
            }
            return m;
        }
        if (req.action === 'send_all') {
            // Settled once none of its emails could still go: each was sent, turned down or edited.
            const items = Array.isArray(ui.items) ? ui.items as Array<{ recordId: number; draftHash: string }> : [];
            try {
                const still: typeof items = [];
                for (const it of items) {
                    const rec = await loadLead(db, organisationId, aiAssistantId, Number(it.recordId));
                    if (!rec || bulkSkipReason(rec)) continue;
                    const draft = sendableDraft(rec.data, rec.title);
                    if (draft && outreachDraftFingerprint(draft.to, draft.subject, draft.body) === it.draftHash) still.push(it);
                }
                if (items.length && !still.length) {
                    return { ...m, uiElement: { ...ui, settled: true, blocked: ui.blocked || 'Already dealt with — none of these emails is still waiting to be sent as shown.' } };
                }
            } catch (err) {
                console.error('[chat-lead-action] could not refresh a stored bulk card (non-fatal)', err);
            }
            return m;
        }
        try {
            const rec = await loadLead(db, organisationId, aiAssistantId, req.recordId);
            if (!rec) return { ...m, uiElement: { ...ui, settled: true, blocked: 'This lead no longer exists.' } };
            if (req.action === 'edit_details') {
                // An edit card is NEVER re-offered against a lead that has changed since it was made — like
                // a send card whose draft was edited (draftHash). In order:
                //   erased → closed with that reason;
                //   the lead now says what the card would change → "Already done" (or, for a card that
                //     never had a button, it keeps "already says that");
                //   the lead's values differ from the card's basis → closed: "changed since — ask again";
                //   otherwise the card stays exactly as it was built.
                // (Reviews on #1004: re-offering a used card could put an old value back over a later edit.)
                const d = (rec.data && typeof rec.data === 'object' ? rec.data : {}) as Record<string, unknown>;
                if (typeof d.erasedAt === 'string' && d.erasedAt.trim()) {
                    return { ...m, uiElement: { ...ui, settled: true, blocked: 'This lead was erased at the request of the person it named, so its details can’t be added back.' } };
                }
                const r = applyLeadDetailEdit({ title: rec.title, status: rec.status, data: rec.data }, req.fields ?? {});
                if (r.ok && !r.changes.length) {
                    return ui.blocked ? m : { ...m, uiElement: { ...ui, settled: true, blocked: 'Already done — the lead says this now.' } };
                }
                const basis = leadDetailBasis({ title: rec.title, status: rec.status, data: rec.data }, req.fields ?? {});
                if (typeof ui.basis === 'string' && ui.basis !== basis) {
                    return { ...m, uiElement: { ...ui, settled: true, blocked: 'This lead has changed since this card was made. Ask me again to see it as it is now.' } };
                }
                return m;
            }
            const block = rowBlock(req, rec);
            // A card that was blocked from the start was never acted on — it keeps its own reason.
            if (block) {
                const why = ui.blocked ? block : `Already dealt with — ${block.charAt(0).toLowerCase()}${block.slice(1)}`;
                return { ...m, uiElement: { ...ui, approvalStatus: rec.approvalStatus, settled: true, blocked: why } };
            }
            if (req.action === 'send' && typeof ui.draftHash === 'string') {
                const draft = sendableDraft(rec.data, rec.title);
                const now = draft ? outreachDraftFingerprint(draft.to, draft.subject, draft.body) : null;
                if (now !== ui.draftHash) {
                    return { ...m, uiElement: { ...ui, settled: true, blocked: 'The email has been edited since this card was made. Ask again to see the new version.' } };
                }
            }
            return { ...m, uiElement: { ...ui, approvalStatus: rec.approvalStatus } };
        } catch (err) {
            console.error('[chat-lead-action] could not refresh a stored card (non-fatal)', err);
            return m;
        }
    }));
}
