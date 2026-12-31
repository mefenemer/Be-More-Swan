// src/config/client-advice.ts
// The Clients page's Advice tab: the figures worked out by rule, what the Business Mentor is given, and what
// of its reply is kept. Pure — no database, no model. src/utils/client-advice.ts does the work.
//
// The sums are done HERE, never by the model, and every £ amount in a suggestion's "why" must be one of
// them: a suggestion that quotes a figure we didn't give is dropped (parseAdvice).

import { buildToday, pounds, type ClientWork, type ProjectRow } from './client-work';

export const ADVICE_KINDS = ['earn', 'waiting', 'streamline', 'improve'] as const;
export type AdviceKind = typeof ADVICE_KINDS[number];
/** Most clients and projects described to the model; the rest are counted. */
export const ADVICE_MAX_CLIENTS = 25;
export const ADVICE_MAX_PROJECTS = 60;
const MAX_SUGGESTIONS = 12;

export interface ProjectFigures { id: number; clientId: number; name: string; client: string; status: string; feePence: number; hours: number; pencePerHour: number }
export interface AdviceFigures {
    /** Active clients' projects with both a fee and hours, the lowest hourly figure first. */
    projects: ProjectFigures[];
    /** All of those fees over all of those hours; null with none. */
    averagePencePerHour: number | null;
    /** Each active client's share of the fees recorded, the biggest first. */
    clients: Array<{ id: number; name: string; feePence: number; sharePercent: number }>;
    /** Active clients' projects that can't be compared yet, and what is missing. */
    missing: Array<{ id: number; name: string; client: string; needs: 'fee' | 'hours' | 'both' }>;
}

export interface Suggestion { kind: AdviceKind; title: string; why: string; step: string; clientId: number | null; projectId: number | null }
export interface AdviceResult { summary: string; suggestions: Suggestion[] }

const rate = (p: Pick<ProjectRow, 'feePence' | 'hoursSpent'>): number | null => (p.feePence !== null && p.hoursSpent ? Math.round(p.feePence / p.hoursSpent) : null);

export function adviceFigures(w: Pick<ClientWork, 'clients' | 'projects'>): AdviceFigures {
    const active = new Map(w.clients.filter((c) => c.status === 'active').map((c) => [c.id, c.name]));
    const theirs = w.projects.filter((p) => active.has(p.clientId));
    const projects = theirs.flatMap((p): ProjectFigures[] => {
        const r = rate(p);
        return r === null ? [] : [{ id: p.id, clientId: p.clientId, name: p.name, client: active.get(p.clientId)!, status: p.status, feePence: p.feePence!, hours: p.hoursSpent!, pencePerHour: r }];
    }).sort((a, b) => a.pencePerHour - b.pencePerHour || a.id - b.id);
    const hours = projects.reduce((s, p) => s + p.hours, 0);
    const total = theirs.reduce((s, p) => s + (p.feePence ?? 0), 0);
    const byClient = [...active].map(([id, name]) => ({ id, name, feePence: theirs.filter((p) => p.clientId === id).reduce((s, p) => s + (p.feePence ?? 0), 0) }));
    return {
        projects,
        averagePencePerHour: hours > 0 ? Math.round(projects.reduce((s, p) => s + p.feePence, 0) / hours) : null,
        clients: byClient.filter((c) => c.feePence > 0).map((c) => ({ ...c, sharePercent: Math.round((c.feePence / total) * 100) })).sort((a, b) => b.feePence - a.feePence || a.id - b.id),
        missing: theirs.filter((p) => p.feePence === null || !p.hoursSpent).map((p) => ({
            id: p.id, name: p.name, client: active.get(p.clientId)!, needs: p.feePence === null ? (p.hoursSpent ? 'fee' : 'both') : 'hours',
        })),
    };
}

/**
 * What the model reads: names, figures and counts by client and project, each with the key it must use to
 * name one. Never a contact's name, an email address, the notes or a task's words.
 */
