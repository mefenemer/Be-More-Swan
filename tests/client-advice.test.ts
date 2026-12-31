// tests/client-advice.test.ts
// The Clients page's Advice tab (src/config/client-advice.ts): the sums, what the model is told, and what of
// its reply is kept.   Run:  npx tsx tests/client-advice.test.ts

import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { adviceFacts, adviceFigures, parseAdvice, quotesOnlyGiven } from '../src/config/client-advice';
import type { ClientWork } from '../src/config/client-work';

const client = (id: number, name: string, status = 'active') => ({ id, name, contactName: 'Secret Person', email: 'secret@example.com', notes: 'private note', status });
const project = (id: number, clientId: number, name: string, feePence: number | null, hoursSpent: number | null, status = 'active') => ({ id, clientId, name, status, dueDate: null, feePence, hoursSpent });
const work: ClientWork = {
    clients: [client(1, 'Harbour Bakery'), client(2, 'Northside Physio'), client(3, 'Old Mill', 'past')],
    projects: [project(10, 1, 'Menu', 60_000, 30), project(11, 2, 'Website', 240_000, 40, 'done'), project(12, 2, 'Logo', null, 3), project(13, 3, 'Sign', 100, 100)],
    tasks: [{ id: 1, clientId: 1, projectId: 10, title: 'Hidden wording', owedBy: 'me', waitingOn: null, priority: 'normal', dueDate: '2026-12-01', dueNote: null, status: 'open', source: 'manual' }],
    invoices: [{ id: 1, clientId: 2, projectId: 11, reference: null, amountPence: 90_000, status: 'sent', sendOn: null, dueDate: '2026-12-10' }],
};
const facts = adviceFacts(work, '2026-12-31');
const good = { about: 'P10', kind: 'earn', title: 'Raise the Menu price', why: 'Menu earns £20 an hour so far.', step: 'Quote £35 an hour next time (a suggestion).' };

test('hourly figures: lowest first, past clients left out, gaps named, average over all hours', () => {
    const f = adviceFigures(work);
    assert.deepStrictEqual(f.projects.map((p) => [p.name, p.pencePerHour]), [['Menu', 2000], ['Website', 6000]]);
    assert.strictEqual(f.averagePencePerHour, Math.round(300_000 / 70));
    assert.deepStrictEqual(f.clients.map((c) => [c.name, c.sharePercent]), [['Northside Physio', 80], ['Harbour Bakery', 20]]);
    assert.deepStrictEqual(f.missing.map((m) => [m.name, m.needs]), [['Logo', 'fee']]);
    assert.deepStrictEqual(adviceFigures({ clients: [], projects: [] }), { projects: [], averagePencePerHour: null, clients: [], missing: [] });
    assert.strictEqual(adviceFigures({ clients: [client(1, 'A')], projects: [project(1, 1, 'x', 100, 0)] }).missing[0].needs, 'hours', 'no hours yet is never divided by');
});

test('the model is given figures and names, never contacts, notes, task wording or past clients', () => {
    for (const s of ['[C1] Harbour Bakery', '[P10] Menu', '£20 an hour so far', '£60 an hour', '£900 invoiced and unpaid', '£900 of it past its due date', '1 overdue task', 'fee not recorded']) assert.ok(facts.includes(s), s);
    const dated = adviceFacts({ ...work, projects: [{ ...project(10, 1, 'Menu', 1, 1), dueDate: '2027-01-04' }] }, '2026-12-31');
    assert.ok(dated.includes('Today is 31 December 2026') && dated.includes('due 4 January 2027'), 'dates read as a person would write them');
    assert.doesNotMatch(dated, /\d{4}-\d{2}-\d{2}/);
    assert.doesNotMatch(facts, /Secret|secret@|private note|Hidden wording|Old Mill/);
});

test('a suggestion quoting a £ figure it was not given is dropped', () => {
    assert.ok(quotesOnlyGiven('£900 and £20', facts));
    for (const s of ['£901', '£1.2k', 'the market rate is £75']) assert.ok(!quotesOnlyGiven(s, facts), s);
    const r = parseAdvice({ summary: 'You could make £9,999.', suggestions: [good, { ...good, why: 'Others charge £75 an hour.' }] }, work, facts)!;
    assert.deepStrictEqual(r.suggestions.map((s) => [s.title, s.clientId, s.projectId]), [['Raise the Menu price', 1, 10]]);
    assert.strictEqual(r.summary, '');
});

test('unknown clients, past clients, bad kinds and half-written suggestions are dropped; keys never show', () => {
    const bad = [{ ...good, about: 'P999' }, { ...good, about: 'C3' }, { ...good, about: 'P13' }, { ...good, about: 'Menu' }, { ...good, kind: 'x' }, { ...good, step: '' }, null, 'text'];
    assert.strictEqual(parseAdvice({ summary: 's', suggestions: bad }, work, facts), null);
    assert.strictEqual(parseAdvice(null, work, facts), null);
    const r = parseAdvice({ summary: 'Chase Northside Physio [C2].', suggestions: [{ ...good, about: 'business' }, { ...good, about: '[C2]', why: 'They owe £900 [C2].' }] }, work, facts)!;
    assert.strictEqual(r.summary, 'Chase Northside Physio.');
    assert.deepStrictEqual(r.suggestions.map((s) => [s.clientId, s.projectId, s.why]), [[null, null, good.why], [2, null, 'They owe £900.']]);
});

test('advice is charged only after it is saved, and the kind is allowed by the SQL', () => {
    const jobs = readFileSync('src/utils/mentor-jobs.ts', 'utf8');
    assert.match(jobs, /runClientAdvice\(db, job\);\s+await db\.update\(mentorJobs\)\.set\(\{ status: 'done'[^\n]+\n\s+await recordCompletedWork\(db, job\.organisationId, 'client_advice'/);
    assert.match(readFileSync('db/z-client-advice.sql', 'utf8'), /CHECK \(kind IN \('research', 'strategy_draft', 'client_advice'\)\)/);
});
