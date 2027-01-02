// A meeting made from the menu Calendar: what may be sent, to whom, and never twice.
// Run: npx tsx tests/client-meeting.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { googleMeeting, graphMeeting, meetingStarts, NOTE_TAKER_AHEAD_MS, NOTE_TAKER_LINE, NOTE_TAKER_REPEAT_LINE, zoomMeeting, readGuests, readMeeting, teamsProvider } from '../src/config/client-meeting';
import { createMeeting, createZoomLink, meetingOptions, type MeetingDeps } from '../src/utils/client-meeting';
import { fromGraph } from '../src/config/client-calendar';
import { botPlatformOf, MAX_SCHEDULE_AHEAD_MS } from '../src/utils/meeting-bot';
import { IntegrationError } from '../src/utils/workspace-integrations';

let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n`, err); }
}
const NOW = new Date('2027-01-02T09:00:00Z');
const KEY = 'a'.repeat(32);
const BODY = { title: 'Meeting with Harbour Bakery', date: '2027-01-08', time: '14:00', minutes: 30, guests: 'ana@example.com', where: 'video', key: KEY };
const WHO = { userId: 7, impersonating: false };
const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

/** A database with one calendar connection, and a log of what was asked of Google or Microsoft. */
function world(conn: { provider: string; status: string; by: number } | null, replies: Response[], zoom: { status: string; connectedBy: number; scopes: string } | null = null) {
    const calls: Array<{ path: string; method: string; body: any }> = []; const saved: any[] = [];
    const chain: any = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => (conn ? [conn] : []) };
    const db = { select: () => chain, insert: () => ({ values: async (v: unknown) => { saved.push(v); } }) };
    const ask = async (_t: string, path: string, init: RequestInit = {}) => { calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null }); return replies.shift() ?? answer(500); };
    const deps: MeetingDeps = { token: async () => 't', google: ask, outlook: ask, wait: async () => undefined, zoomOn: async () => true, zoomRow: async () => zoom, zoom: async (t, b) => ask(t, 'zoom', { method: 'POST', body: JSON.stringify(b) }) };
    return { db, calls, saved, deps };
}
const GOOGLE = { provider: 'google_calendar', status: 'active', by: 7 };
const OUTLOOK = { provider: 'outlook_calendar', status: 'active', by: 7 };

(async () => {
    console.log('client-meeting');
    await test('guests: split on anything people type between them, once each, real addresses only', () => {
        assert.deepStrictEqual(readGuests('a@b.co, A@b.co;c@d.org\n e@f.net '), ['A@b.co', 'c@d.org', 'e@f.net']);
        assert.deepStrictEqual(readGuests(''), []);
        assert.throws(() => readGuests('a@b.co, not-an-address'), /“not-an-address” isn’t an email address/);
        assert.throws(() => readGuests(Array.from({ length: 51 }, (_, i) => `p${i}@x.com`)), /up to 50/);
    });
    await test('the time is UK time, summer and winter, and never in the past', () => {
        assert.strictEqual(readMeeting(BODY, NOW).start.toISOString(), '2027-01-08T14:00:00.000Z');
        const summer = readMeeting({ ...BODY, date: '2027-07-08' }, NOW);
        assert.deepStrictEqual([summer.start.toISOString(), summer.end.toISOString()], ['2027-07-08T13:00:00.000Z', '2027-07-08T13:30:00.000Z']);
        for (const [bad, why] of [[{ date: '2027-01-02', time: '08:00' }, /already passed/], [{ date: '2027-02-30' }, /isn’t valid/], [{ minutes: 7 }, /how long/], [{ title: ' ' }, /name/], [{ time: '25:00' }, /start time/], [{ key: 'x' }, /close this/],
            [{ where: 'link', link: 'http://zoom.us/j/1' }, /https/], [{ where: 'link', link: 'javascript:alert(1)' }, /https/]] as const) assert.throws(() => readMeeting({ ...BODY, ...bad }, NOW), why);
    });
    await test('guests are told a note taker will record, only when one is coming', () => {
        const said = (b: object) => [googleMeeting(readMeeting({ ...BODY, ...b }, NOW)).description, graphMeeting(readMeeting({ ...BODY, ...b }, NOW), 'teamsForBusiness').body.content];
        for (const t of said({ noteTaker: true })) assert.ok(t.includes(NOTE_TAKER_LINE));
        for (const t of [...said({}), ...said({ noteTaker: true, where: 'place' })]) assert.ok(!t.includes('note taker'));
    });
    await test('no invitation promises a Note Taker who can’t be booked that far ahead', () => {
        assert.strictEqual(NOTE_TAKER_AHEAD_MS, MAX_SCHEDULE_AHEAD_MS);
        assert.throws(() => readMeeting({ ...BODY, date: '2027-04-08', noteTaker: true }, NOW), /60 days ahead/);
        assert.ok(readMeeting({ ...BODY, date: '2027-04-08' }, NOW));
    });
    await test('Google: one event in their calendar, invitations sent, with a Meet link the Note Taker can join', async () => {
        const w = world(GOOGLE, [answer(200, { id: 'x' }), answer(200, { hangoutLink: 'https://meet.google.com/abc-defg-hij' })]);
        const made = await createMeeting(w.db, 58, WHO, BODY, NOW, w.deps);
        assert.deepStrictEqual(made, { start: '2027-01-08T14:00:00.000Z', starts: ['2027-01-08T14:00:00.000Z'], joinUrl: 'https://meet.google.com/abc-defg-hij', guests: 1 });
        assert.strictEqual(botPlatformOf(made.joinUrl), 'google_meet');
        assert.match(w.calls[0].path, /sendUpdates=all/);
        assert.match(w.calls[0].body.id, /^[a-v0-9]{5,1024}$/, 'an id Google accepts');
        assert.strictEqual(w.calls[0].body.extendedProperties, undefined, 'not marked as one of ours to change or hide');
        assert.deepStrictEqual(Object.keys(w.saved[0][0]).sort(), ['endsAt', 'organisationId', 'resourceId', 'startsAt'], 'only the busy time is kept');
    });
    await test('pressed again after a lost answer: the same event, not a second invitation', async () => {
        const w = world(GOOGLE, [answer(409), answer(200, { hangoutLink: 'https://meet.google.com/abc-defg-hij' })]);
        assert.strictEqual((await createMeeting(w.db, 58, WHO, BODY, NOW, w.deps)).joinUrl, 'https://meet.google.com/abc-defg-hij');
        assert.deepStrictEqual(w.calls.map((c) => c.method), ['POST', 'GET']);
        assert.strictEqual(graphMeeting(readMeeting(BODY, NOW), null).transactionId, `meet-${KEY}`);
    });
    await test('Outlook: a Teams link when the account can make one, and nothing sent when it can’t', async () => {
        const w = world(OUTLOOK, [answer(200, { allowedOnlineMeetingProviders: ['teamsForBusiness'] }), answer(201, { id: 'e', onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/x' } })]);
        assert.strictEqual((await createMeeting(w.db, 58, WHO, BODY, NOW, w.deps)).joinUrl, 'https://teams.microsoft.com/l/meetup-join/x');
        assert.strictEqual(w.calls[1].body.onlineMeetingProvider, 'teamsForBusiness');
        assert.deepStrictEqual(w.calls[1].body.attendees, [{ emailAddress: { address: 'ana@example.com' }, type: 'required' }]);
        const personal = world(OUTLOOK, [answer(200, { allowedOnlineMeetingProviders: [] })]);
        await assert.rejects(createMeeting(personal.db, 58, WHO, BODY, NOW, personal.deps), /can’t make Teams links/);
        assert.ok(!personal.calls.some((c) => c.method === 'POST'));
        assert.strictEqual(teamsProvider(['unknown']), null);
    });
    await test('it then shows on the Calendar, unlike the events made for bookings', () => {
        const g = graphMeeting(readMeeting({ ...BODY, where: 'link', link: 'https://zoom.us/j/123' }, NOW), null);
        const [e] = fromGraph([g as never], (s) => new Date(`${s}Z`));
        assert.deepStrictEqual([e.title, e.joinUrl, e.source], ['Meeting with Harbour Bakery', 'https://zoom.us/j/123', 'calendar']);
    });
    await test('repeating: the same UK hour all year, the days people expect, and where it ends', () => {
        const at = (b: object, now = NOW) => { const m = readMeeting({ ...BODY, ...b }, now); return { m, g: googleMeeting(m), o: graphMeeting(m, null), s: meetingStarts(m, now).map((d) => d.toISOString().slice(0, 16)) }; };
        const spring = at({ date: '2027-03-22', repeat: 'week', until: '2027-04-05' }, new Date('2027-03-20T09:00:00Z'));
        assert.deepStrictEqual(spring.s, ['2027-03-22T14:00', '2027-03-29T13:00', '2027-04-05T13:00'], 'the clocks change on the 28th');
        assert.deepStrictEqual(spring.g.recurrence, ['RRULE:FREQ=WEEKLY;UNTIL=20270405T225900Z']);
        assert.deepStrictEqual(spring.o.start, { dateTime: '2027-03-22T14:00:00', timeZone: 'GMT Standard Time' });
        assert.deepStrictEqual(spring.o.recurrence, { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'], firstDayOfWeek: 'monday' }, range: { type: 'endDate', startDate: '2027-03-22', endDate: '2027-04-05', recurrenceTimeZone: 'GMT Standard Time' } });
        const month = at({ date: '2027-01-31', repeat: 'month' });
        assert.deepStrictEqual(month.s, ['2027-01-31T14:00', '2027-02-28T14:00']);
        assert.deepStrictEqual(month.g.recurrence, ['RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1']);
        assert.deepStrictEqual(at({ repeat: 'weekdays' }).s.slice(0, 2), ['2027-01-08T14:00', '2027-01-11T14:00']);
        assert.strictEqual(at({ repeat: 'weekdays' }).s.length, 10);
        assert.strictEqual(at({}).g.recurrence, undefined); assert.strictEqual(at({}).s.length, 1);
        assert.ok(at({ repeat: 'week', noteTaker: true }).g.description.includes(NOTE_TAKER_REPEAT_LINE));
        for (const [bad, why] of [[{ repeat: 'daily' }, /how often/], [{ repeat: 'week', until: '2027-01-01' }, /after the first/], [{ repeat: 'week', until: '2029-02-01' }, /two years/], [{ repeat: 'weekdays', date: '2027-01-09' }, /start on a weekday/]] as const) assert.throws(() => readMeeting({ ...BODY, ...bad }, NOW), why);
    });
    await test('Zoom: a link on their own account, which the bot can join, then an ordinary meeting with that link', async () => {
        const mine = { status: 'active', connectedBy: 7, scopes: 'user:read:token user:read:user meeting:write:meeting' };
        const url = 'https://us05web.zoom.us/j/81234567890?pwd=abc.1';
        const w = world(OUTLOOK, [answer(201, { join_url: url }), answer(201, { id: 'e' })], mine);
        assert.deepStrictEqual(await createZoomLink(w.db, 58, WHO, { ...BODY, where: 'zoom' }, NOW, w.deps), { joinUrl: url });
        assert.deepStrictEqual(w.calls[0].body, { topic: BODY.title, type: 2, start_time: '2027-01-08T14:00:00Z', duration: 30, timezone: 'Europe/London' });
        assert.strictEqual(botPlatformOf(url), 'zoom');
        assert.strictEqual((await createMeeting(w.db, 58, WHO, { ...BODY, where: 'link', link: url }, NOW, w.deps)).joinUrl, url);
        assert.strictEqual(w.calls[1].body.location.displayName, url);
        assert.deepStrictEqual(zoomMeeting(readMeeting({ ...BODY, repeat: 'week' }, NOW)), { topic: BODY.title, type: 3 }, 'one link for every date');
        await assert.rejects(createMeeting(w.db, 58, WHO, { ...BODY, where: 'zoom' }, NOW, w.deps), /try again/, 'never an invitation without its link');
    });
    await test('Zoom: what the form is told, and no link on someone else’s account or without the permission', async () => {
        const row = (o: object) => ({ status: 'active', connectedBy: 7, scopes: 'user:read:token,user:read:user,meeting:write:meeting', ...o });
        for (const [z, who, state] of [[null, WHO, 'connect'], [row({}), WHO, 'ok'], [row({ connectedBy: 8 }), WHO, 'private'], [row({ scopes: 'user:read:token user:read:user' }), WHO, 'reconnect'], [row({ status: 'expired' }), WHO, 'reconnect']] as const) {
            const w = world(GOOGLE, [], z);
            assert.strictEqual((await meetingOptions(w.db, 58, who, w.deps)).zoom, state);
            if (state !== 'ok') { await assert.rejects(createZoomLink(w.db, 58, who, BODY, NOW, w.deps), (e: any) => e.status === 409); assert.strictEqual(w.calls.length, 0); }
        }
        const was = console.error; console.error = () => undefined;
        try {
            const w = world(GOOGLE, [answer(400, { code: 4711 }), answer(201, { join_url: 'https://evil.example/j/81234567890' })], row({}));
            await assert.rejects(createZoomLink(w.db, 58, WHO, BODY, NOW, w.deps), /Connect Zoom again/);
            await assert.rejects(createZoomLink(w.db, 58, WHO, BODY, NOW, w.deps), /didn’t give a link/);
        } finally { console.error = was; }
    });
    await test('only the person who connected the calendar, and never support looking in', async () => {
        for (const [conn, who, state] of [[null, WHO, 'none'], [{ ...GOOGLE, by: 8 }, WHO, 'private'], [GOOGLE, { ...WHO, impersonating: true }, 'private'], [{ ...GOOGLE, status: 'expired' }, WHO, 'reconnect']] as const) {
            const w = world(conn, []);
            assert.strictEqual((await meetingOptions(w.db, 58, who, w.deps)).state, state);
            await assert.rejects(createMeeting(w.db, 58, who, BODY, NOW, w.deps), (e: any) => e.status === 409);
            assert.strictEqual(w.calls.length, 0);
        }
    });
    await test('a refusal or a lost sign-in is said plainly, and nothing about the meeting is logged', async () => {
        const logged: string[] = []; const was = console.error; console.error = (...a) => { logged.push(JSON.stringify(a)); };
        try {
            const w = world(GOOGLE, [answer(400)]);
            await assert.rejects(createMeeting(w.db, 58, WHO, BODY, NOW, w.deps), /Check the guests’ addresses/);
            const lost = world(GOOGLE, []); lost.deps.token = async () => { throw new IntegrationError('refresh_failed', 'x', 401); };
            await assert.rejects(createMeeting(lost.db, 58, WHO, BODY, NOW, lost.deps), /connecting again/);
            const slow = world(GOOGLE, []); slow.deps.google = async () => { throw new Error(`timeout ${BODY.title}`); };
            await assert.rejects(createMeeting(slow.db, 58, WHO, BODY, NOW, slow.deps), /won’t be added twice/);
        } finally { console.error = was; }
        assert.ok(logged.length && !/Harbour|ana@/.test(logged.join('')));
    });
    await test('the menu Calendar asks what to add; an assistant’s own Calendar still starts a post', () => {
        const cal = readFileSync('calendar.js', 'utf8'); const add = readFileSync('src/components/calendar-add.js', 'utf8'); const page = readFileSync('workspace.html', 'utf8');
        assert.ok(page.indexOf('/src/components/calendar-add.js') > 0);
        assert.match(cal, /window\._calAdd\(cell\.dataset\.date\)/);
        assert.match(cal, /if \(_lockedAssistant \|\| !window\.CalendarAdd\)/);
        assert.match(add, /BOTS, \{ action: 'send'/, 'the Note Taker goes the one way every bot is sent');
    });
    if (failed) process.exit(1);
})();
