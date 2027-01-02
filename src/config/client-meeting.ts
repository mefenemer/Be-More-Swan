// src/config/client-meeting.ts
// A meeting made from the menu Calendar: put in the person's own Google or Outlook calendar, which sends the
// invitations. Pure — src/utils/client-meeting.ts does the calling. Nothing here is stored.

import { zonedToUtc } from '../utils/booking-time';
import { ukDate } from './client-calendar';
import { ClientWorkError, cleanText } from './client-work';

export const MEETING_ZONE = 'Europe/London';
export const MAX_GUESTS = 50;
export const MEETING_MINUTES = [15, 30, 45, 60, 90, 120, 180, 240] as const;
const MAX_AHEAD_MS = 366 * 86_400_000;
/** meeting-bot.ts MAX_SCHEDULE_AHEAD_MS (that file needs node, so the number is checked against it in the test). */
export const NOTE_TAKER_AHEAD_MS = 60 * 86_400_000;

/** video = the calendar makes its own Meet or Teams link; link = one they paste; place = somewhere, or nowhere said. */
export type MeetingWhere = 'video' | 'link' | 'place';
export interface MeetingDraft { title: string; start: Date; end: Date; guests: string[]; message: string | null; where: MeetingWhere; link: string | null; place: string | null; noteTaker: boolean; key: string }

const EMAIL = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\.]{2,}$/;

/** Addresses typed with commas, semicolons, spaces or new lines between them; each once. */
export function readGuests(raw: unknown): string[] {
    const list = (Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '').split(/[\s,;]+/).filter(Boolean);
    const out = new Map<string, string>();
    for (const g of list) {
        if (g.length > 254 || !EMAIL.test(g)) throw new ClientWorkError(`“${g.slice(0, 80)}” isn’t an email address.`);
        out.set(g.toLowerCase(), g);
    }
    if (out.size > MAX_GUESTS) throw new ClientWorkError(`You can invite up to ${MAX_GUESTS} people.`);
    return [...out.values()];
}

export function readMeeting(b: Record<string, unknown>, now: Date): MeetingDraft {
    const title = cleanText(typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ') : b.title, 200);
    if (!title) throw new ClientWorkError('Give the meeting a name.');
    const date = typeof b.date === 'string' ? b.date : ''; const time = typeof b.time === 'string' ? b.time : '';
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ClientWorkError('Choose a date and a start time.');
    const start = zonedToUtc(date, time, MEETING_ZONE);
    if (Number.isNaN(start.getTime()) || ukDate(start) !== date) throw new ClientWorkError('That date isn’t valid.');
    if (start.getTime() < now.getTime() - 60_000) throw new ClientWorkError('That time has already passed.');
    if (start.getTime() > now.getTime() + MAX_AHEAD_MS) throw new ClientWorkError('Choose a date within the next year.');
    // Before the invitations go: they would promise a note taker who can't be booked.
    if (b.noteTaker === true && start.getTime() > now.getTime() + NOTE_TAKER_AHEAD_MS) throw new ClientWorkError('The Note Taker can be booked up to 60 days ahead. Untick it, or choose an earlier date.');
    const minutes = Number(b.minutes);
    if (!(MEETING_MINUTES as readonly number[]).includes(minutes)) throw new ClientWorkError('Choose how long it lasts.');
    const where = b.where === 'video' || b.where === 'link' ? b.where : 'place';
    let link: string | null = null;
    if (where === 'link') {
        try {
            const u = new URL(String(b.link ?? '').trim());
            if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 500) throw new Error();
            link = u.href;
        } catch { throw new ClientWorkError('Paste the video link, starting with https://.'); }
    }
    // Made once by the form, so pressing twice, or again after a slow answer, never sends a second invitation.
    const key = typeof b.key === 'string' && /^[0-9a-f]{32}$/.test(b.key) ? b.key : null;
    if (!key) throw new ClientWorkError('Please close this and try again.');
    return {
        title, start, end: new Date(start.getTime() + minutes * 60_000), guests: readGuests(b.guests), message: cleanText(b.message, 2000),
        where, link, place: where === 'place' ? cleanText(b.place, 200) : null, noteTaker: b.noteTaker === true && where !== 'place', key,
    };
}

/** Guests are told about the recording before the call, not only when the Note Taker arrives. */
export const NOTE_TAKER_LINE = 'A note taker will join this call and record it to write the minutes. If you’d rather it didn’t, please reply and say so.';
const words = (m: MeetingDraft) => [m.message, m.link && `Join: ${m.link}`, m.noteTaker && NOTE_TAKER_LINE].filter(Boolean).join('\n\n');

/** Google's own id for the event, so the same meeting can't be made twice (it allows a to v and digits). */
export const googleMeetingId = (m: MeetingDraft) => `bmsmeet${m.key}`;
/** No private marker: this one is theirs, so nothing of ours ever changes or removes it, and it shows on the Calendar. */
export function googleMeeting(m: MeetingDraft) {
    return {
        id: googleMeetingId(m), summary: m.title, description: words(m), location: m.link ?? m.place ?? undefined,
        start: { dateTime: m.start.toISOString(), timeZone: MEETING_ZONE }, end: { dateTime: m.end.toISOString(), timeZone: MEETING_ZONE },
        attendees: m.guests.map((email) => ({ email })),
        ...(m.where === 'video' ? { conferenceData: { createRequest: { requestId: m.key, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
    };
}

const graphWhen = (d: Date) => ({ dateTime: d.toISOString().replace(/\.\d{3}Z$/, ''), timeZone: 'UTC' });
/** `provider` is the account's own kind of Teams meeting. transactionId isn't "bms-…", which marks the events we manage. */
export function graphMeeting(m: MeetingDraft, provider: string | null) {
    return {
        transactionId: `meet-${m.key}`, subject: m.title, body: { contentType: 'text', content: words(m) },
        start: graphWhen(m.start), end: graphWhen(m.end), ...(m.link || m.place ? { location: { displayName: m.link ?? m.place } } : {}),
        attendees: m.guests.map((address) => ({ emailAddress: { address }, type: 'required' })),
        ...(m.where === 'video' && provider ? { isOnlineMeeting: true, onlineMeetingProvider: provider } : {}),
    };
}

/** The Teams meetings an Outlook account can make; a personal account often can't make any. */
export const teamsProvider = (allowed: unknown): string | null =>
    (Array.isArray(allowed) ? ['teamsForBusiness'].find((p) => allowed.includes(p)) ?? null : null);
