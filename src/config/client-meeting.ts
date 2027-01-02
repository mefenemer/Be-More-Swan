// src/config/client-meeting.ts
// A meeting made from the menu Calendar: put in the person's own Google or Outlook calendar, which sends the
// invitations. Pure — src/utils/client-meeting.ts does the calling. Nothing here is stored.

import { addDays, dayOf, utcToZoned, zonedToUtc } from '../utils/booking-time';
import { ukDate } from './client-calendar';
import { ClientWorkError, cleanText } from './client-work';

export const MEETING_ZONE = 'Europe/London';
export const MAX_GUESTS = 50;
export const MEETING_MINUTES = [15, 30, 45, 60, 90, 120, 180, 240] as const;
const MAX_AHEAD_MS = 366 * 86_400_000;
/** meeting-bot.ts MAX_SCHEDULE_AHEAD_MS (that file needs node, so the number is checked against it in the test). */
export const NOTE_TAKER_AHEAD_MS = 60 * 86_400_000;

/** The Note Taker is booked for the first of a repeating meeting's dates, up to this many, within NOTE_TAKER_AHEAD_MS. */
export const NOTE_TAKER_DATES = 10;
export const MEETING_REPEATS = ['weekdays', 'week', 'fortnight', 'month'] as const;
export type MeetingRepeat = typeof MEETING_REPEATS[number];

/** video = the calendar makes its own Meet or Teams link; zoom = we make one on their Zoom, which then goes in as a link;
 *  link = one they paste; place = somewhere, or nowhere said. */
export type MeetingWhere = 'video' | 'zoom' | 'link' | 'place';
export interface MeetingDraft { title: string; start: Date; end: Date; guests: string[]; message: string | null; where: MeetingWhere; link: string | null; place: string | null; noteTaker: boolean; key: string; date: string; time: string; repeat: MeetingRepeat | null; until: string | null }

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
    const where = b.where === 'video' || b.where === 'zoom' || b.where === 'link' ? b.where : 'place';
    let link: string | null = null;
    if (where === 'link') {
        try {
            const u = new URL(String(b.link ?? '').trim());
            if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 500) throw new Error();
            link = u.href;
        } catch { throw new ClientWorkError('Paste the video link, starting with https://.'); }
    }
    const repeat = b.repeat ? MEETING_REPEATS.find((r) => r === b.repeat) : null;
    if (repeat === undefined) throw new ClientWorkError('Choose how often it repeats.');
    if (repeat === 'weekdays' && ['sat', 'sun'].includes(dayOf(date))) throw new ClientWorkError('A meeting every weekday has to start on a weekday.');
    let until: string | null = null;
    if (repeat && b.until) {
        until = typeof b.until === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(b.until) && ukDate(zonedToUtc(b.until, '12:00', MEETING_ZONE)) === b.until ? b.until : null;
        if (!until) throw new ClientWorkError('That last date isn’t valid.');
        if (until < date) throw new ClientWorkError('The last date has to be after the first meeting.');
        if (until > addDays(date, 731)) throw new ClientWorkError('Choose a last date within two years, or leave it empty.');
    }
    // Made once by the form, so pressing twice, or again after a slow answer, never sends a second invitation.
    const key = typeof b.key === 'string' && /^[0-9a-f]{32}$/.test(b.key) ? b.key : null;
    if (!key) throw new ClientWorkError('Please close this and try again.');
    return {
        title, start, end: new Date(start.getTime() + minutes * 60_000), guests: readGuests(b.guests), message: cleanText(b.message, 2000),
        where, link, place: where === 'place' ? cleanText(b.place, 200) : null, noteTaker: b.noteTaker === true && where !== 'place', key, date, time, repeat, until,
    };
}

