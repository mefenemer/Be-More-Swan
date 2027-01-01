// tests/client-calendar.test.ts
// The Clients page's Calendar card (src/config/client-calendar.ts, src/utils/client-calendar.ts): which day
// an event lands on, what is left out, and who may see event names.   Run:  npx tsx tests/client-calendar.test.ts

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { calendarWindow, fromGoogle, fromGraph, joinLink, placeInRange, placeOnDays, readRange, timed, type CalendarEntry } from '../src/config/client-calendar';
import { datedWork } from '../src/config/client-work';
import { loadClientCalendar, readGoogleEvents } from '../src/utils/client-calendar';
import { graphTime } from '../src/utils/calendar-microsoft';

const at = (title: string, start: string, end: string, extra = {}) => timed({ title, start: new Date(start), end: new Date(end), source: 'calendar', ...extra }) as CalendarEntry;
const titles = (rows: Array<{ title: string }>) => rows.map((r) => r.title);

test('days are UK days: summer time, midnight ends, events already under way, the 7-day edge', () => {
    const r = placeOnDays([
        at('Late call', '2027-07-01T22:30:00Z', '2027-07-01T23:00:00Z'),      // 23:30 to midnight on 1 July in the UK
        at('After midnight', '2027-07-01T23:15:00Z', '2027-07-01T23:45:00Z'), // 00:15 on 2 July
        at('Conference', '2027-06-30T08:00:00Z', '2027-07-02T16:00:00Z'),
        at('Last day', '2027-07-08T09:00:00Z', '2027-07-08T10:00:00Z'), at('Too far', '2027-07-09T09:00:00Z', '2027-07-09T10:00:00Z'),
        at('Ended at midnight', '2027-06-30T21:00:00Z', '2027-06-30T23:00:00Z'),
    ], '2027-07-01');
    assert.deepStrictEqual(titles(r.today), ['Conference', 'Late call']);
    assert.deepStrictEqual(titles(r.week), ['After midnight', 'Last day']);
    const w = calendarWindow('2027-07-01');
    assert.ok(w.from <= new Date('2027-06-30T23:00:00Z') && w.to >= new Date('2027-07-08T23:00:00Z'));
});

test('Google: all-day, declined, cancelled, our own and working-location events', () => {
    const t = { start: { dateTime: '2027-01-04T10:00:00Z' }, end: { dateTime: '2027-01-04T11:00:00Z' } };
    const r = placeOnDays(fromGoogle([
        { summary: 'Call with Sam', ...t, hangoutLink: 'https://meet.google.com/abc-defg-hij', location: 'https://zoom.us/j/1' },
        { summary: 'Holiday', start: { date: '2027-01-04' }, end: { date: '2027-01-05' } }, { ...t },
        { summary: 'No', ...t, attendees: [{ self: true, responseStatus: 'declined' }] }, { summary: 'No', ...t, status: 'cancelled' },
        { summary: 'No', ...t, extendedProperties: { private: { bms: '1-b:2' } } }, { summary: 'No', ...t, eventType: 'workingLocation' },
    ]), '2027-01-04');
    assert.deepStrictEqual(titles(r.today), ['Holiday', 'Call with Sam', 'Untitled event']);
    assert.deepStrictEqual([r.today[1].joinUrl, r.today[1].place], ['https://meet.google.com/abc-defg-hij', null]);
    assert.deepStrictEqual(r.week, [], 'a one-day event does not spill into the next day');
});

test('Outlook: an all-day event keeps its date in summer; declined and our own are left out', () => {
    const e = (subject: string, s: string, f: string, extra = {}) => ({ subject, start: { dateTime: s }, end: { dateTime: f }, ...extra });
    const r = placeOnDays(fromGraph([
        e('Day off', '2027-06-30T23:00:00.0000000', '2027-07-01T23:00:00.0000000', { isAllDay: true }),
        e('Workshop', '2027-07-02T09:00:00.0000000', '2027-07-02T10:00:00.0000000', { location: { displayName: 'Town Hall' }, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/x' } }),
        e('No', '2027-07-01T09:00:00', '2027-07-01T10:00:00', { responseStatus: { response: 'declined' } }), e('No', '2027-07-01T09:00:00', '2027-07-01T10:00:00', { transactionId: 'bms-1-b:1' }),
    ], graphTime), '2027-07-01');
    assert.deepStrictEqual([titles(r.today), titles(r.week), r.week[0].place], [['Day off'], ['Workshop'], 'Town Hall']);
});

test('only known meeting services become a Join link', () => {
    assert.strictEqual(joinLink('Room 2', 'join https://us02web.zoom.us/j/5?pwd=a'), 'https://us02web.zoom.us/j/5?pwd=a');
    for (const s of ['https://zoom.us.evil.example/j/1', 'https://evilzoom.us/j/1', 'https://a@meet.google.com/x', 'http://meet.google.com/x', 'javascript:alert(1)']) assert.strictEqual(joinLink(s), null, s);
});

test('a Note Taker visit marks its own call, and shows alone when there is no event for it', () => {
    const url = 'https://meet.google.com/abc-defg-hij';
    const visit = (joinUrl: string) => at('Visit', '2027-01-04T10:00:00Z', '2027-01-04T10:01:00Z', { source: 'notes', joinUrl });
    const call = at('Call', '2027-01-04T10:00:00Z', '2027-01-04T11:00:00Z', { joinUrl: `${url}?authuser=0` });
    assert.deepStrictEqual(placeOnDays([call, visit(url)], '2027-01-04').today.map((i) => [i.title, i.noteTaker]), [['Call', true]]);
    assert.deepStrictEqual(titles(placeOnDays([call, visit('https://zoom.us/j/9')], '2027-01-04').today), ['Call', 'Visit']);
});

/** Answers each query in the order the loader makes them. */
function fakeDb(...answers: unknown[][]) {
    const chain = (rows: unknown[]): any => new Proxy(() => undefined, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok(rows) : () => chain(rows)) });
    return { select: () => chain(answers.shift() ?? []) };
}