export function adviceFacts(w: ClientWork, date: string): string {
    const f = adviceFigures(w);
    const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const clean = (s: string) => s.replace(/[\r\n<>[\]]+/g, ' ').trim();
    const active = w.clients.filter((c) => c.status === 'active');
    const shown = active.slice(0, ADVICE_MAX_CLIENTS);
    const sum = (rows: Array<{ amountPence: number }>) => pounds(rows.reduce((s, i) => s + i.amountPence, 0));
    const out: string[] = [`Today is ${day(date)}. Active clients: ${active.length}.`];
    if (f.averagePencePerHour !== null) out.push(`Average across projects with both a fee and hours: ${pounds(f.averagePencePerHour)} an hour.`);
    let left = ADVICE_MAX_PROJECTS;
    for (const c of shown) {
        const share = f.clients.find((x) => x.id === c.id);
        const invoices = w.invoices.filter((i) => i.clientId === c.id);
        const t = buildToday({ tasks: w.tasks.filter((x) => x.clientId === c.id), invoices }, date);
        const unpaid = invoices.filter((i) => i.status === 'sent');
        const facts = [
            share ? `${pounds(share.feePence)} in recorded fees, ${share.sharePercent}% of the total` : 'no fees recorded',
            t.toSend.length ? `${sum(t.toSend)} ready to invoice` : '',
            unpaid.length ? `${sum(unpaid)} invoiced and unpaid` : '',
            t.toChase.length ? `${sum(t.toChase)} of it past its due date` : '',
            t.overdue.length ? `${t.overdue.length} overdue task${t.overdue.length === 1 ? '' : 's'}` : '',
            t.waiting.length ? `waiting on others for ${t.waiting.length}` : '',
        ].filter(Boolean);
        out.push('', `[C${c.id}] ${clean(c.name)}: ${facts.join('; ')}`);
        for (const p of w.projects.filter((x) => x.clientId === c.id)) {
            if (left-- <= 0) break;
            const r = rate(p);
            const open = w.tasks.filter((x) => x.projectId === p.id && x.status === 'open').length;
            out.push(`  [P${p.id}] ${clean(p.name)}: ${p.status.replace('_', ' ')}; fee ${p.feePence === null ? 'not recorded' : pounds(p.feePence)}; hours ${p.hoursSpent === null ? 'not recorded' : p.hoursSpent}`
                + `${r !== null ? `; ${pounds(r)} an hour${p.status === 'done' ? '' : ' so far'}` : ''}${p.dueDate ? `; due ${day(p.dueDate)}${p.dueDate < date && p.status === 'active' ? ' (past)' : ''}` : ''}${open ? `; ${open} open task${open === 1 ? '' : 's'}` : ''}`);
        }
    }
    if (active.length > shown.length) out.push('', `…and ${active.length - shown.length} more active clients not listed.`);
    if (left < 0) out.push('', 'Some projects are not listed.');
    return out.join('\n');
}

const amounts = (s: string): number[] => (s.match(/£\s?\d[\d,]*(?:\.\d+)?/g) ?? []).map((m) => Number(m.replace(/[£,\s]/g, '')));

/** Is every £ amount in this text one we gave, to the nearest pound? "£1.2k" reads as £1.2, so it is refused too. */
export function quotesOnlyGiven(text: string, facts: string): boolean {
    const given = amounts(facts);
    return amounts(text).every((a) => given.some((g) => Math.abs(g - a) < 1));
}

/**
 * What is kept of the reply. A suggestion is dropped when it is incomplete, names a client or project that
 * isn't in the workspace, or bases itself on a £ figure that isn't in the facts. Null when nothing is left.
 */
export function parseAdvice(reply: unknown, w: Pick<ClientWork, 'clients' | 'projects'>, facts: string): AdviceResult | null {
    const r = reply && typeof reply === 'object' ? reply as Record<string, unknown> : {};
    const text = (v: unknown, max: number): string => {
        const s = typeof v === 'string' ? v.replace(/\s*\[[CP]\d+\]/g, '').replace(/\s+/g, ' ').trim() : '';
        const chars = [...s];
        return chars.length <= max ? s : `${chars.slice(0, max - 1).join('').replace(/\s+\S*$/, '')}…`;
    };
    const suggestions = (Array.isArray(r.suggestions) ? r.suggestions : []).flatMap((x): Suggestion[] => {
        const o = x && typeof x === 'object' ? x as Record<string, unknown> : {};
        const s = { title: text(o.title, 120), why: text(o.why, 500), step: text(o.step, 400) };
        if (!s.title || !s.why || !s.step || !(ADVICE_KINDS as readonly unknown[]).includes(o.kind)) return [];
        if (!quotesOnlyGiven(`${s.title} ${s.why}`, facts)) return [];
        let clientId: number | null = null; let projectId: number | null = null;
        const about = typeof o.about === 'string' ? o.about.trim().replace(/^\[|\]$/g, '') : '';
        if (about && about !== 'business') {
            const m = /^([CP])(\d+)$/.exec(about);
            const project = m?.[1] === 'P' ? w.projects.find((p) => p.id === Number(m[2])) : undefined;
            const client = w.clients.find((c) => c.id === (project ? project.clientId : m?.[1] === 'C' ? Number(m[2]) : 0) && c.status === 'active');
            if (!client) return [];
            clientId = client.id; projectId = project?.id ?? null;
        }
        return [{ kind: o.kind as AdviceKind, ...s, clientId, projectId }];
    }).slice(0, MAX_SUGGESTIONS);
    if (!suggestions.length) return null;
    const summary = text(r.summary, 400);
    return { summary: quotesOnlyGiven(summary, facts) ? summary : '', suggestions };
}
