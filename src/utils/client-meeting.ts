// src/utils/client-meeting.ts
// A meeting made from the menu Calendar, in the calendar of the person who connected it and by nobody else. Google or
// Microsoft sends the invitations, as if they had made it there. Rules: src/config/client-meeting.ts.
//
// ⚠️ The name, guests and message are never stored or logged here. The Note Taker is sent separately, by the page,
// through netlify/functions/meeting-bots.ts (the one way a bot is sent).

import { and, asc, eq, inArray } from 'drizzle-orm';
import { calendarBusy, workspaceIntegrations } from '../../db/schema';
import { googleMeeting, googleMeetingId, graphMeeting, meetingStarts, readMeeting, teamsProvider, zoomMeeting } from '../config/client-meeting';
import { ClientWorkError } from '../config/client-work';
import { gapi, meetLinkOf } from './calendar-google';
import { graph } from './calendar-microsoft';
import { isFeatureEnabled } from './feature-flags';
import { MEETING_BOT_ZOOM_FLAG } from './meeting-bot';
import { getFreshAccessToken, getIntegration, IntegrationError } from './workspace-integrations';
import { zoomCanMakeMeetings, zoomMeetingNumber } from './zoom-bot';

type Db = any;
export interface MeetingWho { userId: number; impersonating: boolean }
/** none = nothing connected; private = connected by someone else; reconnect = its sign-in has stopped working. */
/** off = not switched on here; connect = never connected; reconnect = signed out, or connected before it could make meetings. */
export type ZoomState = 'off' | 'connect' | 'private' | 'reconnect' | 'ok';
export interface MeetingOptions { state: 'none' | 'private' | 'reconnect' | 'ok'; provider: 'google' | 'outlook' | null; video: string | null; zoom: ZoomState }

export interface MeetingDeps { token: (db: Db, orgId: number, provider: string) => Promise<string>; google: typeof gapi; outlook: typeof graph; wait: (ms: number) => Promise<void>;
    zoomOn: (orgId: number) => Promise<boolean>; zoomRow: (db: Db, orgId: number) => Promise<{ status: string; connectedBy: number | null; scopes: string | null } | null>; zoom: (token: string, body: unknown) => Promise<Response> }
const REAL: MeetingDeps = {
    token: async (db, orgId, provider) => (await getFreshAccessToken(db, orgId, provider as 'google_calendar')).accessToken,
    google: gapi, outlook: graph, wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    zoomOn: (orgId) => isFeatureEnabled(orgId, MEETING_BOT_ZOOM_FLAG), zoomRow: (db, orgId) => getIntegration(db, orgId, 'zoom'),
    zoom: (token, body) => fetch('https://api.zoom.us/v2/users/me/meetings', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }),
};

async function connection(db: Db, orgId: number, who: MeetingWho): Promise<{ state: MeetingOptions['state']; provider: string | null }> {
    const [c] = await db.select({ provider: workspaceIntegrations.provider, status: workspaceIntegrations.status, by: workspaceIntegrations.connectedBy })
        .from(workspaceIntegrations).where(and(eq(workspaceIntegrations.organisationId, orgId), inArray(workspaceIntegrations.provider, ['google_calendar', 'outlook_calendar'])))
        .orderBy(asc(workspaceIntegrations.status)).limit(1);
    if (!c) return { state: 'none', provider: null };
    if (who.impersonating || c.by !== who.userId) return { state: 'private', provider: null };
    return { state: c.status === 'active' ? 'ok' : 'reconnect', provider: c.provider };
}

/** Only on the Zoom account of the person making the meeting: they are its host. */
async function zoomState(db: Db, orgId: number, who: MeetingWho, d: MeetingDeps): Promise<ZoomState> {
    if (!(await d.zoomOn(orgId))) return 'off';
    const z = await d.zoomRow(db, orgId);
    if (!z) return 'connect';
    if (who.impersonating || z.connectedBy !== who.userId) return 'private';
    return z.status === 'active' && zoomCanMakeMeetings(z.scopes) ? 'ok' : 'reconnect';
}

