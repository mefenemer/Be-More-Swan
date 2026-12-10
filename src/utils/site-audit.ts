// src/utils/site-audit.ts — the Mystery Shopper's run pipeline. docs/mystery-shopper-plan.md §4.4.
//
// Two layers, so the decisions can be tested without a database or a network:
//   runAuditCore()     — PURE apart from its injected deps (fetch a page, call a model, ask for
//                        capacity). Decides everything: unchanged / unreadable / failed / done, the
//                        score, the grounded fixes, the summary, and whether a task is charged.
//                        tests/site-audit-pipeline.test.ts drives it with fakes.
//   executeAuditRun()  — loads the run and its audit, wires the real deps, and writes the outcome.
//                        Called by the background worker (run-site-audit-background.ts).
//
// The money rules, all decided in the core and pinned by tests:
//   · A task is charged ONLY for a run that re-scored (status 'done'). Unchanged, unreadable and
//     failed runs are free (decision D4, 2026-10-14).
//   · No model is called before the capacity check, and none at all when nothing changed.
//   · If every lens call fails, the run fails and is free — a score built from code checks alone
//     would be presented as a real review when the review never happened.
//   · The charge is recorded AFTER the run is latched 'done' (work-metering.ts rule).

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { aiAssistants, goals, siteAuditFixes, siteAuditRuns, siteAudits } from '../../db/schema';
import { loadAssistantRulesBlock } from './assistant-rules-prompt';
import { resolveBaseUrl } from './base-url';
import { sendTemplatedEmail } from './email';
import { buildTasterResult, tasterToken, unreadableResult, type TasterResult } from './site-taster';
import { gatewayGenerate } from '../lib/ai-gateway';
import { gatewayRoleModel } from './assistant-model';
import { CRAWLERS } from '../lib/robots';
import { fetchSiteHtml, fetchSiteJson } from './site-fetch';
import { inlineEmbeds } from './site-embeds';
import { fillSitePlanPrices } from './site-plan-prices';
import { parseModelJson } from './model-json';
import { createNotification } from './notify';
import { loadProductsBlock } from './org-products';
import { loadAlreadyCovered, type CoveredItem } from './site-audit-covered';
import { confirmPassedChecks } from './site-audit-check-work';
import {
    buildLensPrompt, buildSummaryPrompt, HANDOFF_TARGETS, rejectedFixesBlock, sanitiseSummary, type AuditBrief, type Handoff, type HandoffTarget, type Priority,
    type ScoreChanges,
} from './site-audit-prompts';
import {
    describeChanges, diffSitePages, extractSitePage, pickSecondaryPages, siteContentHash, normaliseText, type SitePage,
} from './site-extract';
import {
    groundFixes, isGrounded, linkedCheckId, sanitiseRubricAnswers, scoreAudit, suggestionIsLive, type AuditScore, type CheckOutcome, type Lens, type RubricAnswer, type SuggestedFix,
} from './site-score';
import { hasTaskCapacity, recordCompletedWork, TASK_LIMIT_MESSAGE } from './work-metering';
import { recordPlatformIncident } from './platform-incident';
import { triggerSiteAudit } from './trigger-site-audit';

type Db = ReturnType<typeof getDb>;

const REVIEW_FAILED_MESSAGE = 'The review couldn\'t be completed this time — nothing was charged. Try again in a few minutes.';

/** Lifecycle states in which an assistant is not a teammate to hand work to (assistant-lifecycle.ts). */
const INACTIVE_STATES = new Set(['paused', 'system_paused', 'archived']);
/** Lifecycle states in which a week's check goes on to the next page (= site-audit-schedule.ts WORKING_STATES). */
const CHAIN_STATES = new Set(['ready_for_work', 'working']);

export const MAX_COMPETITORS = 5;
/** Pages read on each competitor's site beyond its homepage (plan §3.6). */
export const COMPETITOR_EXTRA_PAGES = 2;
/** FR#76: other pages it scores each week, after "The page it scores". Each scored check uses a task. */
export const MAX_EXTRA_PAGES = 8;

/** Every page the audit scores, main page first. Pure. */
export function auditPageList(audit: { url: string; extraPages?: unknown }): string[] {
    const extras = Array.isArray(audit.extraPages) ? (audit.extraPages as unknown[]).filter((u): u is string => typeof u === 'string' && !!u) : [];
    const out = [audit.url];
    for (const u of extras) if (!out.includes(u)) out.push(u);
    return out.slice(0, 1 + MAX_EXTRA_PAGES);
}

/** The page checked after `current` in a week's run, or null at the end of the list. Pure. */
export function nextPageAfter(pages: readonly string[], current: string): string | null {
    const i = pages.indexOf(current);
    return i >= 0 && i + 1 < pages.length ? pages[i + 1] : null;
}

/** The overall score: the average of each page's latest score, pages with no score yet left out. Pure. */
export function overallScoreOf(scores: ReadonlyArray<number | null | undefined>): number | null {
    const have = scores.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    return have.length ? Math.round(have.reduce((a, b) => a + b, 0) / have.length) : null;
}
/** A run still queued or running after this is assumed dead and is ended, free. */
export const RUN_TIMEOUT_MS = 15 * 60 * 1000;

const FETCH_TIMEOUT_MS = 12_000;
const FETCH_MAX_BYTES = 3 * 1024 * 1024;

// ── URLs ────────────────────────────────────────────────────────────────────────────────────

/**
 * A URL the user typed, made fetchable: scheme added if missing, http(s) only, no credentials, a
 * real-looking host, no fragment. Returns null for anything else. (safe-fetch.ts still does the
 * real SSRF checks at fetch time — this is about giving a clear message at save time.)
 */
export function normaliseSiteUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    let s = raw.trim();
    if (!s || s.length > 500) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
    let u: URL;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
    u.hash = '';
    return u.toString();
}

/** Same site, ignoring scheme and a leading www. — so a competitor can't be the user's own site. */
export function sameSite(a: string, b: string): boolean {
    const host = (s: string) => { try { return new URL(s).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return s; } };
    return host(a) === host(b);
}

// ── The core ────────────────────────────────────────────────────────────────────────────────

export type FetchResult = { ok: true; page: SitePage } | { ok: false; message: string };

export interface AuditDeps {
    /** Read one page. Never throws. */
    fetchPage(url: string): Promise<FetchResult>;
    /** One model call; resolves to the reply text. May throw — a lens that throws is skipped. */
    callModel(req: { system: string; user: string; maxTokens: number }): Promise<string>;
    /** Has the workspace a task left? (Always true for the public taster.) */
    hasCapacity(): Promise<boolean>;
}

