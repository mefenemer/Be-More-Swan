/**
 * src/utils/site-audit-pages.ts — each page's latest check, for the Mystery Shopper's "pages first" Website tab
 * (docs/mystery-shopper-pages-first-plan.md, Slice 1).
 *
 * Every check of every page (FR#76) already stores its summary, three parts, outcomes and ideas; before this
 * only the main page's reached the screen. Pure: site-audits.ts `get` reads the rows, this shapes them, so the
 * rules (which check is a page's, what "before" means) are tested by running them, not by reading the source.
 */
import { samePage } from './site-audit';
import type { Handoff } from './site-audit-prompts';
import type { CheckOutcome, Lens, LensScore } from './site-score';

type Lenses = Partial<Record<Lens, Pick<LensScore, 'score'> & Partial<LensScore>>>;

/** A page's newest scored check, as site-audits.ts reads it (the `url` it belongs to filled in by the caller). */
export interface PageLatestRow {
    url: string;
    id: number;
    at: Date | string;
    scores: unknown;
    report: unknown;
}

/** One check in the score history, oldest first, `page` keyed as the owner typed it (keyHistoryPages). */
export interface PageHistoryRow {
    id: number;
    status: string;
    score: number | null;
    page: string | null;
    lenses: Lenses | null;
    at: Date | string;
}

export interface PageView {
    url: string;
    main: boolean;
    /** The page's newest scored check; null until it has one. */
    latestRunId: number | null;
    /** When the page's score was last confirmed (a scored or unchanged check). */
    at: Date | string | null;
    score: number | null;
    /** The page's score at its scored check before the latest one. */
    previousScore: number | null;
    lenses: Lenses | null;
    previousLenses: Lenses | null;
    /** The score checks the page failed at its latest check, most important first. */
    failed: CheckOutcome[];
    summary: string | null;
    partialLenses: Lens[];
    handoffs: Handoff[];
    /** The page's newest check of any kind: done | unchanged | unreadable | failed | queued | running. */
    newestStatus: string | null;
}

/**
 * The page `raw` names, as the audit lists it, or null when it is not one of its pages. Matched loosely (scheme,
 * www., trailing slash — samePage), so "…/pricing/" finds "…/pricing" (review of #1036). Empty = the main page.
 */
export function listedPage(pages: readonly string[], raw: unknown): string | null {
    if (raw == null || raw === '') return pages[0] ?? null;
    if (typeof raw !== 'string') return null;
    return pages.find((u) => samePage(u, raw)) ?? null;
}

/** A row belongs to page `i` of the list: by its page, or — recorded no page — the main page's (as `get`'s `latest`). */
const isPage = (rowPage: string | null | undefined, url: string, i: number) => (rowPage ? samePage(rowPage, url) : i === 0);

export function pageViews(input: {
    pages: readonly string[];
    /** The main page's own score (site_audits.current_score). */
    mainScore: number | null;
    latest: readonly PageLatestRow[];
    history: readonly PageHistoryRow[];
    /** Recent runs, newest first, with the page each read (coalesce(page_url, scores.url)). */
    runs: ReadonlyArray<{ id: number; status: string; pageUrl: string | null }>;
}): PageView[] {
    const newestFirst = [...input.history].reverse();
    return input.pages.map((url, i) => {
        const row = input.latest.find((r) => r.url === url) ?? null;
        const scores = (row?.scores ?? null) as { lenses?: Lenses; outcomes?: CheckOutcome[] } | null;
        const report = (row?.report ?? null) as { summary?: unknown; partialLenses?: unknown; handoffs?: unknown } | null;
        const mine = newestFirst.filter((h) => isPage(h.page, url, i));
        const before = row ? mine.find((h) => h.id < row.id && h.status === 'done' && h.lenses) ?? null : null;
        const lastConfirmed = mine.find((h) => h.score !== null) ?? null;
        // A check newer than the latest scored one that found nothing had changed: since the last check, no change.
        const unchangedSince = !!row && !!lastConfirmed && lastConfirmed.id > row.id && lastConfirmed.status === 'unchanged';
        const lenses = scores?.lenses && typeof scores.lenses === 'object' ? scores.lenses : null;
        return {
            url,
            main: i === 0,
            latestRunId: row?.id ?? null,
            at: lastConfirmed?.at ?? row?.at ?? null,
            score: i === 0 ? input.mainScore : lastConfirmed?.score ?? null,
            previousScore: unchangedSince ? (i === 0 ? input.mainScore : lastConfirmed!.score) : before?.score ?? null,
            lenses,
            previousLenses: unchangedSince ? lenses : before?.lenses ?? null,
            // Guarded: one malformed stored row must not fail the whole Website tab (review of #1038).
            failed: (Array.isArray(scores?.outcomes) ? scores.outcomes : [])
                .filter((o) => !!o && typeof o === 'object' && o.result === 'fail')
                .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0)),
            summary: typeof report?.summary === 'string' ? report.summary : null,
            partialLenses: Array.isArray(report?.partialLenses) ? (report.partialLenses as Lens[]) : [],
            handoffs: Array.isArray(report?.handoffs) ? (report.handoffs as Handoff[]) : [],
            newestStatus: input.runs.find((r) => isPage(r.pageUrl, url, i))?.status ?? null,
        };
    });
}