async function outlookVideo(token: string, d: MeetingDeps): Promise<string | null> {
    const res = await d.outlook(token, '/me/calendar?$select=allowedOnlineMeetingProviders');
    return res.ok ? teamsProvider((await res.json() as { allowedOnlineMeetingProviders?: unknown }).allowedOnlineMeetingProviders) : null;
}

/** What the form can offer: whose calendar it goes in, and whether that calendar can make a video link. */
export async function meetingOptions(db: Db, orgId: number, who: MeetingWho, d: MeetingDeps = REAL): Promise<MeetingOptions> {
    const c = await connection(db, orgId, who);
    if (c.state !== 'ok') return { state: c.state, provider: null, video: null, zoom: 'off' };
    const zoom = await zoomState(db, orgId, who, d);
    if (c.provider === 'google_calendar') return { state: 'ok', provider: 'google', video: 'Google Meet', zoom };
    try {
        return { state: 'ok', provider: 'outlook', video: (await outlookVideo(await d.token(db, orgId, c.provider!), d)) ? 'Microsoft Teams' : null, zoom };
    } catch (err) {
        if (err instanceof IntegrationError && ['not_connected', 'refresh_failed'].includes(err.code)) return { state: 'reconnect', provider: null, video: null, zoom };
        return { state: 'ok', provider: 'outlook', video: null, zoom };
    }
}

const SAY: Record<'none' | 'private' | 'reconnect', string> = {
    none: 'Connect your Google or Outlook calendar first, under Business Information ▸ Bookings.',
    private: 'Someone else connected this workspace’s calendar, so only they can add meetings to it.',
    reconnect: 'Your calendar needs connecting again, under Business Information ▸ Bookings.',
};

const ZOOM_AGAIN = 'Connect Zoom again, so it can make the link.';

/**
 * The first half of a Zoom meeting: its link, which the form then sends back with create_meeting. Two steps, because Zoom
 * can't tell a second press from a second meeting: the form keeps the link, so a retry makes neither twice.
 */
export async function createZoomLink(db: Db, orgId: number, who: MeetingWho, body: Record<string, unknown>, now = new Date(), d: MeetingDeps = REAL): Promise<{ joinUrl: string }> {
    const m = readMeeting({ ...body, where: 'zoom' }, now);
    const c = await connection(db, orgId, who);
    if (c.state !== 'ok') throw new ClientWorkError(SAY[c.state], 409);
    const state = await zoomState(db, orgId, who, d);
    if (state !== 'ok') throw new ClientWorkError(state === 'private' ? 'Someone else connected this workspace’s Zoom, so only they can make its links.' : state === 'off' ? 'Zoom links aren’t switched on here yet.' : ZOOM_AGAIN, 409);
    try {
        const res = await d.zoom(await d.token(db, orgId, 'zoom'), zoomMeeting(m));
        const j = await res.json().catch(() => ({})) as { join_url?: unknown; code?: unknown };
        if (!res.ok) {
            console.error('[client-meeting] zoom refused', { orgId, status: res.status, code: typeof j.code === 'number' ? j.code : null });
            // 4711: the connection doesn't carry the permission.
            throw new ClientWorkError(res.status === 401 || j.code === 4711 ? ZOOM_AGAIN : 'Zoom couldn’t make the meeting just now. Nobody has been invited. Please try again.', res.status === 401 || j.code === 4711 ? 409 : 502);
        }
        if (typeof j.join_url !== 'string' || !zoomMeetingNumber(j.join_url)) throw new ClientWorkError('Zoom didn’t give a link. Nobody has been invited. Please try again.', 502);
        return { joinUrl: j.join_url };
    } catch (err) {
        if (err instanceof ClientWorkError) throw err;
        if (err instanceof IntegrationError && ['not_connected', 'refresh_failed'].includes(err.code)) throw new ClientWorkError(ZOOM_AGAIN, 409);
        console.error('[client-meeting] zoom failed', { orgId, code: err instanceof IntegrationError ? err.code : 'error' });
        throw new ClientWorkError('Zoom didn’t answer in time. Nobody has been invited. Please try again.', 502);
    }
}

/** starts = the dates the Note Taker can be booked for; only the first, unless it repeats. */
// `start` is for a page opened before `starts` existed: without it that page would send the Note Taker in at once.
export interface MadeMeeting { start: string; starts: string[]; joinUrl: string | null; guests: number; warning?: string }

