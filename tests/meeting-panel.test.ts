// tests/meeting-panel.test.ts
// The meeting panel (src/components/meeting-panel.js) and what the Calendar tells it. Clicking through it is in
// e2e/meeting-panel.spec.ts; which client is kept is in tests/client-work-db.test.ts.   Run:  npx tsx tests/meeting-panel.test.ts

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { placeOnDays, timed, type CalendarEntry, type Visit } from '../src/config/client-calendar';
import { withoutExcepted } from '../src/utils/scenario-engine';
import { meetingSendState } from '../src/utils/meeting-send-to';
import { clientNamed } from '../src/config/client-items';

const read = (f: string) => readFileSync(f, 'utf8');
const url = 'https://meet.google.com/abc-defg-hij';
const event = (start: string, end: string, extra = {}) => timed({ title: 'Call', start: new Date(start), end: new Date(end), joinUrl: url, source: 'calendar', ...extra }) as CalendarEntry;
const visit = (at: string, v: Partial<Visit>, extra = {}) => timed({ title: 'Visit', start: new Date(at), end: new Date(Date.parse(at) + 60_000), joinUrl: url, source: 'notes', visit: { botId: 1, status: 'scheduled', recordId: null, waiting: false, ...v }, ...extra }) as CalendarEntry;
const day = (list: CalendarEntry[]) => placeOnDays(list, '2027-01-04').today;

test('a finished call keeps its visit, with its minutes, and no longer says the Note Taker is coming', () => {
    const [i] = day([event('2027-01-04T10:00:00Z', '2027-01-04T11:00:00Z'), visit('2027-01-04T10:00:00Z', { status: 'done', recordId: 9, waiting: true }, { clientId: null })]);
    assert.deepStrictEqual([i.noteTaker, i.visit?.recordId, i.visit?.waiting, i.clientId], [false, 9, true, null]);
});

test('sent part-way through, it still belongs to that call; one link used all day goes to the nearest', () => {
    const late = day([event('2027-01-04T10:00:00Z', '2027-01-04T12:00:00Z'), visit('2027-01-04T11:10:00Z', { status: 'in_call' })]);
    assert.deepStrictEqual(late.map((i) => [i.title, i.noteTaker]), [['Call', true]]);
    const two = day([event('2027-01-04T10:00:00Z', '2027-01-04T11:00:00Z'), event('2027-01-04T11:00:00Z', '2027-01-04T12:00:00Z'), visit('2027-01-04T11:00:00Z', { botId: 5 })]);
    assert.deepStrictEqual(two.map((i) => i.visit?.botId), [undefined, 5]);
});

test('a second try at a call is the same call, and the one with minutes wins whichever came first', () => {
    const done = visit('2027-01-04T10:05:00Z', { botId: 2, status: 'done', recordId: 9 }, { clientId: 3 }); const failed = visit('2027-01-04T10:00:00Z', { botId: 1, status: 'failed' });
    for (const list of [[failed, done], [done, failed]]) assert.deepStrictEqual(day(list).map((i) => [i.visit?.botId, i.clientId]), [[2, 3]]);
});

function load() {
    const win: any = {}; const ctx: any = { window: win, document: {}, console, Intl };
    vm.runInNewContext(read('src/components/meeting-bots.js'), ctx); vm.runInNewContext(read('src/components/meeting-panel.js'), ctx);
    return win.MeetingPanel;
}

test('every state of the Note Taker says something', () => {
    const P = load(); const say = (status: string, x = {}) => P._botLine({ status, joinAt: '2027-01-04T10:00:00Z', ...x });
    assert.match(say('scheduled'), /joins at 10:00/);
    assert.match(say('waiting_room'), /Waiting to be let in/);
    assert.strictEqual(say('in_call'), 'Taking notes.');
    assert.match(say('done', { writeUp: 'writing' }), /Writing the minutes/);
    assert.match(say('done', { writeUp: 'not_written', writeUpReason: 'nobody_spoke' }), /nobody spoke/);
    assert.match(say('failed', { statusReason: 'zoom_obf_user_not_in_meeting' }), /couldn’t join\. The person who connected Zoom wasn’t in the call/);
});

test('the page and the server read a client out of a name the same way', () => {
    const P = load(); const c = [{ id: 1, name: 'Oak & Ivy' }, { id: 2, name: 'Ivy' }, { id: 3, name: 'Al' }, { id: 4, name: 'Harbour Bakery' }];
    for (const t of ['Catch-up with Harbour Bakery, May', 'Harbour visit', 'Oak & Ivy review', 'Al', '']) assert.strictEqual(P._named(t, c), clientNamed(t, c), t);
});

test('a calendar event’s name is never sent, and nobody is emailed unless the box is ticked', () => {
    const p = read('src/components/meeting-panel.js');
    const send = p.slice(p.indexOf("action: 'send', assistantId"), p.indexOf('s.botId = r.bot.id;'));
    assert.ok(send.length > 50 && !/title/.test(send));
    assert.match(p, /email: false/);
    assert.match(p, /holdFollowup: !email/);
    assert.match(read('netlify/functions/assistant-records.ts'), /body\.holdFollowup === true \? \['email_meeting_followup'\] : undefined/);
    assert.match(read('netlify/functions/process-scenario-jobs.ts'), /const matches = withoutExcepted\(await getMatchingOutboundScenarios\(/);
    const on = ['email_meeting_followup', 'slack_post_summary', null].map((actionType) => ({ scenario: { actionType } }));
    assert.deepStrictEqual(withoutExcepted(on, { exceptActions: ['email_meeting_followup'] }).map((m) => m.scenario.actionType), ['slack_post_summary', null]);
    assert.strictEqual(withoutExcepted(on, {}).length, 3);
    const sending = (d: object) => meetingSendState('email_meeting_followup', d, null, { approvedRecently: true }).sending;
    assert.deepStrictEqual([sending({}), sending({ followupHeld: true })], [true, false], 'a held email is not shown as sending');
});