export interface AuditInput {
    kind: 'baseline' | 'weekly' | 'manual';
    brief: AuditBrief;
    competitorUrls: string[];
    /** Hashes from the last read, keyed 'site' and by competitor URL. */
    lastHashes: Record<string, string>;
    /** Pages from the last read, same keys — for competitor change lines. */
    previousPages: Record<string, SitePage>;
    previousScore: number | null;
    /** What the other assistants already have, so ideas aren't repeated (site-audit-covered.ts). */
    covered?: CoveredItem[];
    /**
     * The last SCORED run's rubric answers and check results (site_audit_runs.scores). Keeps scores steady
     * (Fix pipeline #63): a lens whose pages are unchanged reuses its answers; a flipped answer must be
     * confirmed. Absent on a first run, or one made before answers were stored.
     */
    previousAnswers?: Partial<Record<Lens, RubricAnswer[]>>;
    previousOutcomes?: Array<Pick<CheckOutcome, 'id' | 'lens' | 'label' | 'result'>>;
}

export interface AuditReport {
    summary: string;
    priorities: Priority[];
    handoffs: Handoff[];
    competitorChanges: Array<{ url: string; changes: string[] }>;
    /** Competitors we could not read, with the reason — shown, never silently dropped. */
    competitorsUnread: Array<{ url: string; message: string }>;
    /** Lenses whose model call failed this time (scored on code checks only). */
    partialLenses: Lens[];
    /** Why the score moved since the last scored check (Fix pipeline #63). Null on a first check. */
    scoreChanges?: ScoreChanges | null;
    /** Lenses answered from the last check because their pages had not changed. */
    reusedLenses?: Lens[];
}

export type AuditOutcome =
    | { status: 'failed'; error: string }
    | { status: 'unreadable'; pages: Record<string, SitePage>; hashes: Record<string, string> }
    | { status: 'unchanged'; pages: Record<string, SitePage>; hashes: Record<string, string> }
    | {
        status: 'done';
        pages: Record<string, SitePage>;
        hashes: Record<string, string>;
        score: AuditScore;
        fixes: SuggestedFix[];
        report: AuditReport;
        groundingDropped: number;
        /** The rubric answers this score was made from — stored, so the next run can keep them steady. */
        answers: Partial<Record<Lens, RubricAnswer[]>>;
    };

/** The key the user's own page is stored under in pages/hashes. */
export const SITE_KEY = 'site';

const LENS_MAX_TOKENS = 2000;
/** The second try of a lens whose first reply was unusable (most often cut off at the limit). */
const LENS_RETRY_MAX_TOKENS = 4000;
const SUMMARY_MAX_TOKENS = 1200;

/** Merge a competitor's pricing/about pages into its homepage read: pricing, proof and FAQ only. */
export function mergeSecondary(home: SitePage, extras: SitePage[]): SitePage {
    if (!extras.length) return home;
    const join = (a: string[], more: string[][], cap: number) => {
        const seen = new Set(a.map(normaliseText));
        const out = [...a];
        for (const s of more.flat()) {
            const k = normaliseText(s);
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(s);
            if (out.length >= cap) break;
        }
        return out;
    };
    return {
        ...home,
        structure: {
            ...home.structure,
            pricingSignals: join(home.structure.pricingSignals, extras.map((e) => e.structure.pricingSignals), 12),
            proofSnippets: join(home.structure.proofSnippets, extras.map((e) => e.structure.proofSnippets), 10),
            faqQuestions: join(home.structure.faqQuestions, extras.map((e) => e.structure.faqQuestions), 15),
        },
        seo: { ...home.seo, schemaTypes: [...new Set([...home.seo.schemaTypes, ...extras.flatMap((e) => e.seo.schemaTypes)])] },
    };
}

async function readCompetitor(url: string, deps: AuditDeps): Promise<FetchResult> {
    const home = await deps.fetchPage(url);
    if (!home.ok || home.page.thin) return home;
    const extras = await Promise.all(pickSecondaryPages(home.page, COMPETITOR_EXTRA_PAGES).map((u) => deps.fetchPage(u)));
    return { ok: true, page: mergeSecondary(home.page, extras.flatMap((e) => (e.ok && !e.page.thin ? [e.page] : []))) };
}

/**
 * One suggestion per piece of page text. Two lenses often fix the same headline in different words
 * (audit, 2026-10-25: three sites in three had it), which hands the owner two rewrites of one line to
 * choose between. The first lens wins — clarity, the buyer's view. Pure.
 */
