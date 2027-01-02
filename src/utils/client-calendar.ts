// src/utils/client-calendar.ts
// The Clients page's Calendar card (today and the next 7 days) and the menu Calendar's own events, from the connected Google or Outlook
// calendar (Business Information ▸ Bookings ▸ Your calendar), bookings, class dates and calls the Note
// Taker is booked to join. Rules are in src/config/client-calendar.ts.
//
// ⚠️ Event names are read live, for the person who connected the calendar and nobody else, and are never
// stored, logged or given to a model (privacy.html, Google Calendar). Everyone else gets busy times only.

import { and, asc, eq, gte, inArray, isNull, lte, ne } from 'drizzle-orm';
import { assistantRecords, bookingSettings, bookings, calendarBusy, classSessions, meetingBots, meetingImports, workspaceIntegrations } from '../../db/schema';
import { calendarWindow, fromGoogle, fromGraph, placeInRange, placeOnDays, timed, type CalendarEntry, type CalendarItem, type GoogleItem, type GraphItem } from '../config/client-calendar';
import type { AssistantAccess } from './assistant-access';
import { normaliseEmail } from './audience-contacts';
import { clientsByEmail } from './client-contacts';
import { clientsOfBots } from './client-items';
import { gapi } from './calendar-google';
import { graph, graphTime } from './calendar-microsoft';
import { getFreshAccessToken, IntegrationError } from './workspace-integrations';

type Db = any;
const PAGES = 4;
/** A slow Google or Microsoft shows as "couldn't be read", well inside the function's own time limit. */
const READ_MS = 9_000;

/**
 * none = no calendar connected; ok = event names shown; busy = only busy times are known (a pasted
 * address); private = someone else's calendar, busy times only; reconnect / error = it couldn't be read.
 */
export type CalendarState = 'none' | 'ok' | 'busy' | 'private' | 'reconnect' | 'error';
export interface ClientCalendar { state: CalendarState; today: CalendarItem[]; week: CalendarItem[] }

export async function readGoogleEvents(token: string, from: Date, to: Date): Promise<CalendarEntry[]> {
    const items: GoogleItem[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < PAGES; page++) {
        // maxAttendees=1 returns only the owner's own entry, so no guest is ever read.
        const q = new URLSearchParams({
            timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250', maxAttendees: '1',
            fields: 'nextPageToken,items(summary,status,eventType,location,hangoutLink,start,end,attendees(self,responseStatus),extendedProperties/private)', ...(pageToken ? { pageToken } : {}),
        });
        const res = await gapi(token, `/events?${q}`);
        if (!res.ok) throw new IntegrationError('provider_error', `Google Calendar answered ${res.status}.`, 502);
        const data = await res.json() as { items?: GoogleItem[]; nextPageToken?: string };
        items.push(...(data.items ?? []));
        pageToken = data.nextPageToken;
        if (!pageToken) break;
    }
    return fromGoogle(items);
}

export async function readOutlookEvents(token: string, from: Date, to: Date): Promise<CalendarEntry[]> {
    const items: GraphItem[] = [];
    let next: string | undefined = `/me/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}`
        + '&$select=subject,start,end,isAllDay,isCancelled,showAs,transactionId,location,onlineMeeting,responseStatus&$orderby=start/dateTime&$top=250';
    for (let page = 0; next && page < PAGES; page++) {
        const res = await graph(token, next);
        if (!res.ok) throw new IntegrationError('provider_error', `Outlook calendar answered ${res.status}.`, 502);
        const data = await res.json() as { value?: GraphItem[]; '@odata.nextLink'?: string };
        items.push(...(data.value ?? []));
        next = data['@odata.nextLink'];
    }
    return fromGraph(items, graphTime);
}

async function ownEvents(db: Db, orgId: number, userId: number, impersonating: boolean, from: Date, to: Date): Promise<{ state: CalendarState; entries: CalendarEntry[] }> {
    const [conn] = await db.select({ provider: workspaceIntegrations.provider, status: workspaceIntegrations.status, connectedBy: workspaceIntegrations.connectedBy })
        .from(workspaceIntegrations).where(and(eq(workspaceIntegrations.organisationId, orgId), inArray(workspaceIntegrations.provider, ['google_calendar', 'outlook_calendar'])))
        .orderBy(asc(workspaceIntegrations.status)).limit(1);
    const busy = async (state: CalendarState) => {
        const rows = await db.select({ start: calendarBusy.startsAt, end: calendarBusy.endsAt }).from(calendarBusy)
            .where(and(eq(calendarBusy.organisationId, orgId), isNull(calendarBusy.resourceId), gte(calendarBusy.endsAt, from), lte(calendarBusy.startsAt, to))).orderBy(asc(calendarBusy.startsAt)).limit(500);
        return { state, entries: rows.flatMap((r: any) => timed({ title: 'Busy', start: new Date(r.start), end: new Date(r.end), source: 'busy' }) ?? []) };
    };
    if (!conn) {
        const [st] = await db.select({ host: bookingSettings.busyCalendarHost }).from(bookingSettings).where(eq(bookingSettings.organisationId, orgId)).limit(1);
        return st?.host ? busy('busy') : { state: 'none', entries: [] };
    }
    if (impersonating || conn.connectedBy !== userId) return busy('private');
    if (conn.status !== 'active') return { state: 'reconnect', entries: [] };
    try {
        const read = getFreshAccessToken(db, orgId, conn.provider)
            .then(({ accessToken }) => (conn.provider === 'google_calendar' ? readGoogleEvents : readOutlookEvents)(accessToken, from, to));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_ok, fail) => { timer = setTimeout(() => fail(new Error('too slow')), READ_MS); });
        return { state: 'ok', entries: await Promise.race([read, late]).finally(() => clearTimeout(timer)) };
    } catch (err) {
        const lost = err instanceof IntegrationError && (err.code === 'not_connected' || err.code === 'refresh_failed');
        // The status only: a provider's error can quote an event.
        console.error('[client-calendar] calendar unreadable (non-fatal)', { orgId, provider: conn.provider, code: err instanceof IntegrationError ? err.code : 'error' });
        return { state: lost ? 'reconnect' : 'error', entries: [] };
    }
}

