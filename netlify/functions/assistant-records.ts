// netlify/functions/assistant-records.ts
// Internal Data Hub API (Golden Rule 2) — CRUD for assistant_records, the tenant
// work products behind the Data Hub tab on assistant-detail.html.
//
//  GET    ?assistantId=<id>&recordType=<type>[&approvalStatus=<s>[,<s>…]][&deliverable=1]
//                                            [&retention=live|deleted|all][&format=csv]
//         → { records: [...] } or a CSV download. `deliverable=1` keeps only records that have
//           both a resolvable recipient and a drafted body — see the block comment on the filter.
//           `approvalStatus` takes a comma-separated list; the lead Approved column asks for
//           `approved,scheduled` because a sent lead sits in the second state — see that filter.
//           `retention` selects across the 30-day sweep (src/config/lead-retention.ts): 'live'
//           is the DEFAULT and hides leads the sweep has moved to Deleted, 'deleted' is the
//           Deleted section itself, 'all' is both — see the block comment on that filter.
//  GET    ?assistantId=<id>&recordId=<id>
//         → { record } — ONE record with its full `data`. The Calendar tab's chip detail modal
//           reads this: the `scheduled=1` feed below deliberately ships no `data` (a month of
//           scoring cards and outreach drafts, to render a one-line chip), so the modal fetches
//           the row it is actually opening.
//  POST   { assistantId, recordType, records: [{ title, status?, data }, ...], source? }
//         → bulk insert (CSV import) or single insert; upserts on (assistant, type, title)
//  PATCH  { id, status?, data? }                            → update one record's lifecycle/state
//  PATCH  { id, scheduledFor }                              → move a scheduled record's due date
//         WITHOUT touching the approval gate — the Calendar tab's drag-to-reschedule. See the
//         branch for why this is not the same call as `approvalStatus: 'scheduled'`.
//  PATCH  { ids: [...], approvalStatus: 'rejected', reason? } → reject up to MAX_BULK of them;
//         REJECTION ONLY — see the bulk branch for why nothing else may be set in bulk
//  DELETE { id, reason? } | { ids: [...], reason? }         → remove one record, or up to
//         MAX_BULK of them; `reason` banks the targeting evidence (leads only)
//         ⚠️ A LEAD IS NOT DROPPED. It is marked rejected and stamped into the retained Deleted
//         section (src/config/lead-retention.ts); every other record type really is deleted. See
//         the block comment in the DELETE branch for why.
//
// `data` is the uiElement wire shape (disruptive-ui-registry.js) so the hub tab and the
// chat transcript render records identically. Auth: aura_session + requireTenant; every
// query is tenant-scoped and the assistant is ownership-checked (IDOR guard).

import { Handler } from '@netlify/functions';
import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { actionItems, activeScenarios, aiAssistants, assistantRecords, contentRules, discoveredLeads, integrationScenarios } from '../../db/schema';
import { FEEDBACK_RECORD_TYPES } from '../../src/utils/assistant-rules-prompt';
import { keepServerOwnedMeetingKeys } from '../../src/utils/meeting-handoff-once';
import { NO_MAILBOX_MESSAGE, connectedMailbox } from '../../src/utils/mailbox-connected';
import { requireTenant } from '../../src/utils/tenant';
import { enqueueScenarioTrigger, type TriggerSubject } from '../../src/utils/scenario-engine';
import { approvedRecently, isMeetingSendTarget, loadMeetingSendTargets, MEETING_TASK_TARGETS, meetingSendLabel, meetingSendState, meetingTaskCount, type ActionItemSyncSummary } from '../../src/utils/meeting-send-to';
import { recordEvent } from '../../src/utils/revenue-ledger';
import { getBlueprintVersion } from '../../src/utils/blueprint-version';
import { getIcpSnapshot } from '../../src/utils/icp-snapshot';
import { enqueueLeadHandoff } from '../../src/utils/lead-handoff';
import { recordLeadRejection } from '../../src/utils/lead-reject-feedback';
import {
    DOMAIN_EXCLUSION_REASONS, LEAD_REJECT_REASONS, isLeadRejectReason,
} from '../../src/config/lead-reject-reasons';
import { LEAD_RECIPIENT_SQL_PATHS, LEAD_DRAFT_BODY_SQL_PATH, LEAD_OUTREACH_STAGE_SQL_PATH } from '../../src/config/lead-recipient';
import {
    RETENTION_DELETED_SQL_PATH, RETENTION_FIELD, RETENTION_REASON_USER_DELETE,
} from '../../src/config/lead-retention';
import { crmDescription, crmHeaders, crmRow, isCrmTarget, splitName, websiteUrl } from '../../src/config/crm-export';
import { withLambda } from '@netlify/aws-lambda-compat';
import { actionItemRowsFromMeeting, summariseActionItemSync } from '../../src/utils/meeting-action-items';
import { addMeetingTasks } from '../../src/utils/client-work';
import { DATED_RECORD_TYPES, recordCalendarDate } from '../../src/utils/record-calendar-dates';

const RECORD_TYPES = new Set(['lead', 'enrichment', 'meeting', 'invoice', 'ticket']);
/**
 * Types this endpoint may READ — RECORD_TYPES plus the Campaign Assistant's two mirrors.
 *
 * ⚠️ Without these the Campaign Assistant's Orders and Decisions tabs 400'd on every load from the
 * day the role launched (2026-08-06) until 2026-10-08: the tabs rendered empty, and nothing
 * surfaced the error. They are READ-only on purpose: `campaign_order` and `campaign_decision` rows
 * are mirrors written by campaigns.ts (campaign-mirror.ts), and a CSV import or a generic PATCH
 * would create or settle a mirror with no real order or decision behind it — approving one here
 * would show a settled card while no assistant was ever briefed. Decisions are settled through
 * campaigns.ts `decide` (assistants.js routes them there).
 */
const MIRROR_RECORD_TYPES = new Set(['campaign_order', 'campaign_decision']);
/**
 * The Email Assistant's Review tab (docs/email-assistant-plan.md §5.3). READ-only and empty in Phase 1;
 * Phase 2 writes drafted replies and clean-up batches here through its own action, never a CSV import.
 */