export function oneFixPerText(fixes: SuggestedFix[]): SuggestedFix[] {
    const seen = new Set<string>();
    return fixes.filter((f) => {
        const key = f.currentText.replace(/\s+/g, ' ').trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export async function runAuditCore(input: AuditInput, deps: AuditDeps): Promise<AuditOutcome> {
    const competitorUrls = input.competitorUrls.slice(0, MAX_COMPETITORS);
    const [own, ...theirs] = await Promise.all([
        deps.fetchPage(input.brief.url),
        ...competitorUrls.map((u) => readCompetitor(u, deps)),
    ]);
    if (!own.ok) return { status: 'failed', error: own.message };

    const pages: Record<string, SitePage> = { [SITE_KEY]: own.page };
    const hashes: Record<string, string> = { [SITE_KEY]: siteContentHash(own.page) };
    const competitorsUnread: AuditReport['competitorsUnread'] = [];
    const readable: Array<{ url: string; page: SitePage }> = [];
    competitorUrls.forEach((url, i) => {
        const r = theirs[i];
        if (!r.ok) { competitorsUnread.push({ url, message: r.message }); return; }
        pages[url] = r.page;
        hashes[url] = siteContentHash(r.page);
        if (r.page.thin) competitorsUnread.push({ url, message: 'That page shows almost no text without JavaScript, so there was nothing to compare.' });
        else readable.push({ url, page: r.page });
    });

    // Nothing changed anywhere since the last read → carry the score forward, free (plan §3.1).
    // A competitor we failed to read this time has no hash, so the sets differ and we re-score —
    // never "unchanged" on the strength of a read that didn't happen.
    const sameKeys = Object.keys(hashes).length === Object.keys(input.lastHashes).length;
    if (input.kind !== 'baseline' && input.previousScore !== null && sameKeys &&
        Object.entries(hashes).every(([k, h]) => input.lastHashes[k] === h)) {
        return { status: 'unchanged', pages, hashes };
    }

    if (own.page.thin) return { status: 'unreadable', pages, hashes };

    if (!(await deps.hasCapacity())) return { status: 'failed', error: TASK_LIMIT_MESSAGE };

    const competitorChanges = readable.map(({ url, page }) => ({
        url,
        changes: input.previousPages[url] ? describeChanges(diffSitePages(input.previousPages[url], page)) : [],
    }));

    const lenses: Lens[] = readable.length ? ['clarity', 'compete', 'ai'] : ['clarity', 'ai'];
    // Steady scores (Fix pipeline #63): what each lens reads, and whether all of it is as it was last time.
    // Only answers about THIS page count. A baseline, or a run after the audited page was switched (upsertAudit keeps the
    // audit row but clears lastHashes), has no previous read of it: nothing is reused, compared or confirmed against the
    // old page's answers (review on PR #856).
    const samePageAsBefore = input.kind !== 'baseline' && !!input.lastHashes[SITE_KEY];
    const previousAnswers = samePageAsBefore ? input.previousAnswers : undefined;
    const previousOutcomes = samePageAsBefore ? input.previousOutcomes : undefined;
    const ownSame = samePageAsBefore && input.lastHashes[SITE_KEY] === hashes[SITE_KEY];
    // Compete also needs the SAME competitors, all read and unchanged — one removed in Settings, or unreadable or thin
    // this week, means the comparison is a different one (review on PR #856).
    const lastCompetitors = Object.keys(input.lastHashes).filter((k) => k !== SITE_KEY).sort();
    const sameCompetitors = readable.length > 0 && competitorsUnread.length === 0
        && JSON.stringify(readable.map((r) => r.url).sort()) === JSON.stringify(lastCompetitors);
    const lensPagesSame = (lens: Lens) => ownSame && (lens !== 'compete'
        || (sameCompetitors && readable.every((r) => input.lastHashes[r.url] === hashes[r.url])));
    const askLens = async (lens: Lens, prompt: ReturnType<typeof buildLensPrompt>) => {
        // Two tries. "Part of this check couldn't be completed (AI search readiness)" was the first
        // try's reply coming back unusable — most likely cut off: that lens asks 14 questions and
        // quotes the most evidence, and a reply cut at the token limit is not valid JSON. The second
        // try has more room. Only when both fail is the lens scored on the code checks alone.
        for (const maxTokens of [LENS_MAX_TOKENS, LENS_RETRY_MAX_TOKENS]) {
            try {
                const raw = parseModelJson<{ answers?: unknown; fixes?: unknown }>(
                    await deps.callModel({ ...prompt, maxTokens }));
                if (!raw) { console.error('[site-audit] lens reply unusable', { lens, maxTokens }); continue; }
                const a = sanitiseRubricAnswers(raw.answers, lens, own.page);
                const f = groundFixes(raw.fixes, lens, own.page);
                if (!a.answers.length) { console.error('[site-audit] lens reply had no usable answer', { lens, maxTokens }); continue; }
                return { answers: a.answers, fixes: f.fixes, dropped: a.dropped + f.dropped };
            } catch (err) {
                console.error('[site-audit] lens call failed', { lens, maxTokens, message: err instanceof Error ? err.message : String(err) });
            }
        }
        return null;
    };
    const results = await Promise.all(lenses.map(async (lens) => {
        const previous = previousAnswers?.[lens] ?? [];
        // Nothing this lens reads has changed: last time's answers stand — asking again could only add noise.
        if (previous.length && lensPagesSame(lens)) {
            const kept = sanitiseRubricAnswers(previous, lens, own.page);
            if (kept.answers.length) return { lens, answers: kept.answers, fixes: [] as SuggestedFix[], dropped: 0, reused: true };
        }
        const prompt = buildLensPrompt(lens, input.brief, own.page,
            readable.map((r, i) => ({ page: r.page, changes: competitorChanges[i].changes })));
        const first = await askLens(lens, prompt);
        if (!first) return null;
        // An answer that flipped since last time stands only if asking again agrees (steadyAnswers).
        const flipped = flippedIds(previous, first.answers);
        if (!flipped.length) return { lens, ...first, reused: false };
        const second = await askLens(lens, prompt);
        return { lens, answers: steadyAnswers(previous, first.answers, second?.answers ?? null, own.page), fixes: first.fixes, dropped: first.dropped, reused: false };
    }));

    const answered = results.filter((r): r is NonNullable<typeof r> => r !== null);
    if (!answered.length) {
        return { status: 'failed', error: REVIEW_FAILED_MESSAGE };
    }

    const answers: Partial<Record<Lens, RubricAnswer[]>> = {};
    for (const r of answered) answers[r.lens] = r.answers;
    const score = scoreAudit(own.page, readable.map((r) => r.page), answers);
    const fixes = oneFixPerText(answered.flatMap((r) => r.fixes));
    const groundingDropped = answered.reduce((n, r) => n + r.dropped, 0);

    const scoreChanges = scoreChangesFrom(previousOutcomes, score.outcomes, {
        ownPageChanged: !!input.lastHashes[SITE_KEY] && !ownSame,
        competitorsChanged: competitorChanges.some((c) => c.changes.length > 0),
    });
    const summaryInput = { brief: input.brief, score, previousScore: input.previousScore, fixes, competitorChanges, covered: input.covered, scoreChanges };
    let summaryRaw: unknown = null;
    try {
        summaryRaw = parseModelJson(await deps.callModel({ ...buildSummaryPrompt(summaryInput), maxTokens: SUMMARY_MAX_TOKENS }));
    } catch (err) {
        console.error('[site-audit] summary call failed — using the plain summary', err instanceof Error ? err.message : err);
    }
    const summary = sanitiseSummary(summaryRaw, summaryInput);

    return {
        status: 'done',
        pages,
        hashes,
        score,
        fixes,
        groundingDropped,
        report: {
            ...summary,
            competitorChanges,
            competitorsUnread,
            partialLenses: lenses.filter((l) => !answers[l]),
            scoreChanges,
            reusedLenses: answered.filter((r) => r.reused).map((r) => r.lens),
        },
        answers,
    };
}

// ── Steady scores (Fix pipeline #63) ────────────────────────────────────────────────────────────

/** Ids answered one way last time and the other way now. Pure. */
export function flippedIds(previous: readonly RubricAnswer[], now: readonly RubricAnswer[]): string[] {
    const before = new Map(previous.map((a) => [a.id, a.yes]));
    return now.filter((a) => before.has(a.id) && before.get(a.id) !== a.yes).map((a) => a.id);
}

/**
 * A flipped answer stands only when a second asking agrees with it; otherwise last time's answer is kept (with its
 * quote when that is still on the page). On 16 Nov two competitor questions flipped and flipped back a week later
 * with the owner's page unchanged — noise, not news. With no second answer (that call failed), the new answers stand
 * as before. Pure.
 */
export function steadyAnswers(
    previous: readonly RubricAnswer[], first: readonly RubricAnswer[], second: readonly RubricAnswer[] | null, page: SitePage,
): RubricAnswer[] {
    if (!second) return [...first];
    const before = new Map(previous.map((a) => [a.id, a]));
    const again = new Map(second.map((a) => [a.id, a.yes]));
    return first.map((a) => {
        const prev = before.get(a.id);
        if (!prev || prev.yes === a.yes) return a;            // not a flip
        if (again.get(a.id) === a.yes) return a;              // confirmed: a real change
        return { id: a.id, yes: prev.yes, evidence: prev.evidence && isGrounded(prev.evidence, page) ? prev.evidence : '' };
    });
}

/** What changed since the last scored check: which checks now pass or fail, and where the pages changed. Pure. */
export function scoreChangesFrom(
    previous: ReadonlyArray<Pick<CheckOutcome, 'id' | 'lens' | 'label' | 'result'>> | undefined,
    now: readonly CheckOutcome[],
    where: { ownPageChanged: boolean; competitorsChanged: boolean },
): ScoreChanges | null {
    if (!previous?.length) return null;
    const before = new Map(previous.map((o) => [o.id, o.result]));
    const flipped = now
        .filter((o) => o.result !== 'na' && before.has(o.id) && before.get(o.id) !== 'na' && before.get(o.id) !== o.result)
        .map((o) => ({ id: o.id, lens: o.lens, label: o.label, now: o.result as 'pass' | 'fail' }));
    return { ...where, flipped };
}

/**
 * Fixes whose change landed: the old text is gone from the page, or the suggested text is on it
 * (a suggestion that adds to the old wording leaves the old wording in place). Pure.
 */
export function fixesNowDone(open: Array<{ id: number; beforeText: string; afterText?: string | null }>, page: SitePage): number[] {
    if (page.thin) return [];   // a page we couldn't read proves nothing either way
    return open.filter((f) => !isGrounded(f.beforeText, page) || (!!f.afterText && suggestionIsLive(f.afterText, page))).map((f) => f.id);
}

// ── Real dependencies ───────────────────────────────────────────────────────────────────────

/** Read and extract one page, politely and safely (site-fetch.ts). Never throws. */
export async function fetchSitePageLive(url: string): Promise<FetchResult> {
    const r = await fetchSiteHtml(url, CRAWLERS.mysteryShopper, { timeoutMs: FETCH_TIMEOUT_MS, maxBytes: FETCH_MAX_BYTES });
    if (!r.ok) return r;
    // Our own pages fill plan prices with a script the audit doesn't run (site-plan-prices.ts).
    const html = await fillSitePlanPrices(r.html, r.finalUrl, CRAWLERS.mysteryShopper, FETCH_TIMEOUT_MS);
    const page = extractSitePage(html, r.finalUrl);
    if (!page.thin) return { ok: true, page };
    // A page whose words sit inside an embedded HTML box (Wix "Embed HTML") — read the box too (site-embeds.ts).
    const opts = { timeoutMs: FETCH_TIMEOUT_MS, maxBytes: FETCH_MAX_BYTES };
    const embeds = await inlineEmbeds(html, r.finalUrl, {
        html: (u) => fetchSiteHtml(u, CRAWLERS.mysteryShopper, opts),
        json: (u) => fetchSiteJson(u, CRAWLERS.mysteryShopper, opts),
    });
    if (!embeds.read) return { ok: true, page };
    const fuller = extractSitePage(embeds.html, r.finalUrl);
    return { ok: true, page: fuller.wordCount > page.wordCount ? fuller : page };
}

// ── Database layer ──────────────────────────────────────────────────────────────────────────

/**
 * Queue a run. At most one queued/running run per audit (partial unique index) — a second click
 * returns the run already in flight instead of starting a second paid one.
 */
export async function requestAuditRun(
    db: Db,
    opts: { auditId: number; organisationId: number; kind: AuditInput['kind']; userId: number | null; pageUrl?: string | null; singlePage?: boolean },
): Promise<{ runId: number; alreadyRunning: boolean }> {
    // pageUrl: an extra page (FR#76). Absent = the main page, filled in when the check starts.
    const inserted = await db.execute<{ id: number }>(sql`
        INSERT INTO site_audit_runs (audit_id, organisation_id, requested_by, kind, status, page_url, single_page)
        VALUES (${opts.auditId}, ${opts.organisationId}, ${opts.userId}, ${opts.kind}, 'queued', ${opts.pageUrl ?? null}, ${opts.singlePage === true})
        ON CONFLICT (audit_id) WHERE status IN ('queued', 'running') AND audit_id IS NOT NULL DO NOTHING
        RETURNING id`);
    const row = (inserted as unknown as Array<{ id: number }>)[0];
    if (row) return { runId: Number(row.id), alreadyRunning: false };
    const [existing] = await db.select({ id: siteAuditRuns.id }).from(siteAuditRuns).where(and(
        eq(siteAuditRuns.auditId, opts.auditId), inArray(siteAuditRuns.status, ['queued', 'running']),
    )).limit(1);
    if (!existing) throw new Error('site audit run neither inserted nor found');
    return { runId: existing.id, alreadyRunning: true };
}

/** End runs that were queued or running too long (a lost wake-up, a killed worker). Free. */
export async function sweepStuckAuditRuns(db: Db, auditId: number): Promise<number> {
    const ended = await db.update(siteAuditRuns)
        .set({ status: 'failed', error: 'That check took too long and was stopped. Nothing was charged — try again.', finishedAt: new Date() })
        .where(and(
            eq(siteAuditRuns.auditId, auditId),
            inArray(siteAuditRuns.status, ['queued', 'running']),
            sql`${siteAuditRuns.createdAt} < now() - (${RUN_TIMEOUT_MS} * interval '1 millisecond')`,
        ))
        .returning({ id: siteAuditRuns.id });
    return ended.length;
}

/** End a run as failed, free. Used when the worker could not be woken. */
export async function failAuditRun(db: Db, runId: number, error: string): Promise<void> {
    await db.update(siteAuditRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(and(eq(siteAuditRuns.id, runId), inArray(siteAuditRuns.status, ['queued', 'running'])));
}

/**
 * The worker's whole job. Never throws: any fault ends the run as failed and free.
 * `emailTo` is the public taster's address — passed in, used once to send the result, never stored.
 */
export async function executeAuditRun(db: Db, runId: number, opts: { emailTo?: string | null } = {}): Promise<void> {
    // Claim: only a queued run, only once.
    const [claimed] = await db.update(siteAuditRuns)
        .set({ status: 'running', startedAt: new Date() })
        .where(and(eq(siteAuditRuns.id, runId), eq(siteAuditRuns.status, 'queued')))
        .returning();
    if (!claimed) return;
    if (claimed.kind === 'public_taster') { await executeTasterRun(db, claimed, opts.emailTo ?? null); return; }
    if (claimed.auditId === null || claimed.organisationId === null) return;
    const page = await executeAuditCheck(db, claimed);
    if (page) await queueNextPage(db, claimed, page).catch((err) => console.error('[site-audit] next page not queued', { runId, message: err instanceof Error ? err.message : String(err) }));
}

/**
 * FR#76: a week's check reads the main page, then each extra page in turn — one check per page, each
 * its own run (one in flight per audit), so each is scored, charged and kept steady exactly like the
 * main page. A spent allowance stops the chain: the next page would only fail the same way.
 */
async function queueNextPage(db: Db, claimed: typeof siteAuditRuns.$inferSelect, page: string): Promise<void> {
    const [ended] = await db.select({ status: siteAuditRuns.status, error: siteAuditRuns.error }).from(siteAuditRuns).where(eq(siteAuditRuns.id, claimed.id)).limit(1);
    if (claimed.singlePage) return;   // "Check if this is done": that item's page only
    if (!ended || (ended.status === 'failed' && ended.error === TASK_LIMIT_MESSAGE)) return;
    // Only while the assistant still works, as the weekly scheduler requires (site-audit-schedule.ts) — one
    // archived or paused mid-week must not go on checking, and charging, the remaining pages (review of #998).
    const [audit] = await db.select({
        id: siteAudits.id, url: siteAudits.url, extraPages: siteAudits.extraPages, status: siteAudits.status,
        isActive: aiAssistants.isActive, lifecycle: aiAssistants.lifecycleStatus,
    }).from(siteAudits).innerJoin(aiAssistants, eq(aiAssistants.id, siteAudits.aiAssistantId))
        .where(eq(siteAudits.id, claimed.auditId!)).limit(1);
    if (!audit || audit.status === 'paused' || !audit.isActive || !CHAIN_STATES.has(String(audit.lifecycle))) return;
    const next = nextPageAfter(auditPageList(audit), page);
    if (!next) return;
    // A page that has never been read gets a first check; otherwise the same kind as the check that started the week.
    const [seen] = await db.select({ id: siteAuditRuns.id }).from(siteAuditRuns).where(and(
        eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.pageUrl, next), inArray(siteAuditRuns.status, ['done', 'unchanged']),
    )).limit(1);
    const kind: AuditInput['kind'] = !seen ? 'baseline' : claimed.kind === 'baseline' ? 'manual' : claimed.kind as AuditInput['kind'];
    const { runId, alreadyRunning } = await requestAuditRun(db, { auditId: audit.id, organisationId: claimed.organisationId!, kind, userId: claimed.requestedBy, pageUrl: next });
    if (alreadyRunning) return;
    if (!(await triggerSiteAudit(runId))) await failAuditRun(db, runId, `The check of ${next} couldn't be started. Nothing was charged — it is tried again with the next check.`);
}

/** Recompute the overall score: the average of each listed page's latest score (FR#76). Returns it. */
export async function refreshOverallScore(db: Db, auditId: number): Promise<number | null> {
    const [audit] = await db.select().from(siteAudits).where(eq(siteAudits.id, auditId)).limit(1);
    if (!audit) return null;
    const scores: Array<number | null> = [audit.currentScore];
    for (const page of auditPageList(audit).slice(1)) {
        const [r] = await db.select({ score: siteAuditRuns.overallScore }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, auditId), eq(siteAuditRuns.pageUrl, page),
            inArray(siteAuditRuns.status, ['done', 'unchanged']), sql`${siteAuditRuns.overallScore} IS NOT NULL`,
        )).orderBy(desc(siteAuditRuns.id)).limit(1);
        scores.push(r?.score ?? null);
    }
    const overall = overallScoreOf(scores);
    await db.update(siteAudits).set({ overallScore: overall }).where(eq(siteAudits.id, auditId));
    await syncScoreGoals(db, audit);
    return overall;
}

/**
 * The "Website Score" goal reads the overall score (poll-goal-telemetry.ts site_health_score), but only on the
 * hourly sweep — so straight after a check, or after a page was added or taken off, the goal on the Results tab
 * and the score card under it disagreed for up to an hour (owner 2026-12-04: the goal said 84, the card 64, after
 * four new pages were scored). Re-measured here instead, the moment the overall score moves. Never throws: the
 * goal catching up later is the old behaviour, not a failed check.
 */
async function syncScoreGoals(db: Db, audit: { aiAssistantId: number | null; organisationId: number | null }): Promise<void> {
    if (!audit.aiAssistantId || !audit.organisationId) return;
    try {
        const rows = await db.select().from(goals).where(and(
            eq(goals.assistantId, audit.aiAssistantId), eq(goals.organisationId, audit.organisationId),
            eq(goals.metricKey, 'site_health_score'), eq(goals.isActive, true),
        ));
        if (!rows.length) return;
        // Loaded only when there is a goal to move: the poller brings the whole telemetry module with it.
        const { pollOneGoal } = await import('../../netlify/functions/poll-goal-telemetry');
        for (const goal of rows) {
            await pollOneGoal(db, goal, { conns: { byService: new Map(), li: null }, cadenceMs: 0, force: true });
        }
    } catch (err) {
        console.warn('[site-audit] website score goal not updated; the hourly sweep will', err instanceof Error ? err.message : err);
    }
}

/** One page's check. Returns the page it read (so the next page can follow), or null when it never got that far. */
async function executeAuditCheck(db: Db, claimed: typeof siteAuditRuns.$inferSelect): Promise<string | null> {
    const runId = claimed.id;
    const orgId = claimed.organisationId!;
    let pageRead: string | null = null;

    try {
        const [audit] = await db.select().from(siteAudits).where(eq(siteAudits.id, claimed.auditId!)).limit(1);
        if (!audit) { await failAuditRun(db, runId, 'This audit no longer exists.'); return null; }
        // FR#76: which page. A check queued for a page since taken off the list ends, free.
        const pageUrl = claimed.pageUrl ?? audit.url;
        const isMain = pageUrl === audit.url;
        if (!auditPageList(audit).includes(pageUrl)) {
            await failAuditRun(db, runId, `${pageUrl} is no longer one of the pages it scores, so it wasn't checked. Nothing was charged.`);
            return null;
        }
        pageRead = pageUrl;
        if (!claimed.pageUrl) await db.update(siteAuditRuns).set({ pageUrl }).where(eq(siteAuditRuns.id, runId));
        // This page's own last read and score. The main page keeps them on the audit row, as before.
        const pageHashes = (audit.pageHashes ?? {}) as Record<string, Record<string, string>>;
        const lastHashes = isMain ? (audit.lastHashes ?? {}) as Record<string, string> : (pageHashes[pageUrl] ?? {});
        let pageScore: number | null = audit.currentScore;
        if (!isMain) {
            const [r] = await db.select({ score: siteAuditRuns.overallScore }).from(siteAuditRuns).where(and(
                eq(siteAuditRuns.auditId, audit.id), eq(siteAuditRuns.pageUrl, pageUrl),
                inArray(siteAuditRuns.status, ['done', 'unchanged']), sql`${siteAuditRuns.overallScore} IS NOT NULL`,
            )).orderBy(desc(siteAuditRuns.id)).limit(1);
            pageScore = r?.score ?? null;
        }
        // Runs of THIS page (older main-page runs have no page_url).
        const onThisPage = isMain
            ? sql`(${siteAuditRuns.pageUrl} IS NULL OR ${siteAuditRuns.pageUrl} = ${pageUrl})`
            : sql`${siteAuditRuns.pageUrl} = ${pageUrl}`;
        // This page's hashes, only while it is still the page (or one of the pages) the audit scores —
        // settings may have changed mid-run (site-audit-setup.ts upsertAudit).
        const saveHashes = async (hashes: Record<string, string>, extra: Partial<typeof siteAudits.$inferInsert> = {}) => {
            if (isMain) {
                await db.update(siteAudits).set({ lastHashes: hashes, lastRunId: runId, updatedAt: new Date(), ...extra })
                    .where(and(eq(siteAudits.id, audit.id), eq(siteAudits.url, audit.url)));
            } else {
                await db.update(siteAudits).set({
                    pageHashes: sql`COALESCE(${siteAudits.pageHashes}, '{}'::jsonb) || ${JSON.stringify({ [pageUrl]: hashes })}::jsonb`,
                    lastRunId: runId, updatedAt: new Date(),
                }).where(and(eq(siteAudits.id, audit.id), sql`${siteAudits.extraPages} @> ${JSON.stringify([pageUrl])}::jsonb`));
            }
        };
        const [assistant] = await db.select({ id: aiAssistants.id, name: aiAssistants.name, userId: aiAssistants.userId })
            .from(aiAssistants).where(eq(aiAssistants.id, audit.aiAssistantId)).limit(1);

        // The last read that has pages to compare against.
        const [prev] = await db.select({ pages: siteAuditRuns.pages }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, audit.id),
            inArray(siteAuditRuns.status, ['done', 'unchanged', 'unreadable']),
            sql`${siteAuditRuns.pages} IS NOT NULL`,
            onThisPage,
        )).orderBy(desc(siteAuditRuns.id)).limit(1);

        // The last SCORED run: its answers keep this score steady, its results say what moved (Fix pipeline #63).
        const [prevScored] = await db.select({ scores: siteAuditRuns.scores }).from(siteAuditRuns).where(and(
            eq(siteAuditRuns.auditId, audit.id),
            eq(siteAuditRuns.status, 'done'),
            sql`${siteAuditRuns.scores} IS NOT NULL`,
            onThisPage,
        )).orderBy(desc(siteAuditRuns.id)).limit(1);
        const prevScoresRaw = (prevScored?.scores ?? {}) as { answers?: AuditInput['previousAnswers']; outcomes?: AuditInput['previousOutcomes']; url?: string };
        // Only a run on THIS page: the audited URL is stored with its answers (review on PR #856 — a thin read right after
        // a page switch saves new hashes, while the last scored run is still the old page's).
        const prevScores = prevScoresRaw.url && normaliseSiteUrl(prevScoresRaw.url) === normaliseSiteUrl(pageUrl) ? prevScoresRaw : {};

        let productsBlock: string | null = null;
        try { productsBlock = await loadProductsBlock(db, orgId); } catch { /* no products is fine */ }
        // The user's Rules reach the rewrites (registry rulesScope 'audit' says so on the Rules tab).
        let rulesBlock: string | null = null;
        try { rulesBlock = await loadAssistantRulesBlock(db, { assistantId: audit.aiAssistantId, organisationId: orgId }); } catch { /* none */ }

        // What the other assistants already have — earlier ideas, briefs, their own posts and articles —
        // so this check's ideas are new ones (owner, 2026-10-21: they were repeating every check).
        const covered = await loadAlreadyCovered(db, orgId, audit.id);
        // ...and what the owner rejected, so a rejected change is never suggested again in other words.
        let rejectedBlock: string | null = null;
        try {
            rejectedBlock = rejectedFixesBlock(await db.select({ location: siteAuditFixes.location, beforeText: siteAuditFixes.beforeText, afterText: siteAuditFixes.afterText })
                .from(siteAuditFixes)
                .where(and(eq(siteAuditFixes.auditId, audit.id), eq(siteAuditFixes.status, 'dismissed')))
                .orderBy(desc(siteAuditFixes.updatedAt)).limit(15));
        } catch { /* none */ }

        // Which assistants a hand-off may go to: the ones this workspace has active, never a paused,
        // archived or unhired one. A failed read means none — no idea is better than a dead-end one.
        let activeHandoffTargets: HandoffTarget[] = [];
        try {
            const team = await db.select({ roleKey: sql<string | null>`${aiAssistants.configuration} ->> 'type'`, status: aiAssistants.lifecycleStatus })
                .from(aiAssistants).where(eq(aiAssistants.organisationId, orgId));
            activeHandoffTargets = HANDOFF_TARGETS.filter((t) => team.some((m) => m.roleKey === t && !INACTIVE_STATES.has(String(m.status))));
        } catch { /* none */ }

        const kind = claimed.kind as AuditInput['kind'];
        const auditModel = await gatewayRoleModel(db, 'mystery_shopper');
        const outcome = await runAuditCore({
            kind,
            brief: { url: pageUrl, icp: audit.icp, conversionGoal: audit.conversionGoal, activeHandoffTargets, productsBlock, rulesBlock, rejectedBlock },
            competitorUrls: Array.isArray(audit.competitorUrls) ? (audit.competitorUrls as string[]) : [],
            lastHashes,
            previousPages: ((prev?.pages ?? {}) as Record<string, SitePage>),
            previousScore: pageScore,
            covered,
            previousAnswers: prevScores.answers && typeof prevScores.answers === 'object' ? prevScores.answers : undefined,
            previousOutcomes: Array.isArray(prevScores.outcomes) ? prevScores.outcomes : undefined,
        }, {
            fetchPage: fetchSitePageLive,
            // The Mystery Shopper role's model (Admin ▸ Assistants ▸ Model & rules); {} = the gateway's
            // own, as before. A background function, so the role's full thinking setting applies.
            // (The public taster below stays on the gateway's model: it is not a hired assistant's work.)
            callModel: async (req) => (await gatewayGenerate({
                system: req.system,
                messages: [{ role: 'user', content: req.user }],
                maxTokens: req.maxTokens,
                // Each lens's system prompt is the same on every page of a run (role, date, rules; the page is
                // in the user message), so it can be read from the cache (src/utils/prompt-cache.ts).
                cacheJob: 'mystery_shopper',
                usage: { workspaceId: orgId, assistantId: audit.aiAssistantId, userId: claimed.requestedBy },
                ...auditModel,
            })).text,
            hasCapacity: () => hasTaskCapacity(db, orgId),
        });

        if (outcome.status === 'failed') {
            // Every lens failing is our fault; a site we couldn't read or a spent allowance isn't.
            if (outcome.error === REVIEW_FAILED_MESSAGE) await recordPlatformIncident(db, { kind: 'site_audit', error: 'Every lens of the review failed', organisationId: orgId, assistantId: audit.aiAssistantId, role: 'mystery_shopper', view: 'site-audit', ids: { runId } });
            await failAuditRun(db, runId, outcome.error);
            return pageRead;
        }

        // Fixes from earlier runs whose old text has gone — verified by this read. Only fixes for THIS
        // page: a homepage fix is not "done" because its wording is absent from the pricing page.
        // Every fix for this page — the user decided on each, so none is raised again with the same old text.
        const known = await db.select({
            id: siteAuditFixes.id, beforeText: siteAuditFixes.beforeText, afterText: siteAuditFixes.afterText,
            status: siteAuditFixes.status, verifiedRunId: siteAuditFixes.verifiedRunId, checkId: siteAuditFixes.checkId,
        }).from(siteAuditFixes)
            .where(and(
                eq(siteAuditFixes.auditId, audit.id),
                isMain
                    ? sql`(${siteAuditFixes.pageUrl} IS NULL OR ${siteAuditFixes.pageUrl} = ${pageUrl})`
                    : sql`${siteAuditFixes.pageUrl} = ${pageUrl}`,
            ));
        // Open and accepted fixes, plus ones the user marked done that no check has confirmed yet.
        const open = known.filter((f) => f.status === 'open' || f.status === 'accepted' || (f.status === 'done' && f.verifiedRunId === null));
        const doneIds = fixesNowDone(open, outcome.pages[SITE_KEY]);
        if (doneIds.length) {
            await db.update(siteAuditFixes)
                .set({ status: 'done', verifiedRunId: runId, updatedAt: new Date() })
                .where(inArray(siteAuditFixes.id, doneIds));
        }

        if (outcome.status !== 'done') {
            await db.update(siteAuditRuns).set({
                status: outcome.status,
                overallScore: outcome.status === 'unchanged' ? pageScore : null,
                pages: outcome.pages,
                finishedAt: new Date(),
            }).where(eq(siteAuditRuns.id, runId));
            await saveHashes(outcome.hashes);
            return pageRead;
        }

        // Priorities become fix rows (the rest stay in the report for the record). A fix keeps the check it names only
        // when this page failed that check this time, so a missed check shows its own fix (linkedCheckId).
        const failedIds = new Set(outcome.score.outcomes.filter((x) => x.result === 'fail').map((x) => x.id));
        const rows = outcome.report.priorities.map((p) => {
            const f = outcome.fixes[p.fix];
            return {
                auditId: audit.id, runId, organisationId: orgId, lens: f.lens, location: f.location || null,
                problem: f.problem, beforeText: f.currentText, afterText: f.suggestedText,
                whyItMatters: p.whyItMatters, impact: p.impact, pageUrl, checkId: linkedCheckId(f, failedIds),
            };
        });
        // Don't re-raise a fix that is already on the list with the same old text — waiting, marked
        // done by the user (its old wording can still be on the page) or "Reject". A fix a check
        // confirmed can come back: its old text had gone, so finding it again means it returned.
        const decided = new Set(known.filter((o) => !(o.status === 'done' && o.verifiedRunId !== null))
            .map((o) => normaliseText(o.beforeText)));
        const fresh = rows.filter((r) => !decided.has(normaliseText(r.beforeText)));
        if (fresh.length) await db.insert(siteAuditFixes).values(fresh);
        // The same fix raised again, now naming the check it puts right: the one already waiting takes the link, so a
        // fix suggested before links existed (or unlinked last time) can show inside its check (review of #1056).
        for (const l of linksForWaitingFixes(known, rows)) {
            await db.update(siteAuditFixes).set({ checkId: l.checkId })
                .where(and(eq(siteAuditFixes.id, l.id), sql`${siteAuditFixes.checkId} IS NULL`));
        }

        // The success latch: done + charged in ONE update, only from 'running'.
        const [latched] = await db.update(siteAuditRuns).set({
            status: 'done',
            charged: true,
            overallScore: outcome.score.overall,
            scores: { overall: outcome.score.overall, lenses: outcome.score.lenses, outcomes: outcome.score.outcomes, answers: outcome.answers, url: pageUrl },
            pages: outcome.pages,
            // Competitor changes belong to the week, not to each page: only the main page's check reports them,
            // so an extra page doesn't count, list or alert the same change again (FR#76).
            changes: isMain ? outcome.report.competitorChanges : [],
            report: { ...outcome.report, ...(isMain ? {} : { competitorChanges: [] }), fixes: outcome.fixes },
            groundingDropped: outcome.groundingDropped,
            finishedAt: new Date(),
        }).where(and(eq(siteAuditRuns.id, runId), eq(siteAuditRuns.status, 'running'))).returning({ id: siteAuditRuns.id });
        if (!latched) return pageRead;   // swept as stuck meanwhile — not charged, not reported
        await confirmPassedChecks(db, audit.id, pageUrl, runId, outcome.score.outcomes);

        await recordCompletedWork(db, orgId, 'site_audit', { ref: runId, assistantId: audit.aiAssistantId });

        // The main page's own score stays on the audit (current_score); an extra page's lives on its runs.
        // Only if the page is still one this run may write for: settings may have moved the audit to a
        // new page mid-run, and this score belongs to the old one (site-audit-setup.ts upsertAudit).
        await saveHashes(outcome.hashes, isMain ? { currentScore: outcome.score.overall, baselineScore: audit.baselineScore ?? outcome.score.overall } : {});

        // The goal (plan §4.5): reaching the target moves the audit to 'goal_met' — the weekly checks
        // carry on (defence), and the Website tab proposes the next page. Once, not every week.
        // FR#76: the target is for the OVERALL score — the average across the pages it scores.
        const overall = await refreshOverallScore(db, audit.id);
        const reachedGoal = audit.status === 'active' && overall !== null && overall >= audit.targetScore;
        if (reachedGoal) {
            await db.update(siteAudits).set({ status: 'goal_met', updatedAt: new Date() })
                .where(and(eq(siteAudits.id, audit.id), eq(siteAudits.status, 'active')));
        }

        if (!assistant) return pageRead;
        const notify = (key: string, context: Record<string, unknown>) => createNotification(db, key, {
            userId: assistant.userId,
            assistantId: assistant.id,
            // Explicit so the stored column is right without db/notifications-categorization.sql
            // having been re-applied; the DB trigger only stamps when this is NULL.
            category: 'state_change',
            context: { assistant: { name: assistant.name }, ...context },
            metadata: { assistantId: assistant.id, siteAuditRunId: runId },
        }).catch((err) => console.error(`[site-audit] ${key} notification failed`, err));
        const site = new URL(audit.url).host;

        // A competitor moved: its own alert, naming who and the first change, because "your score is
        // 64" does not tell anyone that a rival just added a guarantee.
        const moved = isMain ? outcome.report.competitorChanges.filter((c) => c.changes.length) : [];
        if (moved.length) {
            const first = moved[0];
            await notify('site_audit_competitor_change', {
                competitor: {
                    site: new URL(first.url).host,
                    change: first.changes[0],
                    more: moved.reduce((n, c) => n + c.changes.length, 0) > 1 ? 'More changes are listed on the Results tab.' : '',
                },
            });
        }
        if (reachedGoal) {
            await notify('site_audit_goal_met', { audit: { score: String(overall), target: String(audit.targetScore), site } });
        }
        // The plain "your check is ready" — not for a weekly check where only a competitor changed
        // (the alert above said what matters), and not on top of the goal notification.
        const ownSiteChanged = lastHashes[SITE_KEY] !== outcome.hashes[SITE_KEY];
        // Only for the main page: an extra page's check follows it within minutes, and one "ready" per page is noise.
        if (isMain && !reachedGoal && (kind !== 'weekly' || ownSiteChanged)) {
            await createNotification(db, 'site_audit_ready', {
                userId: assistant.userId,
                assistantId: assistant.id,
                // Explicit so the stored column is right without db/notifications-categorization.sql
                // having been re-applied; the DB trigger only stamps when this is NULL.
                category: 'state_change',
                context: {
                    assistant: { name: assistant.name },
                    // The overall score when it scores several pages (FR#76) — the number the Results tab leads with.
                    audit: { score: String(overall ?? outcome.score.overall ?? '—'), site },
                },
                metadata: { assistantId: assistant.id, siteAuditRunId: runId },
            }).catch((err) => console.error('[site-audit] notification failed', err));
        }
        return pageRead;
    } catch (err) {
        console.error('[site-audit] run failed', { runId, message: err instanceof Error ? err.message : String(err) });
        await recordPlatformIncident(db, { kind: 'site_audit', error: err, organisationId: orgId, role: 'mystery_shopper', view: 'site-audit', ids: { runId } });
        await failAuditRun(db, runId, 'Something went wrong running this check. Nothing was charged — try again.').catch(() => {});
        return pageRead;
    }
}

