// src/utils/scenario-engine.ts
// Integration Scenario Library — the shared engine used by the outbound job processor
// (process-scenario-jobs.ts), the inbound feedback loop (process-webhook-events.ts) and
// the suppression sync (suppression-sync.ts).
//
// The library reuses existing primitives: workspace_integrations for the OAuth grant,
// the sync-action ACTION_HANDLERS registry for outbound execution, and webhook_events
// for inbound intake. This module only adds the recipe glue: enqueue a trigger, match
// enabled recipes, and map BMS fields ⇆ external fields per the user's stored JSONB map.
//
// Design: docs/integration-scenario-library-plan.md.

import { and, eq } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { activeScenarios, integrationScenarios, scenarioJobs } from '../../db/schema';

type Db = ReturnType<typeof getDb>;

// Canonical BMS outbound trigger events (extend as new triggers are added).
export type TriggerEvent = 'lead.status_changed';

// Scenario types the outbound job processor dispatches. Both are gated by the recipe's
// trigger_config.when, so a QUALIFIED job matches only lead recipes and a MEETING_BOOKED
// job matches only meeting recipes even though they share the 'lead.status_changed' event.
export const OUTBOUND_SCENARIO_TYPES = new Set(['handoff_push', 'meeting_handoff']);

export interface TriggerSubject {
    recordType: string;                  // 'lead'
    recordId?: number;                   // assistant_records.id / discovered_leads.id
    newStatus?: string;                  // 'QUALIFIED' | 'MEETING_BOOKED' | 'CLOSED_WON' | 'CLOSED_LOST'
    // Flat bag of BMS canonical fields recipes map FROM (e.g. company, contactEmail, aiSummary).
    fields: Record<string, unknown>;
    // Run only these action types (a retry of one hand-off, e.g. "Send the follow-up now" on a meeting
    // whose follow-up was not sent). Absent = every matching recipe.
    onlyActions?: string[];
    // Run everything but these (the follow-up email, when it was left unticked on the meeting).
    exceptActions?: string[];
    // Server-owned: webhook recipes THIS job has already POSTed (webhook-handoff-once.ts), so a retry of
    // the job skips them. Never set when queueing.
    webhooksSent?: string[];
}

/** The recipes to run, without the ones this job was told to leave out. Pure. */
export function withoutExcepted<T extends { scenario: { actionType: string | null } }>(matches: T[], subject: Pick<TriggerSubject, 'exceptActions'>): T[] {
    const out = subject.exceptActions;
    return Array.isArray(out) ? matches.filter((m) => !out.includes(m.scenario.actionType ?? '')) : matches;
}

/** Normalise a domain the SAME way discovered_leads does: lowercase, strip protocol,
 *  path and a leading www. Shared by the suppression sync and the discovery guard. */
export function normaliseDomain(input: string): string {
    return String(input)
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .replace(/\/.*$/, '')
        .replace(/[^a-z0-9.-]/g, '');
}

/**
 * Enqueue an outbound scenario job. Call this at the BMS write-path seam where a lead
 * changes status (e.g. the Review Queue approval handler). Fire-and-forget by design:
 * it never throws into the caller — a failed enqueue must never fail the user's action.
 */