test('someone else’s calendar is only ever "Busy", and Google is not asked', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('must not be called'); }) as typeof fetch;
    try {
        for (const who of [{ userId: 2, impersonating: false }, { userId: 1, impersonating: true }]) {
            // The connection, bookings, classes, Note Taker visits, then the busy times.
            const db = fakeDb([{ provider: 'google_calendar', status: 'active', connectedBy: 1 }], [], [], [], [{ start: '2027-01-04T10:00:00Z', end: '2027-01-04T11:00:00Z' }]);
            const r = await loadClientCalendar(db, 9, { ...who, access: null }, '2027-01-04');
            assert.deepStrictEqual([r.state, titles(r.today)], ['private', ['Busy']]);
        }
    } finally { globalThis.fetch = real; }
});

test('Google is asked for no guests, descriptions or attachments', async () => {
    const real = globalThis.fetch; let asked = '';
    globalThis.fetch = (async (u: any) => { asked = String(u); return new Response(JSON.stringify({ items: [] })); }) as typeof fetch;
    try { await readGoogleEvents('t', new Date(0), new Date(1)); } finally { globalThis.fetch = real; }
    const q = new URL(asked).searchParams;
    assert.strictEqual(q.get('maxAttendees'), '1');
    assert.doesNotMatch(q.get('fields')!, /description|attachments|email|displayName|organizer|creator/);
});

test('the privacy policy says what is read, and the events reach no model or table', () => {
    const p = readFileSync('privacy.html', 'utf8');
    assert.match(p, /has the Clients page and you open it or the Calendar page, we also read the title, location, video call link/);
    assert.match(p, /We do not store event titles/);
    assert.match(p, /id="outlook-calendar"/);
    assert.doesNotMatch(p, /never read event titles/);
    assert.doesNotMatch(readFileSync('src/utils/client-calendar.ts', 'utf8'), /\.insert\(|\.update\(|anthropic/i);
});

test('the menu Calendar: any dates in order up to six weeks, and a long event on each of its days', () => {
    assert.deepStrictEqual(readRange('2027-01-01', '2027-01-31'), { first: '2027-01-01', last: '2027-01-31' });
    for (const [a, b] of [['2027-02-01', '2027-01-31'], ['2027-01-01', '2027-06-01'], ['2027-02-30', '2027-03-01'], ['x', '2027-01-01'], [undefined, '2027-01-01']]) assert.strictEqual(readRange(a, b), null, `${a} ${b}`);
    const trip = at('Trip', '2026-12-30T09:00:00Z', '2027-01-02T17:00:00Z');
    const r = placeInRange([at('Out', '2027-02-01T09:00:00Z', '2027-02-01T10:00:00Z'), trip, at('Call', '2027-01-01T08:00:00Z', '2027-01-01T08:30:00Z')], '2027-01-01', '2027-01-31');
    assert.deepStrictEqual(r.map((i) => [i.date, i.title]), [['2027-01-01', 'Trip'], ['2027-01-01', 'Call'], ['2027-01-02', 'Trip']]);
});

test('client work on the menu Calendar: unfinished and dated only, late ones marked', () => {
    const task = (id: number, x = {}) => ({ id, clientId: 1, projectId: null, title: `T${id}`, owedBy: 'me', waitingOn: null, priority: 'normal', dueDate: '2027-01-05', dueNote: null, status: 'open', source: 'manual', ...x });
    const inv = (id: number, x = {}) => ({ id, clientId: 1, projectId: null, reference: 'INV', amountPence: 90000, status: 'sent', sendOn: '2027-01-01', dueDate: '2027-01-20', ...x });
    const r = datedWork({
        clients: [{ id: 1, name: 'Acme', contactName: null, email: null, notes: null, status: 'active' }],
        projects: [{ id: 1, clientId: 1, name: 'Menu', status: 'active', dueDate: '2027-01-31', feePence: null, hoursSpent: null }, { id: 2, clientId: 1, name: 'Old', status: 'done', dueDate: '2027-01-31', feePence: null, hoursSpent: null }],
        tasks: [task(1), task(2, { status: 'done' }), task(3, { dueDate: null }), task(4, { dueDate: '2027-02-01' }), task(5, { owedBy: 'them', dueDate: '2027-01-12' })],
        invoices: [inv(1), inv(2, { status: 'to_send' }), inv(3, { status: 'paid' })],
    }, '2027-01-01', '2027-01-31', '2027-01-10');
    assert.deepStrictEqual(r.map((i) => [i.date, i.kind, i.id, i.label, i.late]), [
        ['2027-01-01', 'invoice', 2, 'Invoice to send', true], ['2027-01-05', 'task', 1, 'Task due', true], ['2027-01-12', 'task', 5, 'Waiting on someone', false],
        ['2027-01-20', 'invoice', 1, 'Invoice payment due', false], ['2027-01-31', 'project', 1, 'Project due', false],
    ]);
    assert.deepStrictEqual([r[0].title, r[0].client], ['£900 · INV', 'Acme']);
});