// ── The public taster (docs/mystery-shopper-plan.md §4.7) ────────────────────────────────────

/**
 * One page, the first-impression lens only, no workspace: nothing is charged and no task is used —
 * the cost is bounded by the endpoint's limits and daily cap (site-audit-public.ts). Never throws.
 */
async function executeTasterRun(db: Db, run: typeof siteAuditRuns.$inferSelect, emailTo: string | null): Promise<void> {
    const url = (run.report as { url?: string } | null)?.url;
    try {
        if (!url) { await failAuditRun(db, run.id, 'No address to check.'); return; }
        const fetched = await fetchSitePageLive(url);
        if (!fetched.ok) { await failAuditRun(db, run.id, fetched.message); return; }

        let result: TasterResult | null;
        if (fetched.page.thin) {
            result = unreadableResult(url);
        } else {
            const prompt = buildLensPrompt('clarity', { url, icp: null, conversionGoal: null, productsBlock: null }, fetched.page);
            let reply: unknown = null;
            try {
                // No workspace: the gateway still records the call in the platform total.
                const res = await gatewayGenerate({ system: prompt.system, messages: [{ role: 'user', content: prompt.user }], maxTokens: LENS_MAX_TOKENS });
                reply = parseModelJson(res.text);
            } catch (err) {
                console.error('[site-taster] lens call failed', err instanceof Error ? err.message : err);
            }
            result = buildTasterResult(fetched.page, reply);
        }
        if (!result) { await failAuditRun(db, run.id, 'The check couldn\'t be completed just now. Please try again in a few minutes.'); return; }

        const [latched] = await db.update(siteAuditRuns).set({
            status: result.unreadable ? 'unreadable' : 'done',
            overallScore: result.score,
            report: { url, result },
            finishedAt: new Date(),
        }).where(and(eq(siteAuditRuns.id, run.id), eq(siteAuditRuns.status, 'running'))).returning({ id: siteAuditRuns.id });
        if (!latched || !emailTo) return;
        await sendTasterEmail(run.id, result, emailTo);
    } catch (err) {
        console.error('[site-taster] run failed', { runId: run.id, message: err instanceof Error ? err.message : String(err) });
        await failAuditRun(db, run.id, 'The check couldn\'t be completed just now. Please try again in a few minutes.').catch(() => {});
    }
}

