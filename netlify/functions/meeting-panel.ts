// netlify/functions/meeting-panel.ts
// One meeting, for the panel that opens from the Calendar and Review (src/components/meeting-panel.js): who it is for,
// the Note Taker's visit, and the minutes. Everything else the panel does goes where it always has: the Note Taker to
// meeting-bots.ts, approving and editing to assistant-records.ts.
//
//   GET  ?recordId=N | ?botId=N | (neither: a call with no Note Taker yet)
//        → { canEdit, clients: [{ id, name }] | null, clientId, chosen, noteTaker, bot, minutes }
//        clients  = null where the Clients page is off
//        clientId = the client chosen (`chosen`, when null means "No client"), or the one the minutes' name gives
//   POST { action: 'set_client', recordId? | botId?, clientId | null } → { ok }   (its tasks move too)
//
// An event from a connected calendar is never sent here: the page already holds its name (privacy.html).

import { withLambda } from '@netlify/aws-lambda-compat';
import { and, asc, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { aiAssistants, assistantRecords, masterAssistants, meetingBots, meetingImports, workClients } from '../../db/schema';
import { ClientWorkError, cleanId } from '../../src/config/client-work';
import { clientsOfBots, peekMeetingClient, setMeetingClient } from '../../src/utils/client-items';
import { isClientWorkEnabled } from '../../src/utils/client-work';
import { canAccessAssistant } from '../../src/utils/assistant-access';
import { isFeatureEnabled } from '../../src/utils/feature-flags';
import { connectedMailbox } from '../../src/utils/mailbox-connected';
import { MEETING_BOT_ZOOM_FLAG } from '../../src/utils/meeting-bot';
import { botView, hasAcceptedBotDpa, hasAcceptedBotTerms, meetingBotAvailable } from '../../src/utils/meeting-bot-db';
import { loadMeetingSendTargets, meetingSendLabel } from '../../src/utils/meeting-send-to';
import { getTaskCosts, getUpcomingTaskCosts } from '../../src/utils/task-costs';
import { requireTenant } from '../../src/utils/tenant';
import { getIntegration } from '../../src/utils/workspace-integrations';

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const WRITE_ROLES = ['owner', 'admin', 'member'];
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export default withLambda(async (event) => {
    if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed.' });
    const db = getDb();
    const ctx = await requireTenant(event, db);
    if ('error' in ctx) return ctx.error;
    const { organisationId: orgId, userId, assistantAccess: access } = ctx;
    const canEdit = WRITE_ROLES.includes(ctx.role) && !ctx.impersonation;
    const may = (id: number | null) => id !== null && canAccessAssistant(access, id);
    const gone = () => json(404, { error: 'That meeting could not be found.' });

    try {
        const clientWork = await isClientWorkEnabled(orgId);
        if (event.httpMethod === 'POST') {
            if (!canEdit) return json(403, { error: 'You can view this meeting but not change it.' });
            let body: Record<string, unknown>;
            try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
            if (body?.action !== 'set_client') return json(400, { error: 'Unknown action.' });
            if (!clientWork) return json(404, { error: 'The Clients page isn’t switched on for this workspace.', code: 'off' });
            await setMeetingClient(db, orgId, body, access);
            return json(200, { ok: true });
        }

        const q = event.queryStringParameters ?? {};
        let recordId = cleanId(q.recordId);
        const askedBot = cleanId(q.botId);
        const visits = db.select({ bot: meetingBots, recordId: meetingImports.recordId, status: meetingImports.status, skipReason: meetingImports.skipReason, lastError: meetingImports.lastError })
            .from(meetingBots).leftJoin(meetingImports, eq(meetingImports.id, meetingBots.importId));
        const [visit] = askedBot ? await visits.where(and(eq(meetingBots.id, askedBot), eq(meetingBots.organisationId, orgId))).limit(1)
            : recordId ? await visits.where(and(eq(meetingImports.recordId, recordId), eq(meetingBots.organisationId, orgId))).limit(1) : [];
        if (askedBot && (!visit || !may(visit.bot.aiAssistantId))) return gone();
        if (askedBot) recordId = visit.recordId;
        const [rec] = recordId ? await db.select().from(assistantRecords)
            .where(and(eq(assistantRecords.id, recordId), eq(assistantRecords.organisationId, orgId), eq(assistantRecords.recordType, 'meeting'))).limit(1) : [];
        if (q.recordId && (!rec || !may(rec.aiAssistantId))) return gone();

        const [clients, team] = await Promise.all([
            clientWork ? db.select({ id: workClients.id, name: workClients.name, status: workClients.status }).from(workClients).where(eq(workClients.organisationId, orgId)).orderBy(asc(workClients.name)) : null,
            db.select({ id: aiAssistants.id, name: aiAssistants.name }).from(aiAssistants).innerJoin(masterAssistants, eq(masterAssistants.id, aiAssistants.masterAssistantId))
                .where(and(eq(aiAssistants.organisationId, orgId), eq(masterAssistants.roleKey, 'meeting_note_taker'), sql`${aiAssistants.lifecycleStatus} IS DISTINCT FROM 'archived'`)).orderBy(asc(aiAssistants.id)),
        ]);
        let clientId: number | null = null; let chosen = false;
        if (clientWork && rec) ({ clientId, chosen } = await peekMeetingClient(db, orgId, rec.id));
        else if (clientWork && visit) { const of = await clientsOfBots(db, orgId, [visit.bot.id]); chosen = of.has(visit.bot.id); clientId = of.get(visit.bot.id) ?? null; }

        // Whether it could still be sent in, asked only for a meeting that isn't written up.
        const nt = rec ? undefined : team.find((a) => may(a.id));
        let noteTaker = null;
        if (nt && await meetingBotAvailable(db, orgId)) {
            const [dpa, terms, costs, upcoming, zoomOn] = await Promise.all([hasAcceptedBotDpa(db, orgId), hasAcceptedBotTerms(db, userId), getTaskCosts(), getUpcomingTaskCosts(), isFeatureEnabled(orgId, MEETING_BOT_ZOOM_FLAG)]);
            const next = upcoming.meeting_bot_call ?? null;
            noteTaker = {
                id: nt.id, name: nt.name || 'Your Note Taker', zoom: zoomOn && (await getIntegration(db, orgId, 'zoom'))?.status === 'active',
                tasksPer5Min: costs.weights.meeting_bot_call, nextTasksPer5Min: next ? { units: next.units, from: next.from } : null,
                why: !dpa ? 'An owner or admin needs to accept the updated Data Processing Agreement first.' : !terms ? 'Accept the updated Terms of Service first: reload the page to see them.' : '',
            };
        }

        let minutes = null;
        if (rec) {
            const d = (rec.data && typeof rec.data === 'object' ? rec.data : {}) as Record<string, any>;
            const waiting = rec.approvalStatus === 'pending_approval';
            const [targets, mailbox] = await Promise.all([loadMeetingSendTargets(db, orgId, rec.aiAssistantId), connectedMailbox(db, orgId).catch(() => null)]);
            minutes = {
                id: rec.id, assistantId: rec.aiAssistantId, title: rec.title, approvalStatus: rec.approvalStatus, at: rec.createdAt,
                summary: text(d.summary ?? d.meetingSummary ?? d.notes),
                decisions: list(d.decisionsMade ?? d.decisions).filter((x) => typeof x === 'string'),
                risks: list(d.identifiedRisks ?? d.risks).filter((x) => typeof x === 'string'),
                // Whole, so what the panel sends back keeps every field of each task.
                tasks: list(d.tasks ?? d.actionItems).filter((t: any) => t && typeof t === 'object' && text(t.description).trim()),
                attendees: list(d.attendees).flatMap((a: any) => (a && typeof a === 'object' ? [{ name: text(a.name), email: text(a.email) }] : [])),
                followup: {
                    on: targets.includes('email_meeting_followup'), mailbox: !!mailbox, sent: !!d.followupSentVia,
                    subject: text(d.followupEmail?.subject), body: text(d.followupEmail?.body),
                },
                // Where approving sends them, apart from the email.
                sendsTo: waiting ? targets.filter((t) => t !== 'email_meeting_followup').map(meetingSendLabel) : [],
            };
        }
        return json(200, {
            canEdit, clientId, chosen, noteTaker, minutes,
            // A past client stays in the list only while this meeting is theirs.
            clients: clients ? clients.filter((c) => c.status === 'active' || c.id === clientId).map((c) => ({ id: c.id, name: c.name })) : null,
            bot: visit ? botView(visit.bot, visit.recordId ?? null, visit.bot.importId ? { status: visit.status ?? null, skipReason: visit.skipReason ?? null, lastError: visit.lastError ?? null } : null) : null,
        });
    } catch (err) {
        if (err instanceof ClientWorkError) return json(err.status, { error: err.message });
        console.error('[meeting-panel] failed', err instanceof Error ? err.message : err);
        return json(500, { error: 'The meeting couldn’t be opened just now. Please try again.' });
    }
});