interface Who { userId: number; impersonating: boolean; access: AssistantAccess }

async function loadEntries(db: Db, orgId: number, who: Who, from: Date, to: Date): Promise<{ state: CalendarState; entries: CalendarEntry[] }> {
    const [own, booked, classes, bots] = await Promise.all([
        ownEvents(db, orgId, who.userId, who.impersonating, from, to),
        db.select({ kind: bookings.kind, what: bookings.serviceName, who: bookings.customerName, email: bookings.customerEmail, status: bookings.status, start: bookings.startsAt, end: bookings.endsAt, url: bookings.meetingUrl })
            .from(bookings).where(and(eq(bookings.organisationId, orgId), inArray(bookings.status, ['pending', 'confirmed']), gte(bookings.endsAt, from), lte(bookings.startsAt, to))).orderBy(asc(bookings.startsAt)).limit(500),
        db.select({ title: classSessions.title, start: classSessions.startsAt, end: classSessions.endsAt, url: classSessions.meetingUrl })
            .from(classSessions).where(and(eq(classSessions.organisationId, orgId), eq(classSessions.status, 'scheduled'), gte(classSessions.endsAt, from), lte(classSessions.startsAt, to))).orderBy(asc(classSessions.startsAt)).limit(500),
        db.select({ id: meetingBots.id, status: meetingBots.status, recordId: assistantRecords.id, approval: assistantRecords.approvalStatus, title: meetingBots.title, at: meetingBots.joinAt, url: meetingBots.meetingUrl, assistantId: meetingBots.aiAssistantId })
            .from(meetingBots).leftJoin(meetingImports, eq(meetingImports.id, meetingBots.importId)).leftJoin(assistantRecords, eq(assistantRecords.id, meetingImports.recordId))
            .where(and(eq(meetingBots.organisationId, orgId), ne(meetingBots.status, 'cancelled'), gte(meetingBots.joinAt, from), lte(meetingBots.joinAt, to))).orderBy(asc(meetingBots.joinAt)).limit(300),
    ]);
    const clientBy = booked.length ? await clientsByEmail(db, orgId).catch(() => new Map<string, number>()) : new Map<string, number>();
    const chosen = await clientsOfBots(db, orgId, bots.map((m: any) => m.id)).catch(() => new Map<number, number | null>());
    const entries: Array<CalendarEntry | null> = [
        ...own.entries,
        // A place on a class is counted by the class itself.
        ...booked.filter((b: any) => b.kind !== 'class').map((b: any) => timed({
            title: `${b.what || (b.kind === 'stay' ? 'Stay' : b.kind === 'table' ? 'Table' : 'Booking')}: ${b.who}${b.status === 'pending' ? ' (not confirmed yet)' : ''}`,
            start: new Date(b.start), end: new Date(b.end), joinUrl: b.url, source: 'booking', clientId: clientBy.get(normaliseEmail(b.email) ?? ''),
        })),
        ...classes.map((c: any) => timed({ title: c.title, start: new Date(c.start), end: new Date(c.end), joinUrl: c.url, source: 'class' })),
        ...bots.filter((m: any) => m.assistantId === null || who.access === null || who.access.includes(m.assistantId))
            .map((m: any) => timed({ 
                title: m.title || 'Call with the Note Taker', start: new Date(m.at), end: new Date(new Date(m.at).getTime() + 60_000), joinUrl: m.url, source: 'notes', clientId: chosen.get(m.id),
                visit: { botId: m.id, status: m.status, recordId: m.recordId ?? null, waiting: m.approval === 'pending_approval' },
            })),
    ];
    return { state: own.state, entries: entries.filter((e): e is CalendarEntry => !!e) };
}

export async function loadClientCalendar(db: Db, orgId: number, who: Who, today: string): Promise<ClientCalendar> {
    const { from, to } = calendarWindow(today);
    const r = await loadEntries(db, orgId, who, from, to);
    return { state: r.state, ...placeOnDays(r.entries, today) };
}

/** The same events for any dates, for the menu Calendar. */
export async function loadCalendarRange(db: Db, orgId: number, who: Who, first: string, last: string): Promise<{ state: CalendarState; items: CalendarItem[] }> {
    const { from, to } = calendarWindow(first, last);
    const r = await loadEntries(db, orgId, who, from, to);
    return { state: r.state, items: placeInRange(r.entries, first, last) };
}