/** The one email a taster sends: their result, to the address they typed, once. Never throws. */
export async function sendTasterEmail(runId: number, result: TasterResult, to: string): Promise<void> {
    const token = tasterToken(runId);
    const base = resolveBaseUrl();
    if (!token || !base) return;
    try {
        await sendTemplatedEmail({
            triggerKey: 'site_taster_result',
            to,
            vars: {
                site: { host: new URL(result.url).hostname.replace(/^www\./, ''), score: result.score === null ? 'no score' : `${result.score}/100` },
                link: { action_url: `${base}/assistant.html?role=mystery_shopper&r=${runId}&t=${token}` },
            },
        });
    } catch (err) {
        console.error('[site-taster] result email failed', err instanceof Error ? err.message : err);
    }
}

/** Two checks scored the same page (null = an older check that didn't record it: treated as the same). Pure. */
export function samePage(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return true;
    const norm = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
    return norm(a) === norm(b);
}

/**
 * Each page's newest scored check, from runs listed NEWEST FIRST (`page` = page_url, or scores.url for older
 * runs; null = recorded no page, which was the main page then). Pure. Main page first, in `pages` order; a page
 * with no scored check is left out. Its ideas are the ones waiting on To review (FR#76 — only the main page's
 * were, so an extra page's ideas went straight to Archived).
 */