export async function enqueueScenarioTrigger(
    db: Db,
    input: { organisationId: number; assistantId: number | null; triggerEvent: TriggerEvent; subject: TriggerSubject },
): Promise<void> {
    try {
        await db.insert(scenarioJobs).values({
            jobId: `scn_${input.organisationId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            organisationId: input.organisationId,
            assistantId: input.assistantId ?? null,
            triggerEvent: input.triggerEvent,
            subject: input.subject as unknown as Record<string, unknown>,
            status: 'queued',
        });
    } catch (err) {
        console.error('[scenario-engine] enqueue failed (non-fatal):', err);
    }
}

// ── Recipe matching ─────────────────────────────────────────────────────────────

export interface MatchedScenario {
    active: typeof activeScenarios.$inferSelect;
    scenario: typeof integrationScenarios.$inferSelect;
}

interface TriggerConfig { on?: string; when?: string[] }

/**
 * Resolve the enabled outbound recipes that should fire for a job: the tenant's
 * active_scenarios (scoped to the job's assistant) whose scenario is an outbound/two-way
 * handoff and whose trigger_config matches the event + status. Filtering the `when`
 * array is done in JS (small N per assistant) rather than a jsonb query for clarity.
 */
export async function getMatchingOutboundScenarios(
    db: Db,
    organisationId: number,
    assistantId: number | null,
    triggerEvent: string,
    newStatus: string | undefined,
): Promise<MatchedScenario[]> {
    const where = assistantId != null
        ? and(eq(activeScenarios.organisationId, organisationId), eq(activeScenarios.isEnabled, true), eq(activeScenarios.assistantId, assistantId))
        : and(eq(activeScenarios.organisationId, organisationId), eq(activeScenarios.isEnabled, true));

    const rows = await db
        .select({ active: activeScenarios, scenario: integrationScenarios })
        .from(activeScenarios)
        .innerJoin(integrationScenarios, eq(activeScenarios.scenarioId, integrationScenarios.id))
        .where(where);

    return rows.filter(({ scenario }) => {
        if (scenario.direction !== 'outbound' && scenario.direction !== 'two_way') return false;
        if (!OUTBOUND_SCENARIO_TYPES.has(scenario.scenarioType)) return false;
        const cfg = (scenario.triggerConfig ?? {}) as TriggerConfig;
        if (cfg.on && cfg.on !== triggerEvent) return false;
        if (Array.isArray(cfg.when) && cfg.when.length > 0) {
            return newStatus != null && cfg.when.includes(newStatus);
        }
        return true;
    });
}

// ── Field mapping ───────────────────────────────────────────────────────────────

interface DiffFieldOut { fieldName: string; propertyName: string; newValue: unknown }

/**
 * Build the `data_diff_view`-shaped payload that the record-update ACTION_HANDLERS
 * (hubspot_update_record / salesforce_update_record) consume, applying the user's
 * field map: fieldMappings maps a BMS field name → the external property name.
 * Identity fields (recordName/recordEmail/objectType) are taken from the subject.
 */
export function buildDiffPayload(
    subject: TriggerSubject,
    fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    const f = subject.fields ?? {};
    const fields: DiffFieldOut[] = Object.entries(fieldMappings)
        .filter(([bmsField]) => f[bmsField] !== undefined && f[bmsField] !== null && f[bmsField] !== '')
        .map(([bmsField, propertyName]) => ({
            fieldName: bmsField,
            propertyName: String(propertyName),
            newValue: f[bmsField],
        }));

    return {
        recordName: f.company ?? f.companyName ?? f.contactName ?? f.name ?? '',
        recordEmail: f.contactEmail ?? f.email ?? '',
        objectType: (f.contactEmail ?? f.email) ? 'contact' : 'company',
        fields,
    };
}

/**
 * Build a flat mapped object for the Tier-2 universal webhook: each mapped BMS field is
 * emitted under its external key, plus a small standard envelope so downstream Zapier /
 * Make scenarios have stable context.
 */
export function buildWebhookPayload(
    subject: TriggerSubject,
    fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    const f = subject.fields ?? {};
    const mapped: Record<string, unknown> = {};
    for (const [bmsField, externalKey] of Object.entries(fieldMappings)) {
        if (f[bmsField] !== undefined) mapped[String(externalKey)] = f[bmsField];
    }
    return {
        event: 'lead.status_changed',
        status: subject.newStatus ?? null,
        recordType: subject.recordType,
        recordId: subject.recordId ?? null,
        data: mapped,
    };
}

/** The meeting webhook's recipe (Note Taker → "Send to another app"). */
export const MEETING_WEBHOOK_RECIPE = 'universal_webhook_meeting';

/**
 * The meeting webhook's body: one fixed, meeting-shaped event, so there is nothing to map (2026-11-18 webhook test:
 * the CRM-style mapping sent only the summary text, the title as "company", and the event "lead.status_changed" —
 * no action items, decisions, risks or attendees, so a Zap couldn't make a task per action item). Pure.
 */
export function buildMeetingWebhookPayload(subject: TriggerSubject, approvedAt: Date): Record<string, unknown> {
    const f = subject.fields ?? {};
    const str = (v: unknown, max = 5000): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : [])
        .map((x) => str(x, 1000)).filter((x): x is string => !!x);
    const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : [])
        .filter((x) => x && typeof x === 'object') as Record<string, unknown>[];
    return {
        event: 'meeting.approved',
        meeting: {
            id: subject.recordId ?? null,
            title: str(f.meetingTitle, 300),
            summary: str(f.meetingSummary),
            decisions: list(f.decisionsMade),
            risks: list(f.identifiedRisks),
            actionItems: rows(f.tasks).map((t) => ({
                description: str(t.description, 1000),
                owner: str(t.assignee, 200),
                due: str(t.dueDate, 100),
            })).filter((t) => t.description),
            attendees: rows(f.attendees).map((a) => ({
                name: str(a.name, 200),
                email: typeof a.email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email.trim()) ? a.email.trim() : null,
            })).filter((a) => a.name || a.email),
            meetingTime: str(f.meetingTime, 100),
            meetingLink: str(f.meetingLink, 1000),
            approvedAt: approvedAt.toISOString(),
        },
    };
}

// Action handlers whose payload is a meeting summary (summary + action items) rather than a
// record-update diff. Meeting handoff recipes can target these instead of a CRM.
const SUMMARY_ACTIONS = new Set(['slack_post_summary', 'notion_create_page']);

// Action handlers whose payload is an outbound email (recipients + subject + body) rather
// than a diff or a summary. The meeting follow-up recipe targets this.
const EMAIL_ACTIONS = new Set(['email_meeting_followup']);

// Action handlers that create one PM ticket per approved action item (Jira / Asana). Their
// payload carries the meeting record id + the recipe's target config; the tasks themselves are
// read from the action_items ledger inside the handler (not passed here) so it always syncs
// live DB state and retries are exact. See docs/meeting-note-taker-phase3-plan.md.
const TASK_ACTIONS = new Set(['jira_create_tasks', 'asana_create_tasks']);

interface SummaryTask { description?: unknown; assignee?: unknown; dueDate?: unknown }

/**
 * Build the meeting-summary payload the slack_post_summary / notion_create_page handlers
 * consume. Summary + action items come from the subject's meeting fields; `channel` is an
 * optional config value stored on the recipe's field map (fieldMappings.channel).
 */
export function buildSummaryPayload(
    subject: TriggerSubject,
    fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    const f = subject.fields ?? {};
    const rawTasks = Array.isArray(f.tasks) ? f.tasks : Array.isArray(f.actionItems) ? f.actionItems : [];
    const tasks = (rawTasks as SummaryTask[]).filter((t) => t && typeof t === 'object' && t.description);
    return {
        meetingSummary: f.meetingSummary ?? f.aiSummary ?? '',
        title: f.meetingTitle ?? f.company ?? f.title ?? '',
        tasks,
        ...(typeof fieldMappings.channel === 'string' ? { channel: fieldMappings.channel } : {}),
    };
}

interface AttendeeIn { name?: unknown; email?: unknown }

/**
 * Build the outbound-email payload the email_meeting_followup handler consumes: the attendee
 * recipient list and the reviewed subject/body draft. Recipients come from the meeting's `attendees[{name,email}]`
 * (emails the user filled in on the inbox card); a single `contactEmail` is the fallback.
 */
export function buildEmailPayload(
    subject: TriggerSubject,
    _fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    const f = subject.fields ?? {};
    const attendees = Array.isArray(f.attendees) ? (f.attendees as AttendeeIn[]) : [];
    const recipients = attendees
        .map((a) => (a && typeof a === 'object' && typeof a.email === 'string' ? a.email.trim() : ''))
        .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    if (recipients.length === 0 && typeof f.contactEmail === 'string' && f.contactEmail.includes('@')) {
        recipients.push(f.contactEmail.trim());
    }

    const draft = (f.followupEmail && typeof f.followupEmail === 'object') ? f.followupEmail as Record<string, unknown> : {};
    const draftSubject = typeof draft.subject === 'string' ? draft.subject.trim() : '';
    const meetingTitle = typeof f.meetingTitle === 'string' ? f.meetingTitle.trim() : '';
    const emailSubject = draftSubject || (meetingTitle ? `Follow-up: ${meetingTitle}` : 'Meeting follow-up');
    const body = typeof draft.body === 'string' && draft.body.trim()
        ? draft.body
        : (typeof f.meetingSummary === 'string' ? f.meetingSummary : '');

    return {
        to: recipients,
        subject: emailSubject,
        body,
        // The meeting id lets the handler stamp which inbox it went from (or that it was not sent).
        meetingRecordId: subject.recordId ?? null,
    };
}

/**
 * Build the payload the create_tasks handlers (jira/asana) consume: the meeting record id the
 * action_items ledger is keyed by, plus the recipe's stored target config (which project / issue
 * type to file into). The task rows are NOT included — the handler reads them from action_items.
 */
export function buildTasksPayload(
    subject: TriggerSubject,
    fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    const m = fieldMappings ?? {};
    return {
        meetingRecordId: subject.recordId ?? null,
        // Jira: the project key + issue type to file into. Asana: the destination project gid.
        projectKey: typeof m.projectKey === 'string' ? m.projectKey : undefined,
        issueType: typeof m.issueType === 'string' ? m.issueType : undefined,
        asanaProjectGid: typeof m.asanaProjectGid === 'string' ? m.asanaProjectGid : undefined,
    };
}

/**
 * Resolve the payload an ACTION_HANDLERS entry expects. Summary actions get the meeting
 * summary shape; email actions get the recipients+subject+body shape; task actions get the
 * meeting-record + target-config shape; everything else (CRM record updates) gets the
 * field-mapped diff shape.
 */
export function buildActionPayload(
    actionType: string,
    subject: TriggerSubject,
    fieldMappings: Record<string, unknown>,
): Record<string, unknown> {
    if (EMAIL_ACTIONS.has(actionType)) return buildEmailPayload(subject, fieldMappings);
    if (TASK_ACTIONS.has(actionType)) return buildTasksPayload(subject, fieldMappings);
    return SUMMARY_ACTIONS.has(actionType)
        ? buildSummaryPayload(subject, fieldMappings)
        : buildDiffPayload(subject, fieldMappings);
}