/** The day of the month a monthly one falls on: the last day, where a month is too short. */
const inMonth = (first: string, n: number) => {
    const [y, mo, d] = first.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo + n, 0)).getUTCDate();
    return new Date(Date.UTC(y, mo - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
};

/** When the first few happen, at the same UK time whatever the clocks do. Always includes the first. */
export function meetingStarts(m: MeetingDraft, now: Date): Date[] {
    const out = [m.start];
    for (let i = 1; m.repeat && i < 100 && out.length < NOTE_TAKER_DATES; i++) {
        const date = m.repeat === 'month' ? inMonth(m.date, i) : addDays(m.date, i * (m.repeat === 'weekdays' ? 1 : m.repeat === 'week' ? 7 : 14));
        if (m.repeat === 'weekdays' && ['sat', 'sun'].includes(dayOf(date))) continue;
        const at = zonedToUtc(date, m.time, MEETING_ZONE);
        if ((m.until && date > m.until) || at.getTime() > now.getTime() + NOTE_TAKER_AHEAD_MS) break;
        out.push(at);
    }
    return out;
}

/** Google's rule. A monthly one on the 29th to 31st takes the last day of a shorter month, as Outlook's does. */
function rrule(m: MeetingDraft): string {
    const d = Number(m.date.slice(8));
    const how = m.repeat === 'weekdays' ? 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' : m.repeat === 'week' ? 'FREQ=WEEKLY' : m.repeat === 'fortnight' ? 'FREQ=WEEKLY;INTERVAL=2'
        : d > 28 ? `FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: d - 27 }, (_, i) => 28 + i).join(',')};BYSETPOS=-1` : 'FREQ=MONTHLY';
    return `RRULE:${how}${m.until ? `;UNTIL=${zonedToUtc(m.until, '23:59', MEETING_ZONE).toISOString().replace(/[-:]|\.\d{3}/g, '')}` : ''}`;
}

const DAY = { sun: 'sunday', mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday' } as const;
/** Windows' name for UK time, which every Outlook account knows. */
const GRAPH_ZONE = 'GMT Standard Time';
function graphRecurrence(m: MeetingDraft) {
    return {
        pattern: m.repeat === 'month' ? { type: 'absoluteMonthly', interval: 1, dayOfMonth: Number(m.date.slice(8)) }
            : { type: 'weekly', interval: m.repeat === 'fortnight' ? 2 : 1, daysOfWeek: m.repeat === 'weekdays' ? ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] : [DAY[dayOf(m.date)]], firstDayOfWeek: 'monday' },
        range: { type: m.until ? 'endDate' : 'noEnd', startDate: m.date, ...(m.until ? { endDate: m.until } : {}), recurrenceTimeZone: GRAPH_ZONE },
    };
}

/** What Zoom is asked for. A repeating one has no fixed time there, so its one link works for every date. */
export const zoomMeeting = (m: MeetingDraft) => (m.repeat ? { topic: m.title, type: 3 }
    : { topic: m.title, type: 2, start_time: m.start.toISOString().replace(/\.\d{3}Z$/, 'Z'), duration: Math.round((m.end.getTime() - m.start.getTime()) / 60_000), timezone: MEETING_ZONE });

/** Guests are told about the recording before the call, not only when the Note Taker arrives. */
export const NOTE_TAKER_LINE = 'A note taker will join this call and record it to write the minutes. If you’d rather it didn’t, please reply and say so.';
/** Only the dates booked get one, so a repeating invitation doesn't promise it every time. */
export const NOTE_TAKER_REPEAT_LINE = 'A note taker may join these calls and record them to write the minutes. If you’d rather it didn’t, please reply and say so.';
const words = (m: MeetingDraft) => [m.message, m.link && `Join: ${m.link}`, m.noteTaker && (m.repeat ? NOTE_TAKER_REPEAT_LINE : NOTE_TAKER_LINE)].filter(Boolean).join('\n\n');

/** Google's own id for the event, so the same meeting can't be made twice (it allows a to v and digits). */
export const googleMeetingId = (m: MeetingDraft) => `bmsmeet${m.key}`;
/** No private marker: this one is theirs, so nothing of ours ever changes or removes it, and it shows on the Calendar. */
export function googleMeeting(m: MeetingDraft) {
    return {
        id: googleMeetingId(m), summary: m.title, description: words(m), location: m.link ?? m.place ?? undefined,
        start: { dateTime: m.start.toISOString(), timeZone: MEETING_ZONE }, end: { dateTime: m.end.toISOString(), timeZone: MEETING_ZONE },
        ...(m.repeat ? { recurrence: [rrule(m)] } : {}),
        attendees: m.guests.map((email) => ({ email })),
        ...(m.where === 'video' ? { conferenceData: { createRequest: { requestId: m.key, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
    };
}

const graphWhen = (m: MeetingDraft, d: Date) => {
    if (!m.repeat) return { dateTime: d.toISOString().replace(/\.\d{3}Z$/, ''), timeZone: 'UTC' };
    // In UK time, so it stays at the same hour when the clocks change.
    const at = utcToZoned(d, MEETING_ZONE);
    return { dateTime: `${at.date}T${at.time}:00`, timeZone: GRAPH_ZONE };
};
/** `provider` is the account's own kind of Teams meeting. transactionId isn't "bms-…", which marks the events we manage. */
export function graphMeeting(m: MeetingDraft, provider: string | null) {
    return {
        transactionId: `meet-${m.key}`, subject: m.title, body: { contentType: 'text', content: words(m) },
        start: graphWhen(m, m.start), end: graphWhen(m, m.end), ...(m.repeat ? { recurrence: graphRecurrence(m) } : {}), ...(m.link || m.place ? { location: { displayName: m.link ?? m.place } } : {}),
        attendees: m.guests.map((address) => ({ emailAddress: { address }, type: 'required' })),
        ...(m.where === 'video' && provider ? { isOnlineMeeting: true, onlineMeetingProvider: provider } : {}),
    };
}

/** The Teams meetings an Outlook account can make; a personal account often can't make any. */
export const teamsProvider = (allowed: unknown): string | null =>
    (Array.isArray(allowed) ? ['teamsForBusiness'].find((p) => allowed.includes(p)) ?? null : null);