const EMAIL_ACTION_RECORD_TYPES = new Set(['email_action']);
const READ_RECORD_TYPES = new Set([...RECORD_TYPES, ...MIRROR_RECORD_TYPES, ...EMAIL_ACTION_RECORD_TYPES]);
const SOURCES = new Set(['chat', 'csv_import', 'integration']);
// Bulk-import ceiling per request — a CSV bigger than this should be split client-side.
const MAX_BULK_RECORDS = 500;
// Serialised size cap per record's data payload (client-supplied, treat as untrusted).
const MAX_DATA_CHARS = 20_000;
// Bulk-write ceiling per request, shared by DELETE and by bulk REJECT. Lower than the import
// ceiling on purpose: each id costs a lookup, a ledger write and an update — five round trips at
// 500 ids would sit close to the function timeout, and a bulk write that times out half-done is the
// worst thing this endpoint can do. The client chunks; going over is a 400, never a silent
// truncation.
//
// ⚠️ ONE cap for both, deliberately. Two different limits on two ways of clearing the same
// selection would be arbitrary to the user who just ticked 120 rows.
const MAX_BULK = 100;

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** RFC 4180-style escaping: quote when the value contains a comma, quote, or newline. */
function csvCell(value: unknown): string {
    const s = value === null || value === undefined ? '' : String(value);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type Db = ReturnType<typeof getDb>;

// Approval states that count as "live" — a record already in one of these has already
// fired its handoff, so re-approving/editing it must not fire again.
const LIVE_APPROVAL = new Set(['approved', 'scheduled']);

// Meeting Note Taker Phase 3 — materialise the normalized action_items ledger from a meeting's
// data.tasks when it first goes live, so the create_tasks recipes have per-task rows to sync
// into Jira/Asana. Idempotent (upsert on meeting_record_id + description) and best-effort: a
// failure here never fails the approval. The sync-state columns are deliberately NOT reset on
// re-approval, so an already-synced task is never re-created. Design:
// docs/meeting-note-taker-phase3-plan.md.
async function materialiseActionItems(
    db: Db,
    orgId: number,
    record: { id: number; recordType: string; aiAssistantId: number; data: unknown },
): Promise<void> {
    if (record.recordType !== 'meeting') return;
    try {
        const rows = actionItemRowsFromMeeting(orgId, record);
        // The workspace's own task list on the Clients page (off unless switched on; never throws).
        await addMeetingTasks(db, orgId, record.id, rows);
        for (const row of rows) {
            await db.insert(actionItems).values(row).onConflictDoUpdate({
                target: [actionItems.meetingRecordId, actionItems.description],
                // Re-approving refreshes owner/date and revives a task the user previously left
                // unsynced ('skipped') back to 'pending'; already 'synced'/'failed' rows keep
                // their state (failed auto-retries through the scenario-job queue).
                set: {
                    assignee: row.assignee,
                    dueDate: row.dueDate,
                    syncStatus: sql`CASE WHEN ${actionItems.syncStatus} = 'skipped' THEN 'pending' ELSE ${actionItems.syncStatus} END`,
                    updatedAt: new Date(),
                },
            });
        }
    } catch (err) {
        console.error('[assistant-records] materialiseActionItems failed (non-fatal):', err);
    }
}

// Meeting Note Taker Phase 3 (step 5) — attach the per-task sync ledger to meeting records so the
// Inbox card can surface "5 of 8 synced" + per-task ✓/⚠ pills. The action_items ledger only exists
// once a meeting has been approved+materialised, so review-column meetings carry no syncState (they
// haven't fired create_tasks yet). Best-effort: if the table isn't applied yet the meetings just
// render without sync state. Design: docs/meeting-note-taker-phase3-plan.md.
async function attachActionItemSync<T extends { id: number; recordType: string }>(
    db: Db,
    orgId: number,
    records: T[],
): Promise<(T & { actionItemSync?: unknown })[]> {
    const meetingIds = records.filter((r) => r.recordType === 'meeting').map((r) => r.id);
    if (meetingIds.length === 0) return records;
    try {
        const items = await db.select({
            meetingRecordId: actionItems.meetingRecordId,
            description: actionItems.description,
            assignee: actionItems.assignee,
            dueDate: actionItems.dueDate,
            syncStatus: actionItems.syncStatus,
            provider: actionItems.provider,
            externalUrl: actionItems.externalUrl,
            errorMessage: actionItems.errorMessage,
            syncedAt: actionItems.syncedAt,
        }).from(actionItems)
            .where(and(eq(actionItems.organisationId, orgId), inArray(actionItems.meetingRecordId, meetingIds)))
            .orderBy(actionItems.id);
        const byMeeting = new Map<number, typeof items>();
        for (const it of items) {
            const arr = byMeeting.get(it.meetingRecordId);
            if (arr) arr.push(it); else byMeeting.set(it.meetingRecordId, [it]);
        }
        return records.map((r) => {
            const its = byMeeting.get(r.id);
            if (!its || its.length === 0) return r;
            return { ...r, actionItemSync: summariseActionItemSync(its) };
        });
    } catch {
        // Ledger table not applied yet — degrade to no sync state rather than 500 the whole hub.
        return records;
    }
}

/** Shown when "Send the follow-up now" is pressed with the follow-up email switched off. */
const FOLLOWUP_OFF_MESSAGE = 'The follow-up email is switched off for this assistant. Switch it on in Connections, then send it.';

// Integration Scenario Library — fire the outbound "Handoff" push (Scenario Type A) when a
// Review Queue record first goes live. lead → QUALIFIED, meeting → MEETING_BOOKED; the
// scenario engine enqueues a job that maps these fields into the tenant's active recipes.
// Best-effort: enqueueScenarioTrigger already swallows its own errors so approval never fails.
async function enqueueHandoffOnApproval(
    db: Db,
    orgId: number,
    record: { id: number; recordType: string; aiAssistantId: number; title: string | null; status: string | null; data: unknown },
    onlyActions?: string[],
    exceptActions?: string[],
): Promise<void> {
    const triggerStatus = record.recordType === 'lead' ? 'QUALIFIED'
        : record.recordType === 'meeting' ? 'MEETING_BOOKED'
        : null;
    if (!triggerStatus) return; // enrichment/invoice/ticket don't map to a handoff trigger

    const data = (record.data && typeof record.data === 'object') ? record.data as Record<string, unknown> : {};
    let fields: Record<string, unknown>;

    if (record.recordType === 'meeting') {
        // Meeting handoff — its own field set (summary, time, link, action items). Consumed by
        // CRM record-update recipes (mapped to properties), Slack/Notion summary recipes, or the
        // email_meeting_followup recipe (attendees + the reviewed draft email).
        const summary = data.summary ?? data.meetingSummary ?? data.notes;
        // Assistant display name — carried in the hand-off fields (webhooks and CRM recipes can map it).
        let assistantName: string | undefined;
        try {
            const [a] = await db.select({ name: aiAssistants.name }).from(aiAssistants)
                .where(and(eq(aiAssistants.id, record.aiAssistantId), eq(aiAssistants.organisationId, orgId)))
                .limit(1);
            assistantName = a?.name;
        } catch { /* name is best-effort */ }
        fields = {
            company: data.company ?? record.title ?? undefined,
            contactName: data.contactName ?? data.attendee ?? data.with,
            contactEmail: data.contactEmail ?? data.email ?? data.attendeeEmail,
            meetingTitle: record.title ?? undefined,
            meetingSummary: summary,
            aiSummary: summary, // alias so CRM recipes can map the same text to a notes field
            decisionsMade: data.decisionsMade ?? data.decisions,
            identifiedRisks: data.identifiedRisks ?? data.risks,
            meetingTime: data.meetingTime ?? data.startTime ?? data.scheduledFor ?? data.when ?? data.date,
            meetingLink: data.meetingLink ?? data.link ?? data.joinUrl ?? data.location,
            tasks: data.tasks ?? data.actionItems,
            attendees: data.attendees, // [{name,email}] — emails filled in on the inbox card
            followupEmail: data.followupEmail, // { subject, body } — the reviewed draft
            assistantName,
            attribution: 'Be More Swan',
        };
    } else {
        // Lead handoff — delegated to src/utils/lead-handoff.ts, which the Signal Inbox's BATCH
        // approve also calls. Two approval surfaces, one field mapping: keep it that way.
        await enqueueLeadHandoff(db, orgId, record);
        return;
    }

    const subject: TriggerSubject = {
        recordType: record.recordType, recordId: record.id, newStatus: triggerStatus, fields,
        ...(onlyActions?.length ? { onlyActions } : {}),
        ...(exceptActions?.length ? { exceptActions } : {}),
    };
    await enqueueScenarioTrigger(db, {
        organisationId: orgId,
        assistantId: record.aiAssistantId,
        triggerEvent: 'lead.status_changed',
        subject,
    });
}

export default withLambda(async (event) => {
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId } = ctx;

    /** IDOR guard — the assistant must belong to the caller's org. */
    async function ownsAssistant(assistantId: number): Promise<boolean> {
        if (!Number.isInteger(assistantId)) return false;
        const [row] = await db
            .select({ id: aiAssistants.id })
            .from(aiAssistants)
            .where(and(eq(aiAssistants.id, assistantId), eq(aiAssistants.organisationId, orgId)))
            .limit(1);
        return !!row;
    }

    try {
        if (event.httpMethod === 'GET') {
            const assistantId = Number(event.queryStringParameters?.assistantId);

            // The four Overview cards for a records assistant (registry metricsSource 'records'): counts
            // its records really hold, all time. The cards these replace ("Cash Recovered", "Time Saved",
            // "Avg Resolution Time", "Data Accuracy") read the SOCIAL stats endpoint and said "nothing
            // published" for ever — and nothing in the platform measures any of them. `actionItems` is
            // the Note Taker's extra: the action items its meeting write-ups carry.
            if (event.queryStringParameters?.metrics) {
                if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });
                const [m] = await db.select({
                    made: sql<number>`count(*)::int`,
                    approved: sql<number>`count(*) FILTER (WHERE ${assistantRecords.approvalStatus} IN ('approved', 'scheduled'))::int`,
                    awaiting: sql<number>`count(*) FILTER (WHERE ${assistantRecords.approvalStatus} = 'pending_approval')::int`,
                    turnedDown: sql<number>`count(*) FILTER (WHERE ${assistantRecords.approvalStatus} = 'rejected')::int`,
                    actionItems: sql<number>`coalesce(sum(CASE WHEN jsonb_typeof(${assistantRecords.data} -> 'tasks') = 'array' THEN jsonb_array_length(${assistantRecords.data} -> 'tasks') ELSE 0 END), 0)::int`,
                }).from(assistantRecords).where(and(
                    eq(assistantRecords.organisationId, orgId), eq(assistantRecords.aiAssistantId, assistantId),
                ));
                return json(200, {
                    hasData: Number(m?.made ?? 0) > 0,
                    metrics: {
                        made: Number(m?.made ?? 0), approved: Number(m?.approved ?? 0),
                        awaiting: Number(m?.awaiting ?? 0), turnedDown: Number(m?.turnedDown ?? 0),
                        actionItems: Number(m?.actionItems ?? 0),
                    },
                });
            }

            // Dated-records feed for the assistant Calendar tab (record-calendar-dates.ts): invoices on
            // their due date, meetings on their own date. The AR Clerk's and Note Taker's calendars
            // showed only completed runs before this — never an invoice, never a meeting. Rejected
            // records are left off (the user turned them down); `data` is read server-side and never
            // shipped, like the scheduled feed below.
            if (event.queryStringParameters?.dated) {
                if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });
                const from = event.queryStringParameters?.from ? new Date(event.queryStringParameters.from) : null;
                const to = event.queryStringParameters?.to ? new Date(event.queryStringParameters.to) : null;
                const rows = await db.select({
                    id: assistantRecords.id, recordType: assistantRecords.recordType, title: assistantRecords.title,
                    status: assistantRecords.status, data: assistantRecords.data, createdAt: assistantRecords.createdAt,
                }).from(assistantRecords).where(and(
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistantId),
                    inArray(assistantRecords.recordType, [...DATED_RECORD_TYPES]),
                    sql`${assistantRecords.approvalStatus} IS DISTINCT FROM 'rejected'`,
                )).orderBy(desc(assistantRecords.createdAt)).limit(1000);
                const items = [];
                for (const rec of rows) {
                    const d = recordCalendarDate(rec.recordType, rec.data, rec.createdAt);
                    if (!d) continue;
                    if (from && !isNaN(from.getTime()) && d.at < from) continue;
                    if (to && !isNaN(to.getTime()) && d.at > to) continue;
                    items.push({ id: rec.id, recordType: rec.recordType, title: rec.title, status: rec.status, at: d.at.toISOString(), kind: d.kind, derived: d.derived });
                }
                return json(200, { items });
            }

            // Scheduled-work feed for the assistant Calendar tab: every scheduled record for this
            // assistant (across record types), optionally within a from/to window. No recordType.
            if (event.queryStringParameters?.scheduled) {
                if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });
                const fromParam = event.queryStringParameters?.from;
                const toParam = event.queryStringParameters?.to;
                const from = fromParam ? new Date(fromParam) : null;
                const to = toParam ? new Date(toParam) : null;
                const scheduled = await db
                    .select({
                        id: assistantRecords.id,
                        recordType: assistantRecords.recordType,
                        title: assistantRecords.title,
                        status: assistantRecords.status,
                        scheduledFor: assistantRecords.scheduledFor,
                    })
                    .from(assistantRecords)
                    .where(and(
                        eq(assistantRecords.organisationId, orgId),
                        eq(assistantRecords.aiAssistantId, assistantId),
                        eq(assistantRecords.approvalStatus, 'scheduled'),
                        ...(from && !isNaN(from.getTime()) ? [gte(assistantRecords.scheduledFor, from)] : []),
                        ...(to && !isNaN(to.getTime()) ? [lte(assistantRecords.scheduledFor, to)] : []),
                    ))
                    .orderBy(desc(assistantRecords.scheduledFor));
                return json(200, { records: scheduled });
            }

            // ── One record, in full ──────────────────────────────────────────────────────────
            // The Calendar tab draws a chip from the `scheduled=1` feed above, which carries five
            // columns and no `data` on purpose. Opening that chip needs the whole row — the scoring
            // card, the contact, the outreach draft — and needs it for exactly ONE record, so this
            // is a per-id read rather than a fatter list. No recordType: the caller has an id from
            // a feed that spans every type, and demanding the type back would be asking it to
            // repeat something the server already knows.
            const recordIdParam = event.queryStringParameters?.recordId;
            if (recordIdParam !== undefined) {
                const recordId = Number(recordIdParam);
                if (!Number.isInteger(recordId)) return json(400, { error: 'recordId must be an integer.' });
                if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });
                const [one] = await db
                    .select({
                        id: assistantRecords.id,
                        recordType: assistantRecords.recordType,
                        title: assistantRecords.title,
                        status: assistantRecords.status,
                        approvalStatus: assistantRecords.approvalStatus,
                        scheduledFor: assistantRecords.scheduledFor,
                        source: assistantRecords.source,
                        data: assistantRecords.data,
                        createdAt: assistantRecords.createdAt,
                        updatedAt: assistantRecords.updatedAt,
                    })
                    .from(assistantRecords)
                    // Scoped by assistant as well as org: the id came from one assistant's calendar,
                    // and an org-only check would let a chip id from a sibling assistant resolve.
                    .where(and(
                        eq(assistantRecords.id, recordId),
                        eq(assistantRecords.organisationId, orgId),
                        eq(assistantRecords.aiAssistantId, assistantId),
                    ))
                    .limit(1);
                if (!one) return json(404, { error: 'Record not found.' });
                return json(200, { record: one });
            }

            const recordType = String(event.queryStringParameters?.recordType || '');
            if (!READ_RECORD_TYPES.has(recordType)) return json(400, { error: `recordType must be one of ${[...READ_RECORD_TYPES].join(', ')}.` });
            if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });

            // Optional approval-gate filter — the Review Queue tab passes ?approvalStatus=pending_approval;
            // the Data Hub tab omits it (shows everything).
            //
            // A COMMA-SEPARATED list is accepted, and the lead Review tab's Approved column uses it
            // (`approved,scheduled`). Approving a lead whose email actually sends leaves the record
            // 'scheduled' — that state is the CHASE REMINDER, not a pending send — so a single-state
            // Approved column dropped every lead the moment its outreach went out: the one thing
            // the user had just done made the lead vanish from the column they were watching.
            // Unknown states are dropped rather than 400'd, so a stale client asking for a state
            // that no longer exists gets an empty column instead of an error.
            const APPROVAL_STATES = new Set(['pending_approval', 'approved', 'scheduled', 'rejected']);
            const approvalFilter = (event.queryStringParameters?.approvalStatus || '')
                .split(',').map((s) => s.trim()).filter((s) => APPROVAL_STATES.has(s));

            // ── Optional deliverability filter (?deliverable=1) ──────────────────────────────
            // Stocks the lead Review Queue with the leads that actually have an email awaiting
            // sign-off, rather than every lead the last search happened to find.
            //
            // The complaint that produced this: a search returned 15 leads and Review showed 15,
            // because every promoted lead is inserted `pending_approval` and Review IS that slice.
            // But only a fraction are contactable — enrichment attempts hot/warm leads only and
            // hits roughly one in three — so a queue promising "read this email and send it" was
            // mostly stocked with leads that have no address and, for cold ones, no draft either.
            //
            // ⚠️ Deliberately NOT limited to leads: the param is generic so the predicate has one
            // definition, but callers only pass it for record types where it means something. It
            // is additive — omitted, this behaves exactly as it did before for every record type.
            //
            // Both paths come from src/config/lead-recipient.ts, which also generates the browser
            // copy. Keep the shape of this predicate identical to `isLeadDeliverable` there: the
            // Review badge counts what this returns, and a client that disagreed would render a
            // count beside a list that contradicts it.
            const deliverableOnly = event.queryStringParameters?.deliverable === '1';
            const recipientSql = sql.raw(
                LEAD_RECIPIENT_SQL_PATHS
                    .map((p) => `NULLIF(BTRIM(data #>> '${p}'), '')`)
                    .join(', '),
            );
            const deliverableWhere = sql`COALESCE(${recipientSql}) IS NOT NULL
                AND ${sql.raw(`NULLIF(BTRIM(data #>> '${LEAD_DRAFT_BODY_SQL_PATH}'), '')`)} IS NOT NULL`;

            // ── The human override on top of it: data.outreachStage ─────────────────────────
            // The filter above is automatic and it is right about the automatic case, but it was
            // the ONLY thing separating the All leads tab from the Outreach tab's Review column —
            // both are `pending_approval` — so a person had no way to move a lead between the two.
            // Enrichment's promote button had to write `approved` to make the lead go anywhere,
            // which walked it straight past the review gate, and "Send back to review" on a lead
            // with no draft dropped it out of the Outreach tab entirely.
            //
            // `outreachStage` is what a PERSON said, and it wins in both directions: 'review'
            // shows the lead here whatever the draft looks like, 'triage' holds it back even when
            // the draft is perfect. Absent — which is every row written before today — falls
            // through to the predicate above, so no existing column changes.
            //
            // ⚠️ Keep this three-way decision identical to `isInOutreachReview` in
            // src/config/lead-recipient.ts, which is the browser's copy of it. The Review badge is
            // counted from the list this returns, so a fork shows a count beside a list that
            // contradicts it — and, worse, a button that says it moved a lead somewhere it isn't.
            const stageSql = sql.raw(`NULLIF(BTRIM(data #>> '${LEAD_OUTREACH_STAGE_SQL_PATH}'), '')`);
            const inOutreachReviewWhere = sql`CASE
                WHEN ${stageSql} = 'review' THEN TRUE
                WHEN ${stageSql} = 'triage' THEN FALSE
                ELSE (${deliverableWhere})
            END`;

            // ── Retention filter (?retention=live|deleted|all) ───────────────────────────────
            // Which side of the 30-day sweep to read (src/config/lead-retention.ts). A lead the
            // sweep has moved carries `data.retention.deletedAt` and belongs in exactly one place:
            // the Deleted section of the All leads tab.
            //
            // ⚠️ 'live' is the DEFAULT, and that default is the whole point of the parameter. Every
            // existing caller — the All leads table, all four Outreach columns, the CSV export,
            // the chat prompt's lead counts — asked a question about leads the user can still act
            // on, and none of them knew this state was coming. Defaulting to 'all' would leave a
            // moved lead sitting in the Review column it was just swept out of, which is the one
            // outcome that would make the sweep look broken. Callers that want the graveyard have
            // to say so.
            //
            // Deliberately NOT folded into `approvalStatus`. Retention is orthogonal to the
            // approval gate — a moved lead keeps the status it had ('rejected' or
            // 'pending_approval'), because "rejected, then dropped" and "never reviewed, then
            // dropped" are different facts and the Deleted section shows both.
            const RETENTION_MODES = new Set(['live', 'deleted', 'all']);
            const retentionParam = String(event.queryStringParameters?.retention || 'live');
            const retentionMode = RETENTION_MODES.has(retentionParam) ? retentionParam : 'live';
            const deletedAtSql = sql.raw(`NULLIF(BTRIM(data #>> '${RETENTION_DELETED_SQL_PATH}'), '')`);
            const retentionWhere = retentionMode === 'live'
                ? sql`${deletedAtSql} IS NULL`
                : retentionMode === 'deleted'
                    ? sql`${deletedAtSql} IS NOT NULL`
                    : null;

            const records = await db
                .select({
                    id: assistantRecords.id,
                    recordType: assistantRecords.recordType,
                    title: assistantRecords.title,
                    status: assistantRecords.status,
                    approvalStatus: assistantRecords.approvalStatus,
                    scheduledFor: assistantRecords.scheduledFor,
                    source: assistantRecords.source,
                    data: assistantRecords.data,
                    createdAt: assistantRecords.createdAt,
                    updatedAt: assistantRecords.updatedAt,
                })
                .from(assistantRecords)
                .where(and(
                    eq(assistantRecords.organisationId, orgId),
                    eq(assistantRecords.aiAssistantId, assistantId),
                    eq(assistantRecords.recordType, recordType),
                    // ⚠️ `inArray`, never a raw sql`` with an interpolated array — drizzle renders a
                    // JS array inside a template as a ROW constructor, and `= ANY((a,b))` is a 42809.
                    ...(approvalFilter.length ? [inArray(assistantRecords.approvalStatus, approvalFilter)] : []),
                    // ⚠️ Leads only for the stage-aware form. `deliverable` is a generic param — the
                    // predicate has one definition and callers pass it where it means something — but
                    // `outreachStage` is a lead concept, and no meeting or invoice carries one.
                    ...(deliverableOnly ? [recordType === 'lead' ? inOutreachReviewWhere : deliverableWhere] : []),
                    // Only ever applied to leads. The retention sweep is a lead concept and no
                    // other record type carries the stamp, so on a Ledger or Tickets hub the
                    // predicate would be a `data #>> '{retention,deletedAt}' IS NULL` that is true
                    // for every row — correct, but a jsonb read per row for nothing.
                    ...(retentionWhere && recordType === 'lead' ? [retentionWhere] : []),
                ))
                // The Outreach review list (deliverable=1) keeps a FIXED order: when each lead was
                // created, newest first. Ordered by updated_at, editing or regenerating an email on
                // page 5 jumped it to page 1 and the reviewer lost it (Fix pipeline #38, prod
                // 2026-11-10). Every other list still puts the most recently touched first.
                .orderBy(...(deliverableOnly
                    ? [desc(assistantRecords.createdAt), desc(assistantRecords.id)]
                    : [desc(assistantRecords.updatedAt)]));

            // CRM-shaped lead export (Phase 2 item 12). Same rows as the generic CSV below, with
            // the column headers HubSpot's and Salesforce's importers auto-match — see
            // src/config/crm-export.ts for what is deliberately left out and why.
            //
            // ⚠️ The website comes from `discovered_leads`, NOT from the record. A promoted lead's
            // `data` is its scoring card (discovery-scoring.ts `normaliseLeadCard` returns a closed
            // shape), which carries no domain and no contact name at all — so shaping the headers
            // alone would ship a Website column that is empty on every discovery-found lead, which
            // is the single most valuable column in a CRM import after the address. One extra query
            // per export, on the CSV path only.
            const crmTarget = event.queryStringParameters?.crm;
            if (event.queryStringParameters?.format === 'csv' && isCrmTarget(crmTarget) && recordType === 'lead') {
                const ids = records.map((r) => r.id);
                const discovery = ids.length
                    ? await db
                        .select({
                            assistantRecordId: discoveredLeads.assistantRecordId,
                            domain: discoveredLeads.domain,
                            contactName: discoveredLeads.contactName,
                        })
                        .from(discoveredLeads)
                        .where(and(
                            eq(discoveredLeads.organisationId, orgId),
                            inArray(discoveredLeads.assistantRecordId, ids),
                        ))
                    : [];
                const byRecord = new Map(discovery.map((d) => [d.assistantRecordId, d]));

                const lines = [crmHeaders(crmTarget).map(csvCell).join(',')];
                for (const r of records) {
                    const d = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data as Record<string, unknown> : {};
                    const found = byRecord.get(r.id);
                    // A CSV-imported or hand-added lead has no discovery row, but may well carry
                    // these on the record itself — prefer whichever exists rather than assuming one
                    // provenance. `website` is what the import template calls the column.
                    const name = (typeof d.contactName === 'string' && d.contactName.trim())
                        ? d.contactName : (found?.contactName ?? '');
                    const domain = (typeof d.website === 'string' && d.website.trim())
                        ? d.website : (found?.domain ?? '');
                    // Everything the row knows that has nowhere else to go. The approval state is
                    // here rather than in a status column on purpose: as prose it can never be an
                    // invalid picklist value and fail the import.
                    const description = crmDescription({
                        score: d.score, reasons: d.reasons,
                        nextStep: d.suggestedNextStep, approvalStatus: r.approvalStatus,
                    });

                    lines.push(crmRow(crmTarget, {
                        company: r.title ?? '',
                        ...splitName(name),
                        email: typeof d.contactEmail === 'string' ? d.contactEmail : '',
                        website: websiteUrl(domain),
                        industry: typeof d.industry === 'string' ? d.industry : '',
                        rating: r.status ?? '',
                        description,
                    }).map(csvCell).join(','));
                }
                return {
                    statusCode: 200,
                    headers: {
                        'Content-Type': 'text/csv; charset=utf-8',
                        'Content-Disposition': `attachment; filename="leads-${crmTarget}.csv"`,
                    },
                    body: lines.join('\r\n'),
                };
            }

            // Spreadsheet fallback (Golden Rule 1): export the hub as a flat CSV. Columns are
            // the union of each record's top-level scalar data fields plus the record envelope.
            if (event.queryStringParameters?.format === 'csv') {
                const dataKeys: string[] = [];
                for (const r of records) {
                    if (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) {
                        for (const [k, v] of Object.entries(r.data as Record<string, unknown>)) {
                            if (k === 'type') continue;
                            if ((v === null || ['string', 'number', 'boolean'].includes(typeof v)) && !dataKeys.includes(k)) dataKeys.push(k);
                        }
                    }
                }
                const header = ['title', 'status', 'source', 'createdAt', ...dataKeys];
                const lines = [header.map(csvCell).join(',')];
                for (const r of records) {
                    const d = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data as Record<string, unknown> : {};
                    lines.push([
                        r.title, r.status, r.source, r.createdAt.toISOString(),
                        ...dataKeys.map((k) => {
                            const v = d[k];
                            return (v === null || v === undefined || typeof v === 'object') ? '' : v;
                        }),
                    ].map(csvCell).join(','));
                }
                return {
                    statusCode: 200,
                    headers: {
                        'Content-Type': 'text/csv; charset=utf-8',
                        'Content-Disposition': `attachment; filename="${recordType}s-export.csv"`,
                    },
                    body: lines.join('\r\n'),
                };
            }

            // Meetings carry their per-task sync ledger so the Inbox card can show "N of M synced".
            const enriched = await attachActionItemSync(db, orgId, records);

            // Phase 2 item 11. The Contact column shows "Checking…" for any hot/warm lead with no
            // attempt stamp — true only while something is actually scraping. `enrichBatch()` runs
            // per JOB, so once every job on a lead's campaign is terminal, nothing will ever visit
            // it and the chip was promising work that will never happen. One query per request,
            // lead hubs only; every other record type is unaffected and pays nothing.
            //
            // ⚠️ 'queued' counts as LIVE. A sliced discovery run rests at queued between slices and
            // spends most of its life there, so treating it as terminal would flip every in-flight
            // lead to "Not attempted" mid-run — the opposite lie, and a more convincing one.
            if (recordType === 'lead' && enriched.length) {
                const live = await db.execute<{ assistant_record_id: number }>(
                    `SELECT DISTINCT dl.assistant_record_id
                       FROM discovered_leads dl
                       JOIN discovery_jobs j ON j.campaign_id = dl.campaign_id
                      WHERE dl.organisation_id = ${orgId}
                        AND dl.assistant_record_id IS NOT NULL
                        AND j.status IN ('queued','processing')`,
                );
                const inFlight = new Set(live.map((r) => r.assistant_record_id));
                // The domain the search found each lead on. A promoted lead's `data` is its scoring
                // card, which never carried one, so leads filed before the Website field existed had
                // no site to show. Filled into `data.domain` only where the record has none — the key
                // the panel (websiteOf), erasure, the hand-off and the site watch already read — so the
                // panel's Website falls back to it. Same org scope as the query above.
                const ids = enriched.map((r) => r.id);
                const found = await db
                    .select({ assistantRecordId: discoveredLeads.assistantRecordId, domain: discoveredLeads.domain })
                    .from(discoveredLeads)
                    .where(and(eq(discoveredLeads.organisationId, orgId), inArray(discoveredLeads.assistantRecordId, ids), isNotNull(discoveredLeads.domain)))
                    // ⚠️ NEWEST row per lead. An older lead can have two rows with different domains
                    // (a same-name company once replaced it); the newest is the one its data describes.
                    .orderBy(desc(discoveredLeads.id));
                const domainOf = new Map<number | null, string | null>();
                for (const f of found) if (!domainOf.has(f.assistantRecordId)) domainOf.set(f.assistantRecordId, f.domain);
                const withDomain = (r: (typeof enriched)[number]) => {
                    const d = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data as Record<string, unknown> : null;
                    const dom = domainOf.get(r.id);
                    if (!d || !dom || (typeof d.domain === 'string' && d.domain.trim())) return r;
                    return { ...r, data: { ...d, domain: dom } };
                };
                return json(200, {
                    records: enriched.map((r) => ({ ...withDomain(r), enrichmentInFlight: inFlight.has(r.id) })),
                });
            }
            // Meetings: the tools switched on for this assistant, so each Inbox card can say where it went and offer
            // "Send to" for the rest (Fix pipeline #73, src/utils/meeting-send-to.ts).
            if (recordType === 'meeting' && Number.isInteger(assistantId) && assistantId > 0) {
                const targets = await loadMeetingSendTargets(db, orgId, assistantId);
                return json(200, {
                    records: enriched.map((r) => r.recordType !== 'meeting' ? r : {
                        ...r,
                        // Per tool: sent / partly (some action items) / not yet — the same rule the server enforces.
                        sendState: Object.fromEntries(targets.map((t) => [t, meetingSendState(t, r.data, (r as { actionItemSync?: ActionItemSyncSummary }).actionItemSync ?? null,
                            { approvedRecently: approvedRecently((r as { approvalStatus?: unknown }).approvalStatus, (r as { updatedAt?: unknown }).updatedAt) })])),
                    }),
                    sendTargets: targets.map((t) => ({ actionType: t, label: meetingSendLabel(t), tasks: MEETING_TASK_TARGETS.has(t) })),
                });
            }
            return json(200, { records: enriched });
        }

        if (event.httpMethod === 'POST') {
            let body: { assistantId?: number; recordType?: string; source?: string; records?: unknown };
            try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

            const assistantId = Number(body.assistantId);
            const recordType = String(body.recordType || '');
            const source = SOURCES.has(String(body.source)) ? String(body.source) : 'csv_import';
            if (!RECORD_TYPES.has(recordType)) return json(400, { error: 'recordType must be one of lead, enrichment, meeting, invoice, ticket.' });
            if (!(await ownsAssistant(assistantId))) return json(404, { error: 'Assistant not found.' });

            const rows = Array.isArray(body.records) ? body.records : [];
            if (rows.length === 0) return json(400, { error: 'records must be a non-empty array.' });
            if (rows.length > MAX_BULK_RECORDS) return json(400, { error: `Too many records in one request (max ${MAX_BULK_RECORDS}).` });

            const clean: { title: string; status: string | null; data: unknown }[] = [];
            for (const r of rows) {
                if (!r || typeof r !== 'object') continue;
                const rec = r as Record<string, unknown>;
                const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 300) : '';
                if (!title) continue;
                const data = (rec.data && typeof rec.data === 'object') ? rec.data : {};
                if (JSON.stringify(data).length > MAX_DATA_CHARS) return json(400, { error: `Record "${title}" is too large.` });
                clean.push({
                    title,
                    status: typeof rec.status === 'string' && rec.status.trim() ? rec.status.trim().slice(0, 60) : null,
                    data,
                });
            }
            if (clean.length === 0) return json(400, { error: 'No valid records — every record needs a non-empty title.' });

            // Upsert on (assistant, type, title): re-importing or re-processing the same
            // record refreshes it instead of duplicating the hub listing.
            let inserted = 0, updated = 0;
            await db.transaction(async (tx) => {
                for (const rec of clean) {
                    const [existing] = await tx
                        .select({ id: assistantRecords.id })
                        .from(assistantRecords)
                        .where(and(
                            eq(assistantRecords.organisationId, orgId),
                            eq(assistantRecords.aiAssistantId, assistantId),
                            eq(assistantRecords.recordType, recordType),
                            eq(assistantRecords.title, rec.title),
                        ))
                        .limit(1);
                    if (existing) {
                        await tx.update(assistantRecords)
                            .set({ status: rec.status, data: rec.data, source, updatedAt: new Date() })
                            .where(eq(assistantRecords.id, existing.id));
                        updated++;
                    } else {
                        await tx.insert(assistantRecords).values({
                            organisationId: orgId,
                            aiAssistantId: assistantId,
                            recordType,
                            title: rec.title,
                            status: rec.status,
                            // CSV imports are user-supplied → no AI review gate needed. AI-produced
                            // records (source 'chat'/'integration') inherit the pending_approval default.
                            approvalStatus: source === 'csv_import' ? 'approved' : 'pending_approval',
                            source,
                            data: rec.data,
                        });
                        inserted++;
                    }
                }
            });

            return json(200, { inserted, updated });
        }

        if (event.httpMethod === 'PATCH') {
            let body: { id?: number; ids?: unknown; title?: unknown; status?: unknown; data?: unknown; approvalStatus?: unknown; scheduledFor?: unknown; reason?: unknown; feedback?: unknown; dataMerge?: unknown; sendFollowup?: unknown; holdFollowup?: unknown; sendTo?: unknown };
            try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

            // ── Bulk REJECT ─────────────────────────────────────────────────────────────
            //
            // Why this exists: a discovery run files EVERY scored company as pending_approval when
            // the campaign requires review — hot, warm and cold alike (process-discovery-jobs.ts
            // promoteOne). But the scorer writes no outreach draft for a cold lead and enrichment
            // only scrapes hot/warm, so a cold lead enters a queue it can never leave. On one
            // staging assistant that left 151 of 165 pending rows with no path forward.
            //
            // ⚠️ REJECTION ONLY, and the restriction is the point. Bulk title/status/data edits have
            // no caller and would be a footgun over a hundred rows; approval in bulk would be worse
            // still, because approving a lead SENDS its email. The only bulk transition offered is
            // the one that is reversible and sends nothing.
            //
            // ⚠️ Reject, not delete. promoteOne's update path does not touch approval_status, so a
            // REJECTED lead that a later run re-finds stays rejected — whereas a DELETED one comes
            // back as pending_approval on the next run and the user clears it again forever.
            //
            // Like DELETE, `ids` is a loop over the single-record path rather than a second
            // implementation: the ownership check, the ledger event and the evidence write are the
            // whole value of this handler, and a bulk path that skipped any of them would silently
            // destroy the targeting signal the single path exists to keep.
            if (Array.isArray(body.ids)) {
                const idList = [...new Set((body.ids as unknown[]).map(Number).filter((n) => Number.isInteger(n)))];
                if (!idList.length) return json(400, { error: 'ids must contain at least one record id.' });
                if (idList.length > MAX_BULK) {
                    return json(400, { error: `Reject up to ${MAX_BULK} records at a time.` });
                }
                if (String(body.approvalStatus) !== 'rejected') {
                    return json(400, { error: 'Only approvalStatus "rejected" can be set in bulk.' });
                }
                // Refuse rather than ignore. Silently dropping fields the caller sent is how a
                // client ends up believing a bulk edit happened.
                for (const field of ['title', 'status', 'data', 'scheduledFor'] as const) {
                    if (body[field] !== undefined) {
                        return json(400, { error: `${field} cannot be set in bulk — reject only.` });
                    }
                }
                // Validated up front so a bad vocabulary value fails the whole request instead of
                // rejecting a hundred leads and then declining to say why for each of them.
                const rawReason = body.reason === undefined || body.reason === null ? '' : String(body.reason).trim().slice(0, 40);
                if (rawReason && !isLeadRejectReason(rawReason)) {
                    return json(400, { error: `reason must be one of: ${LEAD_REJECT_REASONS.join(', ')}.` });
                }

                let rejected = 0;
                let notFound = 0;
                let feedbackCount = 0;
                for (const rid of idList) {
                    const [prev] = await db.select({
                        id: assistantRecords.id,
                        recordType: assistantRecords.recordType,
                        aiAssistantId: assistantRecords.aiAssistantId,
                        status: assistantRecords.status,
                        approvalStatus: assistantRecords.approvalStatus,
                    }).from(assistantRecords)
                        .where(and(eq(assistantRecords.id, rid), eq(assistantRecords.organisationId, orgId)))
                        .limit(1);
                    if (!prev) { notFound++; continue; }
                    // A campaign mirror is settled through campaigns.ts `decide`, never by flipping it here.
                    if (MIRROR_RECORD_TYPES.has(prev.recordType)) { notFound++; continue; }

                    // Same guard as the single path: only a genuine transition writes a ledger row,
                    // so re-rejecting an already-decided lead cannot inflate the rejection count the
                    // Strategy Agent clusters on.
                    const wasDecided = LIVE_APPROVAL.has(prev.approvalStatus ?? '') || prev.approvalStatus === 'rejected';
                    if (prev.recordType === 'lead' && !wasDecided) {
                        const [link] = await db.select({ id: discoveredLeads.id })
                            .from(discoveredLeads)
                            .where(eq(discoveredLeads.assistantRecordId, prev.id))
                            .limit(1);
                        await recordEvent(db, 'lead_rejected', {
                            organisationId: orgId,
                            aiAssistantId: prev.aiAssistantId,
                            discoveredLeadId: link?.id ?? null,
                            assistantRecordId: prev.id,
                            actor: 'user',
                            actorUserId: userId,
                            blueprintVersion: await getBlueprintVersion(db, prev.aiAssistantId),
                            icpSnapshot: await getIcpSnapshot(db, {
                                discoveredLeadId: link?.id ?? null,
                                aiAssistantId: prev.aiAssistantId,
                            }),
                            payload: { from: prev.approvalStatus, to: 'rejected', rating: prev.status },
                        });
                    }

                    await db.update(assistantRecords)
                        .set({ approvalStatus: 'rejected', scheduledFor: null, updatedAt: new Date() })
                        .where(and(eq(assistantRecords.id, rid), eq(assistantRecords.organisationId, orgId)));
                    rejected++;

                    // Evidence, leads only — assistant_records is shared by six roles and a rejected
                    // invoice says nothing about who a search should look for. Unlike DELETE this can
                    // run AFTER the write: the record survives, so provenance is still resolvable.
                    if (rawReason && prev.recordType === 'lead') {
                        const result = await recordLeadRejection(db, {
                            organisationId: orgId,
                            aiAssistantId: prev.aiAssistantId,
                            assistantRecordId: prev.id,
                            reason: rawReason,
                        });
                        if (result.id !== null) feedbackCount++;
                    }
                }
                return json(200, { rejected, notFound, feedbackCount });
            }

            const id = Number(body.id);
            if (!Number.isInteger(id)) return json(400, { error: 'id is required.' });

            // ⚠️ Campaign mirrors are READ-only here (see READ_RECORD_TYPES). The Review Queue's old
            // "Approve & Schedule" on a Decisions card PATCHed the mirror to 'scheduled' — a card
            // reading as approved while campaigns.ts `decide` never ran and no order was placed.
            const [mirrorCheck] = await db.select({ recordType: assistantRecords.recordType })
                .from(assistantRecords)
                .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                .limit(1);
            if (mirrorCheck && MIRROR_RECORD_TYPES.has(mirrorCheck.recordType)) {
                return json(409, { error: 'Campaign decisions and orders are settled on the Campaign Assistant, not edited here.' });
            }

            // ── "Send to" one tool (Inbox card and chat, Fix pipeline #73) ──────────────────────────────────
            // An APPROVED meeting, sent to one switched-on tool now: after switching a tool on, or after a send failed.
            // The same runner and the same once-per-meeting claim as approval (src/utils/meeting-send-to.ts). The
            // follow-up email keeps its own rules (mailbox required) in the block below.
            if (body.sendTo !== undefined) {
                if (!isMeetingSendTarget(body.sendTo)) return json(400, { error: 'Unknown place to send it.' });
                const target = body.sendTo;
                if (target === 'email_meeting_followup') {
                    body.sendFollowup = true;
                } else {
                    const label = meetingSendLabel(target);
                    const [m] = await db.select({
                        id: assistantRecords.id, recordType: assistantRecords.recordType, aiAssistantId: assistantRecords.aiAssistantId,
                        title: assistantRecords.title, status: assistantRecords.status, data: assistantRecords.data,
                        approvalStatus: assistantRecords.approvalStatus,
                    }).from(assistantRecords)
                        .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                        .limit(1);
                    if (!m || m.recordType !== 'meeting') return json(404, { error: 'Meeting not found.' });
                    if (!LIVE_APPROVAL.has(m.approvalStatus ?? '')) return json(409, { error: 'Approve the meeting first — approving sends it to every tool switched on.', code: 'not_approved' });
                    const on = await loadMeetingSendTargets(db, orgId, m.aiAssistantId);
                    if (!on.includes(target)) return json(409, { error: `${label} isn’t switched on for this assistant. Switch it on in Connections, then send it.`, code: 'target_off' });
                    if (MEETING_TASK_TARGETS.has(target)) {
                        if (!meetingTaskCount(m.data)) return json(409, { error: 'This meeting has no action items to send.', code: 'no_tasks' });
                        // The ledger rows (and a 'skipped' one revived to pending — e.g. approved before the tool was on),
                        // exactly as approval makes them; already-synced items stay synced, so nothing is filed twice.
                        await materialiseActionItems(db, orgId, m);
                        const [withSync] = await attachActionItemSync(db, orgId, [m]);
                        const state = meetingSendState(target, m.data, (withSync as { actionItemSync?: ActionItemSyncSummary }).actionItemSync ?? null);
                        if (state.sent) return json(409, { error: `Every action item is already in ${label}.`, code: 'already_sent' });
                        // Filed in the other tool: each action item is filed once, so this job would file nothing.
                        if (state.filedElsewhere) return json(409, { error: `These action items are already in ${state.filedElsewhere}. Each one is filed once, so there is nothing to send to ${label}.`, code: 'filed_elsewhere' });
                    } else if (meetingSendState(target, m.data).sent) {
                        return json(409, { error: `Already sent to ${label}.`, code: 'already_sent' });
                    }
                    await enqueueHandoffOnApproval(db, orgId, m, [target]);
                    return json(200, { queued: true, target });
                }
            }

            // ── "Send the follow-up now" (Inbox) ─────────────────────────────────────────────
            // A meeting approved while no Gmail or Outlook was connected kept its follow-up unsent
            // (data.followupNotSent, stamped by sync-action.ts). Approving again cannot resend it — only a
            // FIRST transition into live fires hand-offs — so this queues the follow-up alone, through the
            // same runner and the same once-per-meeting claim. Refused until a mailbox is connected.
            if (body.sendFollowup === true) {
                const [m] = await db.select({
                    id: assistantRecords.id, recordType: assistantRecords.recordType, aiAssistantId: assistantRecords.aiAssistantId,
                    title: assistantRecords.title, status: assistantRecords.status, data: assistantRecords.data,
                    approvalStatus: assistantRecords.approvalStatus,
                }).from(assistantRecords)
                    .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                    .limit(1);
                if (!m || m.recordType !== 'meeting') return json(404, { error: 'Meeting not found.' });
                if (!LIVE_APPROVAL.has(m.approvalStatus ?? '')) return json(409, { error: 'Approve the meeting first — approving sends the follow-up.' });
                const md = (m.data && typeof m.data === 'object') ? m.data as Record<string, unknown> : {};
                if (md.followupSentAt) return json(409, { error: 'This follow-up has already been sent.' });
                if (!(await connectedMailbox(db, orgId))) return json(409, { error: NO_MAILBOX_MESSAGE, code: 'no_mailbox' });
                // The job only runs ENABLED recipes, so with the follow-up switched off it would finish
                // having sent nothing while the toast said "Sending" (PR #695 review, 2026-11-17).
                const [followupOn] = await db.select({ id: activeScenarios.id })
                    .from(activeScenarios)
                    .innerJoin(integrationScenarios, eq(activeScenarios.scenarioId, integrationScenarios.id))
                    .where(and(
                        eq(activeScenarios.organisationId, orgId),
                        eq(activeScenarios.assistantId, m.aiAssistantId),
                        eq(activeScenarios.isEnabled, true),
                        eq(integrationScenarios.actionType, 'email_meeting_followup'),
                    ))
                    .limit(1);
                if (!followupOn) return json(409, { error: FOLLOWUP_OFF_MESSAGE, code: 'followup_off' });
                await enqueueHandoffOnApproval(db, orgId, m, ['email_meeting_followup']);
                return json(200, { queued: true });
            }

            const patch: Record<string, unknown> = { updatedAt: new Date() };
            if (body.title !== undefined) {
                if (typeof body.title !== 'string' || !body.title.trim()) return json(400, { error: 'title must be a non-empty string.' });
                patch.title = body.title.trim().slice(0, 300);
            }
            if (body.status !== undefined) {
                if (body.status !== null && typeof body.status !== 'string') return json(400, { error: 'status must be a string or null.' });
                patch.status = body.status === null ? null : String(body.status).trim().slice(0, 60);
            }
            if (body.data !== undefined) {
                if (!body.data || typeof body.data !== 'object') return json(400, { error: 'data must be an object.' });
                if (JSON.stringify(body.data).length > MAX_DATA_CHARS) return json(400, { error: 'data payload too large.' });
                patch.data = body.data;
                // A meeting's "already sent" stamps belong to the server (meeting-handoff-once.ts). The Inbox
                // saves the whole `data` it loaded, which can predate a send; keep the stamps so an edit can
                // never make a re-approval send the follow-up, Slack post or Notion page again.
                const [stored] = await db.select({ recordType: assistantRecords.recordType, data: assistantRecords.data })
                    .from(assistantRecords)
                    .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                    .limit(1);
                if (stored?.recordType === 'meeting') patch.data = keepServerOwnedMeetingKeys(body.data as Record<string, unknown>, stored.data);
            } else if (body.dataMerge !== undefined) {
                // Top-level keys merged onto the STORED data, server-side. For a caller that does not
                // hold the whole record — the chat's "Move to Outreach" card sets one key, and `data`
                // above replaces wholesale, which would cost the lead its score, intel and draft.
                if (!body.dataMerge || typeof body.dataMerge !== 'object' || Array.isArray(body.dataMerge)) return json(400, { error: 'dataMerge must be an object.' });
                const [current] = await db.select({ data: assistantRecords.data }).from(assistantRecords)
                    .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                    .limit(1);
                const base = (current?.data && typeof current.data === 'object' && !Array.isArray(current.data)) ? current.data as Record<string, unknown> : {};
                const merged = { ...base, ...(body.dataMerge as Record<string, unknown>) };
                if (JSON.stringify(merged).length > MAX_DATA_CHARS) return json(400, { error: 'data payload too large.' });
                patch.data = merged;
            }
            // ── Move the due date, and ONLY the due date ──────────────────────────────────────
            // Dragging a chip on the Calendar tab to another day. Deliberately a separate shape
            // from `approvalStatus: 'scheduled'` + scheduledFor below, which is the Review Queue's
            // "Approve & Schedule" — that path is a GATE TRANSITION and carries a handoff push and
            // a revenue-ledger write with it. Both are correctly suppressed for a record already
            // live, so re-sending it would have worked; but a reschedule that routes through the
            // approval branch is one `wasDecided` regression away from firing an approval event
            // every time someone drags a chip, and the ledger is append-only.
            //
            // Guarded to records that are ALREADY scheduled: a due date on a pending or rejected
            // record is a date nothing reads, and the calendar can only ever drag a chip it drew
            // from the scheduled feed. `null` clears it.
            if (body.holdFollowup === true && patch.data) patch.data = { ...(patch.data as Record<string, unknown>), followupHeld: true };
            let dueDateOnly = false;
            if (body.scheduledFor !== undefined && body.approvalStatus === undefined) {
                if (body.scheduledFor === null) {
                    patch.scheduledFor = null;
                } else {
                    const when = new Date(String(body.scheduledFor));
                    if (isNaN(when.getTime())) return json(400, { error: 'scheduledFor must be a valid date, or null.' });
                    patch.scheduledFor = when;
                }
                dueDateOnly = true;
            }

            // Approval-gate transitions (Review Queue): approve / reject / schedule. Scheduling a
            // record requires a scheduled_for and implies approval (so "Approve & Schedule" is one PATCH).
            // When a record FIRST goes live we fire the Integration Scenario Library handoff push —
            // prefetch it here so we can tell a genuine transition from a re-approval / edit.
            let handoffRecord: { id: number; recordType: string; aiAssistantId: number; title: string | null; status: string | null; data: unknown } | null = null;
            // What the user said was wrong, when rejecting a ticket, meeting or invoice. Saved as a
            // rejection_feedback rule AFTER the reject commits; the chat that produces these records
            // reads it from then on (src/utils/assistant-rules-prompt.ts). Leads keep their own
            // vocabulary (`reason`) and their own consumer, so they never come through here.
            const feedbackText = typeof body.feedback === 'string' ? body.feedback.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
            let feedbackRule: { assistantId: number; recordType: string; title: string | null } | null = null;
            if (body.approvalStatus !== undefined) {
                const next = String(body.approvalStatus);
                if (!['pending_approval', 'approved', 'scheduled', 'rejected'].includes(next)) {
                    return json(400, { error: 'approvalStatus must be pending_approval, approved, scheduled or rejected.' });
                }
                patch.approvalStatus = next;
                if (next === 'scheduled') {
                    const when = body.scheduledFor ? new Date(String(body.scheduledFor)) : null;
                    if (!when || isNaN(when.getTime())) return json(400, { error: 'scheduledFor (a valid date) is required to schedule a record.' });
                    patch.scheduledFor = when;
                } else if (next !== 'approved') {
                    // Leaving the scheduled state clears the due date (rejected / sent back to review).
                    patch.scheduledFor = null;
                }

                // Read the row before the update whenever the approval gate is being moved. This
                // used to be fetched only for LIVE_APPROVAL (the handoff case); the revenue ledger
                // also needs it for REJECTIONS, and both need the PREVIOUS status to tell a genuine
                // transition from an edit of an already-decided record.
                if (LIVE_APPROVAL.has(next) || next === 'rejected') {
                    const [prev] = await db.select({
                        id: assistantRecords.id,
                        recordType: assistantRecords.recordType,
                        aiAssistantId: assistantRecords.aiAssistantId,
                        title: assistantRecords.title,
                        status: assistantRecords.status,
                        data: assistantRecords.data,
                        approvalStatus: assistantRecords.approvalStatus,
                    }).from(assistantRecords)
                        .where(and(eq(assistantRecords.id, id), eq(assistantRecords.organisationId, orgId)))
                        .limit(1);

                    // Only a transition INTO live fires the handoff — not an edit of an already-live record.
                    if (LIVE_APPROVAL.has(next) && prev && !LIVE_APPROVAL.has(prev.approvalStatus ?? '')) {
                        handoffRecord = prev;
                    }
                    if (next === 'rejected' && feedbackText && prev && FEEDBACK_RECORD_TYPES.has(prev.recordType)) {
                        feedbackRule = { assistantId: prev.aiAssistantId, recordType: prev.recordType, title: prev.title };
                    }

                    // Revenue ledger (Phase 0) — LEAD records only. assistant_records is shared by
                    // six roles; a meeting or invoice approval is not a revenue fact and must not
                    // land in a table whose whole purpose is lead win/loss aggregation.
                    const wasDecided = LIVE_APPROVAL.has(prev?.approvalStatus ?? '') || prev?.approvalStatus === 'rejected';
                    if (prev && prev.recordType === 'lead' && !wasDecided) {
                        // Link back to the discovery row when one exists. A manually-added lead has
                        // none, so this is legitimately null rather than a lookup failure.
                        const [link] = await db.select({ id: discoveredLeads.id })
                            .from(discoveredLeads)
                            .where(eq(discoveredLeads.assistantRecordId, prev.id))
                            .limit(1);
                        // actor 'user': this is the human gate — the one decision in the pipeline
                        // that is definitionally a person's, and the baseline every autonomy
                        // increase is later measured against.
                        await recordEvent(db, next === 'rejected' ? 'lead_rejected' : 'lead_approved', {
                            organisationId: orgId,
                            aiAssistantId: prev.aiAssistantId,
                            discoveredLeadId: link?.id ?? null,
                            assistantRecordId: prev.id,
                            actor: 'user',
                            actorUserId: userId,
                            blueprintVersion: await getBlueprintVersion(db, prev.aiAssistantId),
                            // Campaign snapshot via the lead when there is one; the assistant's
                            // onboarding otherwise. A manually added lead legitimately gets the
                            // weaker attribution rather than none.
                            icpSnapshot: await getIcpSnapshot(db, {
                                discoveredLeadId: link?.id ?? null,
                                aiAssistantId: prev.aiAssistantId,
                            }),
                            payload: { from: prev.approvalStatus, to: next, rating: prev.status },
                        });
                    }
                }
            }

            const [row] = await db.update(assistantRecords)
                .set(patch)
                .where(and(
                    eq(assistantRecords.id, id),
                    eq(assistantRecords.organisationId, orgId),
                    // The due-date-only guard, enforced in the WHERE rather than as a pre-read:
                    // no row matches when the record is not scheduled, and the 404 below is then
                    // the honest answer ("there is no scheduled record with that id to move").
                    ...(dueDateOnly ? [eq(assistantRecords.approvalStatus, 'scheduled')] : []),
                ))
                .returning({
                    id: assistantRecords.id,
                    title: assistantRecords.title,
                    status: assistantRecords.status,
                    approvalStatus: assistantRecords.approvalStatus,
                    scheduledFor: assistantRecords.scheduledFor,
                    updatedAt: assistantRecords.updatedAt,
                });
            if (!row) {
                return json(404, dueDateOnly
                    ? { error: 'That item is no longer scheduled, so its date could not be moved.', code: 'NOT_SCHEDULED' }
                    : { error: 'Record not found.' });
            }

            // Fire the outbound handoff after the approval commits. Uses the latest data (the
            // PATCH may have edited it in the same request).
            if (handoffRecord) {
                const liveRecord = {
                    ...handoffRecord,
                    title: (patch.title as string | undefined) ?? handoffRecord.title,
                    status: (patch.status as string | null | undefined) !== undefined ? (patch.status as string | null) : handoffRecord.status,
                    data: patch.data !== undefined ? patch.data : handoffRecord.data,
                };
                // Phase 3: normalise the meeting's action items BEFORE the handoff enqueues, so the
                // create_tasks recipes have the per-task ledger rows to sync.
                await materialiseActionItems(db, orgId, liveRecord);
                // The meeting panel emails the attendees only when its box is ticked; it can still be sent later.
                await enqueueHandoffOnApproval(db, orgId, liveRecord, undefined, body.holdFollowup === true ? ['email_meeting_followup'] : undefined);
            }

            // After the reject has committed: a rule for a rejection that did not happen would teach
            // the assistant from a decision the user never made. A failed rule write does not undo
            // the reject; the response says so and the client tells the user.
            let feedbackSaved = false;
            if (feedbackRule) {
                try {
                    await db.insert(contentRules).values({
                        assistantId: feedbackRule.assistantId,
                        workspaceId: orgId,
                        ruleText: feedbackText,
                        origin: 'rejection_feedback',
                        note: `Rejected ${feedbackRule.recordType}${feedbackRule.title ? `: ${feedbackRule.title.slice(0, 200)}` : ''}`,
                        createdByUserId: userId,
                    });
                    feedbackSaved = true;
                } catch (err) {
                    console.error('[assistant-records] rejection feedback not saved (reject stands)', err);
                }
            }
            return json(200, { record: row, ...(feedbackRule ? { feedbackSaved } : {}) });
        }

        if (event.httpMethod === 'DELETE') {
            let body: { id?: number; ids?: unknown; reason?: unknown };
            try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

            // ── One record or many, through the SAME code ────────────────────────────────
            // The Leads tab can now select rows and clear them in one go, which is how a user
            // works through a search that came back mostly junk. That must not become a second
            // delete implementation: everything below — the ownership check, the evidence write,
            // the discovery-row status, and the ORDER of all three — is the whole value of this
            // handler, and a bulk path that skipped any of it would silently destroy exactly the
            // targeting signal the single path was built to keep. So `ids` is just a loop over the
            // one-record body.
            //
            // Capped, and REFUSED rather than truncated past the cap. Silently deleting 200 of the
            // 500 rows someone selected, and reporting success, is the worst available answer; the
            // client chunks instead.
            const idList = Array.isArray(body.ids)
                ? [...new Set((body.ids as unknown[]).map(Number).filter((n) => Number.isInteger(n)))]
                : [];
            const bulk = Array.isArray(body.ids);
            if (bulk && idList.length > MAX_BULK) {
                return json(400, { error: `Delete up to ${MAX_BULK} records at a time.` });
            }
            const ids = bulk ? idList : (Number.isInteger(Number(body.id)) ? [Number(body.id)] : []);
            if (!ids.length) return json(400, { error: 'id is required.' });

            const deletedIds: number[] = [];
            let feedbackRecorded = false;
            let feedbackCount = 0;
            let notFound = 0;
            // Single-lead path only: what the client needs to offer "stop this search finding
            // them again". Resolved by recordLeadRejection, which is the only thing here that
            // knows the lead's campaign and domain.
            let excludeDomain: string | null = null;
            let excludeCampaignId: number | null = null;
            let canExcludeDomain = false;

            // ── Read everything once, write once per table ─────────────────────────────────
            // This was one select + one link lookup + a blueprint/ICP read + two updates PER lead,
            // sequentially: ~7 round trips each, so a 100-lead chunk ran far past the function's
            // limit and came back as a bare gateway error ("Could not delete those records") after
            // doing part of the work — reported by a user clearing every lead to niche down. The
            // rules are unchanged; only the round trips are pooled. Per lead there is now just the
            // ledger event (and the reason, when one is given).
            const existingRows = await db.select({
                id: assistantRecords.id,
                recordType: assistantRecords.recordType,
                aiAssistantId: assistantRecords.aiAssistantId,
                status: assistantRecords.status,
                approvalStatus: assistantRecords.approvalStatus,
            }).from(assistantRecords)
                .where(and(inArray(assistantRecords.id, ids), eq(assistantRecords.organisationId, orgId)));
            const byId = new Map(existingRows.map((r) => [r.id, r]));
            // A single delete of something that is not yours (or is already gone) is a 404. In a
            // bulk run it is counted and skipped: the other rows the user selected are theirs.
            if (!bulk && !byId.has(ids[0])) return json(404, { error: 'Record not found.' });
            notFound += ids.filter((id) => !byId.has(id)).length;

            const leadIds = existingRows.filter((r) => r.recordType === 'lead').map((r) => r.id);
            const otherIds = existingRows.filter((r) => r.recordType !== 'lead').map((r) => r.id);

                // ── Deleting a LEAD does not delete the lead ─────────────────────────────────
                //
                // Changed 2026-08-15, at the user's request ("when I delete records I want these
                // to be stored in a deleted area"), and it resolves a defect this handler used to
                // carry rather than merely relocating rows.
                //
                // A hard delete destroyed the only record of the VERDICT: it severed
                // `discovered_leads.assistant_record_id` (ON DELETE SET NULL), which is how a prod
                // assistant ended up with 35 discovery rows marked 'promoted' and 14 still linked.
                // The discovery row survived at 'discarded' so the SAME saved search would not
                // re-find the company — but the dedupe index is per campaign (campaign_id, domain),
                // so a SECOND search found it, scored it and drafted to it again.
                //
                // So a lead delete is now exactly a REJECTION plus a retention stamp:
                //   • approval_status → 'rejected', so promoteOne's update path (which does not
                //     touch approval_status) leaves a re-found lead rejected rather than queueing
                //     it for approval again;
                //   • data.retention.deletedAt + reason, which is what moves it out of the live
                //     table and into the Deleted section (src/config/lead-retention.ts);
                //   • the discovery row to 'discarded';
                //   • the reason banked as targeting evidence.
                //
                // ⚠️ The ordering rule that used to govern this loop is GONE WITH THE DELETE — the
                // record survives, so provenance stays resolvable and recordLeadRejection can run
                // at any point. Reinstating a hard delete for leads reinstates the ordering trap
                // along with it; don't do one without the other.
                if (leadIds.length) {
                    // Link back to the discovery rows. A hand-added lead has none, so a missing
                    // link is legitimately null rather than a lookup failure.
                    const links = await db.select({ id: discoveredLeads.id, campaignId: discoveredLeads.campaignId, recordId: discoveredLeads.assistantRecordId })
                        .from(discoveredLeads)
                        .where(and(inArray(discoveredLeads.assistantRecordId, leadIds), eq(discoveredLeads.organisationId, orgId)));
                    const linkByRecord = new Map<number, { id: number; campaignId: number | null }>();
                    for (const l of links) if (l.recordId != null && !linkByRecord.has(l.recordId)) linkByRecord.set(l.recordId, { id: l.id, campaignId: l.campaignId });

                    // Same answer for every lead of one assistant / one campaign — asked once.
                    const versionMemo = new Map<number | null, Promise<string | null>>();
                    const versionOf = (aid: number | null) => {
                        if (!versionMemo.has(aid)) versionMemo.set(aid, getBlueprintVersion(db, aid));
                        return versionMemo.get(aid)!;
                    };
                    const icpMemo = new Map<string, Promise<Record<string, unknown> | null>>();
                    const icpOf = (link: { id: number; campaignId: number | null } | undefined, aid: number | null) => {
                        const key = link ? `c${link.campaignId ?? 'x' + link.id}` : `a${aid}`;
                        if (!icpMemo.has(key)) icpMemo.set(key, getIcpSnapshot(db, { discoveredLeadId: link?.id ?? null, aiAssistantId: aid }));
                        return icpMemo.get(key)!;
                    };

                    // Optional: deleting is a decision the user has already made, and a reason they
                    // decline to give must never block it. An unknown value is dropped by
                    // recordLeadRejection (closed vocabulary), which logs the offending value.
                    const reason = typeof body.reason === 'string' ? body.reason : '';

                    for (const id of leadIds) {
                        const existing = byId.get(id)!;
                        const link = linkByRecord.get(id);
                        // Same guard as both reject paths: only a genuine transition writes a ledger
                        // row, so deleting a lead that was already approved or already rejected
                        // cannot inflate the rejection count the Strategy Agent clusters on.
                        const wasDecided = LIVE_APPROVAL.has(existing.approvalStatus ?? '')
                            || existing.approvalStatus === 'rejected';
                        if (!wasDecided) {
                            await recordEvent(db, 'lead_rejected', {
                                organisationId: orgId,
                                aiAssistantId: existing.aiAssistantId,
                                discoveredLeadId: link?.id ?? null,
                                assistantRecordId: existing.id,
                                actor: 'user',
                                actorUserId: userId,
                                blueprintVersion: await versionOf(existing.aiAssistantId),
                                icpSnapshot: await icpOf(link, existing.aiAssistantId),
                                payload: { from: existing.approvalStatus, to: 'rejected', rating: existing.status, via: 'delete' },
                            });
                        }
                        if (reason) {
                            const result = await recordLeadRejection(db, {
                                organisationId: orgId,
                                aiAssistantId: existing.aiAssistantId,
                                assistantRecordId: existing.id,
                                reason,
                            });
                            if (result.id !== null) { feedbackRecorded = true; feedbackCount++; }
                            // The follow-up offer, single-record path only: over a bulk selection one
                            // reason spans many domains and there is no single one to exclude.
                            if (!bulk) {
                                excludeDomain = result.domain;
                                excludeCampaignId = result.campaignId;
                                // Narrowed through the shared guard rather than cast: `reason` is
                                // deliberately unvalidated on this path, so this is the first place
                                // that needs it to be a real vocabulary member.
                                canExcludeDomain = result.id !== null
                                    && !!result.domain
                                    && !!result.campaignId
                                    && isLeadRejectReason(reason)
                                    && DOMAIN_EXCLUSION_REASONS.includes(reason);
                            }
                        }
                    }

                    // Mark the discovery rows discarded whether or not a reason was given — the state
                    // is a fact about the row, not about how thoughtfully it was removed.
                    await db.update(discoveredLeads)
                        .set({ status: 'discarded', updatedAt: new Date() })
                        .where(and(
                            inArray(discoveredLeads.assistantRecordId, leadIds),
                            eq(discoveredLeads.organisationId, orgId),
                        ));

                    // ⚠️ jsonb_set on the `retention` key ALONE, never a wholesale rewrite of
                    // `data` — the same rule lead-retention-sweep.ts writes under. A lead's data
                    // carries enrichAttemptedAt, dealOutcome, emailKind and the outreach draft, and
                    // a read-modify-write here would race the enrichment worker.
                    const rows = await db.update(assistantRecords)
                        .set({
                            approvalStatus: 'rejected',
                            scheduledFor: null,      // a rejected lead with a due date is a row the calendar still believes in
                            updatedAt: new Date(),
                            data: sql`jsonb_set(
                                COALESCE(${assistantRecords.data}, '{}'::jsonb),
                                '{${sql.raw(RETENTION_FIELD)}}',
                                COALESCE(${assistantRecords.data} -> '${sql.raw(RETENTION_FIELD)}', '{}'::jsonb)
                                    || jsonb_build_object('deletedAt', ${new Date().toISOString()}::text, 'reason', ${RETENTION_REASON_USER_DELETE}::text),
                                true
                            )`,
                        })
                        .where(and(inArray(assistantRecords.id, leadIds), eq(assistantRecords.organisationId, orgId)))
                        .returning({ id: assistantRecords.id });
                    for (const r of rows) deletedIds.push(r.id);
                    notFound += leadIds.length - rows.length;
                }

                // Every other record type — meetings, invoices, tickets, orders — really is
                // dropped. None of them has a Deleted section to land in, and none of them teaches
                // a search anything by surviving.
                if (otherIds.length) {
                    const rows = await db.delete(assistantRecords)
                        .where(and(inArray(assistantRecords.id, otherIds), eq(assistantRecords.organisationId, orgId)))
                        .returning({ id: assistantRecords.id });
                    for (const r of rows) deletedIds.push(r.id);
                    notFound += otherIds.length - rows.length;
                }
                if (!bulk && !deletedIds.length) return json(404, { error: 'Record not found.' });

            // `deleted` stays the single id on the single path — nothing in the app reads it, but
            // the shape is the one the endpoint has always returned and there is no reason to
            // churn it. The bulk path reports what actually happened, all three numbers, because
            // "50 selected, 48 deleted, 2 were already gone" is a sentence the client has to be
            // able to write.
            return bulk
                ? json(200, { deleted: deletedIds, count: deletedIds.length, feedbackRecorded: feedbackCount, notFound })
                : json(200, {
                    deleted: deletedIds[0],
                    feedbackRecorded,
                    domain: excludeDomain,
                    campaignId: excludeCampaignId,
                    canExcludeDomain,
                });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (err) {
        // Not migrated yet (missing table, or the approval_status/scheduled_for columns before
        // db/assistant-records-approval.sql is applied) — an empty hub beats a 500 on GET.
        const msg = err instanceof Error ? err.message : '';
        if (event.httpMethod === 'GET' && msg.includes('does not exist') && (msg.includes('relation') || msg.includes('column'))) {
            return json(200, { records: [] });
        }
        console.error('[assistant-records]', err);
        return json(500, { error: 'Failed to process the request.' });
    }
});