export async function createMeeting(db: Db, orgId: number, who: MeetingWho, body: Record<string, unknown>, now = new Date(), d: MeetingDeps = REAL): Promise<MadeMeeting> {
    const m = readMeeting(body, now);
    if (m.where === 'zoom') throw new ClientWorkError('Please close this and try again.');
    const c = await connection(db, orgId, who);
    if (c.state !== 'ok') throw new ClientWorkError(SAY[c.state], 409);
    const refused = (name: string, status: number) => {
        console.error('[client-meeting] not made', { orgId, provider: c.provider, status });
        return new ClientWorkError(status === 400 ? `${name} didn’t accept that meeting. Check the guests’ addresses and try again.` : `${name} couldn’t add the meeting just now. Please try again.`, 502);
    };
    let joinUrl = m.link;
    try {
        const token = await d.token(db, orgId, c.provider!);
        if (c.provider === 'google_calendar') {
            let res = await d.google(token, '/events?conferenceDataVersion=1&sendUpdates=all', { method: 'POST', body: JSON.stringify(googleMeeting(m)) });
            // Already made by an earlier press whose answer never arrived.
            if (res.status === 409) res = await d.google(token, `/events/${googleMeetingId(m)}?fields=hangoutLink,conferenceData`);
            if (!res.ok) throw refused('Google Calendar', res.status);
            if (m.where === 'video') {
                joinUrl = meetLinkOf(await res.json() as Parameters<typeof meetLinkOf>[0]);
                // Google finishes the Meet a moment after the event.
                for (let i = 0; !joinUrl && i < 2; i++) {
                    await d.wait(1200);
                    const again = await d.google(token, `/events/${googleMeetingId(m)}?fields=hangoutLink,conferenceData`);
                    if (again.ok) joinUrl = meetLinkOf(await again.json() as Parameters<typeof meetLinkOf>[0]);
                }
            }
        } else {
            const provider = m.where === 'video' ? await outlookVideo(token, d) : null;
            // Before anything is sent: an invitation to a video call with no link helps nobody.
            if (m.where === 'video' && !provider) throw new ClientWorkError('Your Outlook account can’t make Teams links. Paste your own video link instead.', 409);
            const res = await d.outlook(token, '/me/events', { method: 'POST', body: JSON.stringify(graphMeeting(m, provider)) });
            if (!res.ok) throw refused('Outlook', res.status);
            if (m.where === 'video') {
                const ev = await res.json() as { id?: string; onlineMeeting?: { joinUrl?: string | null } | null };
                joinUrl = ev.onlineMeeting?.joinUrl ?? null;
                if (!joinUrl && ev.id) {
                    await d.wait(1200);
                    const again = await d.outlook(token, `/me/events/${encodeURIComponent(ev.id)}?$select=onlineMeeting`);
                    if (again.ok) joinUrl = (await again.json() as typeof ev).onlineMeeting?.joinUrl ?? null;
                }
            }
        }
    } catch (err) {
        if (err instanceof ClientWorkError) throw err;
        if (err instanceof IntegrationError && ['not_connected', 'refresh_failed'].includes(err.code)) throw new ClientWorkError(SAY.reconnect, 409);
        console.error('[client-meeting] failed', { orgId, provider: c.provider, code: err instanceof IntegrationError ? err.code : 'error' });
        throw new ClientWorkError('Your calendar didn’t answer in time. Press the button again: the meeting won’t be added twice.', 502);
    }
    // Online bookings read busy times every 15 minutes; until then this keeps the slot from being booked.
    const starts = meetingStarts(m, now);
    const lasts = m.end.getTime() - m.start.getTime();
    await db.insert(calendarBusy).values(starts.map((at) => ({ organisationId: orgId, resourceId: null, startsAt: at, endsAt: new Date(at.getTime() + lasts) })))
        .catch(() => console.error('[client-meeting] busy time not noted (the next sync will)', { orgId }));
    return {
        start: m.start.toISOString(), starts: starts.map((at) => at.toISOString()), joinUrl, guests: m.guests.length,
        ...(m.where === 'video' && !joinUrl ? { warning: 'The video link isn’t ready yet. Open the meeting in your calendar in a minute to see it.' } : {}),
    };
}
