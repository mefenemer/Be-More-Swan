// src/config/client-calendar.ts
// The Clients page's Calendar card (today and the next 7 days) and the same events on the menu Calendar
// (any dates up to MAX_RANGE_DAYS). Pure — the reading is in
// src/utils/client-calendar.ts. Event names are shown to the person whose calendar it is and never stored.

export type CalendarSource = 'calendar' | 'booking' | 'class' | 'notes' | 'busy';
export interface CalendarItem {
    title: string;
    /** ISO times; an all-day item has none. */
    start: string | null; end: string | null;
    /** The UK date it is listed under, YYYY-MM-DD. */
    date: string;
    place: string | null; joinUrl: string | null; source: CalendarSource;
    /** The Note Taker is booked to join this call, or is in it. */
    noteTaker: boolean;
    /** A booking by someone who is a client, or the client chosen for the meeting. null = "No client" was chosen. */
    clientId?: number | null;
    /** The Note Taker's visit to this call, booked, live or over, for the meeting panel. */
    visit?: Visit;
}
/** `recordId` = its minutes, once written; `waiting` = they need approving. */
export interface Visit { botId: number; status: string; recordId: number | null; waiting: boolean }
/** One thing before it is placed on a day. Dates (all-day) are first and last day, both included. */
export interface CalendarEntry { title: string; start: Date | null; end: Date | null; firstDay: string; lastDay: string; place: string | null; joinUrl: string | null; source: CalendarSource; noteTaker?: boolean; clientId?: number | null; visit?: Visit }

export const CALENDAR_DAYS = 7;
const DAY = 86_400_000;
const MAX_ITEMS = 60;
/** The longest stretch the menu Calendar asks for at once: a month, with room to spare. */
export const MAX_RANGE_DAYS = 42;
const MAX_RANGE_ITEMS = 500;

export const ukDate = (d: Date): string => d.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
export const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** The window to ask a calendar for: wide enough for both sides of a clock change. Placing trims it. */
export const calendarWindow = (first: string, last = addDays(first, CALENDAR_DAYS)): { from: Date; to: Date } => ({
    from: new Date(Date.parse(`${first}T00:00:00Z`) - 3_600_000),
    to: new Date(Date.parse(`${addDays(last, 1)}T00:00:00Z`)),
});

/** First and last day as asked for by the page, or null when they aren't real dates in order, or span too long. */
export function readRange(from: unknown, to: unknown): { first: string; last: string } | null {
    const real = (v: unknown): v is string => typeof v === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && addDays(v, 0) === v;
    return real(from) && real(to) && from <= to && to <= addDays(from, MAX_RANGE_DAYS) ? { first: from, last: to } : null;
}

const JOIN_HOSTS = [/^meet\.google\.com$/, /^([\w-]+\.)*zoom\.us$/, /^teams\.(microsoft|live)\.com$/, /^([\w-]+\.)*webex\.com$/];