export function latestRunPerPage(pages: readonly string[], runs: ReadonlyArray<{ id: number; page: string | null }>): Array<{ url: string; runId: number }> {
    const out: Array<{ url: string; runId: number }> = [];
    pages.forEach((url, i) => {
        // samePage() treats a missing page as a match; only the main page may claim a run with none.
        const r = runs.find((x) => (x.page ? samePage(x.page, url) : i === 0));
        if (r) out.push({ url, runId: r.id });
    });
    return out;
}

/**
 * Give every check in a score history the page it scored, as the owner TYPED it (#110), oldest first. Pure;
 * fills `page` in place and returns the rows.
 *   • a scored check stores the typed address in scores.url → `page` already set;
 *   • a check where nothing changed ('unchanged') stores no scores → the page of the check before it (a page
 *     change empties the hashes, so the next check on a new page always scores in full first);
 *   • an older scored check from before scores.url → the page as read (`readPage`, after redirects).
 * Never `readPage` where a typed address exists: a bare domain redirecting to /home would match nothing.
 */
export function keyHistoryPages<T extends { status: string; page: string | null; readPage: string | null }>(rows: T[]): T[] {
    let carried: string | null = null;
    for (const h of rows) {
        if (!h.page) h.page = h.status === 'unchanged' && carried ? carried : (h.readPage ?? carried);
        carried = h.page;
    }
    return rows;
}

/**
 * A fix raised again (same old text) that now names the check it puts right: the waiting copy (undecided or accepted,
 * with no link yet) takes that link. One link per waiting fix; rejected and done fixes are left alone. Pure.
 */
export function linksForWaitingFixes(
    known: Array<{ id: number; beforeText: string; status: string; checkId: string | null }>,
    rows: Array<{ beforeText: string; checkId: string | null }>,
): Array<{ id: number; checkId: string }> {
    const out: Array<{ id: number; checkId: string }> = [];
    for (const r of rows) {
        if (!r.checkId) continue;
        const k = known.find((f) => (f.status === 'open' || f.status === 'accepted') && !f.checkId
            && !out.some((o) => o.id === f.id) && normaliseText(f.beforeText) === normaliseText(r.beforeText));
        if (k) out.push({ id: k.id, checkId: r.checkId });
    }
    return out;
}