/** The video link in some text, only from the meeting services we know. */
export function joinLink(...texts: Array<string | null | undefined>): string | null {
    for (const t of texts) {
        for (const m of (t ?? '').match(/https:\/\/[^\s<>"']+/g) ?? []) {
            try {
                const u = new URL(m);
                if (!u.username && !u.password && JOIN_HOSTS.some((h) => h.test(u.hostname))) return u.toString();
            } catch { /* not an address */ }
        }
    }
    return null;
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? [...v.replace(/\s+/g, ' ').trim()].slice(0, max).join('') : null);
/** Where it is, unless that is only the video link. */
const placeOf = (v: unknown): string | null => { const t = text(v, 200); return t && !/^https?:\/\//i.test(t) ? t : null; };

/** An entry with a start and end time. Ending at midnight doesn't count as the next day. */
export function timed(e: { title: string; start: Date; end: Date; place?: string | null; joinUrl?: string | null; source: CalendarSource; noteTaker?: boolean; clientId?: number | null; visit?: Visit }): CalendarEntry | null {
    if (!Number.isFinite(e.start.getTime()) || !Number.isFinite(e.end.getTime())) return null;
    const last = e.end > e.start ? new Date(e.end.getTime() - 1) : e.start;
    return { place: null, joinUrl: null, ...e, firstDay: ukDate(e.start), lastDay: ukDate(last) };
}

export interface GoogleItem {
    summary?: string; status?: string; eventType?: string; location?: string; hangoutLink?: string;
    start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
    /** Asked for with maxAttendees=1, so only the owner's own answer ever arrives. */
    attendees?: Array<{ self?: boolean; responseStatus?: string }>;
    extendedProperties?: { private?: Record<string, string> };
}

export function fromGoogle(items: GoogleItem[]): CalendarEntry[] {
    return items.flatMap((e): CalendarEntry[] => {
        // Our own bookings are listed from our records; a birthday or "working from home" isn't an event.
        if (e.status === 'cancelled' || e.extendedProperties?.private?.bms || ['workingLocation', 'birthday'].includes(e.eventType ?? '')) return [];
        if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return [];
        const base = { title: text(e.summary, 200) ?? 'Untitled event', place: placeOf(e.location), joinUrl: joinLink(e.hangoutLink, e.location), source: 'calendar' as const };
        if (e.start?.date && e.end?.date) {
            const last = addDays(e.end.date, -1);
            return [{ ...base, start: null, end: null, firstDay: e.start.date, lastDay: last < e.start.date ? e.start.date : last }];
        }
        const t = e.start?.dateTime && e.end?.dateTime ? timed({ ...base, start: new Date(e.start.dateTime), end: new Date(e.end.dateTime) }) : null;
        return t ? [t] : [];
    });
}

export interface GraphItem {
    subject?: string | null; isAllDay?: boolean; isCancelled?: boolean; transactionId?: string | null; showAs?: string;
    start?: { dateTime: string }; end?: { dateTime: string };
    location?: { displayName?: string | null } | null; onlineMeeting?: { joinUrl?: string | null } | null; responseStatus?: { response?: string } | null;
}

/** `at` reads Graph's time (calendar-microsoft.ts graphTime). */
export function fromGraph(items: GraphItem[], at: (s: string) => Date): CalendarEntry[] {
    return items.flatMap((e): CalendarEntry[] => {
        if (e.isCancelled || String(e.transactionId ?? '').startsWith('bms-') || e.showAs === 'workingElsewhere' || e.responseStatus?.response === 'declined' || !e.start?.dateTime || !e.end?.dateTime) return [];
        const base = { title: text(e.subject, 200) ?? 'Untitled event', place: placeOf(e.location?.displayName), joinUrl: joinLink(e.onlineMeeting?.joinUrl, e.location?.displayName), source: 'calendar' as const };
        const start = at(e.start.dateTime); const end = at(e.end.dateTime);
        if (e.isAllDay) {
            if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return [];
            // Midnight to midnight in the owner's own zone: the middle of the day is the same date in ours.
            const first = new Date(start.getTime() + DAY / 2).toISOString().slice(0, 10);
            const last = new Date(end.getTime() - DAY / 2).toISOString().slice(0, 10);
            return [{ ...base, start: null, end: null, firstDay: first, lastDay: last < first ? first : last }];
        }
        const t = timed({ ...base, start, end });
        return t ? [t] : [];
    });
}

const sameCall = (a: string, b: string): boolean => a.split(/[?#]/)[0].replace(/\/$/, '') === b.split(/[?#]/)[0].replace(/\/$/, '');

/** Booked, or on the call now. */
const COMING = ['scheduled', 'joining', 'waiting_room', 'in_call'];
const HALF_HOUR = 30 * 60_000;
/** Which of two visits to one call says most: minutes, then one still open, then one that got in. */
const worth = (v: Visit): number => (v.recordId ? 4 : COMING.includes(v.status) ? 3 : ['ended', 'done'].includes(v.status) ? 2 : 1);
function addVisit(e: CalendarEntry, v: CalendarEntry): void {
    e.noteTaker = !!e.noteTaker || !v.visit || COMING.includes(v.visit.status);
    if (v.visit && (!e.visit || worth(v.visit) >= worth(e.visit))) { e.visit = v.visit; if (v.clientId !== undefined) e.clientId = v.clientId; }
}

/** A Note Taker visit joins the event it is for, or stands alone when there is none. */
function withVisits(entries: CalendarEntry[]): CalendarEntry[] {
    const events = entries.filter((e) => e.source !== 'notes').map((e) => ({ ...e }));
    const alone: CalendarEntry[] = [];
    for (const v of entries.filter((e) => e.source === 'notes')) {
        const at = v.start!.getTime();
        // Sent part-way through counts too. One link used all day: the event it started nearest to.
        const same = (list: CalendarEntry[]) => list.filter((e) => e.joinUrl && v.joinUrl && e.start && sameCall(e.joinUrl, v.joinUrl)
            && at >= e.start.getTime() - HALF_HOUR && at <= Math.max(e.start.getTime() + HALF_HOUR, (e.end ?? e.start).getTime() - 1));
        const off = (e: CalendarEntry) => Math.abs(e.start!.getTime() - at);
        const found = same(events); const nearest = Math.min(...found.map(off));
        if (found.length) { found.filter((e) => off(e) === nearest).forEach((e) => addVisit(e, v)); continue; }
        const [other] = same(alone);
        if (other) addVisit(other, v);
        else { const e = { ...v, noteTaker: false }; addVisit(e, v); alone.push(e); }
    }
    return [...events, ...alone];
}

const itemOn = (e: CalendarEntry, date: string): CalendarItem => ({
    title: e.title, start: e.start?.toISOString() ?? null, end: e.end?.toISOString() ?? null, date,
    place: e.place, joinUrl: e.joinUrl, source: e.source, noteTaker: !!e.noteTaker,
    ...(e.clientId || e.clientId === null ? { clientId: e.clientId } : {}), ...(e.visit ? { visit: e.visit } : {}),
});
/** By day, all-day first, then by time. */
const inOrder = (a: CalendarItem, b: CalendarItem): number => a.date.localeCompare(b.date) || (a.start ?? '').localeCompare(b.start ?? '') || a.title.localeCompare(b.title);

/** Every day from first to last; something lasting several days is on each of them. */
export function placeInRange(entries: CalendarEntry[], first: string, last: string): CalendarItem[] {
    return withVisits(entries).flatMap((e) => {
        const out: CalendarItem[] = [];
        for (let d = e.firstDay < first ? first : e.firstDay; d <= e.lastDay && d <= last; d = addDays(d, 1)) out.push(itemOn(e, d));
        return out;
    }).sort(inOrder).slice(0, MAX_RANGE_ITEMS);
}

/** Today, then the next 7 days. Something already under way is listed today. */
export function placeOnDays(entries: CalendarEntry[], today: string): { today: CalendarItem[]; week: CalendarItem[] } {
    const until = addDays(today, CALENDAR_DAYS);
    const items = withVisits(entries).filter((e) => e.lastDay >= today && e.firstDay <= until)
        .map((e) => itemOn(e, e.firstDay < today ? today : e.firstDay)).sort(inOrder);
    return { today: items.filter((i) => i.date === today).slice(0, MAX_ITEMS), week: items.filter((i) => i.date > today).slice(0, MAX_ITEMS) };
}
